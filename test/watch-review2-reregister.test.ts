// Review round 2, finding 1: registering a device again, unchanged (same token, same platform),
// keeps it the same registration: a cue still waiting for its turn goes out, and so does a retry
// after an expired provider token. A local APNs stand-in; nothing reaches Apple.
import { afterEach, describe, expect, it } from "vitest";
import { ApnsSender } from "../src/hub/push/apns.js";
import { CuePrefsBook, DeviceBook } from "../src/hub/push/devices.js";
import { CuePusher } from "../src/hub/push/pusher.js";
import { hexToken, sleep } from "./watch-helpers.js";
import { apnsConfig, holdingApns, quiet, testCue } from "./watch-review2-helpers.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

describe("review 2: an unchanged registration keeps its pending cue", () => {
  it("a device registered again while its send waits for a turn still gets the cue", async () => {
    const apns = await holdingApns();
    const sender = new ApnsSender(apnsConfig(apns.url));
    cleanups.push(() => sender.close(), apns.close);
    const devices = new DeviceBook(null);
    const prefs = new CuePrefsBook(null);
    devices.add("watchos", hexToken());
    const second = hexToken();
    devices.add("ios", second);
    // One send at a time, so the second device waits behind the first.
    const pusher = new CuePusher({ sender, devices, prefs, clock: Date.now, log: quiet, concurrency: 1 });
    const done = pusher.cue(testCue());
    expect(await apns.waitFor(1)).toBe(1);
    expect(devices.add("ios", second).created).toBe(false);
    apns.answer(apns.held[0]!, 200);
    expect(await apns.waitFor(2), "the re-registered device lost its cue").toBe(2);
    expect(apns.held[1]!.token).toBe(second);
    apns.answer(apns.held[1]!, 200);
    await done;
  });

  it("a device registered again while Apple's first answer is pending still gets the retry", async () => {
    const apns = await holdingApns();
    const sender = new ApnsSender(apnsConfig(apns.url));
    cleanups.push(() => sender.close(), apns.close);
    const devices = new DeviceBook(null);
    const prefs = new CuePrefsBook(null);
    const token = hexToken();
    devices.add("watchos", token);
    const pusher = new CuePusher({ sender, devices, prefs, clock: Date.now, log: quiet });
    const done = pusher.cue(testCue());
    expect(await apns.waitFor(1)).toBe(1);
    devices.add("watchos", token);
    apns.answer(apns.held[0]!, 403, { reason: "ExpiredProviderToken" });
    expect(await apns.waitFor(2), "the retry was dropped").toBe(2);
    apns.answer(apns.held[1]!, 200);
    await done;
    await sleep(50);
    expect(devices.all()).toHaveLength(1);
  });
});
