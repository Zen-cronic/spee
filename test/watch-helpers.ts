// Helpers for the Watch and iPhone push tests: a throwaway APNs signing key, a fake APNs server
// (cleartext HTTP/2 on loopback, so nothing ever reaches Apple), the APNS_* env, and a demo hub
// started black-box over HTTP with its replayed Bee stream. All data is synthetic.
import { createPublicKey, generateKeyPairSync, randomBytes, verify, type KeyObject } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Http2Server, type IncomingHttpHeaders, type ServerHttp2Stream } from "node:http2";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import type { AddressInfo } from "node:net";
import { raw } from "./helpers-http.js";

// Signing key

export type ApnsKey = { file: string; publicKey: KeyObject; keyId: string; teamId: string };

/** A fresh EC P-256 key written as a PKCS#8 PEM, like the .p8 file Apple hands out. */
export function makeApnsKey(): ApnsKey {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const dir = mkdtempSync(join(tmpdir(), "apns-key-"));
  const file = join(dir, "AuthKey_TEST.p8");
  writeFileSync(file, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  return { file, publicKey: createPublicKey(publicKey.export({ type: "spki", format: "pem" })), keyId: "TESTKEY123", teamId: "TESTTEAM45" };
}

/** Splits and checks an `authorization: bearer <JWT>` header against the test key. */
export function readJwt(auth: string | undefined, key: KeyObject): { ok: boolean; header: any; payload: any; why: string } {
  const m = /^bearer (.+)$/i.exec(auth ?? "");
  if (!m) return { ok: false, header: null, payload: null, why: "no bearer token" };
  const parts = m[1]!.split(".");
  if (parts.length !== 3) return { ok: false, header: null, payload: null, why: `jwt has ${parts.length} parts` };
  const dec = (s: string) => {
    try {
      return JSON.parse(Buffer.from(s, "base64url").toString("utf8"));
    } catch {
      return null;
    }
  };
  const header = dec(parts[0]!);
  const payload = dec(parts[1]!);
  let sigOk = false;
  try {
    sigOk = verify("sha256", Buffer.from(`${parts[0]}.${parts[1]}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(parts[2]!, "base64url"));
  } catch {
    sigOk = false;
  }
  return { ok: sigOk, header, payload, why: sigOk ? "ok" : "signature does not verify with the test key" };
}

// Fake APNs

export type ApnsRequest = { method: string; path: string; token: string; headers: IncomingHttpHeaders; body: any; bodyText: string; at: number };
export type Responder = (token: string) => { status: number; body?: unknown };

export type FakeApns = { url: string; requests: ApnsRequest[]; respond: Responder; close: () => Promise<void> };

export async function startFakeApns(): Promise<FakeApns> {
  const fake = { requests: [] as ApnsRequest[], respond: (() => ({ status: 200 })) as Responder } as FakeApns;
  const server: Http2Server = createServer();
  server.on("stream", (stream: ServerHttp2Stream, headers: IncomingHttpHeaders) => {
    let text = "";
    stream.setEncoding("utf8");
    stream.on("data", (d) => (text += d));
    stream.on("end", () => {
      const path = String(headers[":path"] ?? "");
      const token = path.startsWith("/3/device/") ? path.slice("/3/device/".length) : "";
      let body: any = null;
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
      fake.requests.push({ method: String(headers[":method"]), path, token, headers, body, bodyText: text, at: performance.now() });
      const r = fake.respond(token);
      stream.respond({ ":status": r.status, "apns-id": randomBytes(16).toString("hex"), ...(r.body ? { "content-type": "application/json" } : {}) });
      stream.end(r.body ? JSON.stringify(r.body) : undefined);
    });
    stream.on("error", () => undefined);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fake.close = () => new Promise<void>((ok) => server.close(() => ok()));
  return fake;
}

/** A short, secret-free description of what the fake APNs saw, for assertion messages. */
export const brief = (reqs: ApnsRequest[]) => JSON.stringify(reqs.map((r) => ({ path: `${r.path.slice(0, 18)}...`, topic: r.headers["apns-topic"], alert: r.body?.aps?.alert?.body })));

// Env

export const TOPIC_IOS = "com.example.spee.test";
export const TOPIC_WATCH = "com.example.spee.test.watchkitapp";

/** Points the hub at the fake APNs and the test key. Returns a function that restores the env. */
export function setApnsEnv(fake: FakeApns, key: ApnsKey): () => void {
  const vals: Record<string, string> = {
    APNS_KEY_ID: key.keyId,
    APNS_TEAM_ID: key.teamId,
    APNS_KEY_FILE: key.file,
    APNS_ENV: "development",
    APNS_TOPIC_IOS: TOPIC_IOS,
    APNS_TOPIC_WATCH: TOPIC_WATCH,
    APNS_URL: fake.url,
  };
  const prev = Object.fromEntries(Object.keys(vals).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vals);
  return () => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
}

// Hub

export const hexToken = () => randomBytes(32).toString("hex");

export type Hub = {
  port: number;
  events: { topic: string; payload: any; at: number }[];
  call: (method: string, path: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; body: any; text: string }>;
  waitFor: (topic: string, ms?: number) => Promise<{ topic: string; payload: any; at: number } | null>;
  close: () => Promise<void>;
};

const hubs: Hub[] = [];

/** A demo hub (pace 0.01, synthetic) over HTTP. Imported late so the APNS_* env is already set. */
export async function startHub(o: { stateDir?: string } = {}): Promise<Hub> {
  const { startHubServer } = await import("../src/hub/server.js");
  const { demoSetup } = await import("../src/hub/setup.js");
  const stateDir = o.stateDir ?? mkdtempSync(join(tmpdir(), "watch-hub-"));
  const s = await startHubServer({ maskTerms: [], port: 0, host: "127.0.0.1", quiet: true, setup: demoSetup({ pace: 0.01, stateDir }), pairToken: "p".repeat(20), mcpToken: "m".repeat(20) });
  const events: Hub["events"] = [];
  s.setup.hub.on("event", (e: any) => events.push({ topic: e.topic, payload: e.payload, at: performance.now() }));
  const call: Hub["call"] = async (method, path, body, headers = {}) => {
    const r = await raw(s.port, path, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
    let parsed: any = null;
    try {
      parsed = JSON.parse(r.text);
    } catch {
      parsed = null;
    }
    return { status: r.status, body: parsed, text: r.text };
  };
  const waitFor: Hub["waitFor"] = async (topic, ms = 15_000) => {
    const t0 = performance.now();
    while (performance.now() - t0 < ms) {
      const e = events.find((x) => x.topic === topic);
      if (e) return e;
      await sleep(25);
    }
    return null;
  };
  let closed = false;
  const hub: Hub = {
    port: s.port,
    events,
    call,
    waitFor,
    close: async () => {
      if (closed) return;
      closed = true;
      await s.close();
      s.setup.stop?.();
    },
  };
  hubs.push(hub);
  return hub;
}

export const closeAllHubs = async () => {
  for (const h of hubs.splice(0)) await h.close();
};

/** The Bee to-do tag that makes Spee's nudges stand out in the Bee app. */
export const BEE_TODO_PREFIX = "[coach] ";

/** What a Watch or iPhone notification shows for a cue: the cue text without a leading Bee to-do tag. */
export const pushText = (cueText: string) => (cueText.startsWith(BEE_TODO_PREFIX) ? cueText.slice(BEE_TODO_PREFIX.length) : cueText);

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Registers a device and insists on the 201 the spec promises. */
export async function register(hub: Hub, platform: "ios" | "watchos", token = hexToken()) {
  const r = await hub.call("POST", "/api/devices", { platform, token });
  if (r.status !== 201) throw new Error(`POST /api/devices answered ${r.status}, expected 201`);
  return { id: r.body?.id as string, platform, token };
}

/**
 * Turns live coaching on (unless told not to) and replays a demo conversation through the hub's
 * Bee stream. Resolves once the conversation has ended plus a grace period, with the cues decided.
 */
export async function playScript(hub: Hub, script: "story" | "french", o: { live?: boolean; graceMs?: number } = {}) {
  if (o.live !== false) {
    const m = await hub.call("POST", "/api/live/mode", { enabled: true, minutes: 180, by: "test" });
    if (m.status !== 200) throw new Error(`POST /api/live/mode answered ${m.status}`);
  }
  const from = hub.events.length;
  const r = await hub.call("POST", "/api/demo/live", { script });
  if (r.status !== 202) throw new Error(`POST /api/demo/live answered ${r.status}`);
  const t0 = performance.now();
  const mine = () => hub.events.slice(from);
  while (performance.now() - t0 < 20_000 && !mine().some((e) => e.topic === "conversation.ended")) await sleep(25);
  await sleep(o.graceMs ?? 2000);
  const cues = mine().filter((e) => e.topic === "nudge.sent").map((e) => ({ text: e.payload.nudge.text as string, rule: e.payload.nudge.rule as string, at: e.at }));
  return { conversationId: r.body.conversationId as string, cues, events: mine() };
}

/** Waits until the fake APNs has seen at least `n` requests for a token (or the time runs out). */
export async function waitForPushes(fake: FakeApns, token: string, n = 1, ms = 12_000) {
  const t0 = performance.now();
  while (performance.now() - t0 < ms && fake.requests.filter((r) => r.token === token).length < n) await sleep(25);
  return fake.requests.filter((r) => r.token === token);
}

/** Every string leaf of a JSON value, with its key path. */
export function stringLeaves(v: unknown, path = ""): { path: string; value: string }[] {
  if (typeof v === "string") return [{ path, value: v }];
  if (Array.isArray(v)) return v.flatMap((x, i) => stringLeaves(x, `${path}[${i}]`));
  if (v && typeof v === "object") return Object.entries(v).flatMap(([k, x]) => stringLeaves(x, path ? `${path}.${k}` : k));
  return [];
}
