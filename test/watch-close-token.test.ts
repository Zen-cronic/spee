// Final close, item 2: a provider token Apple refused as expired is dropped before its slot goes
// to the next waiting request, so that request carries a new token, not the refused one.
// A local APNs stand-in and a key made here; nothing reaches Apple.
import { afterEach, describe, expect, it } from "vitest";
import { ApnsSender } from "../src/hub/push/apns.js";
import { CuePrefsBook, DeviceBook, MAX_DEVICES } from "../src/hub/push/devices.js";
import { CuePusher, PUSH_CONCURRENCY } from "../src/hub/push/pusher.js";
import { hexToken, makeApnsKey, sleep } from "./watch-helpers.js";
import { apnsConfig } from "./watch-review2-helpers.js";
import { finalCue, holdingApns, quiet } from "./watch-final-helpers.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

describe("close: a waiting request never carries a refused token", { timeout: 30_000 }, () => {
  it("all slots taken, a third cue waits; one refusal as expired: the next request goes with a new token", async () => {
    const apns = await holdingApns();
    const sender = new ApnsSender(apnsConfig(apns.url, makeApnsKey()));
    cleanups.push(() => sender.close(), apns.close);
    const devices = new DeviceBook(null);
    for (let i = 0; i < MAX_DEVICES; i++) devices.add("watchos", hexToken());
    const pusher = new CuePusher({ sender, devices, prefs: new CuePrefsBook(null), clock: Date.now, log: quiet });
    void pusher.cue(finalCue("ndg_a"));
    void pusher.cue(finalCue("ndg_b"));
    expect(await apns.waitFor(PUSH_CONCURRENCY)).toBe(PUSH_CONCURRENCY);
    void pusher.cue(finalCue("ndg_c"));
    await sleep(100);
    const refused = String(apns.reqs[0]!.headers.authorization);
    expect(apns.answer(apns.reqs[0]!, 403, { reason: "ExpiredProviderToken" })).toBe(true);
    expect(await apns.waitFor(PUSH_CONCURRENCY + 1)).toBe(PUSH_CONCURRENCY + 1);
    const next = apns.reqs[PUSH_CONCURRENCY]!;
    expect(next.body?.cueId).toBe("ndg_c");
    expect(String(next.headers.authorization), "the waiting request went with the refused token").not.toBe(refused);
  });
});
