// Alexa account linking against the connector's OAuth server: the "spee-alexa" confidential client,
// HTTP Basic client authentication, PKCE S256, Alexa's redirect URLs only, and tokens that work only
// for the Alexa skill. Plus the hub's pull path for Alexa attempts, per learner.
import { describe, expect, it } from "vitest";
import { recordAttempt } from "../src/server/attempts.js";
import { newPkce } from "../src/server/crypto.js";
import { ALEXA_REDIRECT, ALEXA_SECRET, basicAuth, ISSUER, makeApp, signIn, USERS } from "./helpers.js";

const NOW = Date.parse("2026-12-13T18:00:00Z");

async function codeFor(app: ReturnType<typeof makeApp>, redirectUri = ALEXA_REDIRECT, state = "alexa-state-1") {
  const pkce = newPkce();
  const q = new URLSearchParams({ response_type: "code", client_id: "spee-alexa", redirect_uri: redirectUri, code_challenge: pkce.challenge, code_challenge_method: "S256", state, scope: "spee:alexa" });
  const a = await app.call(`/oauth/authorize?${q}`);
  if (a.status !== 302) return { status: a.status, pkce, code: "" };
  const up = new URL(a.headers.get("location")!);
  const cb = await app.call(`/oauth/callback?code=a&state=${up.searchParams.get("state")}`);
  const back = new URL(cb.headers.get("location")!);
  return { status: 302, pkce, code: back.searchParams.get("code")!, back };
}

