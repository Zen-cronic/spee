/**
 * Your French this week, in words, for the TV's French tab and the phone's Progress tab (one copy,
 * so both say the same thing). Pure: it reads GET /api/french (src/hub/frenchStats.ts FrenchReport)
 * and adds no number of its own. Every number shown is the hub's, and with `numbersHidden` none is
 * shown at all: only the comparison words ("Lower than your usual", "Too little data").
 */

export type FrenchCompare = 'lower' | 'about the same' | 'higher' | 'too little data';
export type FrenchSettingKey = 'class' | 'volunteering' | 'practice' | 'casual';

/** The part of GET /api/french the screens read (test/tv-french.test.ts checks the hub's report fits it). */
export interface FrenchIn {
  synthetic: boolean;
  minWords: number;
  numbersHidden?: boolean;
  habits: { key: string; name: string; examples: string[]; note?: string }[];
  week: {
    words: number;
    enough: boolean;
    wordsNeeded: number;
    setting: FrenchSettingKey | null;
    pace: { wpm: number | null; status: 'ok' | 'too little data' };
    habits: { key: string; name: string; per100: number; usualPer100: number | null; compare: FrenchCompare }[];
  };
  usual: { setting: FrenchSettingKey; label: string; enough: boolean }[];
  beforeAfterNote: string;
  status: 'ok' | 'too little data';
}

export const FRENCH_TITLE = 'Your French this week';
export const FRENCH_PER_100 = 'out of every 100 French words';
export const FRENCH_SETTING_NAME: Record<FrenchSettingKey, string> = { class: 'French class', volunteering: 'volunteering', practice: 'practice at home', casual: 'casual chats' };
const FRENCH_HEADLINE: Record<FrenchSettingKey, string> = { class: 'Mostly in French class', volunteering: 'Mostly while volunteering', practice: 'Mostly practice at home', casual: 'Mostly in casual chats' };

// The week's finding, from the same compare fields the pills show: "Fewer French fillers, more
// English words than your usual". Each habit says which way it moved in its own words.
const FEWER: Record<string, string> = { 'fr:fillers': 'fewer French fillers', 'fr:unsure': 'fewer unsure words', 'fr:restart': 'less starting over', 'fr:english': 'fewer English words' };
const MORE: Record<string, string> = { 'fr:fillers': 'more French fillers', 'fr:unsure': 'more unsure words', 'fr:restart': 'more starting over', 'fr:english': 'more English words' };
const andList = (xs: string[]): string => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
export function frenchFinding(habits: { key: string; name: string; compare: FrenchCompare }[]): string | null {
  const down = habits.filter((h) => h.compare === 'lower').map((h) => FEWER[h.key] ?? `less ${h.name.toLowerCase()}`);
  const up = habits.filter((h) => h.compare === 'higher').map((h) => MORE[h.key] ?? `more ${h.name.toLowerCase()}`);
  if (!down.length && !up.length) return habits.some((h) => h.compare === 'about the same') ? 'About the same as your usual' : null;
  const s = `${[andList(down), andList(up)].filter(Boolean).join(', ')} than your usual`;
  return s[0]!.toUpperCase() + s.slice(1);
}

/** The comparison as a person reads it, and its tone: lime for lower, coral for higher, quiet otherwise. */
export const COMPARE_WORDS: Record<FrenchCompare, string> = {
  lower: 'Lower than your usual',
  'about the same': 'About the same',
  higher: 'Higher than your usual',
  'too little data': 'Too little data',
};
export type FrenchTone = 'good' | 'bad' | 'neutral' | 'wait';
export const COMPARE_TONE: Record<FrenchCompare, FrenchTone> = { lower: 'good', 'about the same': 'neutral', higher: 'bad', 'too little data': 'wait' };

export interface FrenchRow {
  key: string;
  name: string;
  examples: string; // three of them, for the row
  allExamples: string; // every word the rule counts, for "How habits are counted"
  note: string | null;
  word: string;
  tone: FrenchTone;
  now: string | null; // null: numbers hidden; '–' when the week is too short to show a rate
  usual: string | null;
}

