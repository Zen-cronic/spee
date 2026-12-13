// The scrub: a fixed rule, no model. It keeps the language of a line and drops the details: names of
// people, clients, products and internal projects, Bee speaker labels, @handles, email addresses,
// links, numbers that look like ids, and every term in coach/private-terms.local.txt and
// coach/mask-terms.local.txt. Each goes to a plain stand-in ("a colleague", "a client", "the project",
// "the product"; in French "un collègue", "un client", "le projet", "le produit").
//
// It runs on your line and on any context line before the model sees them, and again on the model's
// answer (`leaks`): a packet whose answer brings back a scrubbed term, a private term or a new proper
// name is dropped. What counts as a name here: a capitalised word that does not start a sentence and
// is not a common word (I, OK, the days, the months, the language names), any run of such words
// ("Project Tern Ridge"), a word in ALL CAPS, and a sentence-initial word already seen as a name.

import { langScores } from "../real/text.js";

export type StandIn = "person" | "client" | "project" | "product" | "address" | "link" | "number";

const STAND_IN: Record<"en" | "fr", Record<StandIn, string>> = {
  en: { person: "a colleague", client: "a client", project: "the project", product: "the product", address: "an email address", link: "a link", number: "a number" },
  fr: { person: "un collègue", client: "un client", project: "le projet", product: "le produit", address: "une adresse courriel", link: "un lien", number: "un numéro" },
};
const STAND_IN_WORDS = new Set(Object.values(STAND_IN).flatMap((m) => Object.values(m)).flatMap((s) => s.toLowerCase().split(/\s+/)));

// Capitalised words that are not names. Days, months and language names are capitalised in English.
const COMMON_CAPS = new Set(
  (
    "i i'm i'll i've i'd ok okay hi hello hey yes no yeah oh ah um uh hmm mm mr mrs ms dr " +
    "monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december " +
    "english french spanish german italian portuguese chinese japanese arabic " +
    "bonjour merci oui non salut monsieur madame mademoiselle est-ce qu'est-ce " +
    "tv am pm ai id pdf faq wifi usb " +
    // grammar names a lesson may capitalise, and the countries and adjectives a French lesson names
    "passé composé imparfait conditionnel subjonctif futur proche présent impératif plus-que-parfait infinitif " +
    "canada france quebec québec québécois quebecois"
  ).split(" "),
);
// The adjectives a French lesson uses for where a word is said (the country, the city, the continent)
const LANGUAGE_ADJ = /^(?:canadi(?:an|en|enne)|paris(?:ian|ien|ienne)|europ(?:ean|éen|eenne|éenne)|fran[cç]ais(?:e)?)s?$/;
// Words that never start a name even when capitalised mid-sentence (Bee capitalises after a comma at times).
const DETERMINERS = new Set(["the", "a", "an", "our", "their", "my", "your", "his", "her", "le", "la", "les", "un", "une", "notre", "nos", "leur", "mon", "ma", "mes", "ton", "ta", "son", "sa", "ce", "cette", "l'"]);

const PERSON_BEFORE = new Set(["with", "to", "told", "tell", "ask", "asked", "call", "called", "met", "meet", "ping", "pinged", "from", "thank", "thanks", "cc", "avec", "à", "dit", "demande", "demandé", "appelé", "parlé"]);
const PERSON_AFTER = new Set(["said", "says", "asked", "told", "thinks", "thought", "wants", "wanted", "mentioned", "sent", "replied", "agreed", "a", "m'a", "pense", "veut", "est"]);
const CLIENT_NEAR = new Set(["client", "clients", "customer", "customers", "account", "accounts", "vendor", "partner", "cliente"]);
const PROJECT_NEAR = new Set(["project", "projects", "projet", "initiative", "sprint", "epic", "ticket", "migration", "rollout", "launch", "programme", "program", "workstream"]);

const EMAIL_RE = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[a-z]{2,}/giu;
const URL_RE = /\b(?:https?:\/\/|www\.)\S+|\b[\w-]+\.(?:com|net|org|io|ca|dev|app|co|ai)(?:\/\S*)?\b/giu;
const HANDLE_RE = /(?<![\p{L}\p{N}])@[\p{L}\p{N}_.-]{2,}/gu;
// ids: "ABC-1234", "#4821", "INC0012345", digit runs of 5+ (not a year), letter+digit codes
const ID_RE = /#\d{2,}\b|\b[A-Za-z]{1,10}[-_]\d{2,}\b|\b(?=[A-Za-z]*\d)(?=\d*[A-Za-z])[A-Za-z\d]{5,}\b|\b\d{5,}\b/g;

