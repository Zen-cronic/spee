// Feedback on your French while you use it: French counts in the live window, the three fr-* rules
// against the usual French, their wrist text, the shared caps, the French recap and "too little
// data", the demo French script end to end, and English cues unchanged. Every line is synthetic.
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BeeLine } from "../src/hub/bee.js";
import { FRENCH_NUDGE_RULES, WRIST_TEXT_MAX, type LiveFrench, type LiveFrenchUsual } from "../src/hub/contract.js";
import type { HubEvent } from "../src/hub/core.js";
import { frenchUsual } from "../src/hub/live/baseline.js";
import { DEMO_SCRIPTS, predictedSteps, scheduleScript } from "../src/hub/live/demoScripts.js";
import type { LiveEngine } from "../src/hub/live/engine.js";
import { FR_LIVE_DEFAULTS, frenchCounts, frenchNudgeText, NO_FRENCH_USUAL } from "../src/hub/live/french.js";
import { composeFrenchRecap, FR_NEXT_TIME } from "../src/hub/live/frenchRecap.js";
import { badModeRequest, createLivePlugin } from "../src/hub/live/plugin.js";
import { LivePolicy } from "../src/hub/live/policy.js";
import { DEFAULT_THRESHOLDS, parseThresholds } from "../src/hub/live/principles.js";
import { firing, nudgeText, windowThresholds } from "../src/hub/live/rules.js";
import { ConversationWindow } from "../src/hub/live/window.js";
import type { PluginCtx } from "../src/hub/plugin.js";
import { demoSetup, type Setup } from "../src/hub/setup.js";
import type { StatSession } from "../src/hub/stats.js";

const T0 = Date.parse("2026-12-15T23:10:00Z"); // a Tuesday, 18:10 in Toronto: French class
const TZ = "America/Toronto";
const TH = windowThresholds(DEFAULT_THRESHOLDS);
const BASE = { hedgesPer100: 1.43, likesPer100: 1.79 };
const ALL_ON = (r: string) => (FRENCH_NUDGE_RULES as readonly string[]).includes(r) || r === "hedge-streak" || r === "like-streak" || r === "monologue";

// Synthetic French about daily life.
const FR_MEETING = "Ce matin, j'ai eu un meeting avec mon équipe au bureau.";
const FR_CHEAP = "Le restaurant était cheap, mais la soupe était bonne.";
const FR_SHOPPING = "Samedi, Solveig m'a montré une boutique, on adore le shopping.";
const FR_FILLERS = "Um, du coup, je prends le métro, uh, vers huit heures.";
const FR_EN_FAIT = "En fait, je préfère partir tôt le samedi.";
const FR_UNSURE = "Je pense que le marché ouvre à neuf heures, peut-être plus tôt.";
const FR_CROIS = "Je crois que la boulangerie ferme tard le jeudi.";
const FR_CLEAN = "Je travaille au café le mardi et le jeudi après les cours.";
const EN_HEDGE = "I guess we could maybe ship the export on Friday.";
const EN_PLAIN = "The billing export finished on Monday and the totals match.";

let uid = 1;
function line(speaker: BeeLine["speaker"], text: string, startS: number, endS: number): BeeLine {
  const words = text.split(/\s+/).filter(Boolean).length;
  return { utteranceId: uid++, conversationUuid: "conv-fr", speaker, ...(speaker === "wearer" ? { text } : {}), words, spokenAt: T0 + startS * 1000, durMs: (endS - startS) * 1000, startS, endS, receivedAt: T0 + endS * 1000 + 5400, resolvedAt: T0 + endS * 1000 + 5900, score: 0.8, drill: false };
}
const usualOf = (o: Partial<LiveFrenchUsual> = {}): LiveFrenchUsual => ({ ...NO_FRENCH_USUAL("class"), source: "setting", words: 2400, englishPer100: 0, fillersPer100: 0, unsurePer100: 0, restartsPer100: 0, ...o });
const ev = (w: ConversationWindow, rule: string, base: object = BASE) => w.analyze(T0, TH, base as never).frenchEvidence.find((e) => e.rule === rule)!;

