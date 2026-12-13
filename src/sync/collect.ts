// Builds the connector payload from the running hub's own API (over loopback), so the sync sends
// exactly what the hub already shows the learner: rates, recaps, drills and lesson packets built from
// the lines Bee tagged as theirs. Raw transcripts are never read here.
//
// Every text field is cut to the connector's limit. Packet context lines (other speakers' words next
// to the learner's line) go only when the hub's "conversation context" setting is on; otherwise they
// are removed here, before anything leaves the machine.
//
// Merge point with the French mode: GET /api/french (French week and usual) and GET /api/lessons
// (lesson packets and the context setting). While the hub has neither route (404), those parts are
// skipped. When src/hub/lessons/ lands, adapt its packet fields in toPacket() below, and nowhere else.
import { LIMITS, SYNC_SCHEMA_VERSION, type BeforeAfter, type DrillSummary, type HabitTrendRow, type HabitTrends, type LessonPacket, type RecapSummary, type SyncPayload } from "../../connector/src/shared/types.js";
import type { CardView, Recap, RecapList, SettingsResponse, StatsResponse, TransferResponse } from "../hub/contract.js";
import { SETTING_NAME } from "../hub/contract.js";
import { habitNameOf } from "../hub/habitNames.js";
import type { HubResult } from "../mcp/hubClient.js";

export interface HubGet {
  call<T>(method: "GET", path: string): Promise<HubResult<T>>;
}

export const MIN_WORDS = 400; // the words a fair comparison needs (as the pre-registered check)

const cut = (s: unknown, n: number = LIMITS.text) => String(s ?? "").slice(0, n);
const r2 = (n: number) => Math.round(n * 100) / 100;
const isDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

function compare(week: { per100: number; ci95?: [number, number]; words: number }, usual: { per100: number; words: number } | null): HabitTrendRow["compare"] {
  if (!usual || week.words < MIN_WORDS || usual.words < MIN_WORDS) return "too little data";
  const [lo, hi] = week.ci95 ?? [week.per100, week.per100];
  if (hi < usual.per100) return "lower";
  if (lo > usual.per100) return "higher";
  return "about the same";
}

const EN_KEYS = ["hedges", "fillers", "vague", "restarts"] as const;

export function englishTrends(week: StatsResponse, all: StatsResponse | null, settings: SettingsResponse | null): HabitTrends {
  const w = week.habits;
  const u = all?.habits ?? null;
  const rows: HabitTrendRow[] = EN_KEYS.map((k) => {
    const rate = w[k];
    const usual = u && u.words ? { per100: u[k].per100, words: u.words } : null;
    return { key: k, label: habitNameOf(k), count: rate.count, per100: r2(rate.per100), ci95: [r2(rate.ci95[0]), r2(rate.ci95[1])], usualPer100: usual && usual.words >= MIN_WORDS ? r2(usual.per100) : null, compare: compare({ per100: rate.per100, ci95: rate.ci95, words: w.words }, usual) };
  });
  const likes = w.fillers.breakdown?.like ?? 0;
  if (w.words) {
    const usualLikes = u?.fillers.breakdown?.like ?? 0;
    const per100 = r2((likes / w.words) * 100);
    const usual = u && u.words ? { per100: r2((usualLikes / u.words) * 100), words: u.words } : null;
    rows.splice(1, 0, { key: "filler:like", label: habitNameOf("filler:like"), count: likes, per100, usualPer100: usual && usual.words >= MIN_WORDS ? usual.per100 : null, compare: compare({ per100, words: w.words }, usual) });
  }
  const dates = week.sessions.map((s) => s.date).filter(isDate).sort();
  return {
    lang: "en",
    from: dates[0] ?? null,
    to: dates.at(-1) ?? null,
    words: w.words,
    minWords: MIN_WORDS,
    usualLabel: "your usual over all your speech so far",
    usualWords: u?.words ?? 0,
    paceWpm: null,
    rows,
    bySetting: (settings?.rates ?? []).map((r) => ({ setting: r.setting, name: r.name, words: r.words, enough: r.enough, per100: { ...r.per100 } })),
    note: settings?.line ?? null,
  };
}

