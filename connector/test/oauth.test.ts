import { describe, expect, it } from "vitest";
import { newPkce } from "../src/server/crypto.js";
import { CHATGPT_CLIENT, CHATGPT_REDIRECT, fakeFetch, HUB_REDIRECT, ISSUER, makeApp, signIn } from "./helpers.js";

const authz = (o: Record<string, string>) => {
  const pkce = newPkce();
  return new URLSearchParams({ response_type: "code", client_id: CHATGPT_CLIENT, redirect_uri: CHATGPT_REDIRECT, code_challenge: pkce.challenge, code_challenge_method: "S256", state: "s", resource: `${ISSUER}/mcp`, ...o });
};

describe("discovery", () => {
  it("publishes what ChatGPT requires", async () => {
    const app = makeApp();
    const prm = (await (await app.call("/.well-known/oauth-protected-resource/mcp")).json()) as Record<string, unknown>;
    expect(prm).toMatchObject({ resource: `${ISSUER}/mcp`, authorization_servers: [ISSUER], scopes_supported: ["spee:read"] });
    for (const path of ["/.well-known/oauth-authorization-server", "/.well-known/openid-configuration"]) {
      const m = (await (await app.call(path)).json()) as Record<string, unknown>;
      expect(m.issuer).toBe(ISSUER);
      expect(m.code_challenge_methods_supported).toEqual(["S256"]);
      expect((m.token_endpoint_auth_methods_supported as string[])[0]).toBe("none"); // "none" leads (public clients); the secret methods are for the Alexa client only
      expect(m.client_id_metadata_document_supported).toBe(true);
      expect(m.authorization_response_iss_parameter_supported).toBe(true);
      expect(m.registration_endpoint).toBeUndefined(); // DCR is off by default
    }
  });

  it("answers an unauthenticated /mcp call with a 401 challenge naming the metadata", async () => {
    const app = makeApp();
    const r = await app.call("/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(r.status).toBe(401);
    expect(r.headers.get("www-authenticate")).toContain(`resource_metadata="${ISSUER}/.well-known/oauth-protected-resource/mcp"`);
  });
});

describe("authorize", () => {
  it("refuses an unknown client or a redirect not in its document, without redirecting", async () => {
    const app = makeApp();
    for (const o of <Record<string, string>[]>[{ client_id: "https://evil.example/client.json" }, { redirect_uri: "https://evil.example/cb" }, { client_id: "https://chatgpt.com/oauth/client.json", redirect_uri: "https://chatgpt.com/somewhere-else" }, { client_id: "spee-hub", redirect_uri: "https://evil.example/callback" }]) {
      const r = await app.call(`/oauth/authorize?${authz(o)}`);
      expect(r.status, JSON.stringify(o)).toBe(400);
      expect(r.headers.get("location")).toBeNull();
    }
  });

  it("refuses a CIMD document whose client_id does not match its URL", async () => {
    const app = makeApp({ fetchFn: fakeFetch({ [CHATGPT_CLIENT]: { client_id: "https://chatgpt.com/other.json", redirect_uris: [CHATGPT_REDIRECT] } }) });
    expect((await app.call(`/oauth/authorize?${authz({})}`)).status).toBe(400);
  });

  it("requires PKCE S256 and the right resource, and always returns iss", async () => {
    const app = makeApp();
    for (const [o, err] of [
      [{ code_challenge_method: "plain" }, "invalid_request"],
      [{ code_challenge: "short" }, "invalid_request"],
      [{ resource: "https://other.example/mcp" }, "invalid_target"],
      [{ response_type: "token" }, "unsupported_response_type"],
    ] as const) {
      const r = await app.call(`/oauth/authorize?${authz(o)}`);
      expect(r.status).toBe(302);
      const loc = new URL(r.headers.get("location")!);
      expect(loc.origin + loc.pathname).toBe(CHATGPT_REDIRECT);
      expect(loc.searchParams.get("error")).toBe(err);
      expect(loc.searchParams.get("iss")).toBe(ISSUER);
      expect(loc.searchParams.get("state")).toBe("s");
    }
  });

  it("returns code, state and iss after sign-in, and grants ChatGPT read only", async () => {
    const app = makeApp();
    const t = await signIn(app, "a");
    expect(t.back.searchParams.get("iss")).toBe(ISSUER);
    expect(t.back.searchParams.get("state")).toBe("st-1");
    expect(t.scope.split(" ")).toContain("spee:read");
    expect(t.scope).not.toContain("spee:sync");
  });

  it("a ChatGPT request for spee:sync still gets only spee:read", async () => {
    const app = makeApp();
    const r = await app.call(`/oauth/authorize?${authz({ scope: "spee:sync" })}`);
    const txn = [...app.store.items.values()].find((i) => i.pk.startsWith("TXN#"))!;
    expect(r.status).toBe(302);
    expect(txn.scope).toEqual(["spee:read"]);
  });

  it("a cancelled sign-in goes back with access_denied and iss", async () => {
    const app = makeApp();
    const a = await app.call(`/oauth/authorize?${authz({})}`);
    const st = new URL(a.headers.get("location")!).searchParams.get("state");
    const cb = await app.call(`/oauth/callback?error=access_denied&state=${st}`);
    const loc = new URL(cb.headers.get("location")!);
    expect(loc.searchParams.get("error")).toBe("access_denied");
    expect(loc.searchParams.get("iss")).toBe(ISSUER);
  });

  it("a sign-in transaction works once", async () => {
    const app = makeApp();
    const a = await app.call(`/oauth/authorize?${authz({})}`);
    const st = new URL(a.headers.get("location")!).searchParams.get("state");
    expect((await app.call(`/oauth/callback?code=a&state=${st}`)).status).toBe(302);
    expect((await app.call(`/oauth/callback?code=a&state=${st}`)).status).toBe(400);
  });
});

describe("token", () => {
  async function codeFor(app: ReturnType<typeof makeApp>) {
    const pkce = newPkce();
    const a = await app.call(`/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: CHATGPT_CLIENT, redirect_uri: CHATGPT_REDIRECT, code_challenge: pkce.challenge, code_challenge_method: "S256", resource: `${ISSUER}/mcp` })}`);
    const st = new URL(a.headers.get("location")!).searchParams.get("state");
    const cb = await app.call(`/oauth/callback?code=a&state=${st}`);
    return { code: new URL(cb.headers.get("location")!).searchParams.get("code")!, verifier: pkce.verifier };
  }
  const exchange = (app: ReturnType<typeof makeApp>, o: Record<string, string>) => app.call("/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", client_id: CHATGPT_CLIENT, redirect_uri: CHATGPT_REDIRECT, ...o }) });

  it("refuses a wrong PKCE verifier, a wrong redirect, a wrong client and a reused code", async () => {
    const app = makeApp();
    const c1 = await codeFor(app);
    expect((await exchange(app, { code: c1.code, code_verifier: "x".repeat(43) })).status).toBe(400);
    expect((await exchange(app, { code: c1.code, code_verifier: c1.verifier })).status).toBe(400); // used up by the failed try
    const c2 = await codeFor(app);
    expect((await exchange(app, { code: c2.code, code_verifier: c2.verifier, redirect_uri: HUB_REDIRECT })).status).toBe(400);
    const c3 = await codeFor(app);
    expect((await exchange(app, { code: c3.code, code_verifier: c3.verifier, client_id: "spee-hub" })).status).toBe(400);
    const c4 = await codeFor(app);
    expect((await exchange(app, { code: c4.code, code_verifier: c4.verifier, resource: `${ISSUER}/sync` })).status).toBe(400);
    const c5 = await codeFor(app);
    const ok = await exchange(app, { code: c5.code, code_verifier: c5.verifier });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect((await exchange(app, { code: c5.code, code_verifier: c5.verifier })).status).toBe(400);
  });

  it("an expired code is refused", async () => {
    let t = Date.parse("2026-12-13T12:00:00Z");
    const app = makeApp({ now: () => t });
    const c = await codeFor(app);
    t += 3 * 60_000; // codes live 2 minutes
    expect((await exchange(app, { code: c.code, code_verifier: c.verifier })).status).toBe(400);
  });

  it("an expired access token is refused with a 401 challenge", async () => {
    let t = Date.parse("2026-12-13T12:00:00Z");
    const app = makeApp({ now: () => t });
    const tok = await signIn(app, "a");
    t += 61 * 60_000;
    const r = await app.call("/mcp", { method: "POST", headers: { authorization: `Bearer ${tok.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    expect(r.status).toBe(401);
    expect(r.headers.get("www-authenticate")).toContain('error="invalid_token"');
  });

  it("refresh tokens rotate and work once; access tokens expire after an hour", async () => {
    const app = makeApp();
    const t = await signIn(app, "a");
    const refresh = (rt: string) => app.call("/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", client_id: CHATGPT_CLIENT, refresh_token: rt }) });
    const r1 = await refresh(t.refresh_token);
    expect(r1.status).toBe(200);
    const b1 = (await r1.json()) as { refresh_token: string; access_token: string; expires_in: number };
    expect(b1.expires_in).toBe(3600);
    expect((await refresh(t.refresh_token)).status).toBe(400);
    expect((await refresh(b1.refresh_token)).status).toBe(200);
  });

  it("a refresh token cannot be used by another client", async () => {
    const app = makeApp();
    const t = await signIn(app, "a");
    const r = await app.call("/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", client_id: "spee-hub", refresh_token: t.refresh_token }) });
    expect(r.status).toBe(400);
  });

  it("stores only token hashes", async () => {
    const app = makeApp();
    const t = await signIn(app, "a");
    const dump = JSON.stringify([...app.store.items.values()]);
    expect(dump).not.toContain(t.access_token);
    expect(dump).not.toContain(t.refresh_token);
  });
});

describe("dynamic client registration", () => {
  it("is off by default", async () => {
    const app = makeApp();
    expect((await app.call("/oauth/register", { method: "POST", body: JSON.stringify({ redirect_uris: [CHATGPT_REDIRECT] }) })).status).toBe(404);
  });
  it("when on, accepts only ChatGPT callbacks and then signs in", async () => {
    const app = makeApp({ cfg: { dcr: true } });
    expect((await app.call("/oauth/register", { method: "POST", body: JSON.stringify({ redirect_uris: ["https://evil.example/cb"] }) })).status).toBe(400);
    const r = await app.call("/oauth/register", { method: "POST", body: JSON.stringify({ redirect_uris: [CHATGPT_REDIRECT], client_name: "ChatGPT" }) });
    expect(r.status).toBe(201);
    const { client_id } = (await r.json()) as { client_id: string };
    const pkce = newPkce();
    const a = await app.call(`/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id, redirect_uri: CHATGPT_REDIRECT, code_challenge: pkce.challenge, code_challenge_method: "S256" })}`);
    expect(a.status).toBe(302);
    expect(a.headers.get("location")).toContain("amazoncognito.com");
  });
});

describe("rate limits", () => {
  it("limits tool calls per user per minute", async () => {
    const app = makeApp({ cfg: { rate: { toolsPerMin: 3, syncPerMin: 20, authPerMin: 1000 } } });
    const t = await signIn(app, "a");
    const call = () => app.call("/mcp", { method: "POST", headers: { authorization: `Bearer ${t.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    for (let i = 0; i < 3; i++) expect((await call()).status).toBe(200);
    const r = await call();
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).toBe("60");
  });
});
