// Final close, item 3: a retry goes only to the registration its first request went to. A device
// that registered again on another platform while the first request was out gets no retry (and so
// no 410 can remove its new registration); registering again unchanged keeps the retry.
// A local APNs stand-in and a key made here; nothing reaches Apple.
import { afterEach, describe, expect, it } from "vitest";
import { ApnsSender } from "../src/hub/push/apns.js";
import { CuePrefsBook, DeviceBook } from "../src/hub/push/devices.js";
import { CuePusher } from "../src/hub/push/pusher.js";
import { hexToken, makeApnsKey, sleep } from "./watch-helpers.js";
import { apnsConfig } from "./watch-review2-helpers.js";
import { finalCue, holdingApns, quiet } from "./watch-final-helpers.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

async function rig() {
  const apns = await holdingApns();
  const key = makeApnsKey();
  const sender = new ApnsSender({ ...apnsConfig(apns.url, key), topics: { ios: "test.ios", watchos: "test.watch" } });
  cleanups.push(() => sender.close(), apns.close);
  const devices = new DeviceBook(null);
  const token = hexToken();
  devices.add("ios", token);
  const pusher = new CuePusher({ sender, devices, prefs: new CuePrefsBook(null), clock: Date.now, log: quiet });
  return { apns, devices, token, pusher };
}

describe("close: a retry follows only the same registration", { timeout: 20_000 }, () => {
  it("registered again as a Watch while the iPhone request was out: no retry, the Watch registration stays", async () => {
    const { apns, devices, token, pusher } = await rig();
    const done = pusher.cue(finalCue("ndg_plat"));
    expect(await apns.waitFor(1)).toBe(1);
    expect(apns.reqs[0]!.headers["apns-topic"]).toBe("test.ios");
    devices.add("watchos", token);
    expect(apns.answer(apns.reqs[0]!, 403, { reason: "ExpiredProviderToken" })).toBe(true);
    await done;
    await sleep(200);
    expect(apns.reqs.map((r) => r.headers["apns-topic"]), "the retry followed the new platform").toEqual(["test.ios"]);
    expect(devices.all().map((d) => d.platform)).toEqual(["watchos"]);
  });

  it("registered again unchanged: the retry still goes, to the same platform", async () => {
    const { apns, devices, token, pusher } = await rig();
    const done = pusher.cue(finalCue("ndg_same"));
    expect(await apns.waitFor(1)).toBe(1);
    devices.add("ios", token);
    apns.answer(apns.reqs[0]!, 403, { reason: "ExpiredProviderToken" });
    expect(await apns.waitFor(2)).toBe(2);
    expect(apns.reqs[1]!.headers["apns-topic"]).toBe("test.ios");
    apns.answer(apns.reqs[1]!, 200);
    await done;
  });
});
