// Drafting one lesson with the model, then checking the draft in plain code.
//
// The model (Claude Haiku 4.5 on Amazon Bedrock, through src/llm/bedrock.ts callTool, which caches
// every answer by content) only suggests: the natural French, the vocabulary, the structure and the
// sentence to say. It sees your line after the scrub, and the scrubbed context lines when you turned
// context on. The checks below decide whether the draft becomes a packet:
//   french   French-dominant (more French than English words, src/real/text.ts), 3 to 40 words
//   drill    French-dominant, 3 to 25 words
//   vocab    2 to 5 pairs; a pair whose French is not in the French or the drill is removed, and a
//            draft left with fewer than 2 is dropped
//   scrub    no scrubbed term, private term, speaker name, address, id or new proper name anywhere in
//            the answer (src/lessons/scrub.ts leaks)
//   context  the answer never quotes a context line (no shared run of five words)
// A failed check drops the draft with its reason. A dropped draft is cached as a rejection with no
// text, so other speakers' words never reach cache/.
import type { Tool } from "@aws-sdk/client-bedrock-runtime";
import type { CallToolFn } from "../llm/bedrock.js";
import { langScores, wordCount } from "../real/text.js";
import { leaks, sharesFiveWords } from "./scrub.js";
import type { ContextLine, LessonChange, LessonStructure, VocabPair } from "./types.js";

export const LESSON_TOOL: Tool = {
  toolSpec: {
    name: "make_lesson",
    description: "Turn one line the learner said into a short French lesson.",
    inputSchema: {
      json: {
        type: "object",
        properties: {
          keep: { type: "boolean", description: "false when the line is only filler, a fragment, or has nothing worth learning" },
          french: { type: "string", description: "the natural everyday French for the line (for a French line: the corrected, natural French)" },
          changes: {
            type: "array",
            description: "French lines only: each change from what he said to the natural French. Empty for an English line or French that is already natural.",
            items: { type: "object", properties: { from: { type: "string" }, to: { type: "string" }, why: { type: "string", description: "one plain English sentence" } }, required: ["from", "to", "why"] },
          },
          vocab: {
            type: "array",
            description: "2 to 5 key words or short phrases, each copied exactly as it appears in your French, with its English",
            items: { type: "object", properties: { fr: { type: "string" }, en: { type: "string" } }, required: ["fr", "en"] },
          },
          structure: {
            type: "object",
            description: "one grammar point the French uses",
            properties: { name: { type: "string", description: "a short name, at most 8 words" }, explain: { type: "string", description: "one or two plain sentences, no jargon without a gloss" } },
            required: ["name", "explain"],
          },
          drill: { type: "string", description: "one French sentence of 4 to 18 words to say out loud: usually your French, shortened if it is long" },
        },
        required: ["keep", "french", "changes", "vocab", "structure", "drill"],
      },
    },
  },
};

export const LESSON_SYSTEM = [
  "You help an adult learner of French turn one thing he said today into a short French lesson. He takes a French class twice a week and practises at home.",
  "You get one line he said, in English or in French, from a speech-to-text transcript (it may have small transcription slips).",
  "Names were removed before you see the line: 'a colleague', 'a client', 'the project', 'the product', 'a link', 'a number' (in French 'un collègue', 'un client', 'le projet', 'le produit') are stand-ins. Keep them as plain stand-ins in French. Never invent a name, a town, a company, a product or a number. Generalise: keep the language, not the details.",
  "For an English line: give the natural everyday French a speaker would say (neutral standard French, understood in Canada and in France), 2 to 5 key vocabulary pairs, one structure, and a sentence to say out loud.",
  "For a French line: give the corrected, natural French, and list each change (what he said, the fix, and why, in one plain English sentence). If his French is already natural, give it back with no changes.",
  "Explanations are short and plain. Name a grammar point the way a class would (passé composé, conditionnel, subjonctif) and say in a few words what it does.",
  "Set keep to false when the line is only filler, an unfinished fragment, or has nothing worth learning.",
].join("\n");

export interface DraftInput {
  said: string; // scrubbed line
  lang: "en" | "fr";
  context: ContextLine[]; // scrubbed; empty when context is off
}

export function lessonPrompt(d: DraftInput): string {
  const lines = [`Language he spoke: ${d.lang === "fr" ? "French" : "English"}`, `His line: "${d.said}"`];
  if (d.context.length) {
    lines.push("", "Right before his line, someone else said (context only: do not quote it, do not translate it, use it only to understand his line):");
    for (const c of d.context) lines.push(`- ${c.who}: "${c.text}"`);
  }
  return lines.join("\n");
}

export interface Draft {
  french: string;
  vocab: VocabPair[];
  structure: LessonStructure;
  drill: string;
  changes: LessonChange[];
}

