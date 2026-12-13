// Your French week: how often each French habit came up in the French you spoke this week, against
// your own usual in the same setting, plus your French pace and the before/after check. Read by
// GET /api/french and the French views on the Fire TV app and the phone page.
//
// Settings. Each conversation with French in it is one of: French class (by the class schedule,
// COACH_FR_CLASS, default Tuesday and Thursday 18:00-19:00 local time), volunteering or practice at
// home (only when you mark it), or a casual chat (everything else). Your marks are kept in
// <stateDir>/live/fr-settings.json (gitignored).
//
// Honest numbers. A rate is per 100 of your French words, with a 95% interval. A week is compared
// with your usual only when both have at least FR_MIN_WORDS French words; below that the view says
// "too little data" and how many words it has so far.
import { join } from "node:path";
import { addDays, localDate } from "../real/deck.js";
import { rateCi95 } from "../real/talk.js";
import { wordCount } from "../real/text.js";
import { readJsonSafe, writeJsonAtomic } from "./atomic.js";
import { FRENCH_HABITS } from "./frenchHabits.js";
import { countHabitKey } from "./habits.js";
import { localClock } from "./settings.js";
import { frLines, transfer, type DrillEvent, type StatSession, type TransferPrereg, type TransferReport } from "./stats.js";

export const FRENCH_SETTINGS = ["class", "volunteering", "practice", "casual"] as const;
export type FrenchSetting = (typeof FRENCH_SETTINGS)[number];
export const FR_SETTING_LABEL: Record<FrenchSetting, string> = { class: "French class", volunteering: "Volunteering", practice: "Practice at home", casual: "Casual chat" };
// "Said in French in class": where a line was said, for a lesson's source note. Never names where.
export const FR_SETTING_WHERE: Record<FrenchSetting, string> = { class: "in class", volunteering: "while volunteering", practice: "while practising at home", casual: "in a chat" };
export const isFrenchSetting = (x: unknown): x is FrenchSetting => typeof x === "string" && (FRENCH_SETTINGS as readonly string[]).includes(x);

export const FR_MIN_WORDS = 400; // French words a week (and a usual) needs before it is compared
export const FR_PACE_MIN_MS = 60_000; // timed French speech a pace needs
export const FR_SETTINGS_FILE = join("live", "fr-settings.json");
export const FR_HABIT_KEYS = FRENCH_HABITS.map((h) => h.key);

export interface ClassSlot {
  days: number[]; // 0 = Sunday
  startMin: number;
  endMin: number;
}
export const DEFAULT_CLASS: ClassSlot = { days: [2, 4], startMin: 18 * 60, endMin: 19 * 60 };
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** "tue,thu 18:00-19:00" (COACH_FR_CLASS). Anything unreadable gives the default slot. */
export function parseClassSlot(s: string | undefined | null): ClassSlot {
  const m = /^\s*([a-z,\s]+)\s+(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})\s*$/i.exec(s ?? "");
  if (!m) return DEFAULT_CLASS;
  const days = m[1]!.split(/[,\s]+/).filter(Boolean).map((d) => DAYS.indexOf(d.slice(0, 3).toLowerCase()));
  const startMin = +m[2]! * 60 + +m[3]!;
  const endMin = +m[4]! * 60 + +m[5]!;
  if (!days.length || days.some((d) => d < 0) || endMin <= startMin) return DEFAULT_CLASS;
  return { days, startMin, endMin };
}

export interface FrenchSettingTag {
  setting: FrenchSetting;
  source: "schedule" | "you" | "default";
}

/** The setting of one conversation: your own mark, else the class schedule, else a casual chat. */
export function frenchSettingOf(s: StatSession, o: { tz?: string; classSlot?: ClassSlot; marks?: Record<string, FrenchSetting> } = {}): FrenchSettingTag {
  const mark = o.marks?.[s.id];
  if (mark) return { setting: mark, source: "you" };
  const slot = o.classSlot ?? DEFAULT_CLASS;
  const a = localClock(s.startMs, o.tz);
  const endMs = s.endMs ?? s.lines.reduce((m, l) => Math.max(m, l.spokenEndAt ?? l.spokenAt ?? 0), s.startMs);
  const b = localClock(Math.max(endMs, s.startMs), o.tz);
  const sameDay = endMs - s.startMs < 24 * 3600_000 && a.day === b.day;
  const endMin = sameDay ? b.min : 24 * 60;
  if (slot.days.includes(a.day) && a.min < slot.endMin && endMin > slot.startMin) return { setting: "class", source: "schedule" };
  return { setting: "casual", source: "default" };
}

