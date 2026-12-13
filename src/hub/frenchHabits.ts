// French habit lists, beside the English ones in habits.ts. Every habit here is counted by a fixed
// list and a plain rule, never by a model. They read the wearer's French lines only (a line whose
// dominant language is French, src/real/text.ts `dominantLang`).
//
//   fillers         euh, ben, bah, genre, du coup, en fait, tu vois, voilà. Bee writes a French "euh"
//                   as "um" or "uh" (REAL_DATA_REPORT.md, and again on 2026-12-13: 120 of 127
//                   French fillers were um or uh, none was "euh"), so those count as "euh".
//   unsure words    je pense, je crois, peut-être, un peu, je sais pas.
//   starting over   the same rule as English ("je je", "j'ai j'ai"), after the fillers are taken out.
//   English words   English words dropped into a French line, per 100 French words. Only English
//                   content words count: short words that sound like French ones ("and" for "et",
//                   "the" for "le" or "de", "who", "so", "on") and words that are also French
//                   ("question", "restaurant") are left out, because Bee writes some French
//                   sound-alikes as English (FRICTION_LOG.md, FL-36).
//
// Each rule leaves the ordinary use of the same words alone: "le genre de film", "tu vois le bus ?",
// "voilà le métro", "un peu de pain" and "je pense à toi" are not habits.
import { repeats, tokens } from "../real/text.js";

