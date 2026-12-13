// Every line the skill says, as pure functions of the learner's synced data. At most 2 sentences a
// turn (test/alexa-turns.test.ts checks each one). No model call: fixed wording over stored fields.
//
// Grading: the skill never grades a line itself. Alexa hears French through an English speech model,
// so its hearing is kept only as a preview, and Bee's transcript grades the line when the learner's
// Spee hub next syncs. The skill says so plainly, and says Bee's verdict once the hub has sent it.
import type { AttemptResult, DrillSummary, HabitTrends, LessonPacket, RecapSummary } from "../../shared/types.js";
import type { StoredAttempt } from "../attempts.js";
import { plural, r1, spokenDate, spokenTime, type Turn } from "./speech.js";

// One line to say in a drill: a lesson packet's drill line or a French drill card.
export interface DrillItem {
  key: string; // "p:<packet id>" or "d:<card id>"
  kind: "lesson" | "drill";
  cardId: string | null;
  fr: string; // the line to say
  due: string | null;
}

export const DRILL_ROUND = 5;

export function packetItem(p: LessonPacket): DrillItem {
  return { key: `p:${p.id}`, kind: "lesson", cardId: p.cardId ?? null, fr: p.drill, due: p.due ?? null };
}
export function drillItem(d: DrillSummary): DrillItem {
  return { key: `d:${d.id}`, kind: "drill", cardId: d.id, fr: d.target, due: d.due };
}

