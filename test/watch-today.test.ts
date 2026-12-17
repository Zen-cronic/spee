// R3 (hub side): GET /api/watch/today answers today's drill lines for the Watch, English and
// French, as {items: [{id, track, line, status}]}, with no transcripts and no other speakers'
// words. Acceptance tests written from the spec (2026-12-17), before the feature. Demo hub,
// synthetic data only.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { DEMO_SCRIPTS, PLANTED_OTHER_MARKER } from "../src/hub/live/demoScripts.js";
import { closeAllHubs, makeApnsKey, playScript, setApnsEnv, startFakeApns, startHub, type ApnsKey, type FakeApns } from "./watch-helpers.js";

let fake: FakeApns;
let key: ApnsKey;
let restoreEnv: () => void;

beforeAll(async () => {
  key = makeApnsKey();
  fake = await startFakeApns();
  restoreEnv = setApnsEnv(fake, key);
});
afterEach(async () => {
  await closeAllHubs();
});
afterAll(async () => {
  restoreEnv();
  await fake.close();
});

const EVIL = "https://evil.example";

describe("R3: GET /api/watch/today", { timeout: 40_000 }, () => {
  it("R3: answers 200 {items: [{id, track, line, status}]}", async () => {
    const hub = await startHub();
    const r = await hub.call("GET", "/api/watch/today");
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body?.items), "items is not a list").toBe(true);
    expect(r.body.items.length).toBeGreaterThan(0);
    for (const it of r.body.items) {
      expect(it).toMatchObject({ id: expect.any(String), line: expect.any(String), status: expect.any(String) });
      expect(["en", "fr"]).toContain(it.track);
      expect(it.id.length).toBeGreaterThan(0);
      expect(it.line.trim().length).toBeGreaterThan(0);
    }
  });

  it("R3: holds both English and French lines", async () => {
    const hub = await startHub();
    const r = await hub.call("GET", "/api/watch/today");
    expect(r.status).toBe(200);
    const tracks = new Set((r.body?.items ?? []).map((i: any) => i.track));
    expect([...tracks].sort()).toEqual(["en", "fr"]);
  });

  it("R3: ids are unique (DERIVED)", async () => {
    const hub = await startHub();
    const r = await hub.call("GET", "/api/watch/today");
    expect(r.status).toBe(200);
    const ids = (r.body?.items ?? []).map((i: any) => i.id);
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("R3: each item has only id, track, line and status; the answer has only items (DERIVED: no transcript fields)", async () => {
    const hub = await startHub();
    const r = await hub.call("GET", "/api/watch/today");
    expect(r.status).toBe(200);
    expect(Object.keys(r.body ?? {})).toEqual(["items"]);
    for (const it of r.body.items) expect(Object.keys(it).sort()).toEqual(["id", "line", "status", "track"]);
  });

  it("R3: no transcripts or other speakers' words, even after a conversation", async () => {
    const hub = await startHub();
    await playScript(hub, "story");
    await playScript(hub, "french");
    const r = await hub.call("GET", "/api/watch/today");
    expect(r.status).toBe(200);
    expect(r.text.includes(PLANTED_OTHER_MARKER), "planted other-speaker marker").toBe(false);
    for (const name of ["story", "french"] as const) {
      const others = (DEMO_SCRIPTS[name].lines as { who: string; text: string }[]).filter((l) => l.who !== "wearer").map((l) => l.text);
      for (const line of others) expect(r.text.includes(line), `another speaker's line from the ${name} demo`).toBe(false);
    }
  });

  it("R3: a foreign Origin gets 403 (DERIVED: the hub's gate for /api)", async () => {
    const hub = await startHub();
    expect((await hub.call("GET", "/api/watch/today")).status).toBe(200);
    expect((await hub.call("GET", "/api/watch/today", undefined, { origin: EVIL })).status).toBe(403);
  });
});
