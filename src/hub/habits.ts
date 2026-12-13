// Habit vocabulary shared by the grader, the stats and the transfer check. Every habit here is
// counted by a deterministic rule (regex or token rule), never by a model.
//
// Hero habits: hedges ("I guess", "kind of") and the filler "like", the two drilled habits in the
// pre-registration (prereg/transfer.json). Vague answers (vague referents such as "that thing",
// vague status such as "pretty much done", vague tags such as "and stuff") and the other fillers
// ("um") are tracked. Restarts and trailing-off are tracked too; restarts are the pre-registered
// control habit.
import { splitSentences } from "../analyze/segment.js";
import { sentenceKind, VAGUE_RE_EN, YEAH_TIC_RE } from "../real/talk.js";
import { FILLER_RE, HEDGE_RE, listRe, repeats } from "../real/text.js";
import { englishWords, frFillers, frRestarts, frUnsure } from "./frenchHabits.js";

export type HabitKind = "filler" | "hedge" | "vague" | "restart" | "trailing" | "yeah-tic" | "error" | "vocab" | "english";

export interface Habit {
  kind: HabitKind;
  targets: string[]; // lowercase phrases; empty = every phrase of that kind
  label: string;
}

// Vague status: a status with no concrete state. Vague referents: a placeholder where a name is
// needed. Both are English-only lexicons, deliberately short and literal.
export const VAGUE_STATUS_RE = /\b(?:making (?:good )?progress|pretty much done|kind of done|sort of done|almost done|mostly done|going well|getting there|working on it|should be fine|more or less|in progress|on track-ish)\b/gi;
export const VAGUE_REFERENT_RE = /\b(?:that thing|the thing|this thing|those things|the stuff|that stuff|this stuff|the issue from before|the one from before|you know what i mean|that one thing)\b/gi;

export const vagueMatches = (text: string): string[] => [...listRe(text, VAGUE_REFERENT_RE), ...listRe(text, VAGUE_STATUS_RE), ...listRe(text, VAGUE_RE_EN)];