// The French report (GET /api/french on the French-mode branch), read loosely so a field it renames
// costs only that field.
export function frenchTrends(r: any): HabitTrends | null {
  if (!r || r.lang !== "fr" || !r.week) return null;
  const usualAll = Array.isArray(r.usual) ? r.usual : [];
  const main = usualAll.find((u: any) => u.setting === r.week.setting && u.enough);
  const rows: HabitTrendRow[] = (r.week.habits ?? []).slice(0, 40).map((h: any) => ({
    key: cut(h.key, LIMITS.shortText),
    label: cut(h.name ?? h.key, LIMITS.shortText),
    count: Math.max(0, Math.round(Number(h.count) || 0)),
    per100: r2(Number(h.per100) || 0),
    ...(Array.isArray(h.ci95) ? { ci95: [r2(Number(h.ci95[0]) || 0), r2(Number(h.ci95[1]) || 0)] as [number, number] } : {}),
    usualPer100: typeof h.usualPer100 === "number" ? r2(h.usualPer100) : null,
    compare: ["lower", "about the same", "higher", "too little data"].includes(h.compare) ? h.compare : "too little data",
  }));
  return {
    lang: "fr",
    from: isDate(r.week.from) ? r.week.from : null,
    to: isDate(r.week.to) ? r.week.to : null,
    words: Math.max(0, Math.round(Number(r.week.words) || 0)),
    minWords: Number(r.minWords) || MIN_WORDS,
    usualLabel: main ? `your usual in ${String(main.label).toLowerCase()}` : "your usual over every setting",
    usualWords: main ? Number(main.words) || 0 : usualAll.reduce((n: number, u: any) => n + (Number(u.words) || 0), 0),
    paceWpm: typeof r.week.pace?.wpm === "number" ? r.week.pace.wpm : null,
    rows,
    bySetting: usualAll.slice(0, 10).map((u: any) => ({ setting: cut(u.setting, LIMITS.shortText), name: cut(u.label, LIMITS.shortText), words: Number(u.words) || 0, enough: !!u.enough, per100: Object.fromEntries(Object.entries(u.per100 ?? {}).map(([k, v]) => [cut(k, LIMITS.shortText), typeof v === "number" ? v : null])) })),
    note: r.status === "ok" ? null : cut(r.message),
  };
}

export function beforeAfterOf(t: Pick<TransferResponse, "headline" | "prereg" | "habits"> | null | undefined, lang: "en" | "fr"): BeforeAfter | null {
  if (!t || !Array.isArray(t.habits)) return null;
  const verdict: Record<string, string> = { "not drilled yet": "not practised yet", invalid: "not counted" };
  return {
    lang,
    headline: cut(t.headline),
    registeredAt: t.prereg?.registeredAt ? cut(t.prereg.registeredAt, LIMITS.shortText) : null,
    habits: t.habits.slice(0, 20).map((h) => ({
      key: cut(h.habit, LIMITS.shortText),
      label: cut(lang === "en" ? habitNameOf(h.habit) : (h.label ?? h.habit), LIMITS.shortText),
      role: h.role === "control" ? "left alone" : "practised",
      verdict: cut(verdict[h.verdict] ?? h.verdict, LIMITS.shortText),
      beforePer100: h.before?.words ? r2(h.before.per100) : null,
      afterPer100: h.after?.words ? r2(h.after.per100) : null,
      beforeWords: h.before?.words ?? 0,
      afterWords: h.after?.words ?? 0,
    })),
  };
}

