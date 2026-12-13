// Test harness: the app in memory, a fake Cognito, a fake chatgpt.com client document, and a driver
// that runs the whole OAuth flow (authorize, Cognito sign-in, callback, token) for a named user.
import { createApp } from "../src/server/app.js";
import type { Config } from "../src/server/config.js";
import { newPkce } from "../src/server/crypto.js";
import type { IdP, SignedIn } from "../src/server/idp.js";
import { MemoryStore } from "../src/server/store.js";
import type { SyncPayload } from "../src/shared/types.js";

export const ISSUER = "https://abc123.execute-api.us-east-1.amazonaws.com";
export const CHATGPT_CLIENT = "https://chatgpt.com/oauth/client.json";
export const CHATGPT_REDIRECT = "https://chatgpt.com/connector_platform_oauth_redirect";
export const HUB_REDIRECT = "http://127.0.0.1:53682/callback";
export const ALEXA_REDIRECT = "https://pitangui.amazon.com/api/skill/link/M2SPEETEST01";
export const ALEXA_SECRET = "test-only-alexa-client-secret-0123456789";
export const basicAuth = (id: string, secret: string) => `Basic ${Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`).toString("base64")}`;

export const USERS: Record<string, SignedIn> = {
  a: { sub: "11111111-aaaa-4aaa-8aaa-111111111111", username: "11111111-aaaa-4aaa-8aaa-111111111111" },
  b: { sub: "22222222-bbbb-4bbb-8bbb-222222222222", username: "22222222-bbbb-4bbb-8bbb-222222222222" },
};

export function testConfig(over: Partial<Config> = {}): Config {
  return {
    issuer: ISSUER,
    resource: `${ISSUER}/mcp`,
    tableName: "t",
    cognito: { region: "us-east-1", userPoolId: "us-east-1_x", clientId: "cog", domain: "https://spee.auth.us-east-1.amazoncognito.com" },
    dcr: false,
    accessTtlSec: 3600,
    refreshTtlSec: 30 * 24 * 3600,
    codeTtlSec: 120,
    txnTtlSec: 600,
    rate: { toolsPerMin: 60, syncPerMin: 20, authPerMin: 1000 },
    alexa: { clientSecretParam: "/test/alexa-secret", vendorId: null, refreshTtlSec: 90 * 24 * 3600 },
    ...over,
  };
}

// Cognito stand-in: its fake authorization code picks which test learner signs in.
export class FakeIdP implements IdP {
  deleted: string[] = [];
  authorizeUrl(p: { state: string; codeChallenge: string; redirectUri: string }) {
    return `https://spee.auth.us-east-1.amazoncognito.com/oauth2/authorize?state=${p.state}&redirect_uri=${encodeURIComponent(p.redirectUri)}`;
  }
  async exchange(p: { code: string }) {
    const u = USERS[p.code];
    if (!u) throw new Error("bad code");
    return u;
  }
  async deleteAccount(username: string) {
    this.deleted.push(username);
  }
}

export const chatgptDoc = {
  client_id: CHATGPT_CLIENT,
  redirect_uris: [CHATGPT_REDIRECT],
  client_name: "ChatGPT",
  token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
};

export function fakeFetch(docs: Record<string, unknown> = { [CHATGPT_CLIENT]: chatgptDoc }): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url in docs) return new Response(JSON.stringify(docs[url]), { status: 200, headers: { "content-type": "application/json" } });
    throw new Error(`no network in tests: ${url}`);
  }) as typeof fetch;
}

export function makeApp(over: { cfg?: Partial<Config>; now?: () => number; fetchFn?: typeof fetch; alexaSecret?: string | null } = {}) {
  const store = new MemoryStore(over.now);
  const idp = new FakeIdP();
  const cfg = testConfig(over.cfg);
  const logs: Record<string, unknown>[] = [];
  const secret = over.alexaSecret === undefined ? ALEXA_SECRET : over.alexaSecret;
  const handle = createApp({ cfg, store, idp, fetchFn: over.fetchFn ?? fakeFetch(), now: over.now, log: (e) => logs.push(e), alexaSecret: async () => secret });
  const call = (path: string, init: RequestInit = {}) => handle(new Request(`${ISSUER}${path}`, init));
  return { store, idp, cfg, handle, call, logs };
}

type App = ReturnType<typeof makeApp>;

