// The lesson builder: your lines in, packets and French cards out.
//
//   1. prune stored context older than the days set (every build)
//   2. per local day: pick your lines worth a lesson (src/lessons/select.ts), skipping lines that
//      already have a packet or were dropped before, until the day's cap is spent. The cap
//      (COACH_LESSONS_PER_DAY, default 12) counts lines sent to the model: your line, plus its
//      context lines when context is on
//   3. scrub each line (and its context) and ask the model for a draft (src/lessons/draft.ts); plain
//      code checks the draft and keeps it as a packet or drops it with a reason
//   4. save the packets after each draft (a stopped run keeps what it made), and add one French
//      card per new packet to the deck
// A dry run stops after step 2 and reports counts and the expected cost only.
//
// Logs carry counts and ids only, never a line's text.
import type { CallToolFn } from "../llm/bedrock.js";
import type { SessionStats, TransientContext, WearerLine } from "../real/corpus.js";
import { localDate } from "../real/deck.js";
import { frenchSettingOf, type ClassSlot, type FrenchSetting } from "../hub/frenchStats.js";
import type { StatSession } from "../hub/stats.js";
import { draftLesson } from "./draft.js";
import { namesSeen, scrub } from "./scrub.js";
import { selectLines, type Candidate } from "./select.js";
import { CONTEXT_MAX_LINES, CONTEXT_WINDOW_SEC, loadContext, loadPackets, pruneContext, saveContext, savePackets, unitsUsed } from "./store.js";
import type { ContextLine, DroppedLine, LessonPacket, LessonSettings } from "./types.js";

// Claude Haiku 4.5 on Amazon Bedrock, on-demand, through the us. cross-region profile (the regional
// price): USD 1.10 per million input tokens and 5.50 per million output tokens (AWS Price List API,
// service AmazonBedrockFoundationModels, us-east-1, "Claude Haiku 4.5 (Amazon Bedrock Edition)",
// read 2026-12-13; https://aws.amazon.com/bedrock/pricing/).
export const PRICE_PER_M = { input: 1.1, output: 5.5 };
// Measured on synthetic lines (scripts/lessons.ts --measure): tokens per lesson call, and per
// context line added to the prompt. Used for the dry run's expected cost.
export const TOKENS_PER_CALL = { input: 1420, output: 320, perContextLine: 35 };

export const costUsd = (input: number, output: number) => (input * PRICE_PER_M.input + output * PRICE_PER_M.output) / 1e6;

/** Other speakers' lines in the 30 s before your line (at most 2), as "Someone else". In memory only. */
export function contextFor(ctx: TransientContext, line: WearerLine): { who: string; text: string }[] {
  const t0 = line.start;
  if (t0 == null) return [];
  return (ctx.get(line.session) ?? [])
    .filter((o) => o.start != null && o.start < t0 && t0 - o.start <= CONTEXT_WINDOW_SEC && o.text.trim())
    .slice(-CONTEXT_MAX_LINES)
    .map((o) => ({ who: "Someone else", text: o.text.trim() }));
}

export interface BuildInput {
  lines: WearerLine[]; // your lines (wearer-tagged), any range
  sessions: SessionStats[];
  context: TransientContext; // other speakers' lines, in memory; read only when useContext
  speakerNames: string[]; // every Bee speaker label in the pull (counts' keys)
  privateTerms: string[];
  settings: LessonSettings;
  useContext: boolean;
  stateDir: string;
  nowMs: number;
  tz: string;
  classSlot?: ClassSlot;
  marks?: Record<string, FrenchSetting>;
  dates?: { from: string; to: string }; // local dates to build (inclusive); default: every date in `lines`
  limit?: number; // at most this many drafts in this run
  dryRun?: boolean;
  llm?: CallToolFn; // required unless dryRun
  log?: (event: string, data?: Record<string, unknown>) => void;
}

export interface DayCount {
  date: string;
  candidates: number; // lines worth a lesson, without a packet yet
  picked: number; // sent (or, on a dry run, would be sent) to the model
  units: number; // lines those take from the cap, context included
  usedBefore: number;
  made: number;
  dropped: number;
  overCap: number; // candidates left for the cap
}

export interface BuildResult {
  days: DayCount[];
  made: LessonPacket[];
  dropped: DroppedLine[];
  contextPruned: number;
  calls: number;
  cacheHits: number;
  tokens: { input: number; output: number };
  expected: { calls: number; contextLines: number; inputTokens: number; outputTokens: number; usd: number };
  dropReasons: Record<string, number>;
}

function statSession(s: SessionStats, lines: WearerLine[]): StatSession {
  return { id: s.id, kind: s.kind, startMs: s.startMs, ...(s.endMs != null ? { endMs: s.endMs } : {}), lines: lines.map((l) => ({ spokenAt: l.spokenAt, spokenEndAt: l.spokenAt != null && l.start != null && l.end != null ? l.spokenAt + (l.end - l.start) * 1000 : null })) } as unknown as StatSession;
}

