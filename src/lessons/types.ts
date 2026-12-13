// French lessons from your own day: the shapes the builder stores, the hub serves (GET /api/lessons,
// /api/lessons/settings) and the phone page reads. No Node imports, so the phone page can use them.
//
// A packet is one line you said, turned into a small lesson: the phrase as you said it (with names
// replaced by plain stand-ins), the model's natural French beside it (a suggestion, never a verdict),
// a few vocabulary pairs, one structure, and a sentence to say out loud. A French line also lists
// what changed and why.

export type LessonLang = "en" | "fr";
export type LessonSetting = "class" | "volunteering" | "practice" | "casual";

export interface VocabPair {
  fr: string;
  en: string;
}

export interface LessonChange {
  from: string; // what you said
  to: string; // the natural French
  why: string; // in plain English
}

export interface LessonStructure {
  name: string; // "Asking politely with pourriez-vous"
  explain: string; // one or two plain sentences
}

/** One stored packet (<stateDir>/lessons/packets.json, gitignored). */
export interface LessonPacket {
  key: string; // the line key (u:<utteranceId>); one packet per line
  session: string;
  date: string; // local date you said it (YYYY-MM-DD)
  spokenAt: number | null; // epoch ms
  lang: LessonLang; // the language you said it in
  setting: LessonSetting | null; // where a French line was said (class schedule or your mark)
  said: string; // your line, after the scrub (names replaced by stand-ins)
  french: string; // the model's natural French: a suggestion
  vocab: VocabPair[];
  structure: LessonStructure;
  drill: string; // the French sentence to say out loud (the card's re-say)
  changes: LessonChange[]; // French lines: what changed and why
  label: "suggestion";
  modelId: string;
  units: number; // lines sent to the model for it (your line plus any context lines)
  createdAt: string;
  synthetic?: boolean; // demo packet (invented text)
}

/** A line that was sent to the model and did not become a packet, with the reason (no text). */
export interface DroppedLine {
  key: string;
  date: string;
  reason: string;
  units: number;
  at: string;
}

export interface ContextLine {
  who: string; // "Someone else" (never a name)
  text: string; // scrubbed
}

export interface LessonSettings {
  context: "off" | "on";
  perDay: number; // lines sent to the model per local day, context lines included
  contextDays: number; // days stored context is kept
}

export const CONTEXT_EXPLAIN =
  "Include conversation context: keeps a few lines other people said right before yours, scrubbed, for 30 days, and sends them to the same model to explain your line. Keep it off unless the people present know.";

/** What GET /api/lessons serves for one packet. */
export interface LessonView {
  key: string;
  cardId: string;
  date: string;
  lang: LessonLang;
  sourceNote: string; // "Said in French in class on Tuesday evening"
  said: string;
  french: string;
  label: "Suggestion";
  vocab: VocabPair[];
  structure: LessonStructure;
  drill: string;
  changes: LessonChange[];
  context: { who: string; verb: "asked" | "said"; text: string }[];
  synthetic: boolean;
}

export interface LessonsResponse {
  dataLabel: string | null;
  synthetic: boolean;
  date: string | null; // the ?date= filter, if any
  today: string;
  packets: LessonView[]; // latest at the top
  numbersHidden: boolean;
  // counts: null while numbers are hidden (GET /api/display hideNumbers)
  total: number | null;
  usedToday: number | null;
  perDay: number | null;
  message: string; // plain words for an empty list
  context: "off" | "on"; // the context setting, so a paired phone can show the switch
  contextExplain: string;
}

export interface LessonSettingsResponse extends LessonSettings {
  explain: string;
  storedContext: number | null; // packets with stored context (null while numbers are hidden)
}