export async function signIn(app: App, user: keyof typeof USERS, client: "chatgpt" | "hub" | "alexa" = "chatgpt") {
  const pkce = newPkce();
  const clientId = client === "chatgpt" ? CHATGPT_CLIENT : client === "hub" ? "spee-hub" : "spee-alexa";
  const redirectUri = client === "chatgpt" ? CHATGPT_REDIRECT : client === "hub" ? HUB_REDIRECT : ALEXA_REDIRECT;
  const resource = client === "chatgpt" ? `${ISSUER}/mcp` : client === "hub" ? `${ISSUER}/sync` : null; // Alexa sends no resource
  const scope = client === "chatgpt" ? "spee:read offline_access" : client === "hub" ? "spee:sync offline_access" : "spee:alexa";
  const q = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirectUri, code_challenge: pkce.challenge, code_challenge_method: "S256", state: "st-1", scope, ...(resource ? { resource } : {}) });
  const a = await app.call(`/oauth/authorize?${q}`);
  if (a.status !== 302) throw new Error(`authorize ${a.status}: ${await a.text()}`);
  const up = new URL(a.headers.get("location")!);
  const cb = await app.call(`/oauth/callback?code=${user}&state=${up.searchParams.get("state")}`);
  if (cb.status !== 302) throw new Error(`callback ${cb.status}: ${await cb.text()}`);
  const back = new URL(cb.headers.get("location")!);
  const code = back.searchParams.get("code")!;
  // Alexa authenticates with HTTP Basic (the scheme its account linking recommends) and no client_id in the body.
  const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded", ...(client === "alexa" ? { authorization: basicAuth(clientId, ALEXA_SECRET) } : {}) };
  const form = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: pkce.verifier, ...(client === "alexa" ? {} : { client_id: clientId }), ...(resource ? { resource } : {}) });
  const t = await app.call("/oauth/token", { method: "POST", headers, body: form });
  const body = (await t.json()) as { access_token: string; refresh_token: string; scope: string };
  if (t.status !== 200) throw new Error(`token ${t.status}: ${JSON.stringify(body)}`);
  return { ...body, back, clientId };
}

let rpcId = 0;
export async function mcp(app: App, token: string, method: string, params: Record<string, unknown> = {}) {
  const r = await app.call("/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
  });
  return { status: r.status, body: r.status === 200 ? ((await r.json()) as { result?: any; error?: any }) : await r.text(), headers: r.headers };
}

export async function callTool(app: App, token: string, name: string, args: Record<string, unknown> = {}) {
  const r = await mcp(app, token, "tools/call", { name, arguments: args });
  if (r.status !== 200 || typeof r.body === "string") throw new Error(`tools/call ${r.status}: ${String(r.body)}`);
  return { text: (r.body.result?.content?.[0]?.text as string) ?? "", isError: !!r.body.result?.isError, raw: r.body };
}

export async function push(app: App, token: string, payload: SyncPayload) {
  const r = await app.call("/sync/v1", { method: "PUT", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(payload) });
  return { status: r.status, body: (await r.json()) as any };
}

// Synthetic data about daily life (school, work, shopping, friends), never real speech.
export function samplePayload(tag: string, over: Partial<SyncPayload> = {}): SyncPayload {
  return {
    schema: 1,
    generatedAt: "2026-12-13T17:00:00.000Z",
    tz: "America/Toronto",
    synthetic: true,
    settings: { conversationContext: false, contextDays: 30 },
    habits: {
      en: {
        lang: "en",
        from: "2026-12-07",
        to: "2026-12-13",
        words: 1200,
        minWords: 400,
        usualLabel: "your usual over every setting",
        usualWords: 5000,
        paceWpm: 142,
        rows: [{ key: "hedges", label: "unsure words", count: 12, per100: 1.0, ci95: [0.5, 1.7], usualPer100: 1.6, compare: "lower" }],
        bySetting: [{ setting: "work", name: "Work talk", words: 3000, enough: true, per100: { hedges: 1.5 } }],
        note: null,
      },
    },
    beforeAfter: { en: { lang: "en", headline: `Unsure words dropped (${tag}).`, registeredAt: "2026-10-16", habits: [{ key: "hedges", label: "unsure words", role: "practised", verdict: "dropped", beforePer100: 1.8, afterPer100: 1.1, beforeWords: 900, afterWords: 700 }] } },
    recaps: [{ id: `rcp_${tag}1`, endedAt: "2026-12-13T15:00:00.000Z", durationMin: 22, setting: "Casual", headline: `Coffee with a friend (${tag}).`, narration: "Fewer unsure words than usual.", words: 640, wpm: 150, usualWpm: 140, habits: [{ key: "hedges", label: "unsure words", per100: 0.9, usualPer100: 1.6, verdict: "better" }], moment: { text: `Maybe we could try the noodle bar ${tag}`, rephrase: "Let's try the noodle bar", habit: "unsure words" } }],
    drills: { cards: [{ id: `card_${tag}1`, lang: "en", habit: "unsure words", said: `I guess the elevator is out again ${tag}`, target: "The elevator is out again", box: 2, due: "2026-12-12", passes: 3, fails: 1 }], practice: { attempts: 9, counted: 8, passed: 6, unverified: 1 } },
    packets: [
      { id: `pkt_${tag}1`, date: "2026-12-13", source: { text: `I have to pick up oat milk after work ${tag}`, lang: "en", where: "in a chat" }, french: "Je dois acheter du lait d'avoine après le travail.", vocabulary: [{ fr: "le lait d'avoine", en: "oat milk" }], structure: "devoir + infinitive", drill: "Je dois acheter du lait d'avoine après le travail.", due: "2026-12-13", suggestion: true, context: [{ who: "a friend", text: "Is the gym open on Sunday?" }] },
    ],
    ...over,
  };
}