// Your marks (volunteering, practice at home, or a correction), persisted under the state dir.
export class FrenchSettingMarks {
  marks: Record<string, FrenchSetting> = {};
  constructor(private stateDir: string | null) {
    if (!stateDir) return;
    const f = readJsonSafe<{ marks?: Record<string, unknown> }>(join(stateDir, FR_SETTINGS_FILE), () => ({}), () => {});
    for (const [id, v] of Object.entries(f.marks ?? {})) if (isFrenchSetting(v)) this.marks[id] = v;
  }
  set(sessionId: string, setting: FrenchSetting | null): void {
    if (setting) this.marks[sessionId] = setting;
    else delete this.marks[sessionId];
    if (this.stateDir) writeJsonAtomic(join(this.stateDir, FR_SETTINGS_FILE), { note: "your French settings for conversations (volunteering, practice at home, corrections); ids only, no speech", marks: this.marks });
  }
}

export type Compare = "lower" | "about the same" | "higher" | "too little data";

export interface FrenchHabitWeek {
  key: string;
  name: string;
  count: number;
  per100: number;
  ci95: [number, number];
  usualPer100: number | null;
  compare: Compare;
}

export interface FrenchUsual {
  setting: FrenchSetting;
  label: string;
  sessions: number;
  words: number;
  enough: boolean;
  per100: Record<string, number>;
}

export interface FrenchReport {
  generatedAt: string;
  lang: "fr";
  synthetic: boolean;
  minWords: number;
  habits: typeof FRENCH_HABITS;
  week: {
    from: string;
    to: string;
    sessions: number;
    words: number;
    enough: boolean;
    wordsNeeded: number; // 0 once the week has enough
    setting: FrenchSetting | null; // the setting most of this week's French came from
    pace: { wpm: number | null; status: "ok" | "too little data" };
    habits: FrenchHabitWeek[];
  };
  usual: FrenchUsual[];
  sessions: { id: string; date: string; setting: FrenchSetting; settingSource: FrenchSettingTag["source"]; words: number }[];
  beforeAfter: TransferReport | null;
  beforeAfterNote: string;
  status: "ok" | "too little data";
  message: string;
}

const r2 = (x: number) => Math.round(x * 100) / 100;
const words = (ss: StatSession[]) => frLines(ss).reduce((n, l) => n + wordCount(l.text), 0);
const countKey = (ss: StatSession[], key: string) => frLines(ss).reduce((n, l) => n + countHabitKey(key, l.text, "fr"), 0);
const hasFrench = (s: StatSession) => s.lines.some((l) => !l.uncertain && l.dom === "fr");

/** French words a minute over the French lines Bee timed; null below a minute of timed speech. */
export function frenchPace(ss: StatSession[]): number | null {
  let ms = 0;
  let n = 0;
  for (const l of frLines(ss)) {
    if (l.spokenAt == null || l.spokenEndAt == null) continue;
    const d = l.spokenEndAt - l.spokenAt;
    const w = wordCount(l.text);
    if (d < 1000 || w < 3) continue;
    ms += d;
    n += w;
  }
  return ms >= FR_PACE_MIN_MS ? Math.round((n / ms) * 60_000) : null;
}

function compare(week: { per100: number; ci95: [number, number]; words: number }, usual: { per100: number; words: number } | null): Compare {
  if (!usual || week.words < FR_MIN_WORDS || usual.words < FR_MIN_WORDS) return "too little data";
  if (week.ci95[1] < usual.per100) return "lower";
  if (week.ci95[0] > usual.per100) return "higher";
  return "about the same";
}