const apos = (s: string) => s.replace(/[’‘`ʼ´]/g, "'");
// Word edges that work for accented letters and apostrophes ("voilà", "j'sais").
const B = "(?<![\\p{L}\\p{N}'])";
const E = "(?![\\p{L}\\p{N}'])";
const re = (src: string) => new RegExp(src, "giu");

// Filler rules, in the order they are reported. `name` is what a person sees.
interface Rule {
  name: string;
  re: RegExp;
}
const DETERMINER = "(?:le|un|du|ce|cet|quel|quelle|mon|ton|son|notre|votre|leur|même|de|des|les|ces|nouveau)";
const CLAUSE_END = "(?=\\s*(?:[,.?!…;:]|$))";

const FILLER_RULES: Rule[] = [
  { name: "euh", re: re(`${B}(?:um+|uh+|euh+|heu+)${E}`) },
  { name: "ben", re: re(`${B}ben${E}`) },
  { name: "bah", re: re(`${B}bah${E}`) },
  { name: "genre", re: re(`(?<!${B}${DETERMINER}\\s+)${B}genre${E}`) },
  { name: "du coup", re: re(`${B}du\\s+coup${E}`) },
  { name: "en fait", re: re(`${B}en\\s+fait${E}`) },
  { name: "tu vois", re: re(`${B}tu\\s+vois${E}${CLAUSE_END}`) },
  { name: "voilà", re: re(`${B}voil[àa]${E}${CLAUSE_END}`) },
];

const UNSURE_RULES: Rule[] = [
  { name: "je pense", re: re(`${B}je\\s+pense${E}(?!\\s+(?:à|a|au|aux)${E})`) },
  { name: "je crois", re: re(`${B}je\\s+crois${E}`) },
  { name: "peut-être", re: re(`${B}peut[-\\s]être${E}`) },
  { name: "un peu", re: re(`${B}un\\s+peu${E}(?!\\s+(?:de|d')(?![\\p{L}]))`) },
  { name: "je sais pas", re: re(`${B}(?:je\\s+(?:ne\\s+)?sais\\s+pas|j'sais\\s+pas|chais\\s+pas)${E}`) },
];

function matches(rules: Rule[], text: string): string[] {
  const t = apos(text);
  const hits: { at: number; name: string }[] = [];
  for (const r of rules) for (const m of t.matchAll(new RegExp(r.re.source, r.re.flags))) hits.push({ at: m.index ?? 0, name: r.name });
  return hits.sort((a, b) => a.at - b.at).map((h) => h.name);
}

/** French fillers in a line, in order, by display name ("euh", "du coup"). */
export const frFillers = (text: string): string[] => matches(FILLER_RULES, text);
/** French unsure words in a line, in order ("je pense", "un peu"). */
export const frUnsure = (text: string): string[] => matches(UNSURE_RULES, text);

/** The line without its French fillers (and their commas), for starting over and for drill targets. */
export function stripFrFillers(text: string): string {
  let t = apos(text);
  for (const r of FILLER_RULES) t = t.replace(new RegExp(`${r.re.source},?`, r.re.flags), " ");
  return tidy(t);
}
/** The line without the given unsure words. */
export function stripFrUnsure(text: string, names: string[]): string {
  let t = apos(text);
  for (const r of UNSURE_RULES) if (names.includes(r.name)) t = t.replace(new RegExp(`${r.re.source}(?:\\s+que${E})?,?`, r.re.flags), " ");
  return tidy(t);
}
export function tidy(s: string): string {
  const t = s
    .replace(/\s+([,.?!…])/g, "$1")
    .replace(/,(\s*,)+/g, ",")
    .replace(/([.?!]),/g, "$1")
    .replace(/^[\s,]+/, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return t ? t[0]!.toUpperCase() + t.slice(1) : t;
}

/** Starting over in a French line ("je je", "j'ai j'ai"), counted after the fillers are taken out. */
export const frRestarts = (text: string): number => repeats(stripFrFillers(text));

// English content words that are not also French words. Deliberately left out: short words that
// sound like French ones and that Bee has written for French ("and", "the", "a", "an", "on", "in",
// "who", "so", "say", "see", "day", "may", "two", "no", "come", "me"), and words that are also French
// words ("long", "but", "or", "plan", "point", "test", "train", "store", "second", "accent", "ok",
// "weekend", "message", "question", "restaurant", "cinema", "parking", "photo", "date", "moment").
const ENGLISH_WORDS = new Set(
  (
    "i i'm i've i'll i'd you you're you've we we're they they're he she it it's that's there's what's let's " +
    "my your our their his her its him them myself " +
    "is are was were be been being am have has had do does did done don't doesn't didn't can't won't isn't aren't wasn't " +
    "would could should will can might must shall " +
    "this that these those what when where why how which whatever because if then than also just really actually " +
    "basically anyway maybe probably honestly literally obviously definitely seriously exactly totally kinda gonna wanna " +
    "yeah yes not like about very much many more most some any every all both each few lots " +
    "with without from into onto over under after before between during through around until since " +
    "think thought know knew mean meant want wanted need needed feel felt guess said tell told ask asked talk talked " +
    "speak spoke spoken get got make made take took give gave go went going came see saw look looked find found " +
    "work worked working meeting meetings deadline project team emails call called " +
    "school class teacher homework exam study studied learn learned lesson " +
    "shop shopping buy bought sell sold price cheap expensive money pay paid card cash " +
    "friend friends party drink drinks dinner lunch breakfast coffee food eat ate cook cooked " +
    "home house room apartment rent street city downtown bus subway car drive drove walk walked " +
    "today tomorrow yesterday tonight morning afternoon evening night week month year time " +
    "good great nice bad better best worse worst easy hard difficult busy tired happy sad fun funny weird " +
    "new old big small little high low early late fast slow right wrong true " +
    "thing things stuff something nothing everything anything someone everyone anyone " +
    "people person guy guys girl kid kids man woman " +
    "last next other same different own whole " +
    "already still again always never sometimes often usually even only though although however " +
    "sorry please thanks thank welcome hello hi bye " +
    "word words sentence language english french grammar " +
    "problem idea reason example kind way side end start"
  ).split(" "),
);

/** English words dropped into a French line, in order, lowercase. */
export function englishWords(text: string): string[] {
  return tokens(apos(text)).filter((w) => ENGLISH_WORDS.has(w));
}
/** True when `w` is on the English-words list (tests and screens use it to explain the rule). */
export const isEnglishWord = (w: string): boolean => ENGLISH_WORDS.has(w.toLowerCase());

// The lists as a person reads them: each habit, its plain label and an example, for the screens.
export interface FrenchHabitInfo {
  key: string;
  name: string;
  examples: string[];
  note?: string;
}
export const FRENCH_HABITS: FrenchHabitInfo[] = [
  { key: "fr:fillers", name: "French fillers", examples: FILLER_RULES.map((r) => r.name), note: 'Bee writes a French "euh" as "um" or "uh", so those count as "euh".' },
  { key: "fr:unsure", name: "Unsure words", examples: UNSURE_RULES.map((r) => r.name) },
  { key: "fr:restart", name: "Starting over", examples: ["je je", "j'ai j'ai"] },
  { key: "fr:english", name: "English words", examples: ["actually", "anyway", "meeting"], note: "English words inside a French line. Some are Bee mishearing French, so read it as a rough count." },
];
export const FRENCH_FILLER_NAMES = FILLER_RULES.map((r) => r.name);
export const FRENCH_UNSURE_NAMES = UNSURE_RULES.map((r) => r.name);
