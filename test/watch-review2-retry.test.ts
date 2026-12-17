// Review round 2, finding 6: an eligible device whose first request gets 403 ExpiredProviderToken
// gets exactly one retry, with a newly signed provider token; a second 403 is not retried again.
// A local APNs stand-in and a key made here; nothing reaches Apple.
import { afterEach, describe, expect, it } from "vitest";
import { ApnsSender } from "../src/hub/push/apns.js";
import { CuePrefsBook, DeviceBook } from "../src/hub/push/devices.js";
import { CuePusher } from "../src/hub/push/pusher.js";
import { hexToken, makeApnsKey, readJwt, sleep } from "./watch-helpers.js";
import { apnsConfig, holdingApns, quiet, testCue } from "./watch-review2-helpers.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

async function setup() {
  const apns = await holdingApns();
  const key = makeApnsKey();
  const sender = new ApnsSender(apnsConfig(apns.url, key));
  cleanups.push(() => sender.close(), apns.close);
  const devices = new DeviceBook(null);
  const token = hexToken();
  devices.add("watchos", token);
  const pusher = new CuePusher({ sender, devices, prefs: new CuePrefsBook(null), clock: Date.now, log: quiet });
  return { apns, key, devices, token, pusher };
}

describe("review 2: the expired-token retry", () => {
  it("an eligible device gets one retry with a new provider token, and it is delivered", async () => {
    const { apns, key, token, pusher } = await setup();
    const done = pusher.cue(testCue());
    expect(await apns.waitFor(1)).toBe(1);
    apns.answer(apns.held[0]!, 403, { reason: "ExpiredProviderToken" });
    expect(await apns.waitFor(2), "no retry after ExpiredProviderToken").toBe(2);
    apns.answer(apns.held[1]!, 200);
    await done;
    expect(apns.held.map((h) => h.token)).toEqual([token, token]);
    const [a, b] = apns.held.map((h) => String(h.headers.authorization));
    expect(b, "the retry reused the refused provider token").not.toBe(a);
    for (const auth of [a, b]) {
      const jwt = readJwt(auth, key.publicKey);
      expect(jwt.ok, jwt.why).toBe(true);
      expect(jwt.header).toMatchObject({ alg: "ES256", kid: key.keyId });
    }
  });

  it("a second ExpiredProviderToken is not retried again: two requests in all", async () => {
    const { apns, pusher, devices } = await setup();
    const done = pusher.cue(testCue());
    expect(await apns.waitFor(1)).toBe(1);
    apns.answer(apns.held[0]!, 403, { reason: "ExpiredProviderToken" });
    expect(await apns.waitFor(2)).toBe(2);
    apns.answer(apns.held[1]!, 403, { reason: "ExpiredProviderToken" });
    await done;
    await sleep(200);
    expect(apns.held).toHaveLength(2);
    expect(devices.all(), "a 403 is not a reason to remove the device").toHaveLength(1);
  });
});
