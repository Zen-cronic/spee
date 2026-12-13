// The connector's OAuth 2.1 authorization server, built to the MCP authorization spec (2025-11-25)
// and OpenAI's notes for ChatGPT connectors:
//   - discovery: RFC 9728 protected-resource metadata, RFC 8414 / OIDC authorization-server metadata
//     with code_challenge_methods_supported ["S256"];
//   - clients: ChatGPT by Client ID Metadata Document (CIMD, allow-listed to chatgpt.com), optional
//     dynamic registration (off by default), and the Spee hub as a predefined public client with a
//     loopback redirect (RFC 8252);
//   - authorization code + PKCE S256 only; tokens bound to one resource (RFC 8707);
//   - RFC 9207: `iss` on every authorization response, so ChatGPT can use its stable redirect URI.
// Sign-in itself is Cognito's hosted page (idp.ts). Tokens are opaque and stored only as hashes.
import type { Config } from "./config.js";
import { newId, newPkce, newToken, PKCE_CHALLENGE, pkceOk, sha256 } from "./crypto.js";
import { oauthError, readParams, redirect, text } from "./http.js";
import type { IdP } from "./idp.js";
import { userPk, type Store } from "./store.js";

export type Scope = "spee:read" | "spee:sync" | "offline_access";
export const SCOPES: Scope[] = ["spee:read", "spee:sync", "offline_access"];
export const HUB_CLIENT_ID = "spee-hub";

export interface Client {
  id: string;
  name: string;
  kind: "cimd" | "dcr" | "hub";
  redirectUris: string[] | null; // null: checked by pattern (the hub's loopback)
  scopes: Scope[]; // what this client may be granted
  resource: "mcp" | "sync"; // the one resource it may get tokens for
}

export interface TokenInfo {
  userId: string;
  clientId: string;
  scope: Scope[];
  resource: string;
}

export interface OAuthDeps {
  cfg: Config;
  store: Store;
  idp: IdP;
  fetchFn?: typeof fetch;
  now?: () => number; // ms
}

const CIMD_URL = /^https:\/\/chatgpt\.com\/oauth\/(?:[A-Za-z0-9_-]{1,100}\/)?client\.json$/;
const CHATGPT_REDIRECT = /^https:\/\/chatgpt\.com\/(?:connector_platform_oauth_redirect|connector\/oauth\/[A-Za-z0-9_-]{1,100})$/;
const LOOPBACK_REDIRECT = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):(\d{2,5})\/callback$/;
const STATE = /^[\x21-\x7e]{1,512}$/;

export const resourceUrl = (cfg: Config, r: Client["resource"]) => (r === "mcp" ? cfg.resource : `${cfg.issuer}/sync`);

export function protectedResourceMetadata(cfg: Config, r: Client["resource"]) {
  return {
    resource: resourceUrl(cfg, r),
    authorization_servers: [cfg.issuer],
    scopes_supported: r === "mcp" ? ["spee:read"] : ["spee:sync"],
    bearer_methods_supported: ["header"],
    resource_name: r === "mcp" ? "Spee (read-only)" : "Spee sync",
  };
}

export function authorizationServerMetadata(cfg: Config) {
  return {
    issuer: cfg.issuer,
    authorization_endpoint: `${cfg.issuer}/oauth/authorize`,
    token_endpoint: `${cfg.issuer}/oauth/token`,
    ...(cfg.dcr ? { registration_endpoint: `${cfg.issuer}/oauth/register` } : {}),
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    scopes_supported: SCOPES,
    service_documentation: "https://github.com/Zen-cronic/spee/tree/main/connector",
  };
}

// The WWW-Authenticate challenge for a request without a valid token.
export function challenge(cfg: Config, r: Client["resource"], error?: "invalid_token" | "insufficient_scope") {
  const scope = r === "mcp" ? "spee:read" : "spee:sync";
  return `Bearer resource_metadata="${cfg.issuer}/.well-known/oauth-protected-resource${r === "mcp" ? "/mcp" : "/sync"}", scope="${scope}"${error ? `, error="${error}"` : ""}`;
}

export class OAuth {
  private cimdCache = new Map<string, { at: number; redirectUris: string[]; name: string }>();
  constructor(private d: OAuthDeps) {}
  private now = () => (this.d.now ? this.d.now() : Date.now());
  private sec = () => Math.floor(this.now() / 1000);
  private get cfg() {
    return this.d.cfg;
  }

