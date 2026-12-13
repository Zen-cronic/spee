// Which of your lines are worth a lesson. A fixed rule, no model:
//   - your own conversation lines only (Bee-tagged as you, not flagged "maybe not you"); voice notes
//     are left out, as they are often readings or drills
//   - long enough to carry a structure: 6 to 30 words once fillers are taken out (a longer line
//     gives its best sentence), with at least 3 content words, so a filler-only line never counts
//   - de-duplicated: the same words said twice give one lesson
//   - ranked: French and mixed lines lead (they get corrections), then lines with a structure to
//     learn (a condition, a reason, a modal, a question, a past or future), then a comfortable length
// The daily cap is applied by the builder (src/lessons/build.ts), on this order.
import { splitSentences } from "../analyze/segment.js";
import type { WearerLine } from "../real/corpus.js";
import { FILLER_RE, countRe, stripFillers, tokens, wordCount } from "../real/text.js";

export const MIN_WORDS = 6;
export const MAX_WORDS = 30;
export const MIN_CONTENT_WORDS = 3;

const STOP = new Set(
  (
    "i me my you your we our they them he she it its the a an and or but so to of in on at for with is are was were be been am do does did " +
    "that this there here then just like yeah yes no okay ok oh um uh well really very um mm hmm right sure know think mean " +
    "je tu il elle on nous vous ils elles le la les un une des de du et ou mais donc à au en dans sur pour avec est sont c'est ça oui non bon ben bah euh voilà alors"
  ).split(" "),
);

// Wishes, needs and polite questions in French, one per line.
const FR_ASKS = [
  "je voudrais",
  "j'aimerais",
  "il faut",
  "on doit",
  "je dois",
  "je peux",
  "pourriez-vous",
  "pouvez-vous",
  "est-ce que",
  "qu'est-ce que",
];

// Structures worth a lesson, by language.
const STRUCTURE = {
  en: [
    /\b(?:if|unless|when|whenever|because|since|although|though|while|before|after|until|so that)\b/i,
    /\b(?:would|could|should|might|must|have to|has to|had to|need to|needs to|going to|want to|wanted to|used to|supposed to)\b/i,
    /\b(?:i'd like|i'll|we'll|let's|can you|could you|would you|do you|did you|are you|have you)\b/i,
    /\b(?:have|has|had) (?:\w+ )?(?:been|done|seen|gone|made|got|finished|sent)\b/i,
    /\b\w{3,}ed\b/i,
    /\?\s*$/,
  ],
  // French words carry accents, so word edges are letter lookarounds, not \b
  fr: [
    /(?<!\p{L})(?:si|quand|parce que|puisque|pendant que|avant de|après|jusqu'à|pour que|bien que)(?!\p{L})/iu,
    new RegExp(`(?<!\\p{L})(?:${FR_ASKS.join("|")})(?!\\p{L})`, "iu"),
    /(?<!\p{L})(?:ai|as|a|avons|avez|ont|suis|es|est|sommes|êtes|sont)\s+(?:\p{L}+\s+)?\p{L}+(?:é|ée|és|ées|i|is|it|u|us)(?!\p{L})/iu,
    /(?<!\p{L})(?:vais|vas|va|allons|allez|vont)\s+\p{L}+(?:er|ir|re)(?!\p{L})/iu,
    /(?<!\p{L})\p{L}+(?:ais|ait|aient|ions|iez|rai|ras|ra|rons|rez|ront)(?!\p{L})/iu,
    /\?\s*$/,
  ],
} as const;

export interface Candidate {
  line: WearerLine;
  text: string; // the sentence the lesson is about (your words, before the scrub)
  lang: "en" | "fr";
  score: number;
  structures: number;
}

const fold = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, " ").replace(/\s+/g, " ").trim();

export const contentWords = (text: string) => tokens(text).filter((w) => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w)).length;
export const structureHits = (text: string, lang: "en" | "fr") => STRUCTURE[lang].filter((re) => re.test(text)).length;

/** The part of a line a lesson is about: the line itself, or its best sentence when it is long. */
export function lessonText(line: WearerLine): string | null {
  const lang = line.dom;
  const clean = (s: string) => stripFillers(s, lang);
  const whole = clean(line.text);
  const ok = (s: string) => wordCount(s) >= MIN_WORDS && wordCount(s) <= MAX_WORDS && contentWords(s) >= MIN_CONTENT_WORDS;
  if (ok(whole)) return whole;
  const sents = splitSentences(line.text).map(clean).filter(ok);
  if (!sents.length) return null;
  return sents.sort((a, b) => structureHits(b, lang) - structureHits(a, lang) || wordCount(b) - wordCount(a))[0]!;
}

/** Your lines worth a lesson, best at the top, without duplicates and without the keys in `skip`. */
export function selectLines(lines: WearerLine[], skip: Set<string> = new Set()): Candidate[] {
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const line of lines) {
    if (line.kind !== "conversation" || line.uncertain || skip.has(line.key)) continue;
    const text = lessonText(line);
    if (!text) continue;
    const k = fold(text);
    if (seen.has(k)) continue;
    seen.add(k);
    const lang = line.dom;
    const words = wordCount(text);
    const structures = structureHits(text, lang);
    const fillers = countRe(line.text, FILLER_RE[lang]);
    const score = (lang === "fr" ? 3 : 0) + (line.lang === "mixed" ? 2 : 0) + Math.min(structures, 3) * 2 + (words >= 8 && words <= 20 ? 2 : 0) - Math.min(fillers, 4) * 0.5;
    out.push({ line, text, lang, score, structures });
  }
  return out.sort((a, b) => b.score - a.score || (a.line.spokenAt ?? 0) - (b.line.spokenAt ?? 0) || a.line.key.localeCompare(b.line.key));
}
