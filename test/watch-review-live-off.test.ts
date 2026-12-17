// Regression test after review (R5: with live coaching off, nothing is sent): a cue decided while
// live coaching was on is not pushed when live coaching is turned off while its Bee to-do is still
// pending. The demo hub's replay wrist is held open by the test, so the switch lands exactly in
// that window. A fake APNs on loopback and a throwaway key: nothing reaches Apple. Synthetic data.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ReplayWrist, type WristRequest, type WristResult } from "../src/hub/live/wrist.js";
import { raw } from "./helpers-http.js";
import { brief, hexToken, makeApnsKey, setApnsEnv, sleep, startFakeApns, type ApnsKey, type FakeApns } from "./watch-helpers.js";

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

/** The demo replay wrist, except each to-do waits until the test lets it through. */
class HeldWrist extends ReplayWrist {
  held: (() => void)[] = [];
  override async send(req: WristRequest): Promise<WristResult> {
    await new Promise<void>((ok) => this.held.push(ok));
    return super.send(req);
  }
}

describe("review: live coaching turned off while a cue's Bee to-do is pending", { timeout: 40_000 }, () => {
  it("the cue is still published, and nothing is pushed", async () => {
    const { startHubServer } = await import("../src/hub/server.js");
    const { demoSetup } = await import("../src/hub/setup.js");
    const { PLUGIN_MODULES, PLUGIN_NAMES } = await import("../src/hub/plugins.js");
    const { createLivePlugin } = await import("../src/hub/live/plugin.js");
    let wrist = null as HeldWrist | null;
    const plugins = PLUGIN_NAMES.map((n) => (n === "live" ? createLivePlugin({ wrist: (ctx) => (wrist = new HeldWrist({ clock: ctx.hub.clock, pace: ctx.pace })) }) : PLUGIN_MODULES[n].create()));
    const s = await startHubServer({ maskTerms: [], port: 0, host: "127.0.0.1", quiet: true, plugins, setup: demoSetup({ pace: 0.01, stateDir: mkdtempSync(join(tmpdir(), "watch-live-off-")) }), pairToken: "p".repeat(20), mcpToken: "m".repeat(20) });
    const topics: string[] = [];
    s.setup.hub.on("event", (e: { topic: string }) => topics.push(e.topic));
    const post = (path: string, body: unknown) => raw(s.port, path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    try {
      const token = hexToken();
      expect((await post("/api/devices", { platform: "watchos", token })).status).toBe(201);
      expect((await post("/api/live/mode", { enabled: true, minutes: 60, by: "test" })).status).toBe(200);
      expect((await post("/api/demo/live", { script: "story" })).status).toBe(202);
      // The engine has decided a cue when its to-do reaches the wrist.
      const t0 = Date.now();
      while (!wrist!.held.length && Date.now() - t0 < 20_000) await sleep(10);
      expect(wrist!.held.length, "no cue reached the wrist").toBeGreaterThan(0);
      expect((await post("/api/live/mode", { enabled: false, by: "test" })).status).toBe(200);
      wrist!.held.splice(0).forEach((go) => go());
      const t1 = Date.now();
      while (!topics.includes("nudge.sent") && Date.now() - t1 < 5000) await sleep(10);
      expect(topics, "the decided cue is still published").toContain("nudge.sent");
      await sleep(1000);
      expect(fake.requests.filter((r) => r.token === token), brief(fake.requests)).toHaveLength(0);
    } finally {
      wrist?.held.splice(0).forEach((go) => go());
      await s.close();
      s.setup.stop?.();
    }
  });
});
