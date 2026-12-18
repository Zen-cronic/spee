// GET /api/watch/today: today's drill lines for the Watch, English and French, as
// {items: [{id, track, line, status}]}. A line is the sentence to say out loud (a card's re-say, a
// French lesson's drill); nothing else from the card or the lesson goes out, so no transcript and
// no other speaker's words. Bee grades the attempt on its next sync, as everywhere in Spee; the
// status says where that stands.
import type { Attempt } from "../contract.js";
import { localDate } from "../../real/deck.js";
import type { Track } from "./devices.js";

export const TODAY_PER_TRACK = 6;

export type TodayStatus = "due" | "checking" | "passed" | "not-yet" | "unverified";

export interface TodayItem {
  id: string; // the card id (a lesson's is LESSON:<key>, the id its card gets in the deck)
  track: Track;
  line: string;
  status: TodayStatus;
}

export interface TodayCard {
  id: string;
  lang: string;
  resay: string;
  dueNow: boolean;
}

/** The attempts made on the local day `today` (YYYY-MM-DD in `tz`). */
export function attemptsOnDay(attempts: Attempt[], today: string, tz?: string): Attempt[] {
  return attempts.filter((a) => localDate(a.createdAt, tz) === today);
}

/** The status of a card from its latest attempt made today, or "due" when there is none. */
export function statusFrom(a: Attempt | undefined): TodayStatus {
  if (!a) return "due";
  if (a.status === "graded") return a.final?.pass ? "passed" : "not-yet";
  if (a.status === "unverified") return "unverified";
  return "checking";
}

/**
 * Cards due today or tried today, then today's French lesson drills that are not cards yet, at most
 * TODAY_PER_TRACK per track: the English lines first, then the French, each in deck order.
 */
export function watchToday(o: { cards: TodayCard[]; lessonDrills: { cardId: string; drill: string }[]; attemptsToday: Attempt[] }): { items: TodayItem[] } {
  const latest = new Map<string, Attempt>();
  for (const a of o.attemptsToday) {
    const prev = latest.get(a.cardId);
    if (!prev || a.createdAt >= prev.createdAt) latest.set(a.cardId, a);
  }
  const items: TodayItem[] = [];
  const seen = new Set<string>();
  const count: Record<Track, number> = { en: 0, fr: 0 };
  const push = (id: string, track: Track, line: string) => {
    if (seen.has(id) || !line.trim() || count[track] >= TODAY_PER_TRACK) return;
    seen.add(id);
    count[track]++;
    items.push({ id, track, line, status: statusFrom(latest.get(id)) });
  };
  for (const c of o.cards) if (c.dueNow || latest.has(c.id)) push(c.id, c.lang === "fr" ? "fr" : "en", c.resay);
  for (const l of o.lessonDrills) push(l.cardId, "fr", l.drill);
  // English first, then French; each track keeps its own order (a stable sort).
  return { items: [...items.filter((i) => i.track === "en"), ...items.filter((i) => i.track === "fr")] };
}
