// Final close, item 7 (the owner's decision): a cue decided while cues are paused is dropped for
// good. It is never pushed after the pause ends, even when its Bee to-do finishes later. Checked on
// the pusher and through a demo hub with a held replay wrist (the to-do finishes after the pause is
// lifted). A local APNs stand-in; nothing reaches Apple. Synthetic data.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { ApnsSender } from "../src/hub/push/apns.js";
import { CuePrefsBook, DeviceBook } from "../src/hub/push/devices.js";
import { CuePusher } from "../src/hub/push/pusher.js";
import { raw } from "./helpers-http.js";
import { brief, hexToken, makeApnsKey, setApnsEnv, sleep, startFakeApns, type ApnsKey, type FakeApns } from "./watch-helpers.js";
import { apnsConfig } from "./watch-review2-helpers.js";
import { finalCue, HeldWrist, quiet } from "./watch-final-helpers.js";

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

describe("close: a cue decided while paused is dropped for good", { timeout: 40_000 }, () => {
  it("the pusher: decided during a pause, pushed after it ended: nothing goes out; a cue decided after the pause does", async () => {
    const sender = new ApnsSender(apnsConfig(fake.url, key));
    cleanups.push(() => sender.close());
    const devices = new DeviceBook(null);
    const token = hexToken();
    devices.add("watchos", token);
    const prefs = new CuePrefsBook(null);
    const logs: { e: string; d?: Record<string, unknown> }[] = [];
    const pusher = new CuePusher({ sender, devices, prefs, clock: Date.now, log: (e, d) => void logs.push({ e, d }) });
    prefs.pause(5, Date.now());
    pusher.decided("ndg_paused");
    prefs.pause(0, Date.now()); // the pause is lifted before the to-do finishes
    await pusher.cue(finalCue("ndg_paused"));
    pusher.decided("ndg_after");
    await pusher.cue(finalCue("ndg_after"));
    const mine = fake.requests.filter((r) => r.token === token);
    expect(mine.map((r) => (r.body as { cueId?: string } | null)?.cueId), brief(fake.requests)).toEqual(["ndg_after"]);
    expect(logs.find((l) => l.e === "push.held" && l.d?.cueId === "ndg_paused")?.d?.why).toBe("paused");
  });

  it("the hub: paused when the cue is decided, resumed before its Bee to-do finishes: not pushed", async () => {
    const { startHubServer } = await import("../src/hub/server.js");
    const { demoSetup } = await import("../src/hub/setup.js");
    const { PLUGIN_MODULES, PLUGIN_NAMES } = await import("../src/hub/plugins.js");
    const { createLivePlugin } = await import("../src/hub/live/plugin.js");
    let wrist = null as HeldWrist | null;
    const plugins = PLUGIN_NAMES.map((n) => (n === "live" ? createLivePlugin({ wrist: (ctx) => (wrist = new HeldWrist({ clock: ctx.hub.clock, pace: ctx.pace })) }) : PLUGIN_MODULES[n].create()));
    const s = await startHubServer({ maskTerms: [], port: 0, host: "127.0.0.1", quiet: true, plugins, setup: demoSetup({ pace: 0.01, stateDir: mkdtempSync(join(tmpdir(), "watch-close-paused-")) }), pairToken: "p".repeat(20), mcpToken: "m".repeat(20) });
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
    expect((await post("/api/cues/pause", { minutes: 10 })).status).toBe(200);
    expect((await post("/api/demo/live", { script: "story" })).status).toBe(202);
    const t0 = Date.now();
    while (!wrist!.held.length && Date.now() - t0 < 20_000) await sleep(10);
    expect(wrist!.held.length, "no cue reached the wrist").toBeGreaterThan(0);
    expect((await post("/api/cues/pause", { minutes: 0 })).status).toBe(200);
    wrist!.held.splice(0).forEach((go) => go());
    const t1 = Date.now();
    while (!topics.includes("nudge.sent") && Date.now() - t1 < 5000) await sleep(10);
    expect(topics).toContain("nudge.sent");
    await sleep(800);
    expect(fake.requests.filter((r) => r.token === token), brief(fake.requests)).toHaveLength(0);
  });
});
