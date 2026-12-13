// Where lessons live, and how they become practice cards.
//
//   <stateDir>/lessons/packets.json   the packets and the dropped lines (reasons only), gitignored
//   <stateDir>/lessons/context.json   context lines, only when you turned context on; pruned after
//                                     contextDays on every build and on hub start; deleted in one step
//                                     by `npm run lessons -- --forget-context` or DELETE /api/lessons/context
//   <stateDir>/live/lessons-settings.json   context on/off, the daily cap, the days context is kept
// Live, <stateDir> is real/ (gitignored); demo, out/demo/ (gitignored). The context file is written
// plainly (no .bak copy), so deleting it deletes every stored context line.
//
// Cards. Each packet adds one French card to the Leitner deck (real/deck.json): the re-say is the
// sentence to say, the habit is "English words in your French", and the must-say words are the
// packet's vocabulary that the sentence holds. Grading stays in src/hub/grade.ts: the grade comes
// from what Bee heard. Packets never change English cards.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readJsonSafe, removeCopies, writeJsonAtomic } from "../hub/atomic.js";
import type { HubCard } from "../hub/cards.js";
import { addDays, localDate } from "../real/deck.js";
import { FR_SETTING_WHERE } from "../hub/frenchStats.js";
import { FUNCTION_WORDS, normTokens } from "../hub/fuzzy.js";
import { appearsIn } from "./draft.js";
import type { ContextLine, DroppedLine, LessonPacket, LessonSettings, LessonView } from "./types.js";

export const PACKETS_FILE = join("lessons", "packets.json");
export const CONTEXT_FILE = join("lessons", "context.json");
export const SETTINGS_FILE = join("live", "lessons-settings.json");
export const DEFAULT_PER_DAY = 12;
export const DEFAULT_CONTEXT_DAYS = 30;
export const PER_DAY_MAX = 60;
export const CONTEXT_DAYS_MAX = 90;
export const CONTEXT_WINDOW_SEC = 30;
export const CONTEXT_MAX_LINES = 2;
export const CARD_PREFIX = "LESSON:";

const int = (x: unknown, lo: number, hi: number): number | null => (typeof x === "number" && Number.isInteger(x) && x >= lo && x <= hi ? x : typeof x === "string" && /^\d+$/.test(x) && +x >= lo && +x <= hi ? +x : null);

/** Settings: the file (set from the phone or the API), else the environment, else the defaults. */
export function loadSettings(stateDir: string | null, env: Record<string, string | undefined> = process.env): LessonSettings {
  const f = stateDir ? readJsonSafe<Partial<LessonSettings>>(join(stateDir, SETTINGS_FILE), () => ({}), () => {}) : {};
  return {
    context: f.context === "on" || f.context === "off" ? f.context : env.COACH_LESSON_CONTEXT === "on" ? "on" : "off",
    perDay: int(f.perDay, 1, PER_DAY_MAX) ?? int(env.COACH_LESSONS_PER_DAY, 1, PER_DAY_MAX) ?? DEFAULT_PER_DAY,
    contextDays: int(f.contextDays, 1, CONTEXT_DAYS_MAX) ?? int(env.COACH_LESSON_CONTEXT_DAYS, 1, CONTEXT_DAYS_MAX) ?? DEFAULT_CONTEXT_DAYS,
  };
}

/** Validate a settings change; returns the new settings or an error message. */
export function patchSettings(cur: LessonSettings, b: Record<string, unknown>): LessonSettings | { error: string } {
  const next = { ...cur };
  if (b.context !== undefined) {
    if (b.context !== "on" && b.context !== "off") return { error: "context must be on or off" };
    next.context = b.context;
  }
  if (b.perDay !== undefined) {
    const n = int(b.perDay, 1, PER_DAY_MAX);
    if (n === null) return { error: `perDay must be a whole number from 1 to ${PER_DAY_MAX}` };
    next.perDay = n;
  }
  if (b.contextDays !== undefined) {
    const n = int(b.contextDays, 1, CONTEXT_DAYS_MAX);
    if (n === null) return { error: `contextDays must be a whole number from 1 to ${CONTEXT_DAYS_MAX}` };
    next.contextDays = n;
  }
  return next;
}

