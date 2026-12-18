// Helpers for the final review regression tests: an APNs stand-in on loopback that holds every
// request (with its body) until the test answers it, and a held replay wrist for the demo hub.
// Nothing reaches Apple; all tokens are synthetic.
import { createServer, type Http2Server, type IncomingHttpHeaders, type ServerHttp2Stream } from "node:http2";
import type { AddressInfo } from "node:net";
import { ReplayWrist, type WristRequest, type WristResult } from "../src/hub/live/wrist.js";
import { sleep } from "./watch-helpers.js";

export type Req = { stream: ServerHttp2Stream; token: string; headers: IncomingHttpHeaders; body: any; at: number; closed: boolean };

export async function holdingApns() {
  const reqs: Req[] = [];
  const server: Http2Server = createServer();
  server.on("stream", (stream: ServerHttp2Stream, headers) => {
    const r: Req = { stream, token: String(headers[":path"] ?? "").replace("/3/device/", ""), headers, body: null, at: Date.now(), closed: false };
    let text = "";
    stream.setEncoding("utf8");
    stream.on("data", (d: string) => (text += d));
    stream.on("end", () => {
      try {
        r.body = JSON.parse(text);
      } catch {
        r.body = null;
      }
      reqs.push(r);
    });
    stream.on("close", () => (r.closed = true));
    stream.on("error", () => undefined);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const answer = (r: Req, status: number, body?: unknown) => {
    if (r.closed) return false;
    r.stream.respond({ ":status": status, ...(body ? { "content-type": "application/json" } : {}) });
    r.stream.end(body ? JSON.stringify(body) : undefined);
    return true;
  };
  const waitFor = async (n: number, ms = 3000) => {
    const t0 = Date.now();
    while (reqs.length < n && Date.now() - t0 < ms) await sleep(10);
    return reqs.length;
  };
  const close = async () => {
    for (const r of reqs) if (!r.closed) r.stream.close();
    await new Promise<void>((ok) => server.close(() => ok()));
  };
  return { url, reqs, answer, waitFor, close };
}

/** The demo replay wrist, except each to-do waits until the test lets it through. */
export class HeldWrist extends ReplayWrist {
  held: (() => void)[] = [];
  override async send(req: WristRequest): Promise<WristResult> {
    await new Promise<void>((ok) => this.held.push(ok));
    return super.send(req);
  }
}

export const quiet = () => undefined;
export const finalCue = (id: string) => ({ id, rule: "hedge-streak", text: "[coach] 3 hedges in 2 minutes. Say it plainly." });
