// Validation for PUT /sync/v1. Strict objects (unknown keys are refused), bounded strings, numbers
// and arrays, so a payload can never carry more than the shared types describe. The `satisfies`
// checks at the bottom fail the typecheck when this drifts from shared/types.ts.
import { z } from "zod";
import { ATTEMPT_LIMITS, LIMITS, SYNC_SCHEMA_VERSION, type AttemptResult, type SyncPayload } from "../shared/types.js";

const text = z.string().max(LIMITS.text);
const short = z.string().max(LIMITS.shortText);
const id = z.string().regex(/^[A-Za-z0-9_.:#-]{1,80}$/);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const iso = z.string().max(40).refine((s) => !Number.isNaN(Date.parse(s)), "not an ISO time");
const num = z.number().finite().min(-1e9).max(1e9);
const count = z.number().int().min(0).max(1e9);
const lang = z.enum(["en", "fr"]);

const rateRow = {
  key: short,
  label: short,
  count,
  per100: num,
  ci95: z.tuple([num, num]).optional(),
};

const habitTrends = z.strictObject({
  lang,
  from: date.nullable(),
  to: date.nullable(),
  words: count,
  minWords: count,
  usualLabel: short,
  usualWords: count,
  paceWpm: num.nullable(),
  rows: z.array(z.strictObject({ ...rateRow, usualPer100: num.nullable(), compare: z.enum(["lower", "about the same", "higher", "too little data"]) })).max(40),
  bySetting: z.array(z.strictObject({ setting: short, name: short, words: count, enough: z.boolean(), per100: z.record(short, num.nullable()) })).max(10),
  note: text.nullable(),
});

const beforeAfter = z.strictObject({
  lang,
  headline: text,
  registeredAt: short.nullable(),
  habits: z
    .array(
      z.strictObject({
        key: short,
        label: short,
        role: z.enum(["practised", "left alone"]),
        verdict: short,
        beforePer100: num.nullable(),
        afterPer100: num.nullable(),
        beforeWords: count,
        afterWords: count,
      }),
    )
    .max(20),
});

const recap = z.strictObject({
  id,
  endedAt: iso,
  durationMin: num,
  setting: short.nullable(),
  headline: text,
  narration: text,
  words: count,
  wpm: num.nullable(),
  usualWpm: num.nullable(),
  habits: z.array(z.strictObject({ key: short, label: short, per100: num, usualPer100: num.nullable(), verdict: z.enum(["better", "typical", "worse", "no-baseline"]) })).max(20),
  moment: z.strictObject({ text, rephrase: text, habit: short }).nullable(),
});

const drill = z.strictObject({
  id,
  lang,
  habit: short,
  said: text,
  target: text,
  box: z.number().int().min(0).max(20),
  due: date,
  passes: count,
  fails: count,
});

const packet = z.strictObject({
  id,
  date,
  source: z.strictObject({ text, lang, where: short.optional() }),
  french: text,
  vocabulary: z.array(z.strictObject({ fr: short, en: short })).max(12),
  structure: text.optional(),
  drill: text,
  due: date.optional(),
  suggestion: z.boolean(),
  cardId: id.optional(),
  context: z.array(z.strictObject({ who: short, text })).max(LIMITS.contextLinesPerPacket).optional(),
});

export const syncPayloadSchema = z.strictObject({
  schema: z.literal(SYNC_SCHEMA_VERSION),
  generatedAt: iso,
  tz: z.string().max(64).refine((tz) => {
    try {
      new Intl.DateTimeFormat("en-CA", { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, "not a time zone"),
  synthetic: z.boolean(),
  settings: z.strictObject({ conversationContext: z.boolean(), contextDays: z.number().int().min(1).max(LIMITS.maxContextDays) }),
  habits: z.strictObject({ en: habitTrends.optional(), fr: habitTrends.optional() }).optional(),
  beforeAfter: z.strictObject({ en: beforeAfter.optional(), fr: beforeAfter.optional() }).optional(),
  recaps: z.array(recap).max(LIMITS.recaps).optional(),
  drills: z.strictObject({ cards: z.array(drill).max(LIMITS.drills), practice: z.strictObject({ attempts: count, counted: count, passed: count, unverified: count }).nullable() }).optional(),
  packets: z.array(packet).max(LIMITS.packets).optional(),
});

// POST /sync/v1/attempts/results: what Bee made of the Alexa attempts the hub pulled.
export const attemptResultsSchema = z.strictObject({
  results: z
    .array(
      z.strictObject({
        id,
        status: z.enum(["passed", "not yet", "not checked"]),
        reason: short.optional(),
        gradedAt: iso,
      }),
    )
    .max(ATTEMPT_LIMITS.perPull),
});
export const _driftR = null as unknown as z.infer<typeof attemptResultsSchema>["results"][number] satisfies AttemptResult;

// Drift checks both ways: the parsed type is a SyncPayload, and a SyncPayload parses.
type Parsed = z.infer<typeof syncPayloadSchema>;
export const _driftA = null as unknown as Parsed satisfies SyncPayload;
export const _driftB = null as unknown as SyncPayload satisfies Parsed;
