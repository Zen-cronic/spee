// Review round 2, finding 3: at the device limit, every device's request for a cue goes out well
// inside the 10-second deadline, even when other devices are slow or never answer. A local APNs
// stand-in that holds requests; nothing reaches Apple. Synthetic tokens.
import { afterEach, describe, expect, it } from "vitest";
import { ApnsSender } from "../src/hub/push/apns.js";
import { CuePrefsBook, DeviceBook, MAX_DEVICES } from "../src/hub/push/devices.js";
import { CuePusher } from "../src/hub/push/pusher.js";
import { hexToken } from "./watch-helpers.js";
import { apnsConfig, holdingApns, quiet, testCue } from "./watch-review2-helpers.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

describe("review 2: no device waits behind a slow one", { timeout: 30_000 }, () => {
  it(`${MAX_DEVICES} devices, half of them stalled: every request starts within 1 s of the cue`, async () => {
    const apns = await holdingApns();
    const sender = new ApnsSender(apnsConfig(apns.url));
    cleanups.push(() => sender.close(), apns.close);
    const devices = new DeviceBook(null);
    const prefs = new CuePrefsBook(null);
    const tokens = Array.from({ length: MAX_DEVICES }, () => hexToken());
    tokens.forEach((t, i) => devices.add(i % 2 ? "ios" : "watchos", t));
    const stalled = new Set(tokens.filter((_t, i) => i % 2 === 0));
    const pusher = new CuePusher({ sender, devices, prefs, clock: Date.now, log: quiet });
    const t0 = Date.now();
    const done = pusher.cue(testCue());
    // Answer the healthy devices after 500 ms each; the stalled ones never answer.
    const answering = setInterval(() => {
      for (const h of apns.held) if (!stalled.has(h.token) && Date.now() - h.at >= 500) apns.answer(h, 200);
    }, 50);
    cleanups.push(() => clearInterval(answering));
    expect(await apns.waitFor(MAX_DEVICES, 5000), "some devices waited behind stalled ones").toBe(MAX_DEVICES);
    const latest = Math.max(...apns.held.map((h) => h.at)) - t0;
    expect(latest).toBeLessThan(1000);
    expect(new Set(apns.held.map((h) => h.token))).toEqual(new Set(tokens));
    void done;
  });
});