export async function buildLessons(b: BuildInput): Promise<BuildResult> {
  const log = b.log ?? (() => {});
  const contextPruned = b.dryRun ? 0 : pruneContext(b.stateDir, b.settings.contextDays, b.nowMs);
  const store = loadPackets(b.stateDir);
  const done = new Set([...store.packets.map((p) => p.key), ...store.dropped.map((d) => d.key)]);
  const dateOf = (l: WearerLine) => localDate(l.spokenAt ?? b.sessions.find((s) => s.id === l.session)?.startMs ?? b.nowMs, b.tz);
  const inRange = (d: string) => !b.dates || (d >= b.dates.from && d <= b.dates.to);
  const byDate = new Map<string, WearerLine[]>();
  for (const l of b.lines) {
    const d = dateOf(l);
    if (!inRange(d)) continue;
    byDate.set(d, [...(byDate.get(d) ?? []), l]);
  }
  // Names seen anywhere in the pull are scrubbed everywhere, even at the start of a sentence.
  const knownNames = namesSeen(b.lines.map((l) => l.text));
  const sessionById = new Map(b.sessions.map((s) => [s.id, s]));
  const settingOf = (sessionId: string): FrenchSetting | null => {
    const s = sessionById.get(sessionId);
    if (!s) return null;
    return frenchSettingOf(statSession(s, b.lines.filter((l) => l.session === sessionId)), { tz: b.tz, classSlot: b.classSlot, marks: b.marks }).setting;
  };

  const res: BuildResult = { days: [], made: [], dropped: [], contextPruned, calls: 0, cacheHits: 0, tokens: { input: 0, output: 0 }, expected: { calls: 0, contextLines: 0, inputTokens: 0, outputTokens: 0, usd: 0 }, dropReasons: {} };
  let budgetLeft = b.limit ?? Number.POSITIVE_INFINITY;
  const ctxStore = b.useContext && !b.dryRun ? loadContext(b.stateDir) : null;

  for (const date of [...byDate.keys()].sort()) {
    const cands = selectLines(byDate.get(date)!, done);
    const usedBefore = unitsUsed(store, date);
    let left = b.settings.perDay - usedBefore;
    const picked: { c: Candidate; ctx: { who: string; text: string }[] }[] = [];
    for (const c of cands) {
      if (budgetLeft - picked.length <= 0) break;
      const ctx = b.useContext ? contextFor(b.context, c.line) : [];
      const units = 1 + ctx.length;
      if (units > left) {
        if (left <= 0) break;
        continue; // a line with fewer context lines may still fit
      }
      left -= units;
      picked.push({ c, ctx });
    }
    const day: DayCount = { date, candidates: cands.length, picked: picked.length, units: picked.reduce((n, p) => n + 1 + p.ctx.length, 0), usedBefore, made: 0, dropped: 0, overCap: cands.length - picked.length };
    res.days.push(day);
    for (const p of picked) {
      res.expected.calls++;
      res.expected.contextLines += p.ctx.length;
    }
    budgetLeft -= picked.length;
    if (b.dryRun) continue;
    if (!b.llm) throw new Error("buildLessons: llm is required unless dryRun");

    for (const { c, ctx } of picked) {
      const lang = c.lang;
      const s = scrub(c.text, { lang, privateTerms: b.privateTerms, speakerNames: b.speakerNames, knownNames });
      // context lines are scrubbed the same way; a context line's own names are removed from the answer too
      const ctxScrubbed: ContextLine[] = ctx.map((x) => {
        const r = scrub(x.text, { lang: /[éèàçù]|\b(?:je|tu|vous|est|que|qui|le|la|les)\b/i.test(x.text) ? "fr" : "en", privateTerms: b.privateTerms, speakerNames: b.speakerNames, knownNames });
        s.removed.push(...r.removed);
        return { who: x.who, text: r.text };
      });
      const units = 1 + ctxScrubbed.length;
      const now = new Date(b.nowMs).toISOString();
      try {
        const r = await draftLesson({ said: s.text, lang, context: ctxScrubbed }, { removed: s.removed, privateTerms: b.privateTerms, speakerNames: b.speakerNames, context: ctxScrubbed }, b.llm, `lesson:${c.line.key}`);
        if (r.cached) res.cacheHits++;
        else res.calls++;
        res.tokens.input += r.cached ? 0 : (r.usage?.inputTokens ?? 0);
        res.tokens.output += r.cached ? 0 : (r.usage?.outputTokens ?? 0);
        if (!r.draft) {
          const d: DroppedLine = { key: c.line.key, date, reason: r.reason ?? "dropped", units, at: now };
          store.dropped.push(d);
          res.dropped.push(d);
          res.dropReasons[d.reason] = (res.dropReasons[d.reason] ?? 0) + 1;
          day.dropped++;
          log("lessons.dropped", { key: c.line.key, date, reason: d.reason });
        } else {
          const packet: LessonPacket = {
            key: c.line.key,
            session: c.line.session,
            date,
            spokenAt: c.line.spokenAt,
            lang,
            setting: lang === "fr" ? settingOf(c.line.session) : null,
            said: s.text,
            ...r.draft,
            label: "suggestion",
            modelId: r.modelId,
            units,
            createdAt: now,
          };
          store.packets.push(packet);
          res.made.push(packet);
          day.made++;
          if (ctxStore && ctxScrubbed.length) ctxStore.items[packet.key] = { storedAt: b.nowMs, lines: ctxScrubbed };
          log("lessons.packet", { key: c.line.key, date, lang, context: ctxScrubbed.length, cached: r.cached });
        }
      } catch (err) {
        // a model outage: stop here, keep what was made (nothing is counted for this line)
        log("lessons.model-error", { key: c.line.key, error: String((err as Error)?.message ?? err).slice(0, 200) });
        savePackets(b.stateDir, store);
        if (ctxStore) saveContext(b.stateDir, ctxStore);
        throw err;
      }
      done.add(c.line.key);
      savePackets(b.stateDir, store);
      if (ctxStore) saveContext(b.stateDir, ctxStore);
    }
  }
  res.expected.inputTokens = res.expected.calls * TOKENS_PER_CALL.input + res.expected.contextLines * TOKENS_PER_CALL.perContextLine;
  res.expected.outputTokens = res.expected.calls * TOKENS_PER_CALL.output;
  res.expected.usd = costUsd(res.expected.inputTokens, res.expected.outputTokens);
  return res;
}