const fold = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[’`]/g, "'").replace(/\s+/g, " ").trim();
const str = (x: unknown, max: number) => (typeof x === "string" ? x.replace(/\s+/g, " ").trim().slice(0, max) : "");
const frenchDominant = (s: string) => {
  const { fr, en } = langScores(s);
  return fr > en;
};
/** Does `word` occur in `text` as whole words (accents, case and elision tolerant: "l'équipe" holds "équipe")? */
export function appearsIn(word: string, text: string): boolean {
  const w = fold(word).replace(/^(?:(?:le|la|les|un|une|des|du|de)\s+|l'|d')/, "");
  if (!w) return false;
  const esc = w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+");
  return new RegExp(`(?<![\\p{L}\\p{N}])${esc}(?![\\p{L}\\p{N}])`, "u").test(fold(text));
}

export interface CheckContext {
  removed: string[];
  privateTerms: string[];
  speakerNames: string[];
  context: ContextLine[];
}

/** Check a draft in plain code. Returns the kept draft, or the reason it is dropped. */
export function checkDraft(raw: unknown, c: CheckContext): { draft: Draft } | { reason: string } {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  if (o.keep === false) return { reason: "the model found nothing to learn in the line" };
  const french = str(o.french, 400);
  const drill = str(o.drill, 300);
  if (!french) return { reason: "no French in the draft" };
  if (!frenchDominant(french)) return { reason: "the French is not mostly French" };
  if (wordCount(french) < 3 || wordCount(french) > 40) return { reason: "the French is too short or too long" };
  if (!drill || !frenchDominant(drill)) return { reason: "the sentence to say is not mostly French" };
  if (wordCount(drill) < 3 || wordCount(drill) > 25) return { reason: "the sentence to say is too short or too long" };
  const vocabIn = Array.isArray(o.vocab) ? o.vocab : [];
  const vocab = vocabIn
    .map((v) => ({ fr: str((v as VocabPair)?.fr, 60), en: str((v as VocabPair)?.en, 60) }))
    .filter((v) => v.fr && v.en && (appearsIn(v.fr, french) || appearsIn(v.fr, drill)))
    .filter((v, i, xs) => xs.findIndex((y) => fold(y.fr) === fold(v.fr)) === i)
    .slice(0, 5);
  if (vocab.length < 2) return { reason: "fewer than 2 vocabulary words appear in the French" };
  const s = (o.structure && typeof o.structure === "object" ? o.structure : {}) as Record<string, unknown>;
  const structure = { name: str(s.name, 80), explain: str(s.explain, 320) };
  if (!structure.name || !structure.explain) return { reason: "no structure in the draft" };
  const changes = (Array.isArray(o.changes) ? o.changes : [])
    .map((x) => ({ from: str((x as LessonChange)?.from, 120), to: str((x as LessonChange)?.to, 120), why: str((x as LessonChange)?.why, 240) }))
    .filter((x) => x.from && x.to && x.why && fold(x.from) !== fold(x.to))
    .slice(0, 6);
  const draft: Draft = { french, vocab, structure, drill, changes };
  // Scrub check on everything the answer would store. The English side (vocab glosses, explanations,
  // "why") is read for names too; only the French "from" of a change may repeat the line itself.
  const all = [french, drill, structure.name, structure.explain, ...vocab.flatMap((v) => [v.fr, v.en]), ...changes.flatMap((x) => [x.from, x.to, x.why])].join("\n");
  const leak = leaks(all.split("\n").map((l) => (/[.?!]$/.test(l) ? l : `${l}.`)).join(" "), { removed: c.removed, privateTerms: c.privateTerms, speakerNames: c.speakerNames });
  if (leak.length) return { reason: `scrub check: ${leak.join(", ")}` };
  if (c.context.some((x) => sharesFiveWords(all, x.text))) return { reason: "the answer quotes a context line" };
  return { draft };
}

export interface DraftResult {
  draft: Draft | null;
  reason: string | null;
  modelId: string;
  cached: boolean;
  usage?: { inputTokens?: number; outputTokens?: number };
}

/** Ask the model for one lesson and check it. Never throws for a bad draft; a model outage throws. */
export async function draftLesson(d: DraftInput, c: CheckContext, llm: CallToolFn, label: string): Promise<DraftResult> {
  let reason: string | null = null;
  const r = await llm({
    system: LESSON_SYSTEM,
    user: lessonPrompt(d),
    tool: LESSON_TOOL,
    label,
    sanitize: (input) => {
      const v = checkDraft(input, c);
      if ("reason" in v) {
        reason = v.reason;
        return null;
      }
      return v.draft;
    },
  });
  if (r.input === null || r.input === undefined) return { draft: null, reason: reason ?? (r.cached ? "dropped on an earlier run" : "dropped"), modelId: r.modelId, cached: r.cached, usage: r.usage };
  return { draft: r.input as Draft, reason: null, modelId: r.modelId, cached: r.cached, usage: r.usage };
}
