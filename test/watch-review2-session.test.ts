// Review round 2, finding 2: a cue belongs to the live coaching session it was decided in. Turning
// live coaching off and on again never revives it: not while its Bee to-do is pending, not while
// its send waits for a turn, not on a retry. A demo hub with a held replay wrist, and a local APNs
// stand-in: nothing reaches Apple. Synthetic data.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { ReplayWrist, type WristRequest, type WristResult } from "../src/hub/live/wrist.js";
import { ApnsSender } from "../src/hub/push/apns.js";
import { CuePrefsBook, DeviceBook } from "../src/hub/push/devices.js";
import { CuePusher, type LiveSession } from "../src/hub/push/pusher.js";
import { raw } from "./helpers-http.js";
import { brief, hexToken, makeApnsKey, setApnsEnv, sleep, startFakeApns, type ApnsKey, type FakeApns } from "./watch-helpers.js";
import { apnsConfig, holdingApns, quiet, testCue } from "./watch-review2-helpers.js";

let fake: FakeApns;
let key: ApnsKey;
let restoreEnv: () => void;
beforeAll(async () => {
  key = makeApnsKey();
  fake = await startFakeApns();
  restoreEnv = setApnsEnv(fake, key);
});
afterAll(async () => {
  restoreEnv();
  await fake.close();
});
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

class HeldWrist extends ReplayWrist {
  held: (() => void)[] = [];
  override async send(req: WristRequest): Promise<WristResult> {
    await new Promise<void>((ok) => this.held.push(ok));
    return super.send(req);
  }
}

describe("review 2: off and on again never revives a cue", { timeout: 40_000 }, () => {
  it("a cue whose Bee to-do was pending through off and on again is published but not pushed", async () => {
    const { startHubServer } = await import("../src/hub/server.js");
    const { demoSetup } = await import("../src/hub/setup.js");
    const { PLUGIN_MODULES, PLUGIN_NAMES } = await import("../src/hub/plugins.js");
    const { createLivePlugin } = await import("../src/hub/live/plugin.js");
    let wrist = null as HeldWrist | null;
    const plugins = PLUGIN_NAMES.map((n) => (n === "live" ? createLivePlugin({ wrist: (ctx) => (wrist = new HeldWrist({ clock: ctx.hub.clock, pace: ctx.pace })) }) : PLUGIN_MODULES[n].create()));
    const s = await startHubServer({ maskTerms: [], port: 0, host: "127.0.0.1", quiet: true, plugins, setup: demoSetup({ pace: 0.01, stateDir: mkdtempSync(join(tmpdir(), "watch-r2-session-")) }), pairToken: "p".repeat(20), mcpToken: "m".repeat(20) });
    cleanups.push(async () => {
      wrist?.held.splice(0).forEach((go) => go());
      await s.close();
      s.setup.stop?.();
    });
    const topics: string[] = [];
    s.setup.hub.on("event", (e: { topic: string }) => topics.push(e.topic));
    const post = (path: string, body: unknown) => raw(s.port, path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const token = hexToken();
    expect((await post("/api/devices", { platform: "watchos", token })).status).toBe(201);
    expect((await post("/api/live/mode", { enabled: true, minutes: 60, by: "test" })).status).toBe(200);
    expect((await post("/api/demo/live", { script: "story" })).status).toBe(202);
    const t0 = Date.now();
    while (!wrist!.held.length && Date.now() - t0 < 20_000) await sleep(10);
    expect(wrist!.held.length, "no cue reached the wrist").toBeGreaterThan(0);
    await sleep(20);
    expect((await post("/api/live/mode", { enabled: false, by: "test" })).status).toBe(200);
    await sleep(20);
    expect((await post("/api/live/mode", { enabled: true, minutes: 60, by: "test" })).status).toBe(200);
    wrist!.held.splice(0).forEach((go) => go());
    const t1 = Date.now();
    while (!topics.includes("nudge.sent") && Date.now() - t1 < 5000) await sleep(10);
    expect(topics).toContain("nudge.sent");
    await sleep(1000);
    expect(fake.requests.filter((r) => r.token === token), brief(fake.requests)).toHaveLength(0);
  });

  it("a send waiting for its turn, and a retry, are dropped once the session changes", async () => {
    const apns = await holdingApns();
    const sender = new ApnsSender(apnsConfig(apns.url));
    cleanups.push(() => sender.close(), apns.close);
    const devices = new DeviceBook(null);
    const prefs = new CuePrefsBook(null);
    devices.add("watchos", hexToken());
    devices.add("ios", hexToken());
    let session: LiveSession = { id: 1, since: Date.now() - 1000 };
    const pusher = new CuePusher({ sender, devices, prefs, clock: Date.now, log: quiet, concurrency: 1, liveSession: () => session });
    const done = pusher.cue(testCue());
    expect(await apns.waitFor(1)).toBe(1);
    // Off and on again: a new session, on.
    session = { id: 2, since: Date.now() };
    apns.answer(apns.held[0]!, 403, { reason: "ExpiredProviderToken" });
    await done;
    await sleep(100);
    expect(apns.held, "a retry or the waiting send went out in the new session").toHaveLength(1);
  });
});
