// The read-only MCP tools ChatGPT calls. Each answers in short plain text built by fixed code from
// the learner's synced data: no model call, no write, no other user's data (the user id is bound
// when the server is built for one request, and no tool takes a user id).
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { BeforeAfter, DrillSummary, HabitTrends, LessonPacket, RecapSummary } from "../shared/types.js";
import { getBeforeAfter, getHabits, getPractice, getProfile, listDrills, listPackets, listRecaps, type Profile } from "./data.js";
import type { Store } from "./store.js";

export const SERVER_INSTRUCTIONS =
  "Spee is a speaking and French-learning coach. These tools read the learner's own Spee data, as last synced from their Spee hub: French lesson packets from their own lines, reviews due, conversation recaps, habit trends against their usual, drills and the before/after check. To practise, quiz them from the 'Say it' lines. Never invent rates or verdicts; when a tool says too little data, say so.";

export const TOOL_NAMES = ["todays_french_lessons", "lessons_due_for_review", "last_session_recap", "habit_trends", "drill_results", "before_after_check", "sync_status"] as const;

const r1 = (n: number) => Math.round(n * 10) / 10;

export function localDate(ms: number, tz: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

function localTime(iso: string, tz: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz, dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function ago(iso: string | null, nowMs: number): string {
  if (!iso) return "never";
  const m = Math.round((nowMs - Date.parse(iso)) / 60_000);
  if (m < 2) return "just now";
  if (m < 90) return `${m} minutes ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} hours ago`;
  return `${Math.round(h / 24)} days ago`;
}

function footer(p: Profile | null, nowMs: number, kind?: string): string {
  if (!p?.lastSyncAt) return "No data has been synced yet. Run `npm run connector:sync` on the Spee hub.";
  const at = (kind && p.syncedKinds[kind]) || p.lastSyncAt;
  return `${p.synthetic ? "SYNTHETIC DEMO DATA. " : ""}Synced ${ago(at, nowMs)} (${localTime(at, p.tz)}).`;
}

const LANG_NAME = { en: "English", fr: "French" } as const;

export function packetText(pk: LessonPacket, n: number): string {
  const lines = [`${n}. You said${pk.source.where ? ` ${pk.source.where}` : ""} (${LANG_NAME[pk.source.lang]}): "${pk.source.text}"`, `   In French${pk.suggestion ? " (suggested)" : ""}: ${pk.french}`];
  if (pk.vocabulary.length) lines.push(`   Words: ${pk.vocabulary.map((v) => `${v.fr} = ${v.en}`).join("; ")}`);
  if (pk.structure) lines.push(`   Notice: ${pk.structure}`);
  lines.push(`   Say it: ${pk.drill}`);
  for (const c of pk.context ?? []) lines.push(`   Context, ${c.who} said: "${c.text}"`);
  if (pk.due) lines.push(`   Next review: ${pk.due}`);
  return lines.join("\n");
}

export function lessonsText(packets: LessonPacket[], day: string, today: string): string {
  const todays = packets.filter((p) => p.date === day);
  if (!todays.length) {
    const latest = packets.map((p) => p.date).sort().at(-1);
    return `No French lesson packets for ${day === today ? `today (${day})` : day}.${latest ? ` The latest packets are from ${latest}.` : " None have been synced yet."}`;
  }
  return [`French lesson packets for ${day === today ? `today (${day})` : day}, from your own lines (${todays.length}):`, ...todays.map((p, i) => packetText(p, i + 1))].join("\n");
}

export function dueText(packets: LessonPacket[], drills: DrillSummary[], today: string, limit: number): string {
  const items = [
    ...packets.filter((p) => p.due && p.due <= today).map((p) => ({ due: p.due!, line: `French lesson, due ${p.due}. Say it: ${p.drill} (your line: "${p.source.text}")` })),
    ...drills.filter((d) => d.due <= today).map((d) => ({ due: d.due, line: `Drill (${d.habit}, ${LANG_NAME[d.lang]}), due ${d.due}, box ${d.box}. Say: ${d.target} (you said: "${d.said}")` })),
  ].sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : 0));
  if (!items.length) {
    const next = [...packets.map((p) => p.due).filter((x): x is string => !!x), ...drills.map((d) => d.due)].sort()[0];
    return `Nothing is due for review today (${today}).${next ? ` The next review is on ${next}.` : ""}`;
  }
  const shown = items.slice(0, limit);
  return [`Due for review by ${today} (${items.length}${items.length > shown.length ? `, showing the oldest ${shown.length}` : ""}):`, ...shown.map((x, i) => `${i + 1}. ${x.line}`)].join("\n");
}

