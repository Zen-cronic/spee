// The quick French recap at the end of a conversation (contract FrenchRecap): what to work on next
// time, from the conversation's French counts against the wearer's usual French in this setting.
// Plain code and fixed sentences, no model; "too little data" below the French recap's minimum.
import type { FrenchCounts, FrenchRecap, FrenchRecapHabit, LiveFrench, LiveFrenchUsual } from "../contract.js";
import { FR_SETTING_WHERE } from "../frenchStats.js";
import { verdictOf } from "./recap.js";
import { clipWrist } from "./rules.js";

const r2 = (x: number) => Math.round(x * 100) / 100;
const f1 = (x: number) => x.toFixed(1);

type FrKey = FrenchRecapHabit["key"];
const ROWS: { key: FrKey; count: keyof FrenchCounts; usual: keyof Omit<LiveFrenchUsual, "setting" | "source" | "words">; label: string }[] = [
  { key: "fr:english", count: "english", usual: "englishPer100", label: "English words" },
  { key: "fr:fillers", count: "fillers", usual: "fillersPer100", label: "Fillers like euh" },
  { key: "fr:unsure", count: "unsure", usual: "unsurePer100", label: "Unsure words" },
  { key: "fr:restart", count: "restarts", usual: "restartsPer100", label: "Starting over" },
];
// What to work on next time, one plain sentence per habit, and its short wrist form.
export const FR_NEXT_TIME: Record<FrKey, string> = {
  "fr:english": "Next time, when an English word comes, pause and find a French one, even a simpler one.",
  "fr:fillers": "Next time, take a short silent pause instead of euh or du coup.",
  "fr:unsure": "Next time, say it plainly: drop je pense and peut-être when you are sure.",
  "fr:restart": "Next time, slow down and finish each sentence once, without starting over.",
};
const FR_WRIST: Record<FrKey, string> = {
  "fr:english": "fewer English words next time",
  "fr:fillers": "pause instead of euh",
  "fr:unsure": "fewer je pense next time",
  "fr:restart": "finish each sentence once",
};
const zOf = (h: FrenchRecapHabit, words: number) => (h.usualPer100 == null ? 0 : (h.count - (h.usualPer100 / 100) * words) / Math.sqrt(Math.max((h.usualPer100 / 100) * words, 1)));

export interface FrenchRecapInput {
  id: string;
  conversationId: string;
  endedAt: number;
  french: LiveFrench;
  minWords: number;
  delivery: FrenchRecap["delivery"];
  nudges: FrenchRecap["nudges"];
  replay: boolean;
}

/** The end-of-conversation French recap: deterministic, from the counts against the usual. */
export function composeFrenchRecap(i: FrenchRecapInput): FrenchRecap {
  const { french: fr, minWords } = i;
  const words = fr.words;
  const out = (status: FrenchRecap["status"], habits: FrenchRecapHabit[], focus: FrKey | null, headline: string, nextTime: string, wristText: string): FrenchRecap => ({
    id: i.id,
    conversationId: i.conversationId,
    endedAt: i.endedAt,
    status,
    frenchWords: words,
    minWords,
    usual: fr.usual,
    habits,
    focus,
    headline,
    nextTime,
    wristText: clipWrist(wristText),
    delivery: i.delivery,
    nudges: i.nudges,
    replay: i.replay,
  });
  if (words < minWords) {
    return out("too little data", [], null, `Too little French to compare: ${words} of the ${minWords} French words needed.`, "Use more French in your next conversation, and the recap will pick a habit to work on.", "[coach] French recap: too little French yet.");
  }
  const habits: FrenchRecapHabit[] = ROWS.map((r) => {
    const count = fr.totals[r.count];
    const usual = fr.usual[r.usual];
    return { key: r.key, label: r.label, count, per100: r2((count / words) * 100), usualPer100: usual, verdict: verdictOf(count, words, usual) };
  });
  const worse = habits.filter((h) => h.verdict === "worse").sort((a, b) => zOf(b, words) - zOf(a, words));
  const better = habits.filter((h) => h.verdict === "better").sort((a, b) => zOf(a, words) - zOf(b, words));
  // Without a usual: the habit that came up most, when it came up at least 3 times.
  const noUsual = fr.usual.source === "none" ? habits.filter((h) => h.count >= 3).sort((a, b) => b.per100 - a.per100 || ROWS.findIndex((r) => r.key === a.key) - ROWS.findIndex((r) => r.key === b.key))[0] : undefined;
  const focus = worse[0] ?? noUsual ?? null;
  const where = fr.usual.source === "setting" ? ` ${FR_SETTING_WHERE[fr.usual.setting]}` : "";
  let headline: string;
  if (worse[0]) {
    const w = worse[0];
    headline = `${w.label} ran high in your French: ${f1(w.per100)} per 100 French words against your usual ${f1(w.usualPer100!)}${where}.`;
  } else if (noUsual) {
    headline = `${noUsual.label} came up ${noUsual.count} times in ${words} French words. There is no usual to compare with yet.`;
  } else if (better[0]) {
    const b = better[0];
    headline = `${b.label} ${b.key === "fr:restart" ? "was" : "were"} down in your French: ${f1(b.per100)} per 100 French words against your usual ${f1(b.usualPer100!)}${where}.`;
  } else if (fr.usual.source === "none") {
    headline = `${words} French words, and no habit came up 3 times or more. There is no usual to compare with yet.`;
  } else headline = `Your French looked typical: ${words} French words, and nothing ran high against your usual${where}.`;
  return out("ok", habits, focus?.key ?? null, headline, focus ? FR_NEXT_TIME[focus.key] : "Nothing ran high. Keep speaking French as often as you can.", `[coach] French recap: ${focus ? FR_WRIST[focus.key] : "nothing ran high"}`);
}