const fold = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[’`]/g, "'");
const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordRe = (term: string) => new RegExp(`(?<![\\p{L}\\p{N}])${escRe(term.trim()).replace(/\s+/g, "\\s+")}(?:'s)?(?![\\p{L}\\p{N}])`, "giu");

export interface ScrubOptions {
  lang: "en" | "fr";
  privateTerms?: string[]; // coach/private-terms.local.txt and mask-terms.local.txt
  speakerNames?: string[]; // every Bee speaker label in the pull, the wearer's own included
  knownNames?: string[]; // names seen elsewhere in the run (scrubbed even when they start a sentence)
}

export interface ScrubResult {
  text: string;
  removed: string[]; // the originals that were replaced (kept in memory only, for the answer check)
  kinds: Partial<Record<StandIn, number>>;
}

interface Tok {
  text: string; // the word
  start: number;
  end: number;
}

const tokenize = (s: string): Tok[] => [...s.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)].map((m) => ({ text: m[0], start: m.index!, end: m.index! + m[0].length }));
const isCap = (w: string) => /^\p{Lu}/u.test(w);
const isAllCaps = (w: string) => w.length >= 2 && /^[\p{Lu}\d]+$/u.test(w) && /\p{Lu}/u.test(w);
const bare = (w: string) => fold(w).replace(/'s$/, "");

/** Does the token at `i` start a sentence (the opening word, or after . ? ! : or an opening quote)? */
function sentenceInitial(s: string, t: Tok): boolean {
  const before = s.slice(0, t.start).replace(/[\s"“«'‘(\-–—]+$/u, "");
  return before === "" || /[.?!:…]$/.test(before);
}

/** A capitalised word that is a name: not common, not a stand-in, not a lone determiner. */
function nameLike(w: string): boolean {
  const b = bare(w);
  if (COMMON_CAPS.has(b) || COMMON_CAPS.has(b.replace(/s$/, "")) || STAND_IN_WORDS.has(b) || DETERMINERS.has(b) || LANGUAGE_ADJ.test(b)) return false;
  // a French or English function word ("Je", "Est-ce", "The") is never a name
  // (accents folded before the check: an accented name such as "Zoé" is still a name)
  const { fr, en } = langScores(fold(w));
  if (fr + en > 0 && !isAllCaps(w)) return false;
  return isCap(w) || isAllCaps(w);
}

function classify(words: string[], i: number, j: number, span: string): StandIn {
  const prev = bare(words[i - 1] ?? "");
  const next = bare(words[j] ?? "");
  const own = fold(span);
  if (CLIENT_NEAR.has(prev) || CLIENT_NEAR.has(next)) return "client";
  if (PROJECT_NEAR.has(prev) || PROJECT_NEAR.has(next) || /\bproject\b|\bprojet\b/.test(own)) return "project";
  if (PERSON_BEFORE.has(prev) || PERSON_AFTER.has(next) || /'s$/.test(span)) return "person";
  return "product";
}

/** Replace names, ids and private terms in one line with plain stand-ins. Deterministic. */
export function scrub(text: string, o: ScrubOptions): ScrubResult {
  const kinds: Partial<Record<StandIn, number>> = {};
  const removed: string[] = [];
  const stand = STAND_IN[o.lang];
  const bump = (k: StandIn) => (kinds[k] = (kinds[k] ?? 0) + 1);
  let s = text;
  // 1. addresses, links, handles, ids
  const sub = (re: RegExp, k: StandIn) => {
    s = s.replace(re, (m) => (removed.push(m), bump(k), stand[k]));
  };
  sub(EMAIL_RE, "address");
  sub(URL_RE, "link");
  sub(HANDLE_RE, "person");
  sub(ID_RE, "number");
  // 2. private terms and speaker labels, longest to shortest, as whole words (case-insensitive)
  const terms = [...(o.privateTerms ?? []), ...(o.speakerNames ?? []).filter((n) => !/^(unknown|speaker|unidentified)$/i.test(n.trim()))]
    .map((t) => t.trim())
    .filter((t) => t.length >= 2)
    .sort((a, b) => b.length - a.length);
  const nameTokens = new Set<string>();
  const speakers = new Set((o.speakerNames ?? []).map((n) => fold(n.trim())));
  for (const t of terms) {
    for (const part of t.split(/\s+/)) if (part.length >= 3) nameTokens.add(bare(part));
    // an optional determiner before the term goes with it: "the Pellworth report" -> "the product report"
    const re = new RegExp(`(?:(?<![\\p{L}\\p{N}])(${[...DETERMINERS].filter((d) => !d.endsWith("'")).join("|")})\\s+)?${wordRe(t).source}`, "giu");
    s = s.replace(re, (m: string, det: string | undefined, offset: number) => {
      const term = det ? m.slice(m.indexOf(det) + det.length).trimStart() : m;
      removed.push(term, ...term.split(/[\s-]+/).filter((w) => w.length >= 3));
      const before = tokenize(s.slice(0, offset)).map((x) => x.text);
      const after = tokenize(s.slice(offset + m.length)).map((x) => x.text);
      const k: StandIn = speakers.has(fold(term.replace(/'s$/i, ""))) ? "person" : classify([...before, term, ...after], before.length, before.length + 1, term);
      bump(k);
      let rep = /'s$/i.test(term) && o.lang === "en" ? `${stand[k]}'s` : stand[k];
      if (det && /^\p{Lu}/u.test(det)) rep = rep[0]!.toUpperCase() + rep.slice(1);
      return rep;
    });
  }
  for (const n of o.knownNames ?? []) nameTokens.add(bare(n));
  // 3. capitalised names: runs of name-like words that do not start a sentence (or are known names)
  const toks = tokenize(s);
  const words = toks.map((t) => t.text);
  const spans: { i: number; j: number }[] = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    const initial = sentenceInitial(s, t);
    const isName = nameLike(t.text) && (!initial || nameTokens.has(bare(t.text)) || isAllCaps(t.text));
    if (!isName) continue;
    let j = i + 1;
    while (j < toks.length && nameLike(toks[j]!.text) && /^\s+$/.test(s.slice(toks[j - 1]!.end, toks[j]!.start))) j++;
    spans.push({ i, j });
    i = j - 1;
  }
  let out = "";
  let at = 0;
  const near = (k: StandIn, w: Tok | undefined) => !!w && ((k === "client" && CLIENT_NEAR.has(bare(w.text))) || (k === "project" && PROJECT_NEAR.has(bare(w.text))));
  const gap = (a: Tok, b: Tok) => /^\s+$/.test(s.slice(a.end, b.start));
  for (const { i, j } of spans) {
    if (toks[i]!.start < at) continue;
    const span = s.slice(toks[i]!.start, toks[j - 1]!.end);
    const k = classify(words, i, j, span);
    // "the client Halvard" / "the Tern project" -> "a client" / "the project": the stand-in replaces
    // the word beside the name that says what it is, and a determiner the stand-in already has
    let from = toks[i]!.start;
    let to = toks[j - 1]!.end;
    let pi = i - 1;
    if (near(k, toks[pi]) && gap(toks[pi]!, toks[i]!) && toks[pi]!.start >= at) (from = toks[pi]!.start), pi--;
    const det = toks[pi];
    if (det && DETERMINERS.has(bare(det.text)) && /^\s+$/.test(s.slice(det.end, from)) && det.start >= at) from = det.start;
    if (near(k, toks[j]) && gap(toks[j - 1]!, toks[j]!)) to = toks[j]!.end;
    const capFirst = sentenceInitial(s, { text: "", start: from, end: from });
    let rep = stand[k];
    if (/'s$/i.test(span) && o.lang === "en") rep = `${rep}'s`;
    if (capFirst) rep = rep[0]!.toUpperCase() + rep.slice(1);
    out += s.slice(at, from) + rep;
    at = to;
    removed.push(span.replace(/['’]s$/, ""), ...span.split(/[\s-]+/).filter((w) => w.length >= 3));
    bump(k);
  }
  out += s.slice(at);
  // French contractions around a stand-in: "du le projet" -> "du projet", "de le produit" -> "du produit"
  if (o.lang === "fr") out = out.replace(/\b(du|au) le (projet|produit)\b/giu, "$1 $2").replace(/\bde le (projet|produit)\b/giu, "du $1").replace(/(^|\s)à le (projet|produit)\b/giu, "$1au $2");
  return { text: out.replace(/\s{2,}/g, " ").trim(), removed: [...new Set(removed)], kinds };
}

/** Capitalised words that do not start a sentence, across many lines: names to scrub everywhere. */
export function namesSeen(texts: string[]): string[] {
  const seen = new Set<string>();
  for (const s of texts) for (const t of tokenize(s)) if (nameLike(t.text) && !sentenceInitial(s, t)) seen.add(t.text.replace(/['’]s$/, ""));
  return [...seen];
}

/**
 * Reasons an answer leaks: a scrubbed original or a private term came back, an address, link or id
 * appears, or a new proper name (a capitalised word that does not start a sentence and is not a
 * common word). Empty when the answer is clean.
 */
export function leaks(text: string, o: { removed: string[]; privateTerms?: string[]; speakerNames?: string[] }): string[] {
  const out = new Set<string>();
  for (const r of o.removed) if (r.trim().length >= 3 && wordRe(r).test(text)) out.add("a scrubbed term came back");
  for (const t of [...(o.privateTerms ?? []), ...(o.speakerNames ?? [])].filter((x) => x.trim().length >= 3 && !/^(unknown|speaker|unidentified)$/i.test(x.trim()))) if (wordRe(t).test(text)) out.add("a private term or speaker name appears");
  if (new RegExp(EMAIL_RE.source, "giu").test(text) || new RegExp(URL_RE.source, "giu").test(text) || new RegExp(HANDLE_RE.source, "gu").test(text)) out.add("an address, link or handle appears");
  if (new RegExp(ID_RE.source, "g").test(text)) out.add("a number that looks like an id appears");
  for (const t of tokenize(text)) if (nameLike(t.text) && (!sentenceInitial(text, t) || isAllCaps(t.text))) out.add("a new proper name appears");
  return [...out];
}

/** Five-word runs of `a` that also appear in `b`: the answer must not quote a context line. */
export function sharesFiveWords(a: string, b: string): boolean {
  const w = (s: string) => fold(s).replace(/[^\p{L}\p{N}' ]+/gu, " ").split(/\s+/).filter(Boolean);
  const x = w(a);
  const y = ` ${w(b).join(" ")} `;
  for (let i = 0; i + 5 <= x.length; i++) if (y.includes(` ${x.slice(i, i + 5).join(" ")} `)) return true;
  return false;
}