export function recapText(r: RecapSummary | undefined, tz: string): string {
  if (!r) return "No conversation recap has been synced yet.";
  const lines = [`Last conversation: ${localTime(r.endedAt, tz)}${r.setting ? `, ${r.setting}` : ""}, ${Math.round(r.durationMin)} min, ${r.words} of your words.`, r.headline];
  const verdict = { better: "below your usual", typical: "about your usual", worse: "above your usual", "no-baseline": "no usual yet" } as const;
  for (const h of r.habits) lines.push(`- ${h.label}: ${r1(h.per100)} per 100 words${h.usualPer100 != null ? ` (usual ${r1(h.usualPer100)})` : ""}, ${verdict[h.verdict]}`);
  if (r.wpm != null) lines.push(`- Pace: ${Math.round(r.wpm)} words a minute${r.usualWpm != null ? ` (usual ${Math.round(r.usualWpm)})` : ""}`);
  if (r.moment) lines.push(`Your line: "${r.moment.text}". Said plainly: "${r.moment.rephrase}"`);
  return lines.join("\n");
}

export function trendsText(h: HabitTrends | null, lang: "en" | "fr"): string {
  if (!h) return `No ${LANG_NAME[lang]} habit data has been synced yet.`;
  const head = `${LANG_NAME[lang]} this week (${h.from ?? "?"} to ${h.to ?? "?"}): ${h.words} of your words, compared with ${h.usualLabel} (${h.usualWords} words).`;
  const lines = [head];
  if (h.words < h.minWords) lines.push(`Too little data for a fair comparison: ${h.words} of the ${h.minWords} words it needs.`);
  for (const r of h.rows) {
    const usual = r.usualPer100 != null ? `usual ${r1(r.usualPer100)}` : "no usual yet";
    lines.push(`- ${r.label}: ${r1(r.per100)} per 100 words (${usual}): ${r.compare}`);
  }
  if (h.paceWpm != null) lines.push(`- Pace: ${Math.round(h.paceWpm)} words a minute`);
  const settings = h.bySetting.filter((s) => s.enough);
  if (settings.length) lines.push(`Usual by setting: ${settings.map((s) => `${s.name} (${s.words} words)`).join(", ")}.`);
  if (h.note) lines.push(h.note);
  return lines.join("\n");
}

export function drillsText(drills: DrillSummary[], practice: { attempts: number; counted: number; passed: number; unverified: number } | null, lang: "en" | "fr" | "all", limit: number): string {
  const xs = drills.filter((d) => lang === "all" || d.lang === lang).sort((a, b) => b.passes + b.fails - (a.passes + a.fails) || (a.due < b.due ? -1 : 1));
  const lines: string[] = [];
  if (practice) lines.push(`Practice so far: ${practice.attempts} tries, ${practice.counted} checked by Bee, ${practice.passed} passed, ${practice.unverified} not verified.`);
  if (!xs.length) return [...lines, `No ${lang === "all" ? "" : `${LANG_NAME[lang]} `}drills have been synced yet.`].join("\n");
  lines.push(`Drills (${xs.length}${xs.length > limit ? `, showing ${limit}` : ""}):`);
  for (const d of xs.slice(0, limit)) lines.push(`- ${d.habit} (${LANG_NAME[d.lang]}): "${d.target}". ${d.passes} passed, ${d.fails} failed, box ${d.box}, next due ${d.due}.`);
  return lines.join("\n");
}

export function beforeAfterText(b: BeforeAfter | null, lang: "en" | "fr"): string {
  if (!b) return `No ${LANG_NAME[lang]} before/after check has been synced yet.`;
  const lines = [b.headline];
  if (b.registeredAt) lines.push(`Habits picked on ${b.registeredAt}, before any practice:`);
  for (const h of b.habits) {
    const nums = h.beforePer100 != null && h.afterPer100 != null ? `${r1(h.beforePer100)} before, ${r1(h.afterPer100)} after per 100 words` : `${h.beforeWords} words before, ${h.afterWords} after`;
    lines.push(`- ${h.label} (${h.role}): ${h.verdict}, ${nums}`);
  }
  lines.push("It is a small pilot: it can show a drop, not prove what caused it.");
  return lines.join("\n");
}

