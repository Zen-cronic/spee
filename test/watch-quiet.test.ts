// R4 quiet by design: pushes follow the hub's cues and never exceed them, POST /api/cues/pause
// silences the Watch and iPhone for the minutes asked, and POST /api/cues/tracks turns English or
// French cues off and on. Acceptance tests written from the spec (2026-12-17), before the feature.
// A demo hub, a fake APNs on loopback and a throwaway key; the pause tests move a fake Date.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { brief, closeAllHubs, makeApnsKey, playScript, register, setApnsEnv, sleep, startFakeApns, startHub, waitForPushes, type ApnsKey, type FakeApns } from "./watch-helpers.js";

let fake: FakeApns;
let key: ApnsKey;
let restoreEnv: () => void;

beforeAll(async () => {
  key = makeApnsKey();
  fake = await startFakeApns();
  restoreEnv = setApnsEnv(fake, key);
});
afterEach(async () => {
  vi.useRealTimers();
  await closeAllHubs();
  fake.requests.length = 0;
});
afterAll(async () => {
  restoreEnv();
  await fake.close();
});

const EVIL = "https://evil.example";
const MIN = 60_000;
const ok = (status: number) => status >= 200 && status < 300;

describe("R4: pushes follow cues, never more", { timeout: 40_000 }, () => {
  it("R4: one request per decided cue; a cue the caps skipped sends nothing", async () => {
    const hub = await startHub();
    const w = await register(hub, "watchos");
    const run = await playScript(hub, "story");
    const skipped = run.events.filter((e) => e.topic === "nudge.skipped").length;
    expect(run.cues.length, "the demo story decided no cue").toBeGreaterThan(0);
    expect(skipped, "the demo story should also skip one cue on the caps").toBeGreaterThan(0);
    await waitForPushes(fake, w.token, run.cues.length);
    await sleep(1500);
    const reqs = fake.requests.filter((r) => r.token === w.token);
    expect(reqs.length, brief(fake.requests)).toBe(run.cues.length);
  });
});

describe("R4: POST /api/cues/pause", { timeout: 40_000 }, () => {
  it("R4: {minutes: 60} is accepted, then a cue sends nothing", async () => {
    const hub = await startHub();
    const w = await register(hub, "watchos");
    const p = await hub.call("POST", "/api/cues/pause", { minutes: 60 });
    expect(ok(p.status), `pause answered ${p.status}`).toBe(true);
    const run = await playScript(hub, "story");
    // The cue is still decided by the hub; only the push is held back.
    expect(run.events.some((e) => e.topic === "conversation.ended")).toBe(true);
    expect(fake.requests.filter((r) => r.token === w.token), brief(fake.requests)).toHaveLength(0);
  });

  it("R4: still silent 59 minutes later (DERIVED: the whole 60 minutes)", async () => {
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true, now: Date.now() });
    const hub = await startHub();
    const w = await register(hub, "watchos");
    expect(ok((await hub.call("POST", "/api/cues/pause", { minutes: 60 })).status)).toBe(true);
    vi.setSystemTime(Date.now() + 59 * MIN);
    const run = await playScript(hub, "story");
    expect(run.cues.length, "the demo story decided no cue").toBeGreaterThan(0);
    expect(fake.requests.filter((r) => r.token === w.token), brief(fake.requests)).toHaveLength(0);
  });

  it("R4: pushes come back after the 60 minutes (DERIVED: the pause ends)", async () => {
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true, now: Date.now() });
    const hub = await startHub();
    const w = await register(hub, "watchos");
    expect(ok((await hub.call("POST", "/api/cues/pause", { minutes: 60 })).status)).toBe(true);
    vi.setSystemTime(Date.now() + 61 * MIN);
    const run = await playScript(hub, "story");
    expect(run.cues.length, "the demo story decided no cue").toBeGreaterThan(0);
    const reqs = await waitForPushes(fake, w.token, run.cues.length);
    expect(reqs.length, brief(fake.requests)).toBe(run.cues.length);
  });

  it("R4: a bad pause body answers 400 and pauses nothing (DERIVED)", async () => {
    const hub = await startHub();
    const w = await register(hub, "watchos");
    for (const [what, body] of [
      ["empty object", {}],
      ["minutes as a string", { minutes: "60" }],
      ["negative minutes", { minutes: -5 }],
      ["minutes not a number", { minutes: null }],
      ["not JSON", "minutes=60"],
    ] as [string, unknown][]) {
      expect((await hub.call("POST", "/api/cues/pause", body)).status, what).toBe(400);
    }
    const run = await playScript(hub, "story");
    expect(run.cues.length, "the demo story decided no cue").toBeGreaterThan(0);
    expect((await waitForPushes(fake, w.token, 1)).length, brief(fake.requests)).toBe(run.cues.length);
  });

  it("R4: a foreign Origin cannot pause (DERIVED: same gate as the other state-changing routes)", async () => {
    const hub = await startHub();
    await register(hub, "watchos");
    expect((await hub.call("POST", "/api/cues/pause", { minutes: 60 }, { origin: EVIL })).status).toBe(403);
  });
});

