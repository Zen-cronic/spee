// The phone's Lessons tab, as plain data: one lesson at a time from GET /api/lessons, in plain words.
// Pure (no DOM, no fetch), so test/phone-lessons.test.ts runs it on the hub's own payloads.
import type { LessonView, LessonsResponse } from "../../../src/lessons/types.js";

export type LessonsError = "forbidden" | "offline" | "server";

export function lessonsErrorText(e: LessonsError): string {
  if (e === "forbidden") return "Lessons need the TV’s QR link: it carries this phone’s pairing key. Scan the QR on the TV’s Pair phone tab again.";
  if (e === "offline") return "Can’t reach the TV’s hub right now.";
  return "The hub couldn’t send your lessons just now.";
}

export const SETTINGS_REFUSED = "This phone can show lessons but can’t change this setting. Change it on the computer that runs Spee.";

const curly = (s: string) => s.replace(/'/g, "’");

export interface LessonModel {
  index: number; // 0-based position shown
  position: string | null; // "2 of 5"; null when numbers are hidden
  sourceNote: string;
  context: string[]; // "Someone asked: “...”"
  said: string;
  french: string;
  label: "Suggestion";
  changes: { text: string; why: string }[];
  vocab: { fr: string; en: string }[];
  structure: { name: string; explain: string };
  drill: string;
  isFrench: boolean;
}

export interface LessonsModel {
  empty: string | null; // plain words when there is nothing to show
  note: string | null; // "No lessons yet today. These are from earlier."
  lesson: LessonModel | null;
  hasPrevious: boolean;
  hasNext: boolean;
}

/** The lesson at `index` (clamped), with its neighbours' availability. */
export function lessonsModel(r: Pick<LessonsResponse, "packets" | "today" | "message" | "numbersHidden">, index: number): LessonsModel {
  const n = r.packets.length;
  if (!n) return { empty: r.message || "No lessons yet today. Lessons come from what you say.", note: null, lesson: null, hasPrevious: false, hasNext: false };
  const i = Math.max(0, Math.min(n - 1, index));
  const p = r.packets[i]!;
  const note = r.packets[0]!.date !== r.today ? "No lessons yet today. These are from earlier days." : null;
  return { empty: null, note, lesson: lessonModel(p, i, r.numbersHidden ? null : n), hasPrevious: i > 0, hasNext: i < n - 1 };
}

export function lessonModel(p: LessonView, index: number, total: number | null): LessonModel {
  return {
    index,
    position: total ? `${index + 1} of ${total}` : null,
    sourceNote: p.sourceNote,
    context: p.context.map((c) => `${c.verb === "asked" ? "Someone asked" : "Someone said"}: “${curly(c.text)}”`),
    said: curly(p.said),
    french: curly(p.french),
    label: p.label,
    changes: p.changes.map((c) => ({ text: `“${curly(c.from)}” becomes “${curly(c.to)}”`, why: curly(c.why) })),
    vocab: p.vocab.map((v) => ({ fr: curly(v.fr), en: curly(v.en) })),
    structure: { name: curly(p.structure.name), explain: curly(p.structure.explain) },
    drill: curly(p.drill),
    isFrench: p.lang === "fr",
  };
}