  // Which client is this, and may it use this redirect? null: refuse without redirecting.
  async resolveClient(clientId: string, redirectUri: string): Promise<Client | null> {
    if (clientId === HUB_CLIENT_ID) {
      return LOOPBACK_REDIRECT.test(redirectUri) ? { id: HUB_CLIENT_ID, name: "Spee hub", kind: "hub", redirectUris: null, scopes: ["spee:sync", "offline_access"], resource: "sync" } : null;
    }
    if (CIMD_URL.test(clientId)) {
      const doc = await this.cimd(clientId);
      if (!doc || !CHATGPT_REDIRECT.test(redirectUri) || !doc.redirectUris.includes(redirectUri)) return null;
      return { id: clientId, name: doc.name, kind: "cimd", redirectUris: doc.redirectUris, scopes: ["spee:read", "offline_access"], resource: "mcp" };
    }
    if (this.cfg.dcr && /^dcr_[A-Za-z0-9_-]{8,40}$/.test(clientId)) {
      const c = await this.d.store.get(`CLIENT#${clientId}`, "CLIENT");
      const uris = (c?.redirectUris as string[] | undefined) ?? [];
      if (!c || !uris.includes(redirectUri)) return null;
      return { id: clientId, name: String(c.name ?? "client"), kind: "dcr", redirectUris: uris, scopes: ["spee:read", "offline_access"], resource: "mcp" };
    }
    return null;
  }

  // Fetch and check a client metadata document. Bounded: 2 s, 64 KB, no redirects, cached 10 min.
  private async cimd(url: string): Promise<{ redirectUris: string[]; name: string } | null> {
    const hit = this.cimdCache.get(url);
    if (hit && this.now() - hit.at < 600_000) return hit;
    try {
      const r = await (this.d.fetchFn ?? fetch)(url, { redirect: "error", signal: AbortSignal.timeout(2000), headers: { accept: "application/json" } });
      if (!r.ok) return null;
      const raw = await r.text();
      if (raw.length > 64 * 1024) return null;
      const doc = JSON.parse(raw) as { client_id?: unknown; redirect_uris?: unknown; client_name?: unknown };
      if (doc.client_id !== url || !Array.isArray(doc.redirect_uris)) return null;
      const redirectUris = doc.redirect_uris.filter((u): u is string => typeof u === "string" && CHATGPT_REDIRECT.test(u));
      const entry = { at: this.now(), redirectUris, name: typeof doc.client_name === "string" ? doc.client_name.slice(0, 60) : "ChatGPT" };
      this.cimdCache.set(url, entry);
      return entry;
    } catch {
      return null;
    }
  }

  private grantScopes(client: Client, requested: string | null): Scope[] {
    const asked = (requested ?? "").split(/\s+/).filter(Boolean);
    const granted = (asked.length ? asked : client.scopes).filter((s): s is Scope => (client.scopes as string[]).includes(s));
    const main = client.resource === "mcp" ? "spee:read" : "spee:sync";
    // A client that asked only for offline_access (or for scopes it may not have) still gets its one main scope.
    return [...new Set<Scope>([main, ...granted])];
  }

  private resourceOk(client: Client, resource: string | null): boolean {
    if (resource === null || resource === "") return true; // default: the client's own resource
    return resource.replace(/\/+$/, "") === resourceUrl(this.cfg, client.resource);
  }

  // GET /oauth/authorize
  async authorize(url: URL): Promise<Response> {
    const p = url.searchParams;
    const clientId = p.get("client_id") ?? "";
    const redirectUri = p.get("redirect_uri") ?? "";
    const client = clientId && redirectUri ? await this.resolveClient(clientId, redirectUri) : null;
    if (!client) return text(400, "This sign-in link is not valid: unknown client or redirect address.");
    const state = p.get("state");
    const back = (params: Record<string, string>) => {
      const u = new URL(redirectUri);
      for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
      if (state && STATE.test(state)) u.searchParams.set("state", state);
      u.searchParams.set("iss", this.cfg.issuer);
      return redirect(u.toString());
    };
    if (p.get("response_type") !== "code") return back({ error: "unsupported_response_type", error_description: "only response_type=code" });
    if (state !== null && !STATE.test(state)) return back({ error: "invalid_request", error_description: "bad state" });
    const challenge = p.get("code_challenge") ?? "";
    if (p.get("code_challenge_method") !== "S256" || !PKCE_CHALLENGE.test(challenge)) return back({ error: "invalid_request", error_description: "PKCE with S256 is required" });
    if (!this.resourceOk(client, p.get("resource"))) return back({ error: "invalid_target", error_description: "unknown resource" });
    const scope = this.grantScopes(client, p.get("scope"));
    const txn = newId();
    const pkce = newPkce();
    await this.d.store.put({
      pk: `TXN#${txn}`,
      sk: "TXN",
      clientId: client.id,
      redirectUri,
      state: state ?? null,
      codeChallenge: challenge,
      scope,
      resource: resourceUrl(this.cfg, client.resource),
      upstreamVerifier: pkce.verifier,
      expiresAt: this.sec() + this.cfg.txnTtlSec,
    });
    return redirect(this.d.idp.authorizeUrl({ state: txn, codeChallenge: pkce.challenge, redirectUri: `${this.cfg.issuer}/oauth/callback` }));
  }

