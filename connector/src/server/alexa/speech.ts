// What the skill says, built from small parts so every turn is short and safe to speak.
//
// A turn is a list of parts. A part is English text, or a French line, which is spoken by a French
// voice inside the English skill (SSML <voice> and <lang xml:lang="fr-FR">, as Amazon's SSML
// reference shows for French content in an English skill). The same parts give the plain text that
// tests count sentences on: at most 2 per turn, the house style of the hub's skill
// (src/alexa/speech.ts at the repo root). A quoted French line counts as part of the sentence that
// quotes it. Pure.

export const MAX_SENTENCES = 2;
export const FRENCH_VOICE = "Celine"; // an fr-FR voice from Amazon's SSML reference; never named to the user

export type Part = string | { fr: string };
export type Turn = Part[];

// Tidy whitespace; drop control characters and markup brackets.
export function clean(text: string): string {
  return text
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[<>]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const XML: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };
export const escapeSsml = (s: string) => s.replace(/[&<>"']/g, (c) => XML[c]!);

// The SSML body (without <speak>; the ASK SDK's response builder adds it).
export function ssml(turn: Turn): string {
  return turn
    .map((p) => (typeof p === "string" ? escapeSsml(clean(p)) : `<voice name="${FRENCH_VOICE}"><lang xml:lang="fr-FR">${escapeSsml(clean(p.fr))}</lang></voice>`))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

// The same turn as plain text, French lines in double quotes (cards, logs and tests).
export function plain(turn: Turn): string {
  return turn
    .map((p) => (typeof p === "string" ? clean(p) : `"${clean(p.fr).replace(/"/g, "'")}"`))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

// Sentences of plain text: split on . ! ? followed by a space or the end, never inside quotes.
export function sentences(text: string): string[] {
  const out: string[] = [];
  let quoted = false;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"') {
      quoted = !quoted;
      // a closing quote right after the quoted line's own terminator ends the sentence
      if (!quoted && i > 0 && ".!?".includes(text[i - 1]!) && (i + 1 === text.length || text[i + 1] === " ")) {
        out.push(text.slice(start, i + 1).trim());
        start = i + 1;
      }
      continue;
    }
    if (quoted || !".!?".includes(ch)) continue;
    let j = i + 1;
    while (j < text.length && (text[j] === '"' || ".!?".includes(text[j]!))) j++;
    if (j < text.length && text[j] !== " ") continue;
    out.push(text.slice(start, j).trim());
    start = j;
    i = j - 1;
  }
  const rest = text.slice(start).trim();
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

export const sentenceCount = (turn: Turn) => sentences(plain(turn)).length;

// Spoken dates and counts.
export function spokenDate(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? date : new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", month: "long", day: "numeric" }).format(d);
}

export function spokenTime(ms: number, tz: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(ms);
  } catch {
    return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", hour: "numeric", minute: "2-digit" }).format(ms);
  }
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const r1 = (n: number) => Math.round(n * 10) / 10;