export function recapOf(r: Recap): RecapSummary {
  const setting = r.setting?.setting ? SETTING_NAME[r.setting.setting] : null;
  return {
    id: cut(r.id, 80).replace(/[^A-Za-z0-9_.:#-]/g, "_"),
    endedAt: new Date(r.endedAt).toISOString(),
    durationMin: Math.round(r.durationMs / 60_000),
    setting,
    headline: cut(r.headline),
    narration: cut(r.narration),
    words: r.metrics.wearerWords,
    wpm: r.metrics.wpm,
    usualWpm: r.metrics.baselineWpm,
    habits: r.metrics.habits.slice(0, 20).map((h) => ({ key: cut(h.key, LIMITS.shortText), label: cut(habitNameOf(h.key), LIMITS.shortText), per100: r2(h.per100), usualPer100: h.baselinePer100 == null ? null : r2(h.baselinePer100), verdict: h.verdict })),
    moment: r.moment ? { text: cut(r.moment.text), rephrase: cut(r.moment.rephrase), habit: cut(habitNameOf(r.moment.habit), LIMITS.shortText) } : null,
  };
}

export function drillOf(c: CardView): DrillSummary {
  return { id: cut(c.id, 80).replace(/[^A-Za-z0-9_.:#-]/g, "_"), lang: c.lang, habit: cut(c.habit?.label ?? c.type, LIMITS.shortText), said: cut(c.said), target: cut(c.resay || c.fix), box: c.box, due: c.due, passes: c.passes, fails: c.fails };
}

// One lesson packet from GET /api/lessons. Context lines only when `contextOn`.
// The hub's lesson view (src/lessons/store.ts packetView) has key, said, lang, sourceNote, vocab and
// structure {name, explain}; the older shape (id, source {text, lang, where}, vocabulary) is still read.
export function toPacket(raw: any, contextOn: boolean): LessonPacket | null {
  if (!raw || typeof raw !== "object") return null;
  const p = typeof raw.said === "string" && !raw.source
    ? {
        ...raw,
        id: raw.id ?? raw.key,
        source: { text: raw.said, lang: raw.lang, ...(raw.sourceNote ? { where: raw.sourceNote } : {}) },
        vocabulary: raw.vocabulary ?? raw.vocab,
        structure: raw.structure && typeof raw.structure === "object" ? [raw.structure.name, raw.structure.explain].filter(Boolean).join(": ") : raw.structure,
      }
    : raw;
  if (!isDate(p.date) || typeof p.french !== "string" || typeof p.source?.text !== "string") return null;
  const lang = p.source.lang === "fr" ? "fr" : "en";
  const context = contextOn && Array.isArray(p.context) ? p.context.slice(0, LIMITS.contextLinesPerPacket).map((c: any) => ({ who: cut(c.who ?? "someone else", LIMITS.shortText), text: cut(c.text) })) : undefined;
  return {
    id: cut(p.id, 80).replace(/[^A-Za-z0-9_.:#-]/g, "_") || "packet",
    date: p.date,
    source: { text: cut(p.source.text), lang, ...(p.source.where ? { where: cut(p.source.where, LIMITS.shortText) } : {}) },
    french: cut(p.french),
    vocabulary: (Array.isArray(p.vocabulary) ? p.vocabulary : []).slice(0, 12).map((v: any) => ({ fr: cut(v.fr, LIMITS.shortText), en: cut(v.en, LIMITS.shortText) })),
    ...(p.structure ? { structure: cut(p.structure) } : {}),
    drill: cut(p.drill ?? p.french),
    // the hub's drill card for this lesson, so a drill said to Alexa can be graded by Bee later
    ...(typeof p.cardId === "string" && p.cardId ? { cardId: cut(p.cardId, 80).replace(/[^A-Za-z0-9_.:#-]/g, "_") } : {}),
    ...(isDate(p.due) ? { due: p.due } : {}),
    suggestion: p.suggestion !== false,
    ...(context?.length ? { context } : {}),
  };
}

export interface CollectOptions {
  tz?: string;
  now?: () => number;
  // Off forces "my lines only" whatever the hub says; the hub's setting is needed as well to send context.
  allowContext?: boolean;
}

export async function collect(hub: HubGet, o: CollectOptions = {}): Promise<SyncPayload> {
  const get = async <T>(path: string): Promise<T | null> => {
    const r = await hub.call<T>("GET", path);
    if (r.ok) return r.body;
    if (r.status === 404) return null;
    throw new Error(`the hub answered ${r.status} for ${path}: ${r.body.message}`);
  };
  const [week, all, settings, transfer, recaps, deck, french, lessons] = await Promise.all([
    get<StatsResponse>("/api/stats?range=week"),
    get<StatsResponse>("/api/stats?range=all"),
    get<SettingsResponse>("/api/settings"),
    get<TransferResponse>("/api/transfer"),
    get<RecapList>(`/api/recaps?limit=${LIMITS.recaps}`),
    get<{ cards: CardView[] }>("/api/deck"),
    get<any>("/api/french"),
    get<any>("/api/lessons"),
  ]);
  if (!week) throw new Error("the hub has no /api/stats: is it running?");
  // The hub reports the setting as context: "on" | "off" (older shape: settings.conversationContext).
  const hubContext = lessons?.context === "on" || lessons?.settings?.conversationContext === true;
  const contextOn = hubContext && o.allowContext !== false;
  const contextDays = Math.min(LIMITS.maxContextDays, Math.max(1, Math.round(Number(lessons?.settings?.contextDays) || LIMITS.maxContextDays)));
  const synthetic = [week, all, settings, transfer, recaps, french, lessons].some((x: any) => x?.synthetic === true);
  const fr = frenchTrends(french);
  const frBefore = beforeAfterOf(french?.beforeAfter ?? null, "fr");
  const packets = Array.isArray(lessons?.packets) ? lessons.packets.map((p: unknown) => toPacket(p, contextOn)).filter((p: LessonPacket | null): p is LessonPacket => !!p).slice(0, LIMITS.packets) : undefined;
  const enBefore = beforeAfterOf(transfer, "en");
  return {
    schema: SYNC_SCHEMA_VERSION,
    generatedAt: new Date(o.now ? o.now() : Date.now()).toISOString(),
    tz: o.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    synthetic,
    settings: { conversationContext: contextOn, contextDays },
    habits: { en: englishTrends(week, all, settings), ...(fr ? { fr } : {}) },
    beforeAfter: { ...(enBefore ? { en: enBefore } : {}), ...(frBefore ? { fr: frBefore } : {}) },
    ...(recaps ? { recaps: recaps.recaps.slice(0, LIMITS.recaps).map(recapOf) } : {}),
    ...(deck ? { drills: { cards: deck.cards.slice(0, LIMITS.drills).map(drillOf), practice: all?.practice ? { attempts: all.practice.attempts, counted: all.practice.counted, passed: all.practice.passed, unverified: all.practice.unverified } : null } } : {}),
    ...(packets ? { packets } : {}),
  };
}

/** What a payload carries, in counts only (for the CLI and logs: never the text). */
export function summarize(p: SyncPayload): string {
  return [
    p.synthetic ? "SYNTHETIC" : "real",
    `habits: ${Object.keys(p.habits ?? {}).join("+") || "none"}`,
    `before/after: ${Object.keys(p.beforeAfter ?? {}).join("+") || "none"}`,
    `recaps ${p.recaps?.length ?? 0}`,
    `drills ${p.drills?.cards.length ?? 0}`,
    `packets ${p.packets?.length ?? "n/a"}`,
    `context ${p.settings.conversationContext ? `on (${p.settings.contextDays} days)` : "off"}`,
  ].join(", ");
}