  // GET /oauth/callback (from Cognito)
  async callback(url: URL): Promise<Response> {
    const p = url.searchParams;
    const txnId = p.get("state") ?? "";
    if (!/^[A-Za-z0-9_-]{8,40}$/.test(txnId)) return text(400, "This sign-in has expired or is not valid. Start again from the app.");
    const txn = await this.d.store.take(`TXN#${txnId}`, "TXN");
    if (!txn) return text(400, "This sign-in has expired or is not valid. Start again from the app.");
    const back = (params: Record<string, string>) => {
      const u = new URL(String(txn.redirectUri));
      for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
      if (txn.state) u.searchParams.set("state", String(txn.state));
      u.searchParams.set("iss", this.cfg.issuer);
      return redirect(u.toString());
    };
    const code = p.get("code");
    if (!code || p.get("error")) return back({ error: "access_denied", error_description: "sign-in was cancelled or refused" });
    let who;
    try {
      who = await this.d.idp.exchange({ code, verifier: String(txn.upstreamVerifier), redirectUri: `${this.cfg.issuer}/oauth/callback` });
    } catch {
      return back({ error: "server_error", error_description: "sign-in could not be confirmed" });
    }
    const pk = userPk(who.sub);
    const profile = await this.d.store.get(pk, "PROFILE");
    if (!profile) await this.d.store.put({ pk, sk: "PROFILE", userId: who.sub, username: who.username, createdAt: new Date(this.now()).toISOString(), tz: "UTC" });
    else if (profile.username !== who.username) await this.d.store.put({ ...profile, username: who.username });
    const ourCode = newToken("spc");
    await this.d.store.put({
      pk: `CODE#${sha256(ourCode)}`,
      sk: "CODE",
      userId: who.sub,
      clientId: txn.clientId,
      redirectUri: txn.redirectUri,
      codeChallenge: txn.codeChallenge,
      scope: txn.scope,
      resource: txn.resource,
      expiresAt: this.sec() + this.cfg.codeTtlSec,
    });
    return back({ code: ourCode });
  }

  private async issue(info: TokenInfo): Promise<Record<string, unknown>> {
    const access = newToken("spa");
    const refresh = newToken("spr");
    const ah = sha256(access);
    const rh = sha256(refresh);
    const aExp = this.sec() + this.cfg.accessTtlSec;
    const rExp = this.sec() + this.cfg.refreshTtlSec;
    const pk = userPk(info.userId);
    await this.d.store.putMany([
      { pk: `TOKEN#${ah}`, sk: "TOKEN", kind: "access", ...info, expiresAt: aExp },
      { pk: `TOKEN#${rh}`, sk: "TOKEN", kind: "refresh", ...info, expiresAt: rExp },
      { pk, sk: `TOKREF#${ah}`, expiresAt: aExp },
      { pk, sk: `TOKREF#${rh}`, expiresAt: rExp },
    ]);
    return { access_token: access, token_type: "Bearer", expires_in: this.cfg.accessTtlSec, refresh_token: refresh, scope: info.scope.join(" ") };
  }

