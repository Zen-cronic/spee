// SYNTHETIC demo lessons for `npm run demo`: invented lines about everyday life, so the Lessons view
// works without real data. Dated around the demo's "now" (src/hub/demoData.ts DEMO_EPOCH, Tuesday
// 2026-10-20 13:30 in Toronto). Not anyone's real speech.
import type { ContextLine, LessonPacket } from "./types.js";

const at = (iso: string) => Date.parse(iso);
const base = { label: "suggestion" as const, modelId: "demo", units: 1, createdAt: "2026-10-20T17:30:00.000Z", synthetic: true };

export const DEMO_LESSONS: LessonPacket[] = [
  {
    ...base,
    key: "demo:lesson:1",
    session: "demo-bee-1020a",
    date: "2026-10-20",
    spokenAt: at("2026-10-20T09:40:00-04:00"),
    lang: "en",
    setting: null,
    said: "Could you send me the notes from the meeting before noon?",
    french: "Peux-tu m'envoyer les notes de la réunion avant midi ?",
    vocab: [
      { fr: "envoyer", en: "to send" },
      { fr: "les notes", en: "the notes" },
      { fr: "la réunion", en: "the meeting" },
      { fr: "avant midi", en: "before noon" },
    ],
    structure: { name: "Asking with peux-tu", explain: "Put the verb before tu to ask a question: peux-tu means can you. The pronoun m' (me) goes right before the verb it belongs to, envoyer." },
    drill: "Peux-tu m'envoyer les notes de la réunion avant midi ?",
    changes: [],
  },
  {
    ...base,
    key: "demo:lesson:2",
    session: "demo-bee-1020b",
    date: "2026-10-20",
    spokenAt: at("2026-10-20T12:15:00-04:00"),
    lang: "en",
    setting: null,
    said: "I'd rather go to the movies on Saturday because I work late on Friday.",
    french: "Je préférerais aller au cinéma samedi parce que je travaille tard vendredi.",
    vocab: [
      { fr: "je préférerais", en: "I'd rather" },
      { fr: "aller au cinéma", en: "to go to the movies" },
      { fr: "tard", en: "late" },
    ],
    structure: { name: "Conditionnel for a polite preference", explain: "Préférerais is the conditionnel of préférer. It softens a wish, the way I'd rather does. Days need no word before them: samedi means on Saturday." },
    drill: "Je préférerais aller au cinéma samedi parce que je travaille tard vendredi.",
    changes: [],
    units: 2,
  },
  {
    ...base,
    key: "demo:lesson:3",
    session: "demo-bee-1019",
    date: "2026-10-19",
    spokenAt: at("2026-10-19T20:05:00-04:00"),
    lang: "fr",
    setting: "practice",
    said: "Je dois aller à la épicerie pour acheter du lait et des œufs.",
    french: "Je dois aller à l'épicerie pour acheter du lait et des œufs.",
    vocab: [
      { fr: "l'épicerie", en: "the grocery store" },
      { fr: "du lait", en: "some milk" },
      { fr: "des œufs", en: "some eggs" },
    ],
    structure: { name: "Du and des for some", explain: "French says du, de la or des where English says some or nothing at all: du lait, des œufs." },
    drill: "Je dois aller à l'épicerie pour acheter du lait et des œufs.",
    changes: [{ from: "à la épicerie", to: "à l'épicerie", why: "Before a word that starts with a vowel, la becomes l'." }],
  },
  {
    ...base,
    key: "demo:lesson:4",
    session: "demo-bee-1017",
    date: "2026-10-17",
    spokenAt: at("2026-10-17T15:30:00-04:00"),
    lang: "en",
    setting: null,
    said: "We should book a table for six people before the restaurant gets busy.",
    french: "On devrait réserver une table pour six personnes avant que le restaurant soit plein.",
    vocab: [
      { fr: "réserver", en: "to book" },
      { fr: "une table", en: "a table" },
      { fr: "plein", en: "full, busy" },
    ],
    structure: { name: "Avant que with the subjonctif", explain: "After avant que (before), the verb goes in the subjonctif: soit, not est." },
    drill: "On devrait réserver une table avant que le restaurant soit plein.",
    changes: [],
  },
  {
    ...base,
    key: "demo:lesson:5",
    session: "demo-bee-1015",
    date: "2026-10-15",
    spokenAt: at("2026-10-15T18:20:00-04:00"),
    lang: "fr",
    setting: "class",
    said: "Hier je suis allé au magasin et j'ai acheté un nouvelle veste.",
    french: "Hier, je suis allé au magasin et j'ai acheté une nouvelle veste.",
    vocab: [
      { fr: "le magasin", en: "the store" },
      { fr: "j'ai acheté", en: "I bought" },
      { fr: "une nouvelle veste", en: "a new jacket" },
    ],
    structure: { name: "Passé composé with être and avoir", explain: "Aller takes être (je suis allé), and most verbs take avoir (j'ai acheté)." },
    drill: "Hier, je suis allé au magasin et j'ai acheté une nouvelle veste.",
    changes: [{ from: "un nouvelle veste", to: "une nouvelle veste", why: "Veste is feminine, so it takes une, the way nouvelle already does." }],
  },
];

// Demo context: one invented line someone else said before lesson 2.
export const DEMO_CONTEXT: Record<string, ContextLine[]> = {
  "demo:lesson:2": [{ who: "Someone else", text: "Shall we catch the late film at the cinema on Saturday?" }],
};
