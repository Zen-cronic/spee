// Final close, item 6: once the pusher closes, an answer that really arrives afterwards changes
// nothing: no retry, no device removed, no write. The APNs connection stays open here, so the
// late answer reaches the pusher (the stand-in confirms it was delivered). And the device list and
// cue switches each refuse every write once closed. A local APNs stand-in; nothing reaches Apple.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ApnsSender } from "../src/hub/push/apns.js";
import { writeJsonAtomic } from "../src/hub/atomic.js";
import { CUE_PREFS_FILE, CuePrefsBook, DEVICES_FILE, DeviceBook } from "../src/hub/push/devices.js";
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
  const sender = new ApnsSender(apnsConfig(apns.url, makeApnsKey()));
  cleanups.push(() => sender.close(), apns.close);
  let writes = 0;
  const devices = new DeviceBook(mkdtempSync(join(tmpdir(), "watch-close-shutdown-")), { write: () => void writes++ });
  devices.add("watchos", hexToken());
  writes = 0;
  const logs: string[] = [];
  const pusher = new CuePusher({ sender, devices, prefs: new CuePrefsBook(null), clock: Date.now, log: (e) => void logs.push(e) });
  return { apns, devices, pusher, logs, writes: () => writes };
}

describe("close: a late answer after the pusher closed", { timeout: 20_000 }, () => {
  it("a 410 that arrives after close removes nothing and writes nothing", async () => {
    const { apns, devices, pusher, logs, writes } = await rig();
    const done = pusher.cue(finalCue("ndg_late410"));
    expect(await apns.waitFor(1)).toBe(1);
    pusher.close();
    expect(apns.answer(apns.reqs[0]!, 410, { reason: "Unregistered" }), "the answer never reached the pusher").toBe(true);
    await done;
    await sleep(200);
    expect(devices.all(), "a closed pusher removed a device").toHaveLength(1);
    expect(writes()).toBe(0);
    expect(logs).not.toContain("push.device-removed");
  });

  it("an expired-token answer that arrives after close starts no retry", async () => {
    const { apns, pusher, writes } = await rig();
    const done = pusher.cue(finalCue("ndg_late403"));
    expect(await apns.waitFor(1)).toBe(1);
    pusher.close();
    expect(apns.answer(apns.reqs[0]!, 403, { reason: "ExpiredProviderToken" }), "the answer never reached the pusher").toBe(true);
    await done;
    await sleep(300);
    expect(apns.reqs, "a closed pusher sent a retry").toHaveLength(1);
    expect(writes()).toBe(0);
  });
});

describe("close: closed books refuse writes", () => {
  it("the device list: no add, no remove, no write, the file unchanged", () => {
    const dir = mkdtempSync(join(tmpdir(), "watch-close-books-"));
    let writes = 0;
    const devices = new DeviceBook(dir, { write: (f, d) => (writes++, writeJsonAtomic(f, d)) });
    const kept = devices.add("watchos", hexToken()).device;
    const file = readFileSync(join(dir, DEVICES_FILE), "utf8");
    writes = 0;
    devices.close();
    expect(() => devices.add("ios", hexToken())).toThrow();
    expect(() => devices.add("ios", devices.all()[0]!.token)).toThrow();
    expect(() => devices.remove(kept.id)).toThrow();
    expect(writes).toBe(0);
    expect(devices.views().map((d) => d.id)).toEqual([kept.id]);
    expect(readFileSync(join(dir, DEVICES_FILE), "utf8")).toBe(file);
  });

  it("the cue switches: no pause, no track change, no write", () => {
    const dir = mkdtempSync(join(tmpdir(), "watch-close-books-"));
    let writes = 0;
    const prefs = new CuePrefsBook(dir, { write: () => void writes++ });
    prefs.close();
    expect(() => prefs.pause(10, Date.now())).toThrow();
    expect(() => prefs.setTracks({ fr: false })).toThrow();
    expect(writes).toBe(0);
    expect(prefs.paused(Date.now())).toBe(false);
    expect(prefs.prefs.tracks).toEqual({ en: true, fr: true });
    expect(() => readFileSync(join(dir, CUE_PREFS_FILE))).toThrow();
  });
});