describe("French counts in the live window", () => {
  it("counts each French line's English words, fillers, unsure words and starting over", () => {
    expect(frenchCounts(FR_MEETING)).toEqual({ english: 1, fillers: 0, unsure: 0, restarts: 0 });
    expect(frenchCounts(FR_FILLERS)).toEqual({ english: 0, fillers: 3, unsure: 0, restarts: 0 });
    expect(frenchCounts(FR_UNSURE)).toEqual({ english: 0, fillers: 0, unsure: 2, restarts: 0 });
    expect(frenchCounts("Je je vais au marché avec Solveig demain matin.")).toEqual({ english: 0, fillers: 0, unsure: 0, restarts: 1 });
    expect(frenchCounts(FR_CLEAN)).toEqual({ english: 0, fillers: 0, unsure: 0, restarts: 0 });
  });
  it("keeps French counts out of the English counts, and the window has no text", () => {
    const w = new ConversationWindow("conv-fr", T0, false);
    w.upsert(line("other", "Le tableau est propre, on peut écrire les verbes.", 0, 3));
    w.upsert(line("wearer", FR_MEETING, 4, 8));
    w.upsert(line("wearer", FR_UNSURE, 9, 14));
    const a = w.analyze(T0, TH, BASE);
    expect(a.window.totals).toEqual({ hedges: 0, likes: 0, fillers: 0, vague: 0, restarts: 0 });
    expect(a.window.skipped.frenchLines).toBe(2);
    expect(a.window.french).toMatchObject({ lines: 2, words: 23, totals: { english: 1, fillers: 0, unsure: 2, restarts: 0 }, recent: { windowMs: 120_000, english: 1, unsure: 2 } });
    expect(a.window.french!.rules.map((r) => r.rule)).toEqual([...FRENCH_NUDGE_RULES]);
    const strings: string[] = [];
    JSON.stringify(a.window, (_k, v) => (typeof v === "string" && strings.push(v), v));
    expect(strings.every((s) => /^(conv-fr|en|fr|mixed|hedge-streak|like-streak|monologue|fast-rate|fr-english-streak|fr-filler-streak|fr-unsure-streak|class|volunteering|practice|casual|setting|all|none|count|ms|wpm)$/.test(s)), strings.join("|")).toBe(true);
  });
  it("English counts and evidence are unchanged by French lines, and an English-only window has no french field", () => {
    const en = new ConversationWindow("conv-fr", T0, false);
    const mixed = new ConversationWindow("conv-fr", T0, false);
    const lines: [string, number, number][] = [
      [EN_HEDGE, 0, 4],
      [EN_PLAIN, 5, 9],
      [EN_HEDGE, 30, 34],
    ];
    for (const [t, s, e] of lines) {
      en.upsert(line("wearer", t, s, e));
      mixed.upsert(line("wearer", t, s, e));
    }
    mixed.upsert(line("wearer", FR_UNSURE, 60, 65));
    mixed.upsert(line("wearer", FR_FILLERS, 66, 70));
    const a = en.analyze(T0, TH, BASE);
    const b = mixed.analyze(T0, TH, BASE);
    expect("french" in a.window).toBe(false);
    expect(b.window.totals).toEqual(a.window.totals);
    expect(b.window.recent).toEqual(a.window.recent);
    const streaks = (x: typeof a) => x.evidence.filter((e) => e.rule === "hedge-streak" || e.rule === "like-streak" || e.rule === "fast-rate");
    expect(streaks(b)).toEqual(streaks(a));
    expect(a.evidence.map((e) => e.rule)).toEqual(["hedge-streak", "like-streak", "monologue", "fast-rate"]);
    expect(a.window.rules.map((r) => r.rule)).toEqual(["hedge-streak", "like-streak", "monologue", "fast-rate"]);
    // French unsure words never feed the English hedge streak, and English hedges never feed the French one
    expect(ev(mixed, "fr-unsure-streak").value).toBe(2);
    expect(b.evidence.find((e) => e.rule === "hedge-streak")!.value).toBe(4);
  });
});