const norm = (s: string) => s.toLowerCase().replace(/[’`]/g, "'").replace(/\s+/g, " ").trim();

// Phrase occurrences with word boundaries (case-insensitive).
export function countLiteral(text: string, phrase: string): number {
  const p = norm(phrase);
  if (!p) return 0;
  const esc = p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "[\\s,]+");
  return (norm(text).match(new RegExp(`(?<![\\p{L}\\p{N}'])${esc}(?![\\p{L}\\p{N}'])`, "giu")) ?? []).length;
}

// English keeps its lists in src/real/text.ts; French uses the plain French lists in frenchHabits.ts.
const fillersOf = (text: string, lang: "en" | "fr") => (lang === "fr" ? frFillers(text) : listRe(text, FILLER_RE.en).map((m) => m.replace(/(.)\1+$/, "$1")));
const hedgesOf = (text: string, lang: "en" | "fr") => (lang === "fr" ? frUnsure(text) : listRe(text, HEDGE_RE.en));

// Matches of one habit kind in a text, as lowercase phrases. Targets narrow filler/hedge/vague.
export function habitMatches(h: Pick<Habit, "kind" | "targets">, text: string, lang: "en" | "fr" = "en"): string[] {
  const only = (xs: string[]) => (h.targets.length ? xs.filter((x) => h.targets.includes(x)) : xs);
  switch (h.kind) {
    case "filler":
      return only(fillersOf(text, lang));
    case "hedge":
      return only(hedgesOf(text, lang));
    case "vague": {
      const lex = vagueMatches(text);
      // Every vague phrase counts on a vague card (vague answers are one habit), plus the card's
      // own excerpt when it is not in the lexicon.
      const extra = h.targets.filter((t) => !lex.includes(t) && !vagueMatches(t).length).flatMap((t) => new Array<string>(countLiteral(text, t)).fill(t));
      return [...lex, ...extra];
    }
    case "restart":
      if (lang === "fr") return new Array<string>(frRestarts(text)).fill("restart");
      return new Array<string>(repeats(text.replace(/\b(?:um+|uh+|euh+)\b/gi, " "))).fill("restart");
    case "english":
      // English words dropped into French: every listed English word, or only the card's own words.
      return only(englishWords(text));
    case "trailing":
      return splitSentences(text)
        .filter((s) => sentenceKind(s) === "trailing")
        .map(() => "trailing");
    case "yeah-tic":
      return listRe(text, YEAH_TIC_RE);
    case "error":
    case "vocab":
      return h.targets.flatMap((t) => new Array<string>(countLiteral(text, t)).fill(t));
  }
}

// Habit keys: the stable names used by stats, transfer and the pre-registration file.
//   fillers | filler:<word> | hedges | hedge:<phrase> | vague | restart | trailing | yeah-tic
// French keys start with "fr:" and are counted on French lines only (frenchHabits.ts):
//   fr:fillers | fr:filler:<word> | fr:unsure | fr:unsure:<phrase> | fr:restart | fr:english
export const HABIT_KEYS_HELP = "fillers | filler:<word> | hedges | hedge:<phrase> | vague | restart | trailing | yeah-tic | fr:fillers | fr:filler:<word> | fr:unsure | fr:unsure:<phrase> | fr:restart | fr:english";

/** The language a habit key is counted in: "fr" for the fr:* keys, else "en". */
export const keyLang = (key: string): "en" | "fr" => (key.startsWith("fr:") ? "fr" : "en");

function parseFrenchKey(key: string): Habit | null {
  const [kind, ...rest] = key.slice(3).split(":");
  const target = rest.join(":").trim().toLowerCase();
  switch (kind) {
    case "fillers":
      return { kind: "filler", targets: [], label: "French fillers (euh, ben, genre, du coup...)" };
    case "filler":
      return target ? { kind: "filler", targets: [target], label: `French filler "${target}"` } : null;
    case "unsure":
      return { kind: "hedge", targets: [], label: "unsure words in French (je pense, peut-être, un peu...)" };
    case "restart":
      return { kind: "restart", targets: [], label: "starting over in French (je je, j'ai j'ai)" };
    case "english":
      return { kind: "english", targets: [], label: "English words in your French" };
    default:
      return null;
  }
}

export function parseHabitKey(key: string): Habit | null {
  if (key.startsWith("fr:")) {
    const [, kind, ...rest] = key.split(":");
    if (kind === "unsure" && rest.length) {
      const target = rest.join(":").trim().toLowerCase();
      return target ? { kind: "hedge", targets: [target], label: `unsure words in French ("${target}")` } : null;
    }
    return parseFrenchKey(key);
  }
  const [kind, ...rest] = key.split(":");
  const target = rest.join(":").trim().toLowerCase();
  switch (kind) {
    case "fillers":
      return { kind: "filler", targets: [], label: "filler words (um, uh, like, you know)" };
    case "filler":
      return target ? { kind: "filler", targets: [target], label: `filler "${target}"` } : null;
    case "hedges":
      return { kind: "hedge", targets: [], label: "unsure words (I guess, I think, maybe, kind of...)" };
    case "hedge":
      return target ? { kind: "hedge", targets: [target], label: `unsure words ("${target}")` } : null;
    case "vague":
      return { kind: "vague", targets: [], label: "vague answers (that thing, pretty much done, and stuff)" };
    case "restart":
      return { kind: "restart", targets: [], label: "starting over (the the, I I)" };
    case "trailing":
      return { kind: "trailing", targets: [], label: "trailing off mid-sentence" };
    case "yeah-tic":
      return { kind: "yeah-tic", targets: [], label: '"and yeah" / "so yeah" endings' };
    default:
      return null;
  }
}

export function countHabitKey(key: string, text: string, lang: "en" | "fr" = keyLang(key)): number {
  const h = parseHabitKey(key);
  return h ? habitMatches(h, text, lang).length : 0;
}

// The umbrella key a specific key belongs to: "hedge:i guess" -> "hedges", "filler:like" -> "fillers".
export function umbrellaOf(key: string): string | null {
  if (key.startsWith("fr:filler:")) return "fr:fillers";
  if (key.startsWith("fr:unsure:")) return "fr:unsure";
  if (key.startsWith("hedge:")) return "hedges";
  if (key.startsWith("filler:")) return "fillers";
  return null;
}

// A habit key is covered by a pre-registration when it, or its umbrella, is registered.
export function isRegistered(key: string, registered: ReadonlySet<string>): boolean {
  const u = umbrellaOf(key);
  return registered.has(key) || (u != null && registered.has(u));
}

// The habit keys a card exercises (what a drill on it counts toward in the transfer check). A
// targeted filler or hedge card also counts toward its umbrella ("fillers" / "hedges"), so a
// pre-registration of all hedges sees a drill on "I guess".
export function habitKeysOf(h: Habit, lang: "en" | "fr" = "en"): string[] {
  if (lang === "fr") {
    switch (h.kind) {
      case "filler":
        return [...h.targets.map((t) => `fr:filler:${t}`), "fr:fillers"];
      case "hedge":
        return [...h.targets.map((t) => `fr:unsure:${t}`), "fr:unsure"];
      case "restart":
        return ["fr:restart"];
      case "english":
        return ["fr:english"];
      default:
        return [];
    }
  }
  switch (h.kind) {
    case "filler":
      return [...h.targets.map((t) => `filler:${t}`), "fillers"];
    case "hedge":
      return [...h.targets.map((t) => `hedge:${t}`), "hedges"];
    case "vague":
      return ["vague"];
    case "restart":
    case "trailing":
    case "yeah-tic":
      return [h.kind];
    default:
      return [];
  }
}