/** Due French items, oldest to newest: lesson packets in the deck, then French drill cards. */
export function dueItems(packets: LessonPacket[], drills: DrillSummary[], today: string): DrillItem[] {
  const seen = new Set<string>();
  const items = [...packets.filter((p) => p.due && p.due <= today).map(packetItem), ...drills.filter((d) => d.lang === "fr" && d.due <= today).map(drillItem)];
  return items
    .filter((i) => {
      // a packet and its own card are one line
      const k = i.cardId ?? i.key;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .sort((a, b) => (a.due! < b.due! ? -1 : a.due! > b.due! ? 1 : 0));
}

/** A drill round: what is due, else today's lessons, else the most recent ones. */
export function drillQueue(packets: LessonPacket[], drills: DrillSummary[], today: string): DrillItem[] {
  const due = dueItems(packets, drills, today);
  if (due.length) return due.slice(0, DRILL_ROUND);
  const todays = packets.filter((p) => p.date === today);
  if (todays.length) return todays.slice(0, DRILL_ROUND).map(packetItem);
  const latest = [...packets].sort((a, b) => (a.date < b.date ? 1 : -1));
  return latest.slice(0, DRILL_ROUND).map(packetItem);
}

export const todaysPackets = (packets: LessonPacket[], today: string) => packets.filter((p) => p.date === today);

export const NOT_LINKED: Turn = ["To use Spee French, link your Spee account in the Alexa app.", "I've sent a card there to start."];
export const NOTHING_SYNCED: Turn = ["Your Spee account is linked, but nothing has synced yet.", "Run the Spee sync on your computer, then ask me again."];
export const HELP: Turn = ["You can say today's lessons, what's due, drill me, my habits, or my last recap.", "In a drill, say the French line after me, and Bee grades it from your conversation."];
export const BYE: Turn = ["À bientôt."];
export const NOT_UNDERSTOOD: Turn = ["Sorry, I didn't get that.", "Say today's lessons, what's due, drill me, my habits, or my last recap."];
export const ERROR: Turn = ["Sorry, Spee couldn't answer just now.", "Please try again in a moment."];
export const REPROMPT_MENU: Turn = ["Say today's lessons, what's due, drill me, my habits, or my last recap."];
export const REPROMPT_DRILL: Turn = ["Say the French line, or say skip."];

export function launch(nToday: number, nDue: number, synthetic: boolean): Turn {
  const demo = synthetic ? " from the demo data" : "";
  const what = nToday || nDue ? `${plural(nToday, "lesson")} today and ${plural(nDue, "review")} due${demo}` : `nothing new today${demo}`;
  return [`Spee French: ${what}.`, "Say today's lessons, what's due, drill me, my habits, or my last recap."];
}

export function lesson(p: LessonPacket, i: number, n: number): Turn {
  const from = p.source.lang === "fr" ? "from a line you said in French; more natural:" : `from your line "${p.source.text}": in French,`;
  return [`Lesson ${i + 1} of ${n}, ${from}`, { fr: p.french }, i + 1 < n ? "Say next, or drill me to practise." : "Say drill me to practise these."];
}

export function noLessonsToday(latest: string | null): Turn {
  return latest ? [`No new lessons today; the latest are from ${spokenDate(latest)}.`, "Say drill me to practise them."] : ["No lessons have synced yet.", "They come from your own lines once your Spee hub syncs."];
}

export function due(items: DrillItem[], nextDue: string | null): Turn {
  if (!items.length) return nextDue ? [`Nothing is due today; your next review is on ${spokenDate(nextDue)}.`, "Say drill me to practise anyway."] : ["Nothing is due for review.", "Say today's lessons to hear what's new."];
  const oldest = items[0]!.due;
  return [`${plural(items.length, "review")} ${items.length === 1 ? "is" : "are"} due${oldest ? `, the oldest from ${spokenDate(oldest)}` : ""}.`, "Say drill me to start."];
}

export function drillPrompt(item: DrillItem, i: number, n: number): Turn {
  return [`${i === 0 ? `Drill, ${plural(n, "line")}. ` : "Next. "}Say after me:`, { fr: item.fr }];
}

export function drillSaved(next: DrillItem | null, i: number, n: number, caught: boolean): Turn {
  const saved = caught ? "Saved for Bee to grade." : "I didn't catch the words, but Bee may have: saved for Bee to grade.";
  if (!next) return [saved, `That's the round: ${plural(n, "line")} for Bee, graded when your Spee hub next syncs.`];
  return [saved, "Next, say after me:", { fr: next.fr }];
}

export function drillEnded(saved: number): Turn {
  return saved ? [`That's ${plural(saved, "line")} for Bee to grade when your Spee hub next syncs.`, "À bientôt."] : ["No lines this time.", "À bientôt."];
}

export function nothingToDrill(): Turn {
  return ["There's nothing to drill yet.", "Lessons come from your own lines once your Spee hub syncs."];
}

const COMPARE: Record<string, string> = { lower: "lower than your usual", "about the same": "about your usual", higher: "higher than your usual", "too little data": "not enough words yet to compare" };

export function habits(h: HabitTrends | null): Turn {
  if (!h) return ["No French habit data has synced yet.", "Speak some French with Bee on, then sync your Spee hub."];
  if (h.words < h.minWords) return [`This week you've said ${plural(h.words, "French word")}, short of the ${h.minWords} a fair comparison needs.`, "Keep speaking French and ask me again."];
  const rows = h.rows.filter((r) => r.compare !== "too little data").slice(0, 2);
  if (!rows.length) return [`This week: ${plural(h.words, "French word")}, not enough of your usual yet to compare.`, "Ask me again after more French."];
  const parts = rows.map((r) => `${r.label} ${r1(r.per100)} per 100 words, ${COMPARE[r.compare]}`);
  return [`This week in French, over ${h.words} words: ${parts.join("; ")}.`];
}

const RECAP_VERDICT: Record<string, string> = { better: "below your usual", typical: "about your usual", worse: "above your usual", "no-baseline": "with no usual yet" };

export function recap(r: RecapSummary | undefined, tz: string): Turn {
  if (!r) return ["No conversation recap has synced yet.", "One appears after Bee records a conversation and your hub syncs."];
  const h = r.habits.find((x) => x.verdict !== "no-baseline") ?? r.habits[0];
  const when = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "long" }).format(new Date(r.endedAt));
  const head = `Your last conversation, ${when}${r.setting ? `, ${r.setting}` : ""}, ${plural(Math.round(r.durationMin), "minute")}: ${r.headline.replace(/[.!?]+$/, "")}.`;
  return h ? [head, `${h.label[0]!.toUpperCase()}${h.label.slice(1)} ${RECAP_VERDICT[h.verdict]}.`] : [head];
}

function verdictWords(r: AttemptResult): string {
  if (r.status === "passed") return "a pass";
  return `not yet${r.reason ? `, ${r.reason}` : ""}`;
}

export function howDidIDo(latest: StoredAttempt | undefined, tz: string): Turn {
  if (!latest) return ["You haven't said a drill line to me yet.", "Say drill me to start."];
  const at = spokenTime(latest.attempt.speechEndAt, tz);
  if (!latest.result) return [`Bee hasn't graded your line from ${at} yet.`, "It does when your Spee hub next syncs, so ask me after that."];
  // "not checked": Bee never graded it (no matching line, Bee unreachable, the card gone), so it doesn't count.
  if (latest.result.status === "not checked") return [`Bee couldn't check your line from ${at}: ${latest.result.reason ?? "it wasn't in your Bee conversation"}, so it doesn't count.`];
  return [`Bee graded your line from ${at}: ${verdictWords(latest.result)}.`];
}