export function statusText(p: Profile | null, counts: Record<string, number>, nowMs: number): string {
  if (!p) return "Signed in. No data has been synced yet. Run `npm run connector:sync` on the Spee hub.";
  const kinds = Object.entries(p.syncedKinds)
    .sort()
    .map(([k, at]) => `${k} ${ago(at, nowMs)}`);
  return [
    `Signed in as learner ${p.userId.slice(0, 8)} (time zone ${p.tz}).`,
    p.lastSyncAt ? `Last sync ${ago(p.lastSyncAt, nowMs)} (${localTime(p.lastSyncAt, p.tz)}).` : "Nothing synced yet.",
    kinds.length ? `By kind: ${kinds.join(", ")}.` : "",
    `Stored: ${counts.recaps} recaps, ${counts.drills} drills, ${counts.packets} lesson packets.`,
    `Conversation context: ${p.settings?.conversationContext ? `on (kept ${p.settings.contextDays} days)` : "off (your lines only)"}.`,
    p.synthetic ? "This is SYNTHETIC DEMO DATA." : "",
  ]
    .filter(Boolean)
    .join("\n");
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const dateArg = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD").optional();
const langArg = z.enum(["en", "fr"]).optional();

// One server per request, bound to one user.
export function buildMcpServer(store: Store, userId: string, nowMs: () => number = Date.now): McpServer {
  const server = new McpServer({ name: "spee", version: "1.0.0" }, { instructions: SERVER_INSTRUCTIONS });
  const reply = (body: string, p: Profile | null, kind?: string) => ({ content: [{ type: "text" as const, text: `${body}\n\n${footer(p, nowMs(), kind)}` }] });
  const today = (p: Profile | null) => localDate(nowMs(), p?.tz ?? "UTC");

  server.registerTool(
    "todays_french_lessons",
    { title: "Today's French lessons", description: "French lesson packets built from the learner's own lines on one day (default today): their line, the natural French, words, one structure and a say-it-out-loud drill.", inputSchema: { date: dateArg.describe("a local date, YYYY-MM-DD (default today)") }, annotations: READ_ONLY },
    async ({ date }) => {
      const p = await getProfile(store, userId);
      return reply(lessonsText(await listPackets(store, userId), date ?? today(p), today(p)), p, "packets");
    },
  );
  server.registerTool(
    "lessons_due_for_review",
    { title: "Due for review", description: "French lesson packets and drills due for review today or overdue, the oldest at the top.", inputSchema: { limit: z.number().int().min(1).max(30).optional().describe("at most this many (1-30, default 10)") }, annotations: READ_ONLY },
    async ({ limit }) => {
      const p = await getProfile(store, userId);
      return reply(dueText(await listPackets(store, userId), await listDrills(store, userId), today(p), limit ?? 10), p);
    },
  );
  server.registerTool(
    "last_session_recap",
    { title: "Last conversation recap", description: "The recap of the learner's most recent conversation: setting, headline, habits against their usual, pace, and one of their own lines said plainly.", inputSchema: {}, annotations: READ_ONLY },
    async () => {
      const p = await getProfile(store, userId);
      return reply(recapText((await listRecaps(store, userId))[0], p?.tz ?? "UTC"), p, "recaps");
    },
  );
  server.registerTool(
    "habit_trends",
    { title: "Habit trends", description: "This week's speaking habits in English or French (unsure words, fillers, starting over, English words in French), each against the learner's own usual. Says 'too little data' when there is.", inputSchema: { language: langArg.describe("en or fr (default en)") }, annotations: READ_ONLY },
    async ({ language }) => {
      const lang = language ?? "en";
      const p = await getProfile(store, userId);
      return reply(trendsText((await getHabits(store, userId, lang))?.data ?? null, lang), p, `habits_${lang}`);
    },
  );
  server.registerTool(
    "drill_results",
    { title: "Drills and results", description: "The learner's drills (lines from their own speech to say again): passes, fails, Leitner box and next due date, plus practice totals.", inputSchema: { language: z.enum(["en", "fr", "all"]).optional().describe("en, fr or all (default all)"), limit: z.number().int().min(1).max(50).optional().describe("1-50, default 15") }, annotations: READ_ONLY },
    async ({ language, limit }) => {
      const p = await getProfile(store, userId);
      return reply(drillsText(await listDrills(store, userId), await getPractice(store, userId), language ?? "all", limit ?? 15), p, "drills");
    },
  );
  server.registerTool(
    "before_after_check",
    { title: "Is the practice working", description: "The pre-registered before/after check in English or French: did the practised habits drop in later real speech, against a habit left alone.", inputSchema: { language: langArg.describe("en or fr (default en)") }, annotations: READ_ONLY },
    async ({ language }) => {
      const lang = language ?? "en";
      const p = await getProfile(store, userId);
      return reply(beforeAfterText((await getBeforeAfter(store, userId, lang))?.data ?? null, lang), p, `before_after_${lang}`);
    },
  );
  server.registerTool(
    "sync_status",
    { title: "Connection and sync status", description: "Who is signed in (an opaque learner id), when each kind of Spee data last synced, and how much is stored.", inputSchema: {}, annotations: READ_ONLY },
    async () => {
      const p = await getProfile(store, userId);
      const counts = { recaps: (await listRecaps(store, userId)).length, drills: (await listDrills(store, userId)).length, packets: (await listPackets(store, userId)).length };
      return { content: [{ type: "text" as const, text: statusText(p, counts, nowMs()) }] };
    },
  );
  return server;
}
