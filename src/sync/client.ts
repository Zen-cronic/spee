// The hub's side of the connector: signs in once through the browser (OAuth 2.1 with PKCE, a
// loopback redirect, the public client "spee-hub"), keeps the refresh token in a 0600 file under the
// gitignored real/ folder, and pushes, reads or deletes the learner's cloud copy.
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, chmodSync } from "node:fs";
import { createServer } from "node:http";
import { dirname } from "node:path";
import type { AlexaAttempt, AttemptResult, SyncPayload, SyncResult } from "../../connector/src/shared/types.js";

export const HUB_CLIENT_ID = "spee-hub";

export interface Saved {
  url: string; // the connector's base URL (the API URL, without /mcp)
  refreshToken: string;
  savedAt: string;
}

const b64url = (b: Buffer) => b.toString("base64url");

export function loadSaved(path: string): Saved | null {
  if (!existsSync(path)) return null;
  const s = JSON.parse(readFileSync(path, "utf8")) as Saved;
  return s.url && s.refreshToken ? s : null;
}

export function save(path: string, s: Saved) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify(s, null, 2) + "\n", { mode: 0o600 });
  chmodSync(path, 0o600);
}

export function forget(path: string) {
  rmSync(path, { force: true });
}

export function normalizeUrl(u: string): string {
  const url = new URL(u.trim());
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname))) throw new Error("the connector URL must be https");
  return url.origin + url.pathname.replace(/\/(mcp|sync\/v1)?\/?$/, "");
}

async function form(url: string, body: Record<string, string>, fetchFn: typeof fetch) {
  const r = await fetchFn(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body), signal: AbortSignal.timeout(15_000) });
  const j = (await r.json().catch(() => ({}))) as Record<string, string>;
  if (!r.ok) throw new Error(`${url.replace(/^https?:\/\/[^/]+/, "")}: ${j.error ?? r.status} ${j.error_description ?? ""}`.trim());
  return j;
}

export interface LoginOptions {
  url: string;
  open: (u: string) => void; // opens the browser (or prints the link)
  fetchFn?: typeof fetch;
  port?: number; // 0 picks a free one
  timeoutMs?: number;
}

/** The loopback login: returns the refresh token (the access token is fetched again per sync). */
export async function login(o: LoginOptions): Promise<{ refreshToken: string; scope: string }> {
  const fetchFn = o.fetchFn ?? fetch;
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const state = b64url(randomBytes(16));
  const meta = (await (await fetchFn(`${o.url}/.well-known/oauth-authorization-server`)).json()) as { issuer: string; authorization_endpoint: string; token_endpoint: string };
  if (meta.issuer !== o.url) throw new Error(`the connector says its issuer is ${meta.issuer}, not ${o.url}`);

  const result = await new Promise<{ code: string; redirectUri: string }>((resolve, reject) => {
    const server = createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (u.pathname !== "/callback") return void res.writeHead(404).end();
      const done = (status: number, msg: string) => {
        res.writeHead(status, { "content-type": "text/plain; charset=utf-8" }).end(msg);
        server.close();
      };
      if (u.searchParams.get("state") !== state) return done(400, "This sign-in did not start here. Close this tab and run the login again.");
      if (u.searchParams.get("iss") !== meta.issuer) return done(400, "The sign-in came back from a different server. Close this tab.");
      const err = u.searchParams.get("error");
      if (err) {
        done(400, `Sign-in stopped: ${err}. You can close this tab.`);
        return reject(new Error(`sign-in stopped: ${err}`));
      }
      done(200, "Spee is signed in. You can close this tab and go back to the terminal.");
      resolve({ code: u.searchParams.get("code") ?? "", redirectUri });
    });
    let redirectUri = "";
    server.listen(o.port ?? 0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      redirectUri = `http://127.0.0.1:${port}/callback`;
      const q = new URLSearchParams({ response_type: "code", client_id: HUB_CLIENT_ID, redirect_uri: redirectUri, code_challenge: challenge, code_challenge_method: "S256", state, scope: "spee:sync offline_access", resource: `${o.url}/sync` });
      o.open(`${meta.authorization_endpoint}?${q}`);
    });
    setTimeout(() => {
      server.close();
      reject(new Error("no sign-in within 5 minutes"));
    }, o.timeoutMs ?? 300_000).unref();
  });

  const t = await form(meta.token_endpoint, { grant_type: "authorization_code", client_id: HUB_CLIENT_ID, code: result.code, redirect_uri: result.redirectUri, code_verifier: verifier, resource: `${o.url}/sync` }, fetchFn);
  if (!t.refresh_token) throw new Error("the connector did not return a refresh token");
  return { refreshToken: t.refresh_token, scope: t.scope ?? "" };
}

/** A sync session: trades the saved refresh token for an access token (and a new refresh token, saved at once). */
export class Connector {
  private access: { token: string; until: number } | null = null;
  constructor(
    private path: string,
    private fetchFn: typeof fetch = fetch,
  ) {}

  private saved(): Saved {
    const s = loadSaved(this.path);
    if (!s) throw new Error("not signed in: run npm run connector:sync -- --login <connector URL>");
    return s;
  }

  get url() {
    return this.saved().url;
  }

  private async token(): Promise<string> {
    if (this.access && this.access.until > Date.now() + 30_000) return this.access.token;
    const s = this.saved();
    const t = await form(`${s.url}/oauth/token`, { grant_type: "refresh_token", client_id: HUB_CLIENT_ID, refresh_token: s.refreshToken }, this.fetchFn).catch((e: Error) => {
      throw new Error(`${e.message}. The sign-in has expired or was revoked: run --login again.`);
    });
    save(this.path, { url: s.url, refreshToken: t.refresh_token!, savedAt: new Date().toISOString() });
    this.access = { token: t.access_token!, until: Date.now() + Number(t.expires_in ?? 3600) * 1000 };
    return this.access.token;
  }

  private async req(method: string, path: string, body?: unknown) {
    const r = await this.fetchFn(`${this.url}${path}`, { method, headers: { authorization: `Bearer ${await this.token()}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20_000) });
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${String(j.error ?? "")} ${String(j.error_description ?? j.message ?? "")}`.trim());
    return j;
  }

  push = (p: SyncPayload) => this.req("PUT", "/sync/v1", p) as Promise<SyncResult & Record<string, unknown>>;
  status = () => this.req("GET", "/sync/v1");
  deleteAll = (account: boolean) => this.req("DELETE", `/sync/v1${account ? "?account=true" : ""}`);
  // Drill lines said to the hosted Alexa skill, waiting for Bee's grade; and Bee's grades for them.
  pullAttempts = async () => ((await this.req("GET", "/sync/v1/attempts")) as { attempts: AlexaAttempt[] }).attempts;
  postResults = (results: AttemptResult[]) => this.req("POST", "/sync/v1/attempts/results", { results }) as Promise<{ saved: number; unknown: number }>;
}