export function saveSettings(stateDir: string, s: LessonSettings): void {
  writeJsonAtomic(join(stateDir, SETTINGS_FILE), { note: "French lessons settings: context on/off, lines a day sent to the model, days context is kept. No speech.", ...s });
}

// Packets

export interface PacketStore {
  version: 1;
  note: string;
  packets: LessonPacket[];
  dropped: DroppedLine[];
}

const emptyStore = (): PacketStore => ({ version: 1, note: "French lesson packets from your own lines (scrubbed) and the model's suggestions. Personal data: never commit.", packets: [], dropped: [] });

export function loadPackets(stateDir: string): PacketStore {
  const s = readJsonSafe<PacketStore>(join(stateDir, PACKETS_FILE), emptyStore, () => {});
  return { ...emptyStore(), ...s, packets: Array.isArray(s.packets) ? s.packets : [], dropped: Array.isArray(s.dropped) ? s.dropped : [] };
}

export function savePackets(stateDir: string, s: PacketStore): void {
  writeJsonAtomic(join(stateDir, PACKETS_FILE), s);
}

/** Lines sent to the model on a local date (packets and dropped drafts, context lines included). */
export function unitsUsed(s: PacketStore, date: string): number {
  return [...s.packets, ...s.dropped].filter((p) => p.date === date).reduce((n, p) => n + (p.units ?? 1), 0);
}

// Context (opt-in only)

export interface ContextStore {
  version: 1;
  note: string;
  items: Record<string, { storedAt: number; lines: ContextLine[] }>;
}
const emptyContext = (): ContextStore => ({ version: 1, note: "Context lines other people said before your lessons' lines, scrubbed. Kept only while context is on, pruned after the days set, deleted by --forget-context. Never commit.", items: {} });

export function loadContext(stateDir: string): ContextStore {
  const p = join(stateDir, CONTEXT_FILE);
  if (!existsSync(p)) return emptyContext();
  try {
    const s = JSON.parse(readFileSync(p, "utf8")) as ContextStore;
    return { ...emptyContext(), items: s && typeof s.items === "object" && s.items ? s.items : {} };
  } catch {
    return emptyContext();
  }
}

// Written plainly with a tmp file and a rename (owner-only), never with a .bak copy.
export function saveContext(stateDir: string, s: ContextStore): void {
  const p = join(stateDir, CONTEXT_FILE);
  if (!Object.keys(s.items).length) return void rmSync(p, { force: true });
  mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
  const tmp = `${p}.tmp`;
  rmSync(tmp, { force: true });
  writeFileSync(tmp, JSON.stringify(s, null, 1) + "\n", { flag: "wx", mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, p);
}

/** Remove context older than `days`. Returns how many packets' context was removed. */
export function pruneContext(stateDir: string, days: number, nowMs: number): number {
  const s = loadContext(stateDir);
  const cutoff = nowMs - days * 86_400_000;
  let n = 0;
  for (const [k, v] of Object.entries(s.items))
    if (!(v.storedAt >= cutoff)) {
      delete s.items[k];
      n++;
    }
  if (n) saveContext(stateDir, s);
  return n;
}

/** Delete every stored context line (and any copy of the file). Returns how many packets had context. */
export function forgetContext(stateDir: string): number {
  const p = join(stateDir, CONTEXT_FILE);
  const n = Object.keys(loadContext(stateDir).items).length;
  rmSync(p, { force: true });
  rmSync(`${p}.tmp`, { force: true });
  removeCopies(p);
  return n;
}

// Cards

/** The French card a packet adds to the deck. */
export function packetCard(p: LessonPacket, today: string): HubCard {
  const resayTokens = new Set(normTokens(p.drill, "fr"));
  const mustSay = p.vocab
    .map((v) => v.fr)
    .filter((w) => appearsIn(w, p.drill))
    .filter((w) => normTokens(w, "fr").some((t) => resayTokens.has(t) && !FUNCTION_WORDS.has(t) && t.length > 2))
    .slice(0, 3);
  const why = p.lang === "fr"
    ? p.changes.length
      ? `Say it the natural way: ${p.changes.map((c) => `"${c.from}" becomes "${c.to}"`).join(", ")}. ${p.structure.name}.`
      : `Your French was already natural. Say it again: ${p.structure.name}.`
    : `Say it in French: ${p.structure.name}.`;
  return {
    id: `${CARD_PREFIX}${p.key}`,
    kind: p.lang === "fr" ? "error" : "vocab",
    lang: "fr",
    type: p.lang === "fr" ? "FR_LESSON_CORRECTION" : "FR_LESSON_FROM_ENGLISH",
    key: p.key,
    session: p.session,
    said: p.said,
    fix: p.french,
    resay: p.drill,
    why,
    line: p.said,
    score: 2,
    box: 1,
    due: addDays(today, 1),
    added: today,
    relapses: 0,
    lastSeenSession: p.session,
    habit: { kind: "english", targets: [], label: "English words in your French" },
    mustSay,
    ...(p.synthetic ? { synthetic: true } : {}),
  };
}

/** Add the cards for `packets` that the deck does not have yet. Returns the cards added. */
export function addCards(deck: { cards: HubCard[] }, packets: LessonPacket[], today: string): HubCard[] {
  const have = new Set(deck.cards.map((c) => c.id));
  const add = packets.map((p) => packetCard(p, today)).filter((c) => !have.has(c.id));
  deck.cards.push(...add);
  return add;
}

// Views

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function hourIn(ms: number, tz: string): number {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "2-digit", hourCycle: "h23" }).format(new Date(ms))) % 24;
}

