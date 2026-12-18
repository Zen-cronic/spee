// Final review, item 3: live coaching that ran out ends its session even when it is turned on
// again before its expiry timer runs, so a cue held from the expired session is never pushed.
// A demo hub with a held replay wrist, a fake Date and a fake APNs; nothing reaches Apple.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { raw } from "./helpers-http.js";
import { brief, hexToken, makeApnsKey, setApnsEnv, sleep, startFakeApns, type ApnsKey, type FakeApns } from "./watch-helpers.js";
import { HeldWrist } from "./watch-final-helpers.js";

let fake: FakeApns;
let key: ApnsKey;
let restoreEnv: () => void;
const stops: (() => Promise<void>)[] = [];
beforeAll(async () => {
  key = makeApnsKey();
  fake = await startFakeApns();
  restoreEnv = setApnsEnv(fake, key);
});
afterEach(async () => {
  for (const s of stops.splice(0)) await s();
  vi.useRealTimers();
});
afterAll(async () => {
  restoreEnv();
  await fake.close();
});

describe("final: an expired session's held cue", { timeout: 40_000 }, () => {
  it("on for 1 minute, a cue held at the wrist, on again after it ran out: nothing is pushed", async () => {
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true, now: Date.now() });
    const { startHubServer } = await import("../src/hub/server.js");
    const { demoSetup } = await import("../src/hub/setup.js");
    const { PLUGIN_MODULES, PLUGIN_NAMES } = await import("../src/hub/plugins.js");
    const { createLivePlugin } = await import("../src/hub/live/plugin.js");
    let wrist = null as HeldWrist | null;
    const plugins = PLUGIN_NAMES.map((n) => (n === "live" ? createLivePlugin({ wrist: (ctx) => (wrist = new HeldWrist({ clock: ctx.hub.clock, pace: ctx.pace })) }) : PLUGIN_MODULES[n].create()));
    const s = await startHubServer({ maskTerms: [], port: 0, host: "127.0.0.1", quiet: true, plugins, setup: demoSetup({ pace: 0.01, stateDir: mkdtempSync(join(tmpdir(), "watch-final-expiry-")) }), pairToken: "p".repeat(20), mcpToken: "m".repeat(20) });
    stops.push(async () => {
      wrist?.held.splice(0).forEach((go) => go());
      await s.close();
      s.setup.stop?.();
    });
    const topics: string[] = [];
    s.setup.hub.on("event", (e: { topic: string }) => topics.push(e.topic));
    const post = (path: string, body: unknown) => raw(s.port, path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const token = hexToken();
    expect((await post("/api/devices", { platform: "watchos", token })).status).toBe(201);
    expect((await post("/api/live/mode", { enabled: true, minutes: 1, by: "test" })).status).toBe(200);
    expect((await post("/api/demo/live", { script: "story" })).status).toBe(202);
    const t0 = Date.now();
    while (!wrist!.held.length && Date.now() - t0 < 20_000) await sleep(10);
    expect(wrist!.held.length, "no cue reached the wrist").toBeGreaterThan(0);
    // The minute runs out; the expiry timer (a real timer) has not run yet.
    vi.setSystemTime(Date.now() + 61_000);
    expect((await post("/api/live/mode", { enabled: true, minutes: 60, by: "test" })).status).toBe(200);
    wrist!.held.splice(0).forEach((go) => go());
    const t1 = Date.now();
    while (!topics.includes("nudge.sent") && Date.now() - t1 < 5000) await sleep(10);
    expect(topics).toContain("nudge.sent");
    await sleep(800);
    expect(fake.requests.filter((r) => r.token === token), brief(fake.requests)).toHaveLength(0);
  });
});
