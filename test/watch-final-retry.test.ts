// Final review, items 4 to 6: a retry's 410 removes the registration the retry went to; requests
// refused for the same provider token share one new token; and a retry holds no slot while it
// waits, so the first requests of an overlapping cue go first and start inside the 10-second
// deadline. A local APNs stand-in and a key made here; nothing reaches Apple.
import { afterEach, describe, expect, it } from "vitest";
import { ApnsSender } from "../src/hub/push/apns.js";
import { CuePrefsBook, DeviceBook, MAX_DEVICES } from "../src/hub/push/devices.js";
import { CuePusher } from "../src/hub/push/pusher.js";
import { hexToken, makeApnsKey, sleep } from "./watch-helpers.js";
import { apnsConfig } from "./watch-review2-helpers.js";
import { finalCue, holdingApns, quiet } from "./watch-final-helpers.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

async function rig(n: number, concurrency?: number) {
  const apns = await holdingApns();
  const sender = new ApnsSender(apnsConfig(apns.url, makeApnsKey()));
  cleanups.push(() => sender.close(), apns.close);
  const devices = new DeviceBook(null);
  const tokens = Array.from({ length: n }, () => hexToken());
  tokens.forEach((t, i) => devices.add(i % 2 ? "ios" : "watchos", t));
  const pusher = new CuePusher({ sender, devices, prefs: new CuePrefsBook(null), clock: Date.now, log: quiet, ...(concurrency ? { concurrency } : {}) });
  return { apns, devices, tokens, pusher };
}

describe("final: a retry's 410", () => {
  it("removes the registration the retry went to, after the device registered again unchanged", async () => {
    const { apns, devices, tokens, pusher } = await rig(1);
    const done = pusher.cue(finalCue("ndg_410"));
    expect(await apns.waitFor(1)).toBe(1);
    devices.add("watchos", tokens[0]!);
    apns.answer(apns.reqs[0]!, 403, { reason: "ExpiredProviderToken" });
    expect(await apns.waitFor(2)).toBe(2);
    apns.answer(apns.reqs[1]!, 410, { reason: "Unregistered" });
    await done;
    expect(devices.all(), "the device Apple called unregistered is still listed").toHaveLength(0);
  });
});

describe("final: one new provider token for many refusals", () => {
  it(`${MAX_DEVICES} requests refused as expired at once retry with one shared new token`, async () => {
    const { apns, pusher } = await rig(MAX_DEVICES);
    const done = pusher.cue(finalCue("ndg_jwt"));
    expect(await apns.waitFor(MAX_DEVICES)).toBe(MAX_DEVICES);
    const first = new Set(apns.reqs.map((r) => String(r.headers.authorization)));
    expect(first.size).toBe(1);
    for (const r of apns.reqs.slice(0, MAX_DEVICES)) apns.answer(r, 403, { reason: "ExpiredProviderToken" });
    expect(await apns.waitFor(2 * MAX_DEVICES)).toBe(2 * MAX_DEVICES);
    const retries = new Set(apns.reqs.slice(MAX_DEVICES).map((r) => String(r.headers.authorization)));
    expect(retries.size, "each refusal made its own new token").toBe(1);
    expect([...retries][0]).not.toBe([...first][0]);
    for (const r of apns.reqs.slice(MAX_DEVICES)) apns.answer(r, 200);
    await done;
  });
});

describe("final: overlapping cues", { timeout: 30_000 }, () => {
  it("with the default limit, a second cue's first requests start at once while the first cue's are still out", async () => {
    const { apns, pusher } = await rig(MAX_DEVICES);
    void pusher.cue(finalCue("ndg_a"));
    expect(await apns.waitFor(MAX_DEVICES)).toBe(MAX_DEVICES);
    await sleep(200);
    const t0 = Date.now();
    void pusher.cue(finalCue("ndg_b"));
    expect(await apns.waitFor(2 * MAX_DEVICES, 2000), "the second cue waited behind the first").toBe(2 * MAX_DEVICES);
    const b = apns.reqs.filter((r) => r.body?.cueId === "ndg_b");
    expect(b).toHaveLength(MAX_DEVICES);
    expect(Math.max(...b.map((r) => r.at)) - t0).toBeLessThan(1000);
  });

  it("when slots run out, a new cue's first requests go ahead of the retries", async () => {
    const { apns, pusher } = await rig(MAX_DEVICES, MAX_DEVICES);
    void pusher.cue(finalCue("ndg_a"));
    expect(await apns.waitFor(MAX_DEVICES)).toBe(MAX_DEVICES);
    void pusher.cue(finalCue("ndg_b")); // all of its requests wait: every slot is taken
    await sleep(100);
    expect(apns.reqs).toHaveLength(MAX_DEVICES);
    for (const r of apns.reqs.slice(0, MAX_DEVICES)) apns.answer(r, 403, { reason: "ExpiredProviderToken" });
    expect(await apns.waitFor(2 * MAX_DEVICES)).toBe(2 * MAX_DEVICES);
    const next = apns.reqs.slice(MAX_DEVICES, 2 * MAX_DEVICES).map((r) => r.body?.cueId);
    expect(next.every((c) => c === "ndg_b"), `the next ${MAX_DEVICES} requests: ${next.join(",")}`).toBe(true);
  });
});