/** "this morning", "yesterday evening", "on Tuesday evening", "on Tuesday evening, November 3". */
export function whenWords(spokenAt: number | null, date: string, nowMs: number, tz: string): string {
  const h = spokenAt == null ? null : hourIn(spokenAt, tz);
  const part = h == null ? null : h < 12 ? "morning" : h < 17 ? "afternoon" : "evening";
  const today = localDate(nowMs, tz);
  const d = new Date(`${date}T12:00:00Z`);
  const days = Math.round((Date.parse(`${today}T12:00:00Z`) - d.getTime()) / 86_400_000);
  const wd = WEEKDAYS[d.getUTCDay()]!;
  if (days === 0) return part ? `this ${part}` : "today";
  if (days === 1) return part ? `yesterday ${part}` : "yesterday";
  if (days > 1 && days < 7) return part ? `on ${wd} ${part}` : `on ${wd}`;
  const md = `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
  return part ? `on ${wd} ${part}, ${md}` : `on ${wd}, ${md}`;
}

/** The source note: language, where (French lines only), and when. Never names or places. */
export function sourceNote(p: Pick<LessonPacket, "lang" | "setting" | "spokenAt" | "date">, nowMs: number, tz: string): string {
  const where = p.lang === "fr" && p.setting ? ` ${FR_SETTING_WHERE[p.setting]}` : "";
  return `Said in ${p.lang === "fr" ? "French" : "English"}${where} ${whenWords(p.spokenAt, p.date, nowMs, tz)}`;
}

export function packetView(p: LessonPacket, ctx: ContextLine[] | undefined, nowMs: number, tz: string): LessonView {
  return {
    key: p.key,
    cardId: `${CARD_PREFIX}${p.key}`,
    date: p.date,
    lang: p.lang,
    sourceNote: sourceNote(p, nowMs, tz),
    said: p.said,
    french: p.french,
    label: "Suggestion",
    vocab: p.vocab,
    structure: p.structure,
    drill: p.drill,
    changes: p.changes,
    context: (ctx ?? []).map((c) => ({ who: c.who, verb: /\?\s*$/.test(c.text) ? "asked" : "said", text: c.text })),
    synthetic: !!p.synthetic,
  };
}

/** Latest at the top: by when it was said, then by key. */
export const newestFirst = (a: LessonPacket, b: LessonPacket) => (b.spokenAt ?? 0) - (a.spokenAt ?? 0) || b.date.localeCompare(a.date) || b.key.localeCompare(a.key);