describe("the French rules", () => {
  it("fr-english-streak: fires at the floor of 3 English words in 2 min with no usual, once per streak", () => {
    const w = new ConversationWindow("conv-fr", T0, false);
    w.upsert(line("wearer", FR_MEETING, 0, 4));
    w.upsert(line("wearer", FR_CHEAP, 10, 14));
    expect(ev(w, "fr-english-streak")).toMatchObject({ value: 2, threshold: 3, over: false, expected: null });
    w.upsert(line("wearer", FR_SHOPPING, 20, 24));
    let a = w.analyze(T0, TH, BASE);
    expect(firing(a.frenchEvidence, ALL_ON).map((e) => e.rule)).toEqual(["fr-english-streak"]);
    expect(a.frenchEvidence[0]).toMatchObject({ value: 3, threshold: 3, unit: "count", over: true, windowMs: 120_000, fresh: true });
    w.consume("fr-english-streak", a);
    a = w.analyze(T0, TH, BASE);
    expect(firing(a.frenchEvidence, ALL_ON)).toHaveLength(0); // the same streak never fires twice
    w.upsert(line("wearer", FR_MEETING, 30, 34));
    expect(ev(w, "fr-english-streak").value).toBe(1); // only lines after the last firing count
  });
  it("lines older than the rule's window drop out", () => {
    const w = new ConversationWindow("conv-fr", T0, false);
    w.upsert(line("wearer", FR_MEETING, 0, 4));
    w.upsert(line("wearer", FR_CHEAP, 10, 14));
    w.upsert(line("wearer", FR_SHOPPING, 140, 144));
    expect(ev(w, "fr-english-streak")).toMatchObject({ value: 1, over: false }); // only the last line is inside 120 s
  });
  it("against the usual French: threshold = max(floor, 2 x expected)", () => {
    const w = new ConversationWindow("conv-fr", T0, false);
    for (let i = 0; i < 4; i++) w.upsert(line("wearer", FR_MEETING, i * 10, i * 10 + 4)); // 4 English words in 44 French words
    const usual = { ...BASE, french: usualOf({ englishPer100: 5 }) };
    expect(ev(w, "fr-english-streak", usual)).toMatchObject({ value: 4, expected: 2.2, threshold: 4.4, over: false });
    const low = { ...BASE, french: usualOf({ englishPer100: 1 }) };
    expect(ev(w, "fr-english-streak", low)).toMatchObject({ value: 4, expected: 0.44, threshold: 3, over: true });
  });
  it("fr-filler-streak fires at 4 French fillers; fr-unsure-streak at 3 French unsure words", () => {
    const w = new ConversationWindow("conv-fr", T0, false);
    w.upsert(line("wearer", FR_FILLERS, 0, 4));
    expect(ev(w, "fr-filler-streak")).toMatchObject({ value: 3, threshold: 4, over: false });
    w.upsert(line("wearer", FR_EN_FAIT, 5, 8));
    expect(ev(w, "fr-filler-streak")).toMatchObject({ value: 4, threshold: 4, over: true });
    w.upsert(line("wearer", FR_UNSURE, 10, 15));
    expect(ev(w, "fr-unsure-streak")).toMatchObject({ value: 2, threshold: 3, over: false });
    w.upsert(line("wearer", FR_CROIS, 16, 20));
    expect(ev(w, "fr-unsure-streak")).toMatchObject({ value: 3, threshold: 3, over: true });
    expect(firing(w.analyze(T0, TH, BASE).frenchEvidence, ALL_ON).map((e) => e.rule)).toEqual(["fr-filler-streak", "fr-unsure-streak"]);
  });
  it("a disabled French rule never fires", () => {
    const w = new ConversationWindow("conv-fr", T0, false);
    for (const [t, s] of [[FR_MEETING, 0], [FR_CHEAP, 10], [FR_SHOPPING, 20]] as const) w.upsert(line("wearer", t, s, s + 4));
    expect(firing(w.analyze(T0, TH, BASE).frenchEvidence, (r) => r !== "fr-english-streak")).toHaveLength(0);
  });
  it("thresholds come from the principles' french block; a file without one gets the defaults", () => {
    const block = (o: object) => "```json\n" + JSON.stringify({ ...DEFAULT_THRESHOLDS, french: undefined, ...o }) + "\n```";
    expect(parseThresholds(block({}))!.french).toEqual(FR_LIVE_DEFAULTS);
    const custom = { nudge: false, english: { streakMin: 5, windowMs: 60_000, expectedMultiplier: 3 }, fillers: { streakMin: 6, windowMs: 120_000, expectedMultiplier: 2 }, unsure: { streakMin: 4, windowMs: 120_000, expectedMultiplier: 2 }, recapMinWords: 80 };
    expect(parseThresholds(block({ french: custom }))!.french).toEqual(custom);
    expect(windowThresholds(parseThresholds(block({ french: custom }))!).french).toEqual(custom);
    expect(parseThresholds(block({ french: { ...custom, english: { streakMin: 0, windowMs: 60_000, expectedMultiplier: 3 } } }))).toBeNull();
    expect(parseThresholds(block({ french: { ...custom, nudge: "yes" } }))).toBeNull();
  });
});

