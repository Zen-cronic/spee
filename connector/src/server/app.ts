// The connector's HTTP surface, as one function from a web Request to a Response, so tests run it in
// Node and the Lambda adapter (lambda.ts) only translates events.
//
//   GET  /.well-known/oauth-protected-resource[/mcp|/sync]   RFC 9728
//   GET  /.well-known/oauth-authorization-server              RFC 8414 (also /openid-configuration)
//   GET  /oauth/authorize   GET /oauth/callback   POST /oauth/token   POST /oauth/register (DCR, off)
//   POST /mcp               read-only MCP tools (Streamable HTTP, stateless, JSON responses)
//   GET|PUT|DELETE /sync/v1 the hub's push, its status, and delete-my-data
//   GET  /sync/v1/attempts          the hub pulls the drill lines said to Alexa, for Bee to grade
//   POST /sync/v1/attempts/results  and sends back what Bee made of them
//
// The Alexa skill itself is a second Lambda behind an Alexa Skills Kit trigger (src/server/alexa/),
// not a route here; this function only issues its account-linking tokens.
//
// Every /mcp and /sync request needs a bearer token for that resource; the user id comes from the
// token and nowhere else.
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { ATTEMPT_LIMITS, LIMITS } from "../shared/types.js";
import { pendingAttempts, saveResults } from "./attempts.js";
import type { Config } from "./config.js";
import { deleteAll, getProfile, listDrills, listPackets, listRecaps, writeSync } from "./data.js";
import { sha256 } from "./crypto.js";
import { BodyTooLarge, json, readBody, text } from "./http.js";
import type { IdP } from "./idp.js";
import { authorizationServerMetadata, challenge, OAuth, protectedResourceMetadata } from "./oauth.js";
import { attemptResultsSchema, syncPayloadSchema } from "./schema.js";
import type { Store } from "./store.js";
import { buildMcpServer } from "./tools.js";

export interface AppDeps {
  cfg: Config;
  store: Store;
  idp: IdP;
  fetchFn?: typeof fetch;
  now?: () => number;
  log?: (event: Record<string, unknown>) => void;
  alexaSecret?: () => Promise<string | null>;
}

// The client address, as the Lambda adapter sets it from API Gateway (never a client header).
export const SOURCE_IP_HEADER = "x-spee-source-ip";