const tokenReq = (app: ReturnType<typeof makeApp>, body: Record<string, string>, auth?: string) =>
  app.call("/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...(auth ? { authorization: auth } : {}) }, body: new URLSearchParams(body) });

describe("Alexa account linking", () => {
  it("links through Cognito and returns code and state to Alexa's redirect URL", async () => {
    const app = makeApp({ now: () => NOW });
    const r = await codeFor(app);
    expect(r.status).toBe(302);
    expect(r.back!.origin + r.back!.pathname).toBe(ALEXA_REDIRECT);
    expect(r.back!.searchParams.get("state")).toBe("alexa-state-1");
    expect(r.code).toMatch(/^spc_/);
  });

  it("keeps Alexa's long encrypted state (over 512 characters) and returns it unchanged", async () => {
    const app = makeApp({ now: () => NOW });
    const long = "A2SAAEAE" + "x9-_.~Qz".repeat(150); // 1,208 characters, like the state the Alexa app sends
    const r = await codeFor(app, ALEXA_REDIRECT, long);
    expect(r.status).toBe(302);
    expect(r.back!.searchParams.get("error")).toBeNull();
    expect(r.back!.searchParams.get("state")).toBe(long);
    expect(r.code).toMatch(/^spc_/);
  });

  it("issues an Alexa token with HTTP Basic client authentication and PKCE, with a refresh token", async () => {
    const app = makeApp({ now: () => NOW });
    const t = await signIn(app, "a", "alexa");
    expect(t.scope).toBe("spee:alexa");
    expect(t.refresh_token).toMatch(/^spr_/);
    const refreshed = await tokenReq(app, { grant_type: "refresh_token", refresh_token: t.refresh_token }, basicAuth("spee-alexa", ALEXA_SECRET));
    expect(refreshed.status).toBe(200);
    const again = await tokenReq(app, { grant_type: "refresh_token", refresh_token: t.refresh_token }, basicAuth("spee-alexa", ALEXA_SECRET));
    expect(again.status).toBe(400); // rotated: each refresh token works once
  });

  it("also accepts the secret in the body (Alexa's other scheme)", async () => {
    const app = makeApp({ now: () => NOW });
    const r = await codeFor(app);
    const t = await tokenReq(app, { grant_type: "authorization_code", client_id: "spee-alexa", client_secret: ALEXA_SECRET, code: r.code, redirect_uri: ALEXA_REDIRECT, code_verifier: r.pkce.verifier });
    expect(t.status).toBe(200);
  });

  it("refuses a wrong or missing client secret", async () => {
    const app = makeApp({ now: () => NOW });
    const r = await codeFor(app);
    const wrong = await tokenReq(app, { grant_type: "authorization_code", code: r.code, redirect_uri: ALEXA_REDIRECT, code_verifier: r.pkce.verifier }, basicAuth("spee-alexa", "not-the-secret"));
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get("www-authenticate")).toContain("Basic");
    const none = await tokenReq(app, { grant_type: "authorization_code", client_id: "spee-alexa", code: r.code, redirect_uri: ALEXA_REDIRECT, code_verifier: r.pkce.verifier });
    expect(none.status).toBe(401);
    // the code was not spent by the failed attempts
    const ok = await tokenReq(app, { grant_type: "authorization_code", code: r.code, redirect_uri: ALEXA_REDIRECT, code_verifier: r.pkce.verifier }, basicAuth("spee-alexa", ALEXA_SECRET));
    expect(ok.status).toBe(200);
  });

  it("refuses the wrong PKCE verifier", async () => {
    const app = makeApp({ now: () => NOW });
    const r = await codeFor(app);
    const t = await tokenReq(app, { grant_type: "authorization_code", code: r.code, redirect_uri: ALEXA_REDIRECT, code_verifier: newPkce().verifier }, basicAuth("spee-alexa", ALEXA_SECRET));
    expect(t.status).toBe(400);
  });

  it("accepts only Alexa's redirect URLs, pinned to the vendor id when one is set", async () => {
    const app = makeApp({ now: () => NOW });
    expect((await codeFor(app, "https://evil.example.com/api/skill/link/M2SPEETEST01")).status).toBe(400);
    expect((await codeFor(app, "https://pitangui.amazon.com.evil.example/api/skill/link/M2SPEETEST01")).status).toBe(400);
    expect((await codeFor(app, "https://layla.amazon.com/api/skill/link/M2SPEETEST01")).status).toBe(302);
    const pinned = makeApp({ now: () => NOW, cfg: { alexa: { clientSecretParam: "/t", vendorId: "M2OTHER0001", refreshTtlSec: 1 } } });
    expect((await codeFor(pinned)).status).toBe(400);
  });

  it("is off when no client secret is configured", async () => {
    const app = makeApp({ now: () => NOW, alexaSecret: null });
    const r = await codeFor(app);
    expect(r.status).toBe(302); // the client is configured, so authorize proceeds...
    const t = await tokenReq(app, { grant_type: "authorization_code", code: r.code, redirect_uri: ALEXA_REDIRECT, code_verifier: r.pkce.verifier }, basicAuth("spee-alexa", ALEXA_SECRET));
    expect(t.status).toBe(401); // ...but no token is issued without a secret to check against
    const off = makeApp({ now: () => NOW, cfg: { alexa: { clientSecretParam: null, vendorId: null, refreshTtlSec: 1 } } });
    expect((await codeFor(off)).status).toBe(400);
  });

  it("an Alexa token works for nothing but the skill, and other tokens never work for the skill", async () => {
    const app = makeApp({ now: () => NOW });
    const alexa = await signIn(app, "a", "alexa");
    const gpt = await signIn(app, "a");
    const hub = await signIn(app, "a", "hub");
    const mcp = await app.call("/mcp", { method: "POST", headers: { authorization: `Bearer ${alexa.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    expect(mcp.status).toBe(401);
    expect((await app.call("/sync/v1", { headers: { authorization: `Bearer ${alexa.access_token}` } })).status).toBe(401);
    expect((await app.call("/sync/v1/attempts", { headers: { authorization: `Bearer ${alexa.access_token}` } })).status).toBe(401);
    const { OAuth } = await import("../src/server/oauth.js");
    const o = new OAuth({ cfg: app.cfg, store: app.store, idp: app.idp, now: () => NOW });
    expect((await o.verify(`Bearer ${alexa.access_token}`, "alexa"))?.userId).toBe(USERS.a!.sub);
    expect(await o.verify(`Bearer ${gpt.access_token}`, "alexa")).toBeNull();
    expect(await o.verify(`Bearer ${hub.access_token}`, "alexa")).toBeNull();
  });

  it("delete-my-data revokes the Alexa link too", async () => {
    const app = makeApp({ now: () => NOW });
    const alexa = await signIn(app, "a", "alexa");
    const hub = await signIn(app, "a", "hub");
    await app.call("/sync/v1", { method: "DELETE", headers: { authorization: `Bearer ${hub.access_token}` } });
    const { OAuth } = await import("../src/server/oauth.js");
    const o = new OAuth({ cfg: app.cfg, store: app.store, idp: app.idp, now: () => NOW });
    expect(await o.verify(`Bearer ${alexa.access_token}`, "alexa")).toBeNull();
  });

  it("refresh tokens for Alexa last 90 days, the others 30", async () => {
    const app = makeApp({ now: () => NOW });
    await signIn(app, "a", "alexa");
    await signIn(app, "b", "hub");
    const refresh = [...app.store.items.values()].filter((i) => i.sk === "TOKEN" && i.kind === "refresh");
    const days = refresh.map((i) => ({ client: i.clientId, days: Math.round(((i.expiresAt as number) - NOW / 1000) / 86400) }));
    expect(days).toContainEqual({ client: "spee-alexa", days: 90 });
    expect(days).toContainEqual({ client: "spee-hub", days: 30 });
  });

  it("publishes the token endpoint auth methods with 'none' leading (ChatGPT and the hub are public clients)", async () => {
    const app = makeApp();
    const m = (await (await app.call("/.well-known/oauth-authorization-server")).json()) as { token_endpoint_auth_methods_supported: string[]; issuer: string };
    expect(m.issuer).toBe(ISSUER);
    expect(m.token_endpoint_auth_methods_supported).toEqual(["none", "client_secret_basic", "client_secret_post"]);
  });
});

describe("the hub's pull path for Alexa attempts", () => {
  it("each hub sees only its own learner's attempts, and can only grade those", async () => {
    const app = makeApp({ now: () => NOW });
    const hubA = await signIn(app, "a", "hub");
    const hubB = await signIn(app, "b", "hub");
    const a = await recordAttempt(app.store, USERS.a!.sub, { cardId: "card_1", kind: "lesson", target: "Je dois acheter du lait d'avoine.", heard: "je dois", speechEndAt: NOW - 60_000 }, NOW);
    await recordAttempt(app.store, USERS.b!.sub, { cardId: "card_2", kind: "drill", target: "On se voit samedi.", heard: "", speechEndAt: NOW - 30_000 }, NOW);
    const pullA = (await (await app.call("/sync/v1/attempts", { headers: { authorization: `Bearer ${hubA.access_token}` } })).json()) as { attempts: { id: string; target: string }[] };
    const pullB = (await (await app.call("/sync/v1/attempts", { headers: { authorization: `Bearer ${hubB.access_token}` } })).json()) as { attempts: { id: string; target: string }[] };
    expect(pullA.attempts.map((x) => x.target)).toEqual(["Je dois acheter du lait d'avoine."]);
    expect(pullB.attempts.map((x) => x.target)).toEqual(["On se voit samedi."]);
    // B cannot grade A's attempt: the id is unknown in B's partition, so nothing is written.
    const post = (body: unknown, t: string) => app.call("/sync/v1/attempts/results", { method: "POST", headers: { authorization: `Bearer ${t}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    const rb = (await (await post({ results: [{ id: a.id, status: "passed", gradedAt: new Date(NOW).toISOString() }] }, hubB.access_token)).json()) as { saved: number; unknown: number };
    expect(rb).toMatchObject({ saved: 0, unknown: 1 });
    const ra = (await (await post({ results: [{ id: a.id, status: "not yet", reason: "a filler, euh", gradedAt: new Date(NOW).toISOString() }] }, hubA.access_token)).json()) as { saved: number };
    expect(ra.saved).toBe(1);
    // graded: no longer pending, and Alexa's hearing is gone
    const again = (await (await app.call("/sync/v1/attempts", { headers: { authorization: `Bearer ${hubA.access_token}` } })).json()) as { attempts: unknown[] };
    expect(again.attempts).toEqual([]);
    const stored = [...app.store.items.values()].find((i) => i.sk.includes(a.id))!;
    expect((stored.data as { heard: string }).heard).toBe("");
    expect(stored.result).toMatchObject({ status: "not yet" });
  });

  it("refuses results that do not match the schema", async () => {
    const app = makeApp({ now: () => NOW });
    const hub = await signIn(app, "a", "hub");
    const r = await app.call("/sync/v1/attempts/results", { method: "POST", headers: { authorization: `Bearer ${hub.access_token}`, "content-type": "application/json" }, body: JSON.stringify({ results: [{ id: "x", status: "graded by alexa", gradedAt: "now" }] }) });
    expect(r.status).toBe(400);
  });

  it("a ChatGPT token cannot pull attempts", async () => {
    const app = makeApp({ now: () => NOW });
    const gpt = await signIn(app, "a");
    expect((await app.call("/sync/v1/attempts", { headers: { authorization: `Bearer ${gpt.access_token}` } })).status).toBe(401);
  });
});