describe("French wrist text", () => {
  it("is plain, short and generated from the rule and its numbers", () => {
    expect(frenchNudgeText("fr-english-streak", 3, 120_000)).toBe("[coach] 3 English words in 2 min. Try it in French.");
    expect(frenchNudgeText("fr-filler-streak", 4, 120_000)).toBe("[coach] Lots of euh: 4 in 2 min. Pause, then speak.");
    expect(frenchNudgeText("fr-unsure-streak", 3, 120_000)).toBe("[coach] 3 unsure words in 2 min. Fewer je pense.");
    expect(frenchNudgeText("fr-english-streak", 1, 90_000)).toBe("[coach] 1 English word in 1.5 min. Try it in French.");
    const e = { rule: "fr-unsure-streak" as const, value: 5, threshold: 3, unit: "count" as const, over: true, windowMs: 120_000, expected: null, fresh: true };
    expect(nudgeText(e)).toBe("[coach] 5 unsure words in 2 min. Fewer je pense.");
  });
  it("every French wrist text is at most 60 characters, even for large values", () => {
    for (const rule of FRENCH_NUDGE_RULES) {
      for (const value of [1, 9, 99, 999]) {
        for (const windowMs of [30_000, 120_000, 150_000, 600_000]) {
          const t = frenchNudgeText(rule, value, windowMs);
          expect(t.length, t).toBeLessThanOrEqual(WRIST_TEXT_MAX);
          expect(t.startsWith("[coach] ")).toBe(true);
          expect(t.endsWith("…"), t).toBe(false); // fits without clipping
        }
      }
      for (const value of [99_999, 12_345_678]) for (const windowMs of [3_600_000, 36_000_000]) expect(frenchNudgeText(rule, value, windowMs).length).toBeLessThanOrEqual(WRIST_TEXT_MAX);
    }
  });
});

describe("caps: the French rules share every limit", () => {
  const NOON = Date.parse("2026-12-15T12:00:00-05:00");
  const ok = { conversationMs: 120_000, drillActive: false, wristDownUntil: null };
  it("off by default; on with live coaching; each can be turned off", () => {
    const p = new LivePolicy({ pace: 1, tz: TZ });
    expect(p.mode(NOON).rules).toMatchObject({ "fr-english-streak": true, "fr-filler-streak": true, "fr-unsure-streak": true });
    expect(p.decide({ rule: "fr-english-streak", now: NOON, ...ok })).toMatchObject({ allow: false, reason: "off" });
    p.set({ enabled: true, rules: { "fr-unsure-streak": false } }, NOON);
    expect(p.ruleEnabled("fr-unsure-streak")).toBe(false);
    expect(p.ruleEnabled("fr-english-streak")).toBe(true);
    expect(new LivePolicy({ pace: 1, tz: TZ, french: false }).mode(NOON).rules).toMatchObject({ "fr-english-streak": false, "fr-filler-streak": false, "fr-unsure-streak": false, "hedge-streak": true });
    expect(badModeRequest({ enabled: true, rules: { "fr-filler-streak": false } })).toBeNull();
    expect(badModeRequest({ enabled: true, rules: { "fr-nope": false } })).toMatch(/^rules: fr-nope must be one of/);
  });
  it("warm-up, the 3-min spacing after an English nudge, the per-rule cooldown and the hourly cap", () => {
    const p = new LivePolicy({ pace: 1, tz: TZ });
    p.set({ enabled: true, minutes: 180 }, NOON);
    expect(p.decide({ rule: "fr-english-streak", now: NOON, ...ok, conversationMs: 30_000 })).toMatchObject({ allow: false, reason: "warmup" });
    p.recordSent("hedge-streak", NOON);
    expect(p.decide({ rule: "fr-english-streak", now: NOON + 60_000, ...ok })).toMatchObject({ allow: false, reason: "cooldown" });
    expect(p.decide({ rule: "fr-english-streak", now: NOON + 180_000, ...ok })).toEqual({ allow: true });
    p.recordSent("fr-english-streak", NOON + 180_000);
    expect(p.decide({ rule: "fr-english-streak", now: NOON + 6 * 60_000, ...ok })).toMatchObject({ allow: false, reason: "rule-cooldown" });
    const q = new LivePolicy({ pace: 1, tz: TZ });
    q.set({ enabled: true, minutes: 180 }, NOON);
    const rules = ["hedge-streak", "fr-english-streak", "like-streak", "fr-filler-streak", "monologue", "fr-unsure-streak"] as const;
    rules.forEach((r, i) => q.recordSent(r, NOON + i * 4 * 60_000));
    expect(q.decide({ rule: "fr-english-streak", now: NOON + 50 * 60_000, ...ok })).toMatchObject({ allow: false, reason: "cap-hour" });
  });
});

