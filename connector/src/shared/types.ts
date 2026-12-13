// The data the Spee hub pushes to the connector, and nothing else. The one home for the shapes both
// sides use: the hub's sync client (src/sync/) builds a SyncPayload, the connector's server
// (connector/src/server/) validates it with the zod schemas in schema.ts and stores it per user.
//
// Pure TypeScript with no imports, so the hub package and the connector package can both read it.
//
// What is in here is the learner's own derived data: rates, recaps, drills and lesson packets built
// from the lines Bee tagged as theirs. Raw Bee transcripts never appear. Other people's words appear
// only as LessonPacket.context, and only when the hub's "conversation context" setting is on.

export const SYNC_SCHEMA_VERSION = 1 as const;

// Caps the server enforces (and the sync client respects before sending).
export const LIMITS = {
  recaps: 20,
  drills: 200,
  packets: 200,
  contextLinesPerPacket: 4,
  text: 600, // characters in any one text field
  shortText: 120,
  maxContextDays: 30,
  bodyBytes: 512 * 1024,
} as const;

export type Lang = "en" | "fr";

// A rate per 100 of the learner's words in that language.
export interface RateRow {
  key: string; // habit key: "hedges", "filler:like", "fr:fillers", ...
  label: string; // the plain name a person reads: "unsure words", "French fillers"
  count: number;
  per100: number;
  ci95?: [number, number];
}

// "Is this week different from my usual?" One habit.
export interface HabitTrendRow extends RateRow {
  usualPer100: number | null; // null when the usual has too few words
  compare: "lower" | "about the same" | "higher" | "too little data";
}

// The week against the usual, for one language.
export interface HabitTrends {
  lang: Lang;
  from: string | null; // local dates, YYYY-MM-DD
  to: string | null;
  words: number;
  minWords: number; // words a fair comparison needs
  usualLabel: string; // "your usual over every setting", "your usual in French class"
  usualWords: number;
  paceWpm: number | null;
  rows: HabitTrendRow[];
  bySetting: { setting: string; name: string; words: number; enough: boolean; per100: Record<string, number | null> }[];
  note: string | null;
}

// The pre-registered before/after check, for one language.
export interface BeforeAfter {
  lang: Lang;
  headline: string;
  registeredAt: string | null;
  habits: {
    key: string;
    label: string;
    role: "practised" | "left alone";
    verdict: string; // "dropped" | "no change" | "rose" | "too little data" | "not practised yet" | ...
    beforePer100: number | null;
    afterPer100: number | null;
    beforeWords: number;
    afterWords: number;
  }[];
}

export interface RecapHabitRow {
  key: string;
  label: string;
  per100: number;
  usualPer100: number | null;
  verdict: "better" | "typical" | "worse" | "no-baseline";
}

// One conversation recap. `moment` is the learner's own words (at most a short line).
export interface RecapSummary {
  id: string;
  endedAt: string; // ISO
  durationMin: number;
  setting: string | null; // "Meeting", "Work talk", "Casual", "French class", ...
  headline: string;
  narration: string;
  words: number;
  wpm: number | null;
  usualWpm: number | null;
  habits: RecapHabitRow[];
  moment: { text: string; rephrase: string; habit: string } | null;
}

// One drill card and how it has gone so far.
export interface DrillSummary {
  id: string;
  lang: Lang;
  habit: string; // plain name of what the drill practises
  said: string; // the learner's own line
  target: string; // the line to say again
  box: number; // Leitner box
  due: string; // YYYY-MM-DD
  passes: number;
  fails: number;
}

export interface PracticeCounts {
  attempts: number;
  counted: number;
  passed: number;
  unverified: number;
}

// A small French lesson built from one of the learner's own lines.
// Merge point: the French-mode branch's packet type (src/hub/lessons/) maps onto this in
// src/sync/collect.ts only. Fields it lacks stay optional here.
export interface LessonPacket {
  id: string;
  date: string; // YYYY-MM-DD the line was said (the learner's local date)
  source: { text: string; lang: Lang; where?: string }; // the learner's own line; where: "in class"
  french: string; // the natural French for it (a suggestion, labelled so)
  vocabulary: { fr: string; en: string }[];
  structure?: string; // one structure to notice
  drill: string; // the say-it-out-loud line
  due?: string; // YYYY-MM-DD next review, when the packet is in the deck
  suggestion: boolean; // true: the French was drafted by a model
  cardId?: string; // the hub's drill card for this packet, when it has one (Alexa attempts name it)
  // Other speakers' lines next to the learner's line. Only when the hub's "conversation context"
  // setting is on; already scrubbed (a role, never a name). The server drops them otherwise.
  context?: { who: string; text: string }[];
}

export interface SyncSettings {
  conversationContext: boolean; // the hub's "include conversation context" setting
  contextDays: number; // retention for context lines, at most LIMITS.maxContextDays
}

// PUT /sync/v1. Every kind is optional: a kind that is present replaces what the server held.
export interface SyncPayload {
  schema: typeof SYNC_SCHEMA_VERSION;
  generatedAt: string; // ISO
  tz: string; // the hub's IANA time zone
  synthetic: boolean; // true for demo data
  settings: SyncSettings;
  habits?: { en?: HabitTrends; fr?: HabitTrends };
  beforeAfter?: { en?: BeforeAfter; fr?: BeforeAfter };
  recaps?: RecapSummary[];
  drills?: { cards: DrillSummary[]; practice: PracticeCounts | null };
  packets?: LessonPacket[];
}

export interface SyncResult {
  ok: true;
  userId: string;
  stored: Record<string, number>;
  droppedContextLines: number;
}

// A drill line said to Alexa. Alexa's own hearing is kept only as a preview: Bee's transcript is
// what grades it, when the hub next syncs (it pulls these, has Bee check them, and sends results).
export interface AlexaAttempt {
  id: string;
  cardId: string | null; // the hub card, when the line has one
  kind: "lesson" | "drill";
  target: string; // the line the learner was asked to say
  heard: string; // what Alexa heard (a preview, never a grade); "" when Alexa caught no words
  speechEndAt: number; // epoch ms, from Alexa's request timestamp
  createdAt: string; // ISO
}

// What Bee made of one Alexa attempt, sent back by the hub. "not checked": Bee had no matching line
// (not worn, not linked, or out of range), so the attempt does not count.
export interface AttemptResult {
  id: string;
  status: "passed" | "not yet" | "not checked";
  reason?: string; // a short spoken reason for "not yet", e.g. "a filler, um"
  gradedAt: string; // ISO
}

export const ATTEMPT_LIMITS = { heard: 200, pendingDays: 7, resultDays: 30, perPull: 50, perMinute: 30 } as const;

export const SYNC_KINDS = ["habits", "beforeAfter", "recaps", "drills", "packets"] as const;
export type SyncKind = (typeof SYNC_KINDS)[number];
