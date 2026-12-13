// The French week (src/hub/frenchStats.ts): settings, the per-setting usual, honest "too little
// data", pace, hidden numbers, and the French before/after. Every line is synthetic.
import { describe, expect, it } from "vitest";
import { frenchPace, frenchReport, frenchSettingOf, hideNumbers, parseClassSlot, FR_MIN_WORDS } from "../src/hub/frenchStats.js";
import { period, type StatSession, type TransferPrereg } from "../src/hub/stats.js";

const TZ = "America/Toronto";
const at = (iso: string) => Date.parse(iso);
const FR = "Euh, du coup je vais au marché samedi matin avec Inès et on prend un café après le cours de yoga.";
const CLEAN = "Je vais au marché samedi matin avec Inès et on prend un café après le cours de yoga.";
const session = (id: string, iso: string, texts: string[], timed = false): StatSession => ({
  id,
  kind: "conversation",
  startMs: at(iso),
  lines: texts.map((text, i) => ({ key: `${id}:${i}`, text, dom: "fr" as const, uncertain: false, ...(timed ? { spokenAt: at(iso) + i * 10_000, spokenEndAt: at(iso) + i * 10_000 + 7_000 } : {}) })),
});
const many = (n: number, t: string) => Array.from({ length: n }, () => t);

describe("French settings", () => {
  it("reads the class schedule, and a mark wins", () => {
    // Tuesday 2026-12-08 18:10 Toronto
    const s = session("c1", "2026-12-08T23:10:00Z", [FR]);
    expect(frenchSettingOf(s, { tz: TZ }).setting).toBe("class");
    expect(frenchSettingOf(session("c2", "2026-12-09T23:10:00Z", [FR]), { tz: TZ }).setting).toBe("casual");
    expect(frenchSettingOf(s, { tz: TZ, marks: { c1: "practice" } })).toEqual({ setting: "practice", source: "you" });
  });
  it("parses a class slot and falls back to Tuesday and Thursday evenings", () => {
    expect(parseClassSlot("mon,wed 19:30-21:00")).toEqual({ days: [1, 3], startMin: 1170, endMin: 1260 });
    expect(parseClassSlot("nonsense").days).toEqual([2, 4]);
  });
});

describe("French week", () => {
  const now = at("2026-12-13T17:00:00Z");
  it("says too little data below the word floor, and how many words it has", () => {
    const r = frenchReport([session("w1", "2026-12-10T23:10:00Z", many(3, FR))], { nowMs: now, tz: TZ });
    expect(r.status).toBe("too little data");
    expect(r.week.wordsNeeded).toBe(FR_MIN_WORDS - r.week.words);
    expect(r.week.habits.every((h) => h.compare === "too little data")).toBe(true);
    expect(r.message).toMatch(/^Too little data/);
  });
  it("compares the week with the usual in the same setting", () => {
    const usual = [session("u1", "2026-11-24T23:10:00Z", many(30, FR)), session("u2", "2026-11-26T23:10:00Z", many(30, FR))];
    const week = [session("w1", "2026-12-08T23:10:00Z", many(30, CLEAN)), session("w2", "2026-12-10T23:10:00Z", many(30, CLEAN))];
    const r = frenchReport([...usual, ...week], { nowMs: now, tz: TZ });
    expect(r.status).toBe("ok");
    expect(r.week.setting).toBe("class");
    const fillers = r.week.habits.find((h) => h.key === "fr:fillers")!;
    expect(fillers.count).toBe(0);
    expect(fillers.usualPer100).toBeGreaterThan(0);
    expect(fillers.compare).toBe("lower");
    expect(r.usual.find((u) => u.setting === "class")!.enough).toBe(true);
  });
  it("hides every personal number on request", () => {
    const r = hideNumbers(frenchReport([session("w1", "2026-12-10T23:10:00Z", many(40, FR))], { nowMs: now, tz: TZ }));
    expect(r.numbersHidden).toBe(true);
    expect(r.week.words).toBe(0);
    expect(r.week.habits.every((h) => h.count === 0 && h.usualPer100 == null)).toBe(true);
    expect(JSON.stringify(r)).not.toMatch(/French words this week/);
  });
  it("gives a pace only with a minute of timed French", () => {
    expect(frenchPace([session("p1", "2026-12-10T23:10:00Z", many(3, FR), true)])).toBeNull();
    expect(frenchPace([session("p2", "2026-12-10T23:10:00Z", many(12, FR), true)])).toBeGreaterThan(100);
  });
});

describe("French before/after", () => {
  it("counts fr:* keys on French lines, and English keys as before", () => {
    const s = session("x", "2026-12-08T23:10:00Z", [FR]);
    s.lines.push({ key: "x:en", text: "Um, I guess we could go.", dom: "en", uncertain: false });
    expect(period([s], "fr:fillers").count).toBe(2);
    expect(period([s], "fillers").count).toBe(1);
  });
  it("runs the pre-registered French check", () => {
    const prereg: TransferPrereg = { kind: "transfer", registered_at: "2026-11-01T00:00:00Z", registered_local: "", lang: "fr", basis: "synthetic", drilled: [{ habit: "fr:fillers", why: "" }], control: [{ habit: "fr:restart", why: "" }], min_words_per_period: 400, cutover_rule: "", synthetic: true };
    const r = frenchReport([session("w1", "2026-12-10T23:10:00Z", many(5, FR))], { nowMs: at("2026-12-13T17:00:00Z"), tz: TZ, prereg, drills: [] });
    expect(r.beforeAfter?.habits.map((h) => h.verdict)).toEqual(["not drilled yet", "not drilled yet"]);
  });
});

describe("French pre-registration file", () => {
  it("registers French keys only, with a control that is never drilled", async () => {
    const { loadPrereg } = await import("../src/hub/stats.js");
    const p = loadPrereg("prereg/transfer-fr.json");
    expect(p.lang).toBe("fr");
    expect([...p.drilled, ...p.control].every((h) => h.habit.startsWith("fr:"))).toBe(true);
    expect(p.control.map((h) => h.habit)).not.toContain(p.drilled[0]!.habit);
    expect(p.min_words_per_period).toBe(400);
  });
});
