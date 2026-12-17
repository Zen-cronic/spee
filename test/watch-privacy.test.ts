// R5 private by default: a push body carries only the cue text (and optionally the track and a cue
// id), never transcript text, other speakers' words or Bee ids; with live coaching off nothing is
// sent. Acceptance tests written from the spec (2026-12-17), before the feature. The demo scripts
// are synthetic and include a planted other-speaker line that must never leave the hub.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { DEMO_SCRIPTS, PLANTED_OTHER_MARKER } from "../src/hub/live/demoScripts.js";
import { brief, closeAllHubs, makeApnsKey, playScript, pushText, register, setApnsEnv, startFakeApns, startHub, stringLeaves, waitForPushes, type ApnsKey, type FakeApns } from "./watch-helpers.js";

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
  fake.requests.length = 0;
});
afterAll(async () => {
  restoreEnv();
  await fake.close();
});

type ScriptName = "story" | "french";
const scriptLines = (name: ScriptName) => (DEMO_SCRIPTS[name].lines as { who: string; text: string }[]).map((l) => l.text);
const otherLines = (name: ScriptName) => (DEMO_SCRIPTS[name].lines as { who: string; text: string }[]).filter((l) => l.who !== "wearer").map((l) => l.text);

/** Runs a script with one Watch registered and returns the push bodies with the cue texts. */
async function pushesFor(name: ScriptName) {
  const hub = await startHub();
  const w = await register(hub, "watchos");
  const run = await playScript(hub, name);
  if (run.cues.length === 0) throw new Error(`the ${name} demo decided no cue`);
  const reqs = await waitForPushes(fake, w.token, run.cues.length);
  return { run, reqs, all: [...fake.requests] };
}

/**
 * The only strings a push body may hold: the cue text itself (without the Bee to-do "[coach] " tag), the track ("en"/"fr"), and short
 * id-like or setting values with no spaces (a cue id, a sound name). Anything with a space that is
 * not the cue text is a sentence from somewhere else.
 */
function strangers(body: unknown, cueText: string, conversationId: string) {
  return stringLeaves(body).filter(({ path, value }) => {
    if (value === pushText(cueText) && path === "aps.alert.body") return false;
    if (value.includes(conversationId)) return true;
    if (/\s/.test(value)) return true;
    if (value.length > 64) return true;
    return false;
  });
}

describe("R5: an English push carries only the cue", { timeout: 40_000 }, () => {
  it("R5: every string in the body is the cue text, a track or a short id", async () => {
    const { run, reqs, all } = await pushesFor("story");
    expect(reqs.length, brief(all)).toBe(run.cues.length);
    reqs.forEach((r, i) => {
      const bad = strangers(r.body, run.cues[i]!.text, run.conversationId);
      expect(bad.map((b) => b.path), "unexpected text in the push body").toEqual([]);
    });
  });

  it("R5: never transcript text, the planted other-speaker line, or the Bee conversation id", async () => {
    const { run, reqs, all } = await pushesFor("story");
    expect(reqs.length, brief(all)).toBeGreaterThan(0);
    for (const r of reqs) {
      expect(r.bodyText.includes(PLANTED_OTHER_MARKER), "planted marker in the push").toBe(false);
      expect(r.bodyText.includes(run.conversationId), "Bee conversation id in the push").toBe(false);
      for (const line of scriptLines("story")) expect(r.bodyText.includes(line), "a transcript line is in the push").toBe(false);
    }
  });

  it("R5: the optional track, when present, is \"en\" for an English cue (DERIVED)", async () => {
    const { reqs, all } = await pushesFor("story");
    expect(reqs.length, brief(all)).toBeGreaterThan(0);
    for (const r of reqs) if (r.body && "track" in r.body) expect(r.body.track).toBe("en");
  });

  it("R5: no request carries transcript text in its headers either (DERIVED)", async () => {
    const { reqs, all } = await pushesFor("story");
    expect(reqs.length, brief(all)).toBeGreaterThan(0);
    for (const r of reqs) {
      const headers = JSON.stringify(r.headers);
      expect(headers.includes(PLANTED_OTHER_MARKER)).toBe(false);
      for (const line of otherLines("story")) expect(headers.includes(line)).toBe(false);
    }
  });
});

describe("R5: a French push carries only the cue", { timeout: 40_000 }, () => {
  it("R5: every string in the body is the cue text, a track or a short id; never another speaker's words", async () => {
    const { run, reqs, all } = await pushesFor("french");
    expect(reqs.length, brief(all)).toBe(run.cues.length);
    reqs.forEach((r, i) => {
      expect(strangers(r.body, run.cues[i]!.text, run.conversationId).map((b) => b.path), "unexpected text in the push body").toEqual([]);
      for (const line of scriptLines("french")) expect(r.bodyText.includes(line), "a transcript line is in the push").toBe(false);
      if (r.body && "track" in r.body) expect(r.body.track).toBe("fr"); // DERIVED
    });
  });
});

describe("R5: live coaching off", { timeout: 40_000 }, () => {
  it("R5: with live coaching off, nothing is sent to a registered device", async () => {
    const hub = await startHub();
    const w = await register(hub, "watchos");
    const live = await hub.call("GET", "/api/live");
    expect(live.body?.mode?.enabled, "live coaching should be off by default").toBe(false);
    const run = await playScript(hub, "story", { live: false });
    expect(run.events.some((e) => e.topic === "conversation.ended")).toBe(true);
    expect(fake.requests.filter((r) => r.token === w.token), brief(fake.requests)).toHaveLength(0);
  });

  it("R5: turning live coaching off again stops the pushes (DERIVED)", async () => {
    const hub = await startHub();
    const w = await register(hub, "ios");
    expect((await hub.call("POST", "/api/live/mode", { enabled: true, minutes: 60 })).status).toBe(200);
    expect((await hub.call("POST", "/api/live/mode", { enabled: false })).status).toBe(200);
    await playScript(hub, "french", { live: false });
    expect(fake.requests.filter((r) => r.token === w.token), brief(fake.requests)).toHaveLength(0);
  });
});