describe("the French recap", () => {
  const fr = (words: number, totals: LiveFrench["totals"], usual: LiveFrenchUsual = NO_FRENCH_USUAL("class")): LiveFrench => ({ lines: 10, words, recent: { windowMs: 120_000, ...totals }, totals, usual, rules: [] });
  const make = (f: LiveFrench, minWords = 60) => composeFrenchRecap({ id: "frc_1", conversationId: "conv-fr", endedAt: T0, french: f, minWords, delivery: { wrist: "none", todoId: null }, nudges: { sent: 0, skipped: 0 }, replay: false });
  it("says too little data below the French word minimum", () => {
    const r = make(fr(42, { english: 3, fillers: 2, unsure: 1, restarts: 0 }));
    expect(r).toMatchObject({ status: "too little data", frenchWords: 42, minWords: 60, habits: [], focus: null, headline: "Too little French to compare: 42 of the 60 French words needed." });
    expect(r.wristText).toBe("[coach] French recap: too little French yet.");
  });
  it("against the usual in class: names the habit that ran high and what to work on next time", () => {
    const r = make(fr(200, { english: 9, fillers: 4, unsure: 2, restarts: 0 }, usualOf({ englishPer100: 1, fillersPer100: 2, unsurePer100: 1.5, restartsPer100: 0.2 })));
    expect(r.status).toBe("ok");
    expect(r.habits.map((h) => [h.key, h.count, h.per100, h.verdict])).toEqual([
      ["fr:english", 9, 4.5, "worse"],
      ["fr:fillers", 4, 2, "typical"],
      ["fr:unsure", 2, 1, "typical"],
      ["fr:restart", 0, 0, "typical"],
    ]);
    expect(r.focus).toBe("fr:english");
    expect(r.headline).toBe("English words ran high in your French: 4.5 per 100 French words against your usual 1.0 in class.");
    expect(r.nextTime).toBe(FR_NEXT_TIME["fr:english"]);
    expect(r.wristText).toBe("[coach] French recap: fewer English words next time");
  });
  it("nothing ran high: says so; something down: says that", () => {
    const usual = usualOf({ englishPer100: 1, fillersPer100: 2, unsurePer100: 1.5, restartsPer100: 0.2 });
    const typical = make(fr(200, { english: 2, fillers: 4, unsure: 3, restarts: 0 }, usual));
    expect(typical).toMatchObject({ focus: null, headline: "Your French looked typical: 200 French words, and nothing ran high against your usual in class.", wristText: "[coach] French recap: nothing ran high" });
    const down = make(fr(400, { english: 4, fillers: 0, unsure: 6, restarts: 1 }, usual));
    expect(down.headline).toBe("Fillers like euh were down in your French: 0.0 per 100 French words against your usual 2.0 in class.");
  });
  it("with no usual yet: the habit that came up most, at least 3 times", () => {
    const r = make(fr(131, { english: 3, fillers: 4, unsure: 0, restarts: 0 }));
    expect(r).toMatchObject({ focus: "fr:fillers", headline: "Fillers like euh came up 4 times in 131 French words. There is no usual to compare with yet.", nextTime: FR_NEXT_TIME["fr:fillers"], wristText: "[coach] French recap: pause instead of euh" });
    expect(make(fr(131, { english: 1, fillers: 2, unsure: 0, restarts: 0 })).focus).toBeNull();
  });
  it("is deterministic and every wrist line fits", () => {
    const f = fr(300, { english: 30, fillers: 20, unsure: 15, restarts: 9 }, usualOf({ englishPer100: 1 }));
    expect(make(f)).toEqual(make(f));
    for (const focus of ["fr:english", "fr:fillers", "fr:unsure", "fr:restart"] as const) {
      const totals = { english: 0, fillers: 0, unsure: 0, restarts: 0, [focus === "fr:restart" ? "restarts" : focus.slice(3)]: 50 };
      const r = make(fr(300, totals, usualOf({ englishPer100: 1, fillersPer100: 1, unsurePer100: 1, restartsPer100: 1 })));
      expect(r.focus).toBe(focus);
      expect(r.wristText.length).toBeLessThanOrEqual(WRIST_TEXT_MAX);
    }
  });
});

