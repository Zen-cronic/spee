// Final close, item 1: a slot that frees up goes straight to the next waiting request (first
// requests ahead of retries), so the request limit holds when many answers come at once. The
// review's case: 20 devices, cues A, B and C; A's 20 requests are refused together as expired.
// A local APNs stand-in and a key made here; nothing reaches Apple.
import { afterEach, describe, expect, it } from "vitest";
import { ApnsSender, type ApnsRequest, type ApnsResult } from "../src/hub/push/apns.js";
import { CuePrefsBook, DeviceBook, MAX_DEVICES } from "../src/hub/push/devices.js";
import { CuePusher, PUSH_CONCURRENCY } from "../src/hub/push/pusher.js";
import { hexToken, makeApnsKey, sleep } from "./watch-helpers.js";
import { apnsConfig } from "./watch-review2-helpers.js";
import { finalCue, holdingApns, quiet, type Req } from "./watch-final-helpers.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

describe("close: the request limit under many answers at once", { timeout: 30_000 }, () => {
  it(`A, B and C on ${MAX_DEVICES} devices: A refused as expired, C's first requests go before A's retries and never more than ${PUSH_CONCURRENCY} are out`, async () => {
    const apns = await holdingApns();
    const sender = new ApnsSender(apnsConfig(apns.url, makeApnsKey()));
    cleanups.push(() => sender.close(), apns.close);
    const devices = new DeviceBook(null);
    for (let i = 0; i < MAX_DEVICES; i++) devices.add(i % 2 ? "ios" : "watchos", hexToken());
    const pusher = new CuePusher({ sender, devices, prefs: new CuePrefsBook(null), clock: Date.now, log: quiet });
    const answered = new Set<Req>();
    const answer = (r: Req, status: number, body?: unknown) => {
      expect(apns.answer(r, status, body)).toBe(true);
      answered.add(r);
    };
    const out = () => apns.reqs.filter((r) => !answered.has(r)).length;
    const of = (id: string) => apns.reqs.filter((r) => r.body?.cueId === id);

    const done = [pusher.cue(finalCue("ndg_a")), pusher.cue(finalCue("ndg_b"))];
    expect(await apns.waitFor(2 * MAX_DEVICES)).toBe(2 * MAX_DEVICES);
    done.push(pusher.cue(finalCue("ndg_c"))); // every slot is taken: C waits
    await sleep(100);
    expect(apns.reqs).toHaveLength(PUSH_CONCURRENCY);

    for (const r of of("ndg_a")) answer(r, 403, { reason: "ExpiredProviderToken" });
    await apns.waitFor(3 * MAX_DEVICES);
    await sleep(500); // anything beyond the limit would arrive now
    expect(out(), `${out()} requests out at once`).toBeLessThanOrEqual(PUSH_CONCURRENCY);
    const next = apns.reqs.slice(2 * MAX_DEVICES).map((r) => r.body?.cueId);
    expect(next.every((c) => c === "ndg_c"), `after A's refusals: ${next.join(",")}`).toBe(true);
    expect(next).toHaveLength(MAX_DEVICES);

    // B answers: the freed slots go to A's retries.
    for (const r of of("ndg_b")) answer(r, 200);
    await apns.waitFor(4 * MAX_DEVICES);
    await sleep(300);
    expect(out()).toBeLessThanOrEqual(PUSH_CONCURRENCY);
    expect(of("ndg_a")).toHaveLength(2 * MAX_DEVICES);
    for (const r of apns.reqs.filter((x) => !answered.has(x))) answer(r, 200);
    await Promise.all(done);
    expect(apns.reqs).toHaveLength(4 * MAX_DEVICES);
  });

  it("the same case with answers that all land in one turn: never more than the limit, C before A's retries", async () => {
    // A sender stand-in whose answers the test releases together, in one synchronous loop.
    type Open = { r: ApnsRequest; done: (x: { result: ApnsResult; jwt: string }) => void };
    const open: Open[] = [];
    const sent: string[] = [];
    let max = 0;
    const sender = {
      attempt: (r: ApnsRequest) =>
        new Promise<{ result: ApnsResult; jwt: string }>((done) => {
          open.push({ r, done });
          sent.push(String((r.payload as { cueId?: string }).cueId));
          max = Math.max(max, open.length);
        }),
      renewAfterExpired: () => undefined,
    };
    const answer = (o: Open, result: ApnsResult) => {
      open.splice(open.indexOf(o), 1);
      o.done({ result, jwt: "t" });
    };
    const devices = new DeviceBook(null);
    for (let i = 0; i < MAX_DEVICES; i++) devices.add("watchos", hexToken());
    const pusher = new CuePusher({ sender, devices, prefs: new CuePrefsBook(null), clock: Date.now, log: quiet });
    const done = [pusher.cue(finalCue("ndg_a")), pusher.cue(finalCue("ndg_b")), pusher.cue(finalCue("ndg_c"))];
    await sleep(20);
    expect(sent).toHaveLength(PUSH_CONCURRENCY);
    for (const o of open.filter((x) => (x.r.payload as { cueId?: string }).cueId === "ndg_a")) answer(o, { status: 403, reason: "ExpiredProviderToken" });
    await sleep(50);
    expect(max, `${max} requests out at once`).toBeLessThanOrEqual(PUSH_CONCURRENCY);
    expect(sent.slice(PUSH_CONCURRENCY), "after A's refusals").toEqual(Array(MAX_DEVICES).fill("ndg_c"));
    while (open.length) {
      for (const o of [...open]) answer(o, { status: 200, reason: null });
      await sleep(20);
    }
    await Promise.all(done);
    expect(max).toBeLessThanOrEqual(PUSH_CONCURRENCY);
    expect(sent.filter((c) => c === "ndg_a")).toHaveLength(2 * MAX_DEVICES);
  });
});
