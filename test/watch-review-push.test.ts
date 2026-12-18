// Regression tests for the cue push path after review: a retry never reaches a device that was
// removed (or cues paused) while Apple's first answer was pending; a 410 for an older push leaves a
// device that registered again; a request Apple never answers is cancelled and frees its slot; and
// a cue sends to at most PUSH_CONCURRENCY devices at once. A local HTTP/2 server stands in for
// APNs and the key is made here: nothing reaches Apple. All data is synthetic.
import { createServer, type Http2Server, type ServerHttp2Stream } from "node:http2";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { ApnsSender, type ApnsConfig } from "../src/hub/push/apns.js";
import { CuePrefsBook, DeviceBook } from "../src/hub/push/devices.js";
import { CuePusher, PUSH_CONCURRENCY } from "../src/hub/push/pusher.js";
import { createPrivateKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { hexToken, makeApnsKey, sleep } from "./watch-helpers.js";

type Held = { stream: ServerHttp2Stream; token: string; closed: boolean };

/** An APNs stand-in that holds every request until the test answers it. */
async function holdingApns() {
  const held: Held[] = [];
  const server: Http2Server = createServer();
  server.on("stream", (stream: ServerHttp2Stream, headers) => {
    const h: Held = { stream, token: String(headers[":path"] ?? "").replace("/3/device/", ""), closed: false };
    stream.on("close", () => (h.closed = true));
    stream.on("error", () => undefined);
    stream.resume();
    held.push(h);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const answer = (h: Held, status: number, body?: unknown) => {
    h.stream.respond({ ":status": status, ...(body ? { "content-type": "application/json" } : {}) });
    h.stream.end(body ? JSON.stringify(body) : undefined);
  };
  const waitFor = async (n: number, ms = 3000) => {
    const t0 = Date.now();
    while (held.length < n && Date.now() - t0 < ms) await sleep(10);
    return held.length;
  };
  return { url, held, answer, waitFor, close: () => new Promise<void>((ok) => server.close(() => ok())) };
}

function config(url: string): ApnsConfig {
  const k = makeApnsKey();
  return { keyId: k.keyId, teamId: k.teamId, key: createPrivateKey(readFileSync(k.file, "utf8")), url, topics: { ios: "test.ios", watchos: "test.watch" } };
}

const quiet = () => undefined;
const cue = { id: "ndg_test", rule: "hedge-streak", text: "[coach] 3 hedges in 2 minutes. Say it plainly.", decidedAt: Date.now() };
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

describe("review: a retry asks again whether the push is still wanted", () => {
  it("a device removed while Apple's first answer was pending gets no second request; one still registered does", async () => {
    const apns = await holdingApns();
    const sender = new ApnsSender(config(apns.url));
    cleanups.push(() => sender.close(), apns.close);
    const devices = new DeviceBook(null);
    const prefs = new CuePrefsBook(null);
    const gone = devices.add("watchos", hexToken());
    const keptToken = hexToken();
    devices.add("ios", keptToken);
    const pusher = new CuePusher({ sender, devices, prefs, clock: Date.now, log: quiet });
    const done = pusher.cue(cue);
    expect(await apns.waitFor(2)).toBe(2);
    expect(devices.remove(gone.device.id)).toBe(true);
    for (const h of apns.held.slice(0, 2)) apns.answer(h, 403, { reason: "ExpiredProviderToken" });
    // The registered device's retry is the control: without retries this test fails.
    expect(await apns.waitFor(3)).toBe(3);
    expect(apns.held[2]!.token).toBe(keptToken);
    apns.answer(apns.held[2]!, 200);
    await done;
    await sleep(100);
    expect(apns.held).toHaveLength(3);
  });

  it("cues paused while Apple's first answer was pending: no second request", async () => {
    const apns = await holdingApns();
    const sender = new ApnsSender(config(apns.url));
    cleanups.push(() => sender.close(), apns.close);
    const devices = new DeviceBook(null);
    const prefs = new CuePrefsBook(null);
    devices.add("ios", hexToken());
    const pusher = new CuePusher({ sender, devices, prefs, clock: Date.now, log: quiet });
    // Control: not paused, the 403 is retried once.
    const first = pusher.cue(cue);
    expect(await apns.waitFor(1)).toBe(1);
    apns.answer(apns.held[0]!, 403, { reason: "ExpiredProviderToken" });
    expect(await apns.waitFor(2)).toBe(2);
    apns.answer(apns.held[1]!, 200);
    await first;
    // Paused while the first answer is pending: no retry.
    const done = pusher.cue({ ...cue, id: "ndg_test2" });
    expect(await apns.waitFor(3)).toBe(3);
    prefs.pause(60, Date.now());
    apns.answer(apns.held[2]!, 403, { reason: "ExpiredProviderToken" });
    await done;
    await sleep(100);
    expect(apns.held).toHaveLength(3);
  });
});

describe("review: a 410 applies only to the registration it answered", () => {
  it("a token registered again (ios, then watchos) during delivery stays after a 410 for the older push", async () => {
    const apns = await holdingApns();
    const sender = new ApnsSender(config(apns.url));
    cleanups.push(() => sender.close(), apns.close);
    const devices = new DeviceBook(null);
    const prefs = new CuePrefsBook(null);
    const token = hexToken();
    const first = devices.add("ios", token);
    const pusher = new CuePusher({ sender, devices, prefs, clock: Date.now, log: quiet });
    const done = pusher.cue(cue);
    expect(await apns.waitFor(1)).toBe(1);
    const again = devices.add("watchos", token);
    expect(again.device.id).toBe(first.device.id);
    apns.answer(apns.held[0]!, 410, { reason: "Unregistered" });
    await done;
    expect(devices.views()).toEqual([{ id: first.device.id, platform: "watchos" }]);
  });
});

describe("review: a request Apple never answers is cancelled", () => {
  it("the stalled stream is closed after the timeout, and the next push still goes through", async () => {
    const apns = await holdingApns();
    const sender = new ApnsSender(config(apns.url), { timeoutMs: 200 });
    cleanups.push(() => sender.close(), apns.close);
    const r1 = await sender.send({ token: hexToken(), platform: "watchos", payload: { aps: { alert: { body: "x" } } } });
    expect(r1).toEqual({ status: 0, reason: "timeout" });
    const t0 = Date.now();
    while (!apns.held[0]!.closed && Date.now() - t0 < 2000) await sleep(10);
    expect(apns.held[0]!.closed, "the timed-out stream is still open").toBe(true);
    const p2 = sender.send({ token: hexToken(), platform: "watchos", payload: { aps: { alert: { body: "y" } } } });
    expect(await apns.waitFor(2)).toBe(2);
    apns.answer(apns.held[1]!, 200);
    expect((await p2).status).toBe(200);
  });
});

describe("review: a cue's fan-out is bounded", () => {
  it("at most the concurrency limit is open at once, and every device is still sent to", async () => {
    const devices = new DeviceBook(null);
    const prefs = new CuePrefsBook(null);
    for (let i = 0; i < 20; i++) devices.add(i % 2 ? "ios" : "watchos", hexToken());
    let open = 0;
    let most = 0;
    let sent = 0;
    const release: (() => void)[] = [];
    const limit = 4;
    const sender = {
      attempt: async () => {
        open++;
        most = Math.max(most, open);
        await new Promise<void>((ok) => release.push(ok));
        open--;
        sent++;
        return { result: { status: 200, reason: null }, jwt: "" };
      },
      renewAfterExpired: () => undefined,
    };
    const pusher = new CuePusher({ sender, devices, prefs, clock: Date.now, log: quiet, concurrency: limit });
    const done = pusher.cue(cue);
    while (sent < 20) {
      await sleep(5);
      expect(open).toBeLessThanOrEqual(limit);
      release.splice(0).forEach((f) => f());
    }
    await done;
    expect(most).toBe(limit);
    expect(PUSH_CONCURRENCY).toBeGreaterThanOrEqual(20);
    expect(sent).toBe(20);
  });
});
