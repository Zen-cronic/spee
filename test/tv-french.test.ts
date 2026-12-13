// The French tab (TV) and the French section (phone): the words both screens show
// (tv/web/src/mirror/french.ts), on the synthetic demo French week, its thin week ("too little data")
// and with numbers hidden; and the demo hub serving that week without moving an English number.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildFrenchSessions, buildSessions, DEMO_EPOCH, DEMO_TZ, FRENCH_THIS_WEEK_CLASS } from "../src/hub/demoData.js";
import { frenchReport, hideNumbers, type FrenchReport } from "../src/hub/frenchStats.js";
import { startHubServer, type HubServer } from "../src/hub/server.js";
import { demoSetup } from "../src/hub/setup.js";
import { COMPARE_WORDS, frenchModel, type FrenchIn } from "../tv/web/src/mirror/french.js";
import { frenchHueClass } from "../web/phone/src/frenchView.js";

// The hub's report is what the screens read (a tsc error here if the shapes drift apart).
const fits = (r: FrenchReport & { numbersHidden: boolean }): FrenchIn => r;
const demoReport = () => frenchReport(buildFrenchSessions(), { nowMs: DEMO_EPOCH, tz: DEMO_TZ, synthetic: true });
const thinReport = () => frenchReport(buildFrenchSessions().filter((s) => s.id !== FRENCH_THIS_WEEK_CLASS), { nowMs: DEMO_EPOCH, tz: DEMO_TZ, synthetic: true });
const demoWeek = () => fits({ ...demoReport(), numbersHidden: false });
const thinWeek = () => fits({ ...thinReport(), numbersHidden: false });

describe("the demo French week", () => {
  it("is synthetic French only, and compares this week's class with the usual in French class", () => {
    const ss = buildFrenchSessions();
    expect(ss.every((s) => s.synthetic && s.lines.every((l) => l.dom === "fr"))).toBe(true);
    const r = demoWeek();
    expect(r.status).toBe("ok");
    expect(r.week.setting).toBe("class");
    expect(Object.fromEntries(r.week.habits.map((h) => [h.key, h.compare]))).toEqual({ "fr:fillers": "lower", "fr:unsure": "about the same", "fr:restart": "about the same", "fr:english": "higher" });
    expect(r.week.pace.status).toBe("ok");
  });
  it("without this week's class evening, says too little data and how many words it still needs", () => {
    const r = thinWeek();
    expect(r.status).toBe("too little data");
    expect(r.week.wordsNeeded).toBe(r.minWords - r.week.words);
    expect(r.week.wordsNeeded).toBeGreaterThan(0);
    expect(r.week.habits.every((h) => h.compare === "too little data")).toBe(true);
  });
  it("shares no session with the English demo, so no English number moves", () => {
    const en = new Set(buildSessions().map((s) => s.id));
    expect(buildFrenchSessions().some((s) => en.has(s.id))).toBe(false);
  });
});

describe("the French words on screen", () => {
  it("a compared week: the comparison in words, and only the hub's numbers beside it", () => {
    const r = demoWeek();
    const m = frenchModel(r);
    expect(m.enough).toBe(true);
    expect(m.headline).toBe("Fewer French fillers, more English words than your usual");
    expect(m.setting).toBe("Mostly in French class");
    expect(m.basis).toBe("Compared with your usual in French class");
    expect(m.words).toBe(String(r.week.words));
    expect(m.pace).toBe(String(r.week.pace.wpm));
    expect(m.needed).toBeNull();
    const fillers = m.rows.find((x) => x.key === "fr:fillers")!;
    expect(fillers.word).toBe("Lower than your usual");
    expect(fillers.tone).toBe("good");
    expect(fillers.now).toBe((Math.round(r.week.habits[0]!.per100 * 10) / 10).toFixed(1));
    expect(fillers.examples).toBe("such as euh, ben, bah");
    expect(m.rows.find((x) => x.key === "fr:english")!.tone).toBe("bad");
    expect(m.rows.find((x) => x.key === "fr:unsure")!.word).toBe("About the same");
    expect(m.note).not.toMatch(/\.json|prereg|pre-registered/);
  });
  it("a thin week: says so, with the words still needed, and no rate", () => {
    const r = thinWeek();
    const m = frenchModel(r);
    expect(m.enough).toBe(false);
    expect(m.needed).toBe(String(r.week.wordsNeeded));
    expect(m.soFar).toBe(`So far ${r.week.words} of the ${r.minWords} French words a comparison needs`);
    expect(m.words).toBeNull();
    expect(m.basis).toBeNull();
    expect(m.rows.every((x) => x.word === COMPARE_WORDS["too little data"] && x.now === "–")).toBe(true);
  });
  it("numbers hidden: no digit anywhere, only the words", () => {
    for (const r of [demoReport(), thinReport()]) {
      const m = frenchModel(fits(hideNumbers(r)));
      expect(m.hidden).toBe(true);
      expect(JSON.stringify(m)).not.toMatch(/\d/);
      expect(m.rows.every((x) => x.now === null && x.usual === null)).toBe(true);
    }
    expect(frenchModel(fits(hideNumbers(thinReport()))).neededLabel).toBe("Too little French this week to compare with your usual");
  });
  it("each French habit takes its English twin's hue on the TV and the phone", () => {
    // theme.ts imports react-native, so read its French lines as text
    const theme = readFileSync("tv/web/src/theme.ts", "utf8");
    for (const [fr, en] of [["fr:fillers", "fillers"], ["fr:unsure", "hedges"], ["fr:restart", "restart"], ["fr:english", "vague"]]) expect(theme).toContain(`HABIT_HUE['${fr}'] = HABIT_HUE.${en}!;`);
    expect(["fr:fillers", "fr:unsure", "fr:restart", "fr:english"].map(frenchHueClass)).toEqual(["hue-fillers", "hue-hedges", "hue-restart", "hue-vague"]);
  });
});

describe("GET /api/french on the demo hub", () => {
  let s: HubServer;
  const get = async (p: string) => (await fetch(s.url + p)).json() as Promise<any>;
  beforeAll(async () => {
    s = await startHubServer({ maskTerms: [], port: 0, host: "127.0.0.1", quiet: true, setup: demoSetup({ pace: 0.01, stateDir: mkdtempSync(join(tmpdir(), "hub-fr-")) }) });
  });
  afterAll(async () => {
    await s.close();
  });
  it("serves the compared demo week, follows hide my numbers, and keeps the English stats to English sessions", async () => {
    const fr = await get("/api/french");
    expect(fr.status).toBe("ok");
    expect(fr.synthetic).toBe(true);
    expect(fr.numbersHidden).toBe(false);
    const stats = await get("/api/stats?range=all");
    expect(stats.sessions.some((x: { id: string }) => x.id.startsWith("demo-fr-"))).toBe(false);
    await fetch(s.url + "/api/display", { method: "POST", body: JSON.stringify({ hideNumbers: true }) });
    const hidden = await get("/api/french");
    expect(hidden.numbersHidden).toBe(true);
    expect(hidden.week.words).toBe(0);
    expect((await get("/api/display")).hideNumbers).toBe(true);
  });
});