export function frenchReport(all: StatSession[], o: { nowMs: number; tz?: string; classSlot?: ClassSlot; marks?: Record<string, FrenchSetting>; prereg?: TransferPrereg | null; preregPath?: string; drills?: DrillEvent[]; synthetic?: boolean }): FrenchReport {
  const ss = all.filter(hasFrench).sort((a, b) => a.startMs - b.startMs);
  const tagOf = new Map(ss.map((s) => [s.id, frenchSettingOf(s, o)]));
  const to = localDate(o.nowMs, o.tz);
  const from = addDays(to, -6);
  const inWeek = (s: StatSession) => localDate(s.startMs, o.tz) >= from && s.startMs <= o.nowMs;
  const week = ss.filter(inWeek);
  const before = ss.filter((s) => localDate(s.startMs, o.tz) < from);
  const weekWords = words(week);

  // Usual per setting, from the weeks before this one.
  const usual: FrenchUsual[] = FRENCH_SETTINGS.map((setting) => {
    const xs = before.filter((s) => tagOf.get(s.id)!.setting === setting);
    const w = words(xs);
    return { setting, label: FR_SETTING_LABEL[setting], sessions: xs.length, words: w, enough: w >= FR_MIN_WORDS, per100: Object.fromEntries(FR_HABIT_KEYS.map((k) => [k, w ? r2((countKey(xs, k) / w) * 100) : 0])) };
  });
  // The week's main setting: the one most of its French words came from.
  const bySetting = new Map<FrenchSetting, number>();
  for (const s of week) bySetting.set(tagOf.get(s.id)!.setting, (bySetting.get(tagOf.get(s.id)!.setting) ?? 0) + words([s]));
  const mainSetting = [...bySetting.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  // Compare with the usual in that setting when it has enough words, else the usual over every setting.
  const sameSetting = usual.find((u) => u.setting === mainSetting && u.enough);
  const allWords = words(before);
  const base = sameSetting ? { words: sameSetting.words, per100: (k: string) => sameSetting.per100[k]! } : { words: allWords, per100: (k: string) => (allWords ? r2((countKey(before, k) / allWords) * 100) : 0) };

  const habits: FrenchHabitWeek[] = FRENCH_HABITS.map((h) => {
    const count = countKey(week, h.key);
    const per100 = weekWords ? r2((count / weekWords) * 100) : 0;
    const ci95 = rateCi95(count, weekWords);
    const usualRate = base.words >= FR_MIN_WORDS ? { per100: base.per100(h.key), words: base.words } : null;
    return { key: h.key, name: h.name, count, per100, ci95, usualPer100: usualRate?.per100 ?? null, compare: compare({ per100, ci95, words: weekWords }, usualRate) };
  });
  const wpm = frenchPace(week);
  const enough = weekWords >= FR_MIN_WORDS;

  let beforeAfter: TransferReport | null = null;
  // On screen as it is (the TV's French tab, the phone): plain words, no file names. The file that
  // starts it is prereg/transfer-fr.json (docs/CONTRACT.md).
  let beforeAfterNote = "The before and after check for your French starts once you choose, ahead of time, which French habits to practise.";
  if (o.prereg && o.prereg.lang === "fr") {
    beforeAfter = transfer({ sessions: ss, selected: true, prereg: o.prereg, preregPath: o.preregPath ?? "prereg/transfer-fr.json", drills: o.drills ?? [], nowMs: o.nowMs, tz: o.tz });
    beforeAfterNote = beforeAfter.headline;
  }
  return {
    generatedAt: new Date(o.nowMs).toISOString(),
    lang: "fr",
    synthetic: !!o.synthetic,
    minWords: FR_MIN_WORDS,
    habits: FRENCH_HABITS,
    week: { from, to, sessions: week.length, words: weekWords, enough, wordsNeeded: Math.max(0, FR_MIN_WORDS - weekWords), setting: mainSetting, pace: { wpm, status: wpm == null ? "too little data" : "ok" }, habits },
    usual,
    sessions: ss.slice(-20).map((s) => ({ id: s.id, date: localDate(s.startMs, o.tz), setting: tagOf.get(s.id)!.setting, settingSource: tagOf.get(s.id)!.source, words: words([s]) })),
    beforeAfter,
    beforeAfterNote,
    status: enough ? "ok" : "too little data",
    message: enough ? `${weekWords} French words this week.` : `Too little data this week: ${weekWords} of the ${FR_MIN_WORDS} French words a fair comparison needs.`,
  };
}

/** The same report with every personal number taken out, for showing the screen to someone else. */
export function hideNumbers(r: FrenchReport): FrenchReport & { numbersHidden: true } {
  return {
    ...r,
    numbersHidden: true,
    week: { ...r.week, words: 0, wordsNeeded: 0, pace: { wpm: null, status: r.week.pace.status }, habits: r.week.habits.map((h) => ({ ...h, count: 0, per100: 0, ci95: [0, 0], usualPer100: null })) },
    usual: r.usual.map((u) => ({ ...u, sessions: 0, words: 0, per100: Object.fromEntries(Object.keys(u.per100).map((k) => [k, 0])) })),
    sessions: r.sessions.map((s) => ({ ...s, words: 0 })),
    beforeAfter: null,
    beforeAfterNote: "Numbers are hidden.",
    message: r.status === "ok" ? "Numbers are hidden." : "Too little data this week.",
  };
}

