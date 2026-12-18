// Final review, item 1: once a hub closes, an APNs answer still on its way changes nothing. The
// review's restart case: register A and B, hold A's push, close the hub, start it again on the
// same state folder and remove B; an answer of 410 for A to the old hub must not bring B back.
// One hub per state folder is the operating rule. A local APNs stand-in; nothing reaches Apple.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { ApnsSender } from "../src/hub/push/apns.js";
import { CuePrefsBook, DeviceBook } from "../src/hub/push/devices.js";
import { CuePusher } from "../src/hub/push/pusher.js";
import { closeAllHubs, hexToken, makeApnsKey, playScript, register, setApnsEnv, sleep, startHub, type ApnsKey, type FakeApns } from "./watch-helpers.js";
import { apnsConfig } from "./watch-review2-helpers.js";
import { finalCue, holdingApns, quiet } from "./watch-final-helpers.js";

let apns: Awaited<ReturnType<typeof holdingApns>>;
let key: ApnsKey;
let restoreEnv: () => void;
beforeAll(async () => {
  key = makeApnsKey();
  apns = await holdingApns();
  restoreEnv = setApnsEnv({ url: apns.url } as FakeApns, key);
});
afterEach(async () => {
  await closeAllHubs();
});
afterAll(async () => {
  restoreEnv();
  await apns.close();
});

describe("final: a closed hub writes nothing", { timeout: 60_000 }, () => {
  it("a 410 for a push the old hub sent never restores a device removed after the restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "watch-final-close-"));
    const first = await startHub({ stateDir: dir });
    const a = await register(first, "watchos");
    const b = await register(first, "ios");
    const run = await playScript(first, "story");
    expect(run.cues.length).toBeGreaterThan(0);
    expect(await apns.waitFor(2)).toBeGreaterThanOrEqual(2);
    const heldForA = apns.reqs.find((r) => r.token === a.token)!;
    await first.close();
    const second = await startHub({ stateDir: dir });
    expect((await second.call("DELETE", `/api/devices/${encodeURIComponent(b.id)}`)).status).toBe(200);
    apns.answer(heldForA, 410, { reason: "Unregistered" });
    await sleep(500);
    expect(new DeviceBook(dir).views().map((d) => d.id), "the old hub rewrote the device list").toEqual([a.id]);
    expect((await second.call("GET", "/api/devices")).body.devices.map((d: any) => d.id)).toEqual([a.id]);
  });

  it("an expired-token answer after close starts no retry, and nothing is written", async () => {
    const before = apns.reqs.length;
    const sender = new ApnsSender(apnsConfig(apns.url, key));
    let writes = 0;
    const devices = new DeviceBook(mkdtempSync(join(tmpdir(), "watch-final-close-")), { write: () => void writes++ });
    devices.add("watchos", hexToken());
    writes = 0;
    const pusher = new CuePusher({ sender, devices, prefs: new CuePrefsBook(null), clock: Date.now, log: quiet });
    const done = pusher.cue(finalCue("ndg_close"));
    expect(await apns.waitFor(before + 1)).toBe(before + 1);
    pusher.close();
    sender.close();
    apns.answer(apns.reqs[before]!, 403, { reason: "ExpiredProviderToken" });
    await done;
    await sleep(300);
    expect(apns.reqs.length, "a request went out after close").toBe(before + 1);
    expect(writes).toBe(0);
    expect(apns.reqs[before]!.closed, "the open request was not cancelled").toBe(true);
  });
});