export interface FrenchModel {
  hidden: boolean;
  enough: boolean;
  /** The one line on top: the week's finding ("Fewer French fillers, more English words than your
   * usual"), or where the French was ("Mostly in French class") when there is nothing to compare. */
  headline: string;
  /** Where most of the week's French was, for a small line ("Mostly in French class"). */
  setting: string;
  /** What the week is compared with, or why it is not compared yet. */
  basis: string | null;
  words: string | null; // this week's French words (null when hidden or too few)
  pace: string | null; // words a minute, '–' with too little timed speech (null when hidden)
  paceLabel: string;
  needed: string | null; // French words still needed this week (null when hidden or enough)
  neededLabel: string;
  soFar: string | null; // "So far 140 of the 400 French words a comparison needs"
  rows: FrenchRow[];
  note: string | null; // the before/after note (null when hidden: the hidden line says it)
}

const fmtRate = (n: number | null | undefined): string => (n === null || n === undefined || !Number.isFinite(n) ? '–' : (Math.round(n * 10) / 10).toFixed(1));
const curly = (s: string): string => s.replace(/'/g, '’');

export function frenchModel(r: FrenchIn): FrenchModel {
  const hidden = !!r.numbersHidden;
  const w = r.week;
  const enough = r.status === 'ok' && w.enough;
  const setting = w.setting ? FRENCH_HEADLINE[w.setting] : 'No French heard this week yet';
  const headline = (enough ? frenchFinding(w.habits) : null) ?? setting;
  const same = r.usual.find((u) => u.setting === w.setting && u.enough);
  const compared = w.habits.some((h) => h.compare !== 'too little data');
  let basis: string | null = null;
  if (enough && same) basis = `Compared with your usual in ${FRENCH_SETTING_NAME[same.setting]}`;
  else if (enough && compared) basis = 'Compared with your usual French from earlier weeks';
  else if (enough) basis = 'Your earlier weeks have too little French to compare with yet';
  const info = new Map(r.habits.map((h) => [h.key, h]));
  const rows: FrenchRow[] = w.habits.map((h) => {
    const i = info.get(h.key);
    const ex = i?.examples ?? [];
    return {
      key: h.key,
      name: h.name,
      // a no-break hyphen, so "peut-être" never splits across two lines
      examples: ex.length ? `such as ${ex.slice(0, 3).join(', ').replace(/-/g, '\u2011')}` : '',
      allExamples: ex.join(', '),
      note: i?.note ? curly(i.note) : null,
      word: COMPARE_WORDS[h.compare],
      tone: COMPARE_TONE[h.compare],
      now: hidden ? null : enough ? fmtRate(h.per100) : '–',
      usual: hidden ? null : fmtRate(h.usualPer100),
    };
  });
  return {
    hidden,
    enough,
    headline,
    setting,
    basis,
    words: hidden || !enough ? null : String(w.words),
    pace: hidden ? null : w.pace.status === 'ok' && w.pace.wpm !== null ? String(w.pace.wpm) : '–',
    paceLabel: w.pace.status === 'ok' ? 'French words a minute' : 'words a minute, too little timed French',
    needed: hidden || enough ? null : String(w.wordsNeeded),
    neededLabel: hidden ? 'Too little French this week to compare with your usual' : `more French word${w.wordsNeeded === 1 ? '' : 's'} before this week can be compared with your usual`,
    soFar: hidden || enough ? null : `So far ${w.words} of the ${r.minWords} French words a comparison needs`,
    rows,
    note: hidden ? null : curly(r.beforeAfterNote),
  };
}

/** Shown once on each French screen while the learner has hidden the numbers. */
export const HIDDEN_LINE = 'Numbers are hidden';
export const HIDDEN_HELP = 'Rates, counts and word totals stay off the French screens until you show them again.';