describe("the usual French for a live conversation", () => {
  const FR = "Euh, du coup je vais au marché samedi matin avec Inès et on prend un café après le cours.";
  const session = (id: string, iso: string, n: number): StatSession => ({ id, kind: "conversation", startMs: Date.parse(iso), lines: Array.from({ length: n }, (_, i) => ({ key: `${id}:${i}`, text: FR, dom: "fr" as const, uncertain: false })) });
  const classWeeks = [session("u1", "2026-11-24T23:10:00Z", 30), session("u2", "2026-11-26T23:10:00Z", 30)];
  it("is the usual in class during the class slot, from the weeks before", () => {
    const u = frenchUsual(classWeeks, { conversationId: "live-1", startedAt: T0, nowMs: T0, tz: TZ });
    expect(u).toMatchObject({ setting: "class", source: "setting" });
    expect(u.words).toBeGreaterThanOrEqual(400);
    expect(u.fillersPer100).toBeGreaterThan(0);
  });
  it("falls back to every setting, then to none (floors only)", () => {
    const sunday = Date.parse("2026-12-13T17:00:00Z");
    expect(frenchUsual(classWeeks, { conversationId: "live-2", startedAt: sunday, nowMs: sunday, tz: TZ })).toMatchObject({ setting: "casual", source: "all" });
    expect(frenchUsual(classWeeks, { conversationId: "live-3", startedAt: sunday, nowMs: sunday, tz: TZ, marks: { "live-3": "volunteering" } })).toMatchObject({ setting: "volunteering", source: "all" });
    expect(frenchUsual([], { conversationId: "live-4", startedAt: T0, nowMs: T0, tz: TZ })).toEqual(NO_FRENCH_USUAL("class"));
  });
});