export function createApp(d: AppDeps) {
  const oauth = new OAuth({ cfg: d.cfg, store: d.store, idp: d.idp, fetchFn: d.fetchFn, now: d.now, alexaSecret: d.alexaSecret });
  const now = () => (d.now ? d.now() : Date.now());
  const log = d.log ?? (() => {});

  // Fixed one-minute windows in DynamoDB. true: over the limit.
  async function limited(who: string, perMin: number): Promise<boolean> {
    const minute = Math.floor(now() / 60_000);
    const n = await d.store.incr(`RATE#${who}#${minute}`, "RATE", Math.floor(now() / 1000) + 120);
    return n > perMin;
  }
  const tooMany = () => json(429, { error: "rate_limited", message: "Too many requests; try again in a minute." }, { "retry-after": "60" });
  const unauthorized = (r: "mcp" | "sync") => json(401, { error: "invalid_token", message: "Sign in again." }, { "www-authenticate": challenge(d.cfg, r, "invalid_token") });

  async function route(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = req.method;
    const ip = req.headers.get(SOURCE_IP_HEADER) ?? "unknown";

    if (method === "GET" && (path === "/.well-known/oauth-protected-resource" || path === "/.well-known/oauth-protected-resource/mcp")) return json(200, protectedResourceMetadata(d.cfg, "mcp"), { "cache-control": "public, max-age=300" });
    if (method === "GET" && path === "/.well-known/oauth-protected-resource/sync") return json(200, protectedResourceMetadata(d.cfg, "sync"), { "cache-control": "public, max-age=300" });
    if (method === "GET" && (path === "/.well-known/oauth-authorization-server" || path === "/.well-known/openid-configuration")) return json(200, authorizationServerMetadata(d.cfg), { "cache-control": "public, max-age=300" });

    if (path.startsWith("/oauth/")) {
      if (await limited(`ip:${sha256(ip).slice(0, 16)}`, d.cfg.rate.authPerMin)) return tooMany();
      if (method === "GET" && path === "/oauth/authorize") return oauth.authorize(url);
      if (method === "GET" && path === "/oauth/callback") return oauth.callback(url);
      if (method === "POST" && path === "/oauth/token") return oauth.token(req);
      if (method === "POST" && path === "/oauth/register") return oauth.register(req);
      return json(405, { error: "method_not_allowed" });
    }

    if (path === "/mcp") {
      if (method !== "POST") return json(405, { jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed: this MCP server is stateless (POST only)" }, id: null }, { allow: "POST" });
      const who = await oauth.verify(req.headers.get("authorization"), "mcp");
      if (!who) return unauthorized("mcp");
      if (await limited(`user:${sha256(who.userId).slice(0, 16)}`, d.cfg.rate.toolsPerMin)) return tooMany();
      const server = buildMcpServer(d.store, who.userId, now);
      const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      await server.connect(transport);
      try {
        return await transport.handleRequest(req);
      } finally {
        void transport.close().catch(() => undefined);
      }
    }

    if (path === "/sync/v1/attempts" || path === "/sync/v1/attempts/results") {
      const who = await oauth.verify(req.headers.get("authorization"), "sync");
      if (!who) return unauthorized("sync");
      if (await limited(`sync:${sha256(who.userId).slice(0, 16)}`, d.cfg.rate.syncPerMin)) return tooMany();
      if (method === "GET" && path === "/sync/v1/attempts") return json(200, { attempts: await pendingAttempts(d.store, who.userId) });
      if (method === "POST" && path === "/sync/v1/attempts/results") {
        let body: unknown;
        try {
          body = JSON.parse(await readBody(req, 64 * 1024));
        } catch (e) {
          if (e instanceof BodyTooLarge) return json(413, { error: "too_large" });
          return json(400, { error: "bad_json", message: "the body is not JSON" });
        }
        const parsed = attemptResultsSchema.safeParse(body);
        if (!parsed.success) return json(400, { error: "invalid_payload", issues: parsed.error.issues.slice(0, 10).map((i) => ({ path: i.path.join("."), code: i.code, message: i.message })) });
        return json(200, { ok: true, ...(await saveResults(d.store, who.userId, parsed.data.results.slice(0, ATTEMPT_LIMITS.perPull), now())) });
      }
      return json(405, { error: "method_not_allowed" });
    }

    if (path === "/sync/v1") {
      const who = await oauth.verify(req.headers.get("authorization"), "sync");
      if (!who) return unauthorized("sync");
      if (await limited(`sync:${sha256(who.userId).slice(0, 16)}`, d.cfg.rate.syncPerMin)) return tooMany();
      if (method === "GET") {
        const p = await getProfile(d.store, who.userId);
        return json(200, { userId: who.userId, lastSyncAt: p?.lastSyncAt ?? null, syncedKinds: p?.syncedKinds ?? {}, counts: { recaps: (await listRecaps(d.store, who.userId)).length, drills: (await listDrills(d.store, who.userId)).length, packets: (await listPackets(d.store, who.userId)).length } });
      }
      if (method === "PUT") {
        let raw: string;
        try {
          raw = await readBody(req, LIMITS.bodyBytes);
        } catch (e) {
          if (e instanceof BodyTooLarge) return json(413, { error: "too_large", message: `at most ${LIMITS.bodyBytes} bytes` });
          throw e;
        }
        let body: unknown;
        try {
          body = JSON.parse(raw);
        } catch {
          return json(400, { error: "bad_json", message: "the body is not JSON" });
        }
        const parsed = syncPayloadSchema.safeParse(body);
        if (!parsed.success) return json(400, { error: "invalid_payload", issues: parsed.error.issues.slice(0, 10).map((i) => ({ path: i.path.join("."), code: i.code, message: i.message })) });
        return json(200, await writeSync(d.store, who.userId, parsed.data, now()));
      }
      if (method === "DELETE") {
        const account = url.searchParams.get("account") === "true";
        const r = await deleteAll(d.store, d.idp, who.userId, account);
        return json(200, { ok: true, deleted: r });
      }
      return json(405, { error: "method_not_allowed" });
    }

    if (method === "GET" && path === "/") return text(200, `Spee connector. Add ${d.cfg.resource} to ChatGPT as a connector. Source and docs: https://github.com/Zen-cronic/spee/tree/main/connector`);
    return json(404, { error: "not_found" });
  }

  return async function handle(req: Request): Promise<Response> {
    const t0 = now();
    let res: Response;
    try {
      res = await route(req);
    } catch (e) {
      log({ event: "error", path: new URL(req.url).pathname, error: (e as Error).name });
      res = json(500, { error: "server_error", message: "Something went wrong." });
    }
    log({ event: "request", method: req.method, path: new URL(req.url).pathname, status: res.status, ms: now() - t0 });
    return res;
  };
}