  // POST /oauth/token
  async token(req: Request): Promise<Response> {
    let p: URLSearchParams;
    try {
      p = await readParams(req);
    } catch {
      return oauthError(400, "invalid_request", "unreadable body");
    }
    const clientId = p.get("client_id") ?? "";
    const grant = p.get("grant_type");
    if (grant === "authorization_code") {
      const code = p.get("code") ?? "";
      if (!/^spc_[A-Za-z0-9_-]{20,80}$/.test(code)) return oauthError(400, "invalid_grant", "unknown code");
      const c = await this.d.store.take(`CODE#${sha256(code)}`, "CODE");
      if (!c) return oauthError(400, "invalid_grant", "unknown or used code");
      if (c.clientId !== clientId || c.redirectUri !== p.get("redirect_uri")) return oauthError(400, "invalid_grant", "client or redirect does not match");
      if (!pkceOk(p.get("code_verifier") ?? "", String(c.codeChallenge))) return oauthError(400, "invalid_grant", "PKCE check failed");
      const resource = p.get("resource");
      if (resource && resource.replace(/\/+$/, "") !== c.resource) return oauthError(400, "invalid_target", "resource does not match");
      return this.tokenResponse(await this.issue({ userId: String(c.userId), clientId, scope: c.scope as Scope[], resource: String(c.resource) }));
    }
    if (grant === "refresh_token") {
      const rt = p.get("refresh_token") ?? "";
      if (!/^spr_[A-Za-z0-9_-]{20,80}$/.test(rt)) return oauthError(400, "invalid_grant", "unknown refresh token");
      const h = sha256(rt);
      const t = await this.d.store.take(`TOKEN#${h}`, "TOKEN"); // rotation: each refresh token works once
      if (!t || t.kind !== "refresh") return oauthError(400, "invalid_grant", "unknown or used refresh token");
      await this.d.store.delete(userPk(String(t.userId)), `TOKREF#${h}`);
      if (t.clientId !== clientId) return oauthError(400, "invalid_grant", "client does not match");
      const resource = p.get("resource");
      if (resource && resource.replace(/\/+$/, "") !== t.resource) return oauthError(400, "invalid_target", "resource does not match");
      const had = t.scope as Scope[];
      const asked = (p.get("scope") ?? "").split(/\s+/).filter(Boolean);
      const scope = asked.length ? had.filter((s) => asked.includes(s)) : had;
      if (!scope.length) return oauthError(400, "invalid_scope", "no scope left");
      return this.tokenResponse(await this.issue({ userId: String(t.userId), clientId, scope, resource: String(t.resource) }));
    }
    return oauthError(400, "unsupported_grant_type", "only authorization_code and refresh_token");
  }

  private tokenResponse(body: Record<string, unknown>) {
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store", pragma: "no-cache" } });
  }

  // POST /oauth/register (only when DCR is on). Redirects must be ChatGPT's connector callbacks.
  async register(req: Request): Promise<Response> {
    if (!this.cfg.dcr) return oauthError(404, "not_found", "dynamic client registration is off; use a client metadata document");
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(await req.text()) as Record<string, unknown>;
    } catch {
      return oauthError(400, "invalid_client_metadata", "body must be JSON");
    }
    const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
    if (!uris.length || uris.length > 5 || !uris.every((u) => typeof u === "string" && CHATGPT_REDIRECT.test(u))) return oauthError(400, "invalid_redirect_uri", "only ChatGPT connector callbacks are accepted");
    const id = `dcr_${newId()}`;
    const name = typeof body.client_name === "string" ? body.client_name.slice(0, 60) : "client";
    await this.d.store.put({ pk: `CLIENT#${id}`, sk: "CLIENT", name, redirectUris: uris, createdAt: new Date(this.now()).toISOString(), expiresAt: this.sec() + 365 * 24 * 3600 });
    return new Response(
      JSON.stringify({ client_id: id, client_name: name, redirect_uris: uris, token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }),
      { status: 201, headers: { "content-type": "application/json", "cache-control": "no-store" } },
    );
  }

  // The bearer check for /mcp and /sync. null: no valid token for this resource and scope.
  async verify(authorization: string | null, r: Client["resource"]): Promise<TokenInfo | null> {
    const m = /^Bearer (spa_[A-Za-z0-9_-]{20,80})$/.exec(authorization ?? "");
    if (!m) return null;
    const t = await this.d.store.get(`TOKEN#${sha256(m[1]!)}`, "TOKEN");
    if (!t || t.kind !== "access") return null;
    if (t.resource !== resourceUrl(this.cfg, r)) return null;
    const scope = t.scope as Scope[];
    if (!scope.includes(r === "mcp" ? "spee:read" : "spee:sync")) return null;
    return { userId: String(t.userId), clientId: String(t.clientId), scope, resource: String(t.resource) };
  }
}
