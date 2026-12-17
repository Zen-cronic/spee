// Helpers for the second round of review regression tests: an APNs stand-in on loopback that holds
// every request until the test answers it, and a sender config with a key made here. Nothing
// reaches Apple; all tokens are synthetic.
import { createPrivateKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Http2Server, type IncomingHttpHeaders, type ServerHttp2Stream } from "node:http2";
import type { AddressInfo } from "node:net";
import type { ApnsConfig } from "../src/hub/push/apns.js";
import { makeApnsKey, sleep, type ApnsKey } from "./watch-helpers.js";

export type Held = { stream: ServerHttp2Stream; token: string; headers: IncomingHttpHeaders; at: number; closed: boolean };

export async function holdingApns() {
  const held: Held[] = [];
  const server: Http2Server = createServer();
  server.on("stream", (stream: ServerHttp2Stream, headers) => {
    const h: Held = { stream, token: String(headers[":path"] ?? "").replace("/3/device/", ""), headers, at: Date.now(), closed: false };
    stream.on("close", () => (h.closed = true));
    stream.on("error", () => undefined);
    stream.resume();
    held.push(h);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const answer = (h: Held, status: number, body?: unknown) => {
    if (h.closed) return;
    h.stream.respond({ ":status": status, ...(body ? { "content-type": "application/json" } : {}) });
    h.stream.end(body ? JSON.stringify(body) : undefined);
  };
  const waitFor = async (n: number, ms = 3000) => {
    const t0 = Date.now();
    while (held.length < n && Date.now() - t0 < ms) await sleep(10);
    return held.length;
  };
  const close = async () => {
    for (const h of held) if (!h.closed) h.stream.close();
    await new Promise<void>((ok) => server.close(() => ok()));
  };
  return { url, held, answer, waitFor, close };
}

export function apnsConfig(url: string, key: ApnsKey = makeApnsKey()): ApnsConfig {
  return { keyId: key.keyId, teamId: key.teamId, key: createPrivateKey(readFileSync(key.file, "utf8")), url, topics: { ios: "test.ios", watchos: "test.watch" } };
}

export const quiet = () => undefined;
export const testCue = (id = "ndg_r2") => ({ id, rule: "hedge-streak", text: "[coach] 3 hedges in 2 minutes. Say it plainly.", decidedAt: Date.now() });