describe("R4: POST /api/cues/tracks", { timeout: 40_000 }, () => {
  it("R4: English off: an English cue sends nothing", async () => {
    const hub = await startHub();
    const w = await register(hub, "watchos");
    const t = await hub.call("POST", "/api/cues/tracks", { en: false, fr: true });
    expect(ok(t.status), `tracks answered ${t.status}`).toBe(true);
    const run = await playScript(hub, "story");
    expect(run.cues.length, "the demo story decided no cue").toBeGreaterThan(0);
    expect(fake.requests.filter((r) => r.token === w.token), brief(fake.requests)).toHaveLength(0);
  });

  it("R4: French off: a French cue sends nothing", async () => {
    const hub = await startHub();
    const w = await register(hub, "watchos");
    const t = await hub.call("POST", "/api/cues/tracks", { en: true, fr: false });
    expect(ok(t.status), `tracks answered ${t.status}`).toBe(true);
    const run = await playScript(hub, "french");
    expect(run.cues.length, "the French demo decided no cue").toBeGreaterThan(0);
    expect(fake.requests.filter((r) => r.token === w.token), brief(fake.requests)).toHaveLength(0);
  });

  it("R4: French off leaves English cues on (DERIVED: one track at a time)", async () => {
    const hub = await startHub();
    const w = await register(hub, "watchos");
    expect(ok((await hub.call("POST", "/api/cues/tracks", { en: true, fr: false })).status)).toBe(true);
    const run = await playScript(hub, "story");
    expect(run.cues.length, "the demo story decided no cue").toBeGreaterThan(0);
    expect((await waitForPushes(fake, w.token, run.cues.length)).length, brief(fake.requests)).toBe(run.cues.length);
  });

  it("R4: English off then on again: the English cue is pushed", async () => {
    const hub = await startHub();
    const w = await register(hub, "watchos");
    expect(ok((await hub.call("POST", "/api/cues/tracks", { en: false, fr: true })).status)).toBe(true);
    expect(ok((await hub.call("POST", "/api/cues/tracks", { en: true, fr: true })).status)).toBe(true);
    const run = await playScript(hub, "story");
    expect(run.cues.length, "the demo story decided no cue").toBeGreaterThan(0);
    expect((await waitForPushes(fake, w.token, run.cues.length)).length, brief(fake.requests)).toBe(run.cues.length);
  });

  it("R4: a bad tracks body answers 400 and changes nothing (DERIVED)", async () => {
    const hub = await startHub();
    const w = await register(hub, "watchos");
    for (const [what, body] of [
      ["en as a string", { en: "off", fr: true }],
      ["fr as a number", { en: true, fr: 0 }],
      ["null body", null],
      ["not JSON", "en=false"],
    ] as [string, unknown][]) {
      expect((await hub.call("POST", "/api/cues/tracks", body)).status, what).toBe(400);
    }
    const run = await playScript(hub, "story");
    expect(run.cues.length, "the demo story decided no cue").toBeGreaterThan(0);
    expect((await waitForPushes(fake, w.token, 1)).length, brief(fake.requests)).toBe(run.cues.length);
  });

  it("R4: a foreign Origin cannot change the tracks (DERIVED: same gate)", async () => {
    const hub = await startHub();
    await register(hub, "watchos");
    expect((await hub.call("POST", "/api/cues/tracks", { en: false, fr: false }, { origin: EVIL })).status).toBe(403);
  });
});
