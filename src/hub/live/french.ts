// Feedback on your French while you use it: the French side of the live engine.
//
// The wearer's French lines (a line whose dominant language is French) are counted on their own,
// with the lists in src/hub/frenchHabits.ts, and never mixed into the English HabitCounts:
//   english   English words dropped into a French line
//   fillers   euh (Bee writes it um or uh), ben, bah, genre, du coup, en fait, tu vois, voilà
//   unsure    je pense, je crois, peut-être, un peu, je sais pas
//   restarts  starting over ("je je", "j'ai j'ai")
// Three rules read them (window.ts), each against the wearer's usual French in this setting
// (baseline.ts frenchUsual), with a fixed floor:
//   fr-english-streak  at least max(3, 2 x expected) English words in 120 s
//   fr-filler-streak   at least max(4, 2 x expected) French fillers in 120 s
//   fr-unsure-streak   at least max(3, 2 x expected) French unsure words in 120 s
// The numbers come from the principles' JSON block (`french`); these are the template's defaults.
// At the end of a conversation with enough French, frenchRecap.ts says what to work on next time.
// Every text here is generated from the rule and its numbers, never from a transcript line.
import { WRIST_TEXT_MAX, type FrenchCounts, type FrenchThresholds, type LiveFrenchUsual } from "../contract.js";
import { countHabitKey } from "../habits.js";

export const FR_LIVE_DEFAULTS: FrenchThresholds = {
  nudge: true,
  english: { streakMin: 3, windowMs: 120_000, expectedMultiplier: 2 },
  fillers: { streakMin: 4, windowMs: 120_000, expectedMultiplier: 2 },
  unsure: { streakMin: 3, windowMs: 120_000, expectedMultiplier: 2 },
  recapMinWords: 60,
};
// A conversation gets a French recap when at least this share of the wearer's words were French.
export const FR_RECAP_MIN_SHARE = 0.2;

export const zeroFr = (): FrenchCounts => ({ english: 0, fillers: 0, unsure: 0, restarts: 0 });
export const addFr = (a: FrenchCounts, b: FrenchCounts) => {
  a.english += b.english;
  a.fillers += b.fillers;
  a.unsure += b.unsure;
  a.restarts += b.restarts;
};

/** The French habit counts of one French line (the same counting as GET /api/french). */
export function frenchCounts(text: string): FrenchCounts {
  return {
    english: countHabitKey("fr:english", text, "fr"),
    fillers: countHabitKey("fr:fillers", text, "fr"),
    unsure: countHabitKey("fr:unsure", text, "fr"),
    restarts: countHabitKey("fr:restart", text, "fr"),
  };
}

export const NO_FRENCH_USUAL = (setting: LiveFrenchUsual["setting"] = "casual"): LiveFrenchUsual => ({ setting, source: "none", words: 0, englishPer100: null, fillersPer100: null, unsurePer100: null, restartsPer100: null });

// The same clip as rules.ts clipWrist (kept here so rules.ts can import this module).
const clip = (s: string) => (s.length <= WRIST_TEXT_MAX ? s : `${s.slice(0, WRIST_TEXT_MAX - 1).trimEnd()}…`);
const min = (ms: number) => {
  const m = Math.round(ms / 30_000) / 2;
  return `${m % 1 ? m.toFixed(1) : m} min`;
};

// Wrist text for a French rule: "[coach] 3 English words in 2 min. Try it in French."
export function frenchNudgeText(rule: "fr-english-streak" | "fr-filler-streak" | "fr-unsure-streak", value: number, windowMs: number | null): string {
  const w = min(windowMs ?? 120_000);
  switch (rule) {
    case "fr-english-streak":
      return clip(`[coach] ${value} English ${value === 1 ? "word" : "words"} in ${w}. Try it in French.`);
    case "fr-filler-streak":
      return clip(`[coach] Lots of euh: ${value} in ${w}. Pause, then speak.`);
    case "fr-unsure-streak":
      return clip(`[coach] ${value} unsure ${value === 1 ? "word" : "words"} in ${w}. Fewer je pense.`);
  }
}