describe("the French demo script, end to end on the demo hub", () => {
  let setup: Setup;
  let engine: LiveEngine;
  let events: HubEvent[];
  let dir: string;
  let tick: NodeJS.Timeout;
  let plugin: ReturnType<typeof createLivePlugin>;
  const of = (t: string) => events.filter((e) => e.topic === t).map((e) => e.payload as any);
  function boot() {
    dir = mkdtempSync(join(tmpdir(), "live-french-"));
    setup = demoSetup({ pace: 1, stateDir: dir });
    events = [];
    setup.hub.on("event", (e: HubEvent) => events.push(e));
    const ctx = { hub: setup.hub, setup, stateDir: dir, pace: 1, demo: true, fixtureV2: false, log: () => {}, publish: (t: any, d: any) => setup.hub.publish(t, d) } as unknown as PluginCtx;
    plugin = createLivePlugin({ onEngine: (e) => (engine = e) });
    plugin.attach!(ctx);
    tick = setInterval(() => void setup.hub.verifier.tick(), 100);
  }
  const play = async (name: keyof typeof DEMO_SCRIPTS) => {
    const r = setup.demo!.replayConversation(scheduleScript(DEMO_SCRIPTS[name]));
    await vi.advanceTimersByTimeAsync(400_000);
    await engine.settle();
    return r.conversationId;
  };
  beforeEach(() => vi.useFakeTimers({ now: Date.parse("2026-10-20T17:30:00Z") }));
  afterEach(() => {
    clearInterval(tick);
    plugin?.stop?.();
    setup?.stop();
    setup?.hub.dispose();
    vi.useRealTimers();
  });

  it("a French cue on the wrist, a cooldown skip, then the French recap on conversation.ended", async () => {
    boot();
    engine.setMode({ enabled: true, by: "test" });
    const id = await play("french");
    expect(events.map((e) => e.topic).filter((t) => t !== "live.window")).toEqual(["live.mode", "conversation.started", "nudge.sent", "nudge.skipped", "conversation.ended"]);
    const [n] = of("nudge.sent").map((p) => p.nudge);
    expect(n).toMatchObject({ conversationId: id, rule: "fr-english-streak", text: "[coach] 3 English words in 2 min. Try it in French.", evidence: { value: 3, threshold: 3, over: true }, wrist: { channel: "replay", status: "replay" } });
    expect(n.latencyMs.bee).toBe(5900);
    const [s] = of("nudge.skipped").map((p) => p.skip);
    expect(s).toMatchObject({ rule: "fr-filler-streak", reason: "cooldown" });
    const [ended] = of("conversation.ended");
    expect(ended).toMatchObject({ conversationId: id, recap: "skipped-french" });
    expect(ended.french).toMatchObject({ status: "ok", frenchWords: 131, focus: "fr:fillers", nudges: { sent: 1, skipped: 1 }, delivery: { wrist: "replay", todoId: null }, wristText: "[coach] French recap: pause instead of euh" });
    expect(of("recap.ready")).toHaveLength(0);
    // persisted, served, and never anyone's words
    const st = engine.state();
    expect(st.lastFrenchRecap?.id).toBe(ended.french.id);
    const files = readdirSync(join(dir, "live")).sort();
    expect(files).toEqual(["french-recaps.json", "nudges.json"]);
    const onDisk = files.map((f) => readFileSync(join(dir, "live", f), "utf8")).join("\n");
    for (const l of DEMO_SCRIPTS.french.lines) expect(onDisk.includes(l.text)).toBe(false);
    const others = DEMO_SCRIPTS.french.lines.filter((l) => l.who === "other").map((l) => l.text);
    expect(others.some((t) => JSON.stringify(events).includes(t))).toBe(false);
    // the predicted steps announce no English recap for it
    expect(predictedSteps(scheduleScript(DEMO_SCRIPTS.french), { idleEndMs: 90_000, tagWaitMs: 0, wristMs: 1450 }).map((x) => x.what)).not.toContain("recap.ready");
  });
  it("live coaching off: the French streak is skipped (off) and the French recap stays off the wrist", async () => {
    boot();
    await play("french");
    expect(of("nudge.sent")).toHaveLength(0);
    expect(of("nudge.skipped").map((p) => [p.skip.rule, p.skip.reason])).toEqual([["fr-english-streak", "off"], ["fr-filler-streak", "off"]]);
    expect(of("conversation.ended")[0].french.delivery).toEqual({ wrist: "off", todoId: null });
  });
  it("a French rule turned off: the next one gets the cue", async () => {
    boot();
    engine.setMode({ enabled: true, rules: { "fr-english-streak": false } });
    await play("french");
    expect(of("nudge.sent").map((p) => [p.nudge.rule, p.nudge.text])).toEqual([["fr-filler-streak", "[coach] Lots of euh: 4 in 2 min. Pause, then speak."]]);
  });
  it("the English story is unchanged: same cues and texts, no French cue, no French recap", async () => {
    boot();
    engine.setMode({ enabled: true });
    await play("story");
    expect(events.map((e) => e.topic).filter((t) => t !== "live.window")).toEqual(["live.mode", "conversation.started", "nudge.sent", "nudge.skipped", "conversation.ended", "recap.ready"]);
    expect(of("nudge.sent").map((p) => p.nudge.rule)).toEqual(["hedge-streak"]);
    expect(of("nudge.skipped").map((p) => p.skip.rule)).toEqual(["hedge-streak"]);
    expect(of("nudge.sent")[0].nudge.text).toMatch(/^\[coach\] \d unsure words in 2 minutes\. Say it plainly\.$/);
    const [ended] = of("conversation.ended");
    expect(Object.keys(ended).sort()).toEqual(["at", "conversationId", "endedAt", "otherLines", "reason", "recap", "replay", "seq", "startedAt", "wearerWords"]);
    expect("lastFrenchRecap" in engine.state()).toBe(false);
  });
});
