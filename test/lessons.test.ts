// French lessons from your own day (src/lessons/): the scrub, the line picker, the draft checks, the
// builder (daily cap, idempotent reruns, cards), the opt-in context (retention, delete, never in a
// committable file), the hub routes, Alexa's English-only cards, and the phone's lesson model.
// All synthetic; the model is a stub.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CallToolFn } from "../src/llm/bedrock.js";
import type { SessionStats, TransientContext, WearerLine } from "../src/real/corpus.js";
import { grade } from "../src/hub/grade.js";
import { habitOf, mustSayOf } from "../src/hub/cards.js";
import { demoSetup } from "../src/hub/setup.js";
import { startHubServer, type HubServer } from "../src/hub/server.js";
import { matchDueLine } from "../src/alexa/skill.js";
import { buildLessons, contextFor, type BuildInput } from "../src/lessons/build.js";
import { checkDraft } from "../src/lessons/draft.js";
import { leaks, namesSeen, scrub } from "../src/lessons/scrub.js";
import { selectLines } from "../src/lessons/select.js";
import { CONTEXT_FILE, forgetContext, loadContext, loadPackets, loadSettings, packetCard, patchSettings, pruneContext, saveContext, sourceNote, whenWords } from "../src/lessons/store.js";
import { lessonsModel } from "../web/phone/src/lessons.js";
import type { LessonsResponse } from "../src/lessons/types.js";

const TZ = "America/Toronto";
const at = (iso: string) => Date.parse(iso);

// Work lines full of made-up names, clients, products and internal projects.
const WORK = [
  "I talked with Ingrid Vasquez-Toll about the Tern Ridge rollout and she wants it by Friday.",
  "The Halvard client asked for a refund on order 48213, so I emailed billing@quillmere.io.",
  "Can you ping @gus.tavener and check ticket QM-3391 before the Larkspur demo?",
  "We should move Bramblecote to the new queue before the weekend.",
  "Bramblecote is down again and Ingrid said she would look at it.",
  "I'd like to finish the Pellworth report before lunch if that works for everyone.",
];

describe("scrub", () => {
  const terms = ["Pellworth", "Quillmere"];
  it("keeps the language and replaces people, clients, products, projects, handles, emails, links and ids", () => {
    const known = namesSeen(WORK);
    const out = WORK.map((l) => scrub(l, { lang: "en", privateTerms: terms, speakerNames: ["Unknown", "Odo"], knownNames: known }).text);
    expect(out[0]).toBe("I talked with a colleague about the project and she wants it by Friday.");
    expect(out[1]).toBe("A client asked for a refund on order a number, so I emailed an email address.");
    expect(out[2]).toBe("Can you ping a colleague and check ticket a number before the product demo?");
    expect(out[3]).toBe("We should move the product to the new queue before the weekend.");
    // a sentence-initial name seen elsewhere in the run is scrubbed too
    expect(out[4]).toBe("The product is down again and a colleague said she would look at it.");
    // a private term, lowercase or not, even where no capital would give it away
    expect(out[5]).toBe("I'd like to finish the product report before lunch if that works for everyone.");
    const joined = out.join(" ");
    for (const n of ["Ingrid", "Vasquez", "Tern", "Ridge", "Halvard", "48213", "quillmere", "gus", "QM-3391", "Larkspur", "Bramblecote", "Pellworth"]) expect(joined).not.toContain(n);
    // days, months, languages and "I" are not names
    expect(scrub("On Tuesday I said it in French and English in March.", { lang: "en" }).text).toBe("On Tuesday I said it in French and English in March.");
  });
  it("uses French stand-ins in a French line, with the contractions right", () => {
    expect(scrub("Hier j'ai parlé avec Ingrid du projet Tern Ridge.", { lang: "fr" }).text).toBe("Hier j'ai parlé avec un collègue du projet.");
    expect(scrub("Je travaille sur Bramblecote cette semaine.", { lang: "fr", privateTerms: ["Bramblecote"] }).text).toBe("Je travaille sur le produit cette semaine.");
  });
  it("finds a scrubbed term, a private term or a new proper name in an answer", () => {
    const s = scrub(WORK[0]!, { lang: "en" });
    expect(leaks("J'ai parlé avec un collègue du projet.", { removed: s.removed })).toEqual([]);
    expect(leaks("J'ai parlé avec Ingrid du projet.", { removed: s.removed })).toContain("a scrubbed term came back");
    expect(leaks("Le produit de Quillmere.", { removed: [], privateTerms: ["Quillmere"] })).toContain("a private term or speaker name appears");
    expect(leaks("On a rencontré Okonkwo hier.", { removed: [] })).toContain("a new proper name appears");
    expect(leaks("Écris à moi@exemple.com.", { removed: [] })).toContain("an address, link or handle appears");
    // grammar words, quoted French and countries are fine
    expect(leaks("Use 'Je voudrais' to ask politely, the conditionnel. In Canada and France it is the same.", { removed: [] })).toEqual([]);
  });
});

let seq = 0;
function line(text: string, o: Partial<WearerLine> & { day?: string } = {}): WearerLine {
  const id = ++seq;
  const spokenAt = o.spokenAt ?? at(`${o.day ?? "2026-11-03"}T09:${String(10 + (id % 40)).padStart(2, "0")}:00-05:00`);
  const dom = o.dom ?? (/\b(je|j'ai|le|la|est|nous)\b/i.test(text) ? "fr" : "en");
  return { key: `u:${id}`, session: o.session ?? "s1", kind: "conversation", start: o.start ?? id * 10, end: (o.start ?? id * 10) + 4, spokenAt, text, lang: o.lang ?? dom, dom, uncertain: o.uncertain ?? false, mislabelScore: 0, reasons: [], ...o };
}

describe("selection", () => {
  it("drops filler-only and short lines, flagged lines and voice notes, de-duplicates, and puts French at the top", () => {
    const ls = [
      line("Um, yeah, like, you know, um, okay, yeah, right, so."),
      line("Okay sure."),
      line("We could grab lunch near the library after the lecture tomorrow."),
      line("We could grab lunch near the library after the lecture tomorrow."),
      line("Hier je suis allé au marché et j'ai acheté des pommes rouges."),
      line("If the bus is late again I will walk to the store instead.", { uncertain: true }),
      line("I bought new running shoes because my old ones were falling apart.", { kind: "voice_note" }),
    ];
    const c = selectLines(ls);
    expect(c.map((x) => x.line.key)).toEqual([ls[4]!.key, ls[2]!.key]);
    expect(c[0]!.lang).toBe("fr");
  });
});

describe("draft checks", () => {
  const ok = { keep: true, french: "On pourrait déjeuner près de la bibliothèque après le cours demain.", changes: [], vocab: [{ fr: "déjeuner", en: "to have lunch" }, { fr: "la bibliothèque", en: "the library" }, { fr: "chaise", en: "chair" }], structure: { name: "On pourrait for a suggestion", explain: "Pourrait is the conditionnel of pouvoir." }, drill: "On pourrait déjeuner près de la bibliothèque demain." };
  const c = { removed: ["Ingrid"], privateTerms: ["Quillmere"], speakerNames: [], context: [{ who: "Someone else", text: "Tu veux manger quelque chose avant le cours de chimie ?" }] };
  it("keeps a good draft and removes vocabulary that is not in the French", () => {
    const r = checkDraft(ok, c);
    expect("draft" in r && r.draft.vocab.map((v) => v.fr)).toEqual(["déjeuner", "la bibliothèque"]);
  });
  it("drops a draft that is not French, has too few words in it, leaks a name, or quotes the context", () => {
    expect(checkDraft({ ...ok, keep: false }, c)).toEqual({ reason: "the model found nothing to learn in the line" });
    expect(checkDraft({ ...ok, french: "We could have lunch near the library after the lecture." }, c)).toEqual({ reason: "the French is not mostly French" });
    expect(checkDraft({ ...ok, vocab: [{ fr: "chaise", en: "chair" }] }, c)).toEqual({ reason: "fewer than 2 vocabulary words appear in the French" });
    expect((checkDraft({ ...ok, french: "On pourrait déjeuner avec Ingrid près de la bibliothèque." }, c) as { reason: string }).reason).toMatch(/^scrub check: a scrubbed term came back/);
    expect((checkDraft({ ...ok, structure: { name: "Asking Okonkwo", explain: "Say it to Okonkwo." } }, c) as { reason: string }).reason).toMatch(/new proper name/);
    expect(checkDraft({ ...ok, structure: { name: "Context", explain: "Tu veux manger quelque chose avant le cours means do you want food." } }, c)).toEqual({ reason: "the answer quotes a context line" });
  });
});

// A stub model: a French answer built from the line, so checks pass; "nothing worth" gets keep=false.
const prompts: string[] = [];
const stub: CallToolFn = async (o) => {
  prompts.push(o.user);
  const said = /His line: "(.*)"/.exec(o.user)![1]!;
  const input = said.includes("library")
    ? { keep: true, french: "On pourrait déjeuner près de la bibliothèque après le cours.", changes: [], vocab: [{ fr: "déjeuner", en: "to have lunch" }, { fr: "la bibliothèque", en: "the library" }], structure: { name: "On pourrait", explain: "A polite suggestion with the conditionnel." }, drill: "On pourrait déjeuner près de la bibliothèque." }
    : said.includes("nothing worth")
      ? { keep: false, french: "", changes: [], vocab: [], structure: { name: "", explain: "" }, drill: "" }
      : { keep: true, french: "Je suis allé au marché et j'ai acheté des pommes.", changes: [{ from: "des pomme", to: "des pommes", why: "Plural nouns take an s." }], vocab: [{ fr: "le marché", en: "the market" }, { fr: "des pommes", en: "some apples" }], structure: { name: "Passé composé", explain: "A finished action in the past." }, drill: "Je suis allé au marché et j'ai acheté des pommes." };
  const kept = o.sanitize ? o.sanitize(input) : input;
  return { input: kept, modelId: "stub", cached: false, usage: { inputTokens: 1400, outputTokens: 300 } };
};

function input(stateDir: string, lines: WearerLine[], o: Partial<BuildInput> = {}): BuildInput {
  const sessions: SessionStats[] = [...new Set(lines.map((l) => l.session))].map((id) => ({ id, kind: "conversation", state: "COMPLETED", startMs: Math.min(...lines.filter((l) => l.session === id).map((l) => l.spokenAt!)), totalLines: 1, wearerLines: 1, uncertainLines: 0, wearerShare: 1 }));
  return { lines, sessions, context: new Map(), speakerNames: ["Unknown", "Odo"], privateTerms: [], settings: { context: "off", perDay: 12, contextDays: 30 }, useContext: false, stateDir, nowMs: at("2026-11-05T21:00:00-05:00"), tz: TZ, llm: stub, ...o };
}

describe("the builder", () => {
  let dir: string;
  beforeAll(() => (dir = mkdtempSync(join(tmpdir(), "lessons-build-"))));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("makes packets, records drops with a reason, adds French cards, and never duplicates on a rerun", async () => {
    const ls = [
      line("We could grab lunch near the library after the lecture tomorrow.", { day: "2026-11-04" }),
      line("Je suis allé au marché et j'ai acheté des pomme pour ce soir.", { day: "2026-11-03", session: "class", spokenAt: at("2026-11-03T18:20:00-05:00") }),
      line("There is honestly nothing worth keeping in this one for the list.", { day: "2026-11-04" }),
    ];
    const r = await buildLessons(input(dir, ls));
    expect(r.made.map((p) => p.key).sort()).toEqual([ls[0]!.key, ls[1]!.key].sort());
    expect(r.dropped).toMatchObject([{ key: ls[2]!.key, reason: "the model found nothing to learn in the line" }]);
    const fr = r.made.find((p) => p.lang === "fr")!;
    expect(fr).toMatchObject({ setting: "class", label: "suggestion", date: "2026-11-03" });
    expect(sourceNote(fr, at("2026-11-05T21:00:00-05:00"), TZ)).toBe("Said in French in class on Tuesday evening");
    expect(r.tokens).toEqual({ input: 4200, output: 900 });

    const again = await buildLessons(input(dir, ls));
    expect(again.made).toEqual([]);
    expect(again.dropped).toEqual([]);
    expect(loadPackets(dir).packets).toHaveLength(2);
  });

  it("caps the lines sent to the model per local day, and a dry run sends nothing", async () => {
    const d = mkdtempSync(join(tmpdir(), "lessons-cap-"));
    const ls = Array.from({ length: 6 }, (_, i) => line(`Shall we get noodles by the pool after seminar ${i + 1} on Friday?`, { day: "2026-11-04" }));
    const dry = await buildLessons(input(d, ls, { settings: { context: "off", perDay: 4, contextDays: 30 }, dryRun: true, llm: undefined }));
    expect(dry.days).toMatchObject([{ date: "2026-11-04", candidates: 6, picked: 4, overCap: 2 }]);
    expect(dry.expected.calls).toBe(4);
    expect(dry.expected.usd).toBeGreaterThan(0);
    expect(existsSync(join(d, "lessons"))).toBe(false);
    const r = await buildLessons(input(d, ls, { settings: { context: "off", perDay: 4, contextDays: 30 } }));
    expect(r.made).toHaveLength(4);
    const more = await buildLessons(input(d, ls, { settings: { context: "off", perDay: 4, contextDays: 30 } }));
    expect(more.made).toHaveLength(0); // the day's cap is spent
    rmSync(d, { recursive: true, force: true });
  });

  it("a packet's card is a French drill graded by plain code on what Bee heard", () => {
    const p = loadPackets(dir).packets.find((x) => x.lang === "en")!;
    const card = packetCard(p, "2026-11-05");
    expect(card).toMatchObject({ id: `LESSON:${p.key}`, lang: "fr", resay: p.drill, due: "2026-11-06", habit: { kind: "english" } });
    const g = (text: string) => grade({ lang: "fr", resay: card.resay, habit: habitOf(card), mustSay: mustSayOf(card) }, text);
    expect(g("On pourrait déjeuner près de la bibliothèque.").pass).toBe(true);
    const miss = g("On pourrait have lunch near la bibliothèque.");
    expect(miss.pass).toBe(false);
    expect(miss.reasons[0]).toMatch(/English words in your French/);
  });
});

describe("conversation context (opt-in)", () => {
  it("is off by default, counts in the cap, is stored scrubbed under the state dir only, pruned, deleted, and never in a committable file", async () => {
    expect(loadSettings(null, {}).context).toBe("off");
    const d = mkdtempSync(join(tmpdir(), "lessons-ctx-"));
    const nonce = `zq${randomBytes(6).toString("hex")}`;
    const l = line("We could grab lunch near the library after the lecture tomorrow.", { day: "2026-11-04", start: 100 });
    const ctx: TransientContext = new Map([[l.session, [
      { start: 40, end: 44, text: "this one is too early to count" },
      { start: 85, end: 88, text: `Did Tamsin finish the ${nonce} reading for class?` },
      { start: 95, end: 99, text: `Are you hungry ${nonce} after the lecture?` },
    ]]]);
    expect(contextFor(ctx, l).map((x) => x.who)).toEqual(["Someone else", "Someone else"]);
    const r = await buildLessons(input(d, [l], { context: ctx, useContext: true, settings: { context: "on", perDay: 12, contextDays: 30 } }));
    expect(r.made[0]!.units).toBe(3);
    expect(prompts.at(-1)).toContain("Someone else");
    expect(prompts.at(-1)).not.toContain("Tamsin"); // scrubbed before the model
    const stored = loadContext(d).items[l.key]!;
    expect(stored.lines.map((x) => x.who)).toEqual(["Someone else", "Someone else"]);
    expect(JSON.stringify(stored)).not.toContain("Tamsin");
    expect(readFileSync(join(d, "lessons", "packets.json"), "utf8")).not.toContain(nonce); // packets hold no context
    expect((statSync(join(d, CONTEXT_FILE)).mode & 0o777).toString(8)).toBe("600");

    // nothing a commit could pick up holds the context text
    const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" }).split("\n").filter(Boolean);
    expect(files.length).toBeGreaterThan(50);
    for (const f of files) {
      if (!existsSync(f) || statSync(f).isDirectory() || statSync(f).size > 5_000_000) continue;
      expect(readFileSync(f).includes(nonce), f).toBe(false);
    }

    // retention: older than the days set is pruned; forget deletes the file and any copy
    const s = loadContext(d);
    s.items[l.key]!.storedAt = at("2026-09-01T12:00:00-04:00");
    saveContext(d, s);
    writeFileSync(join(d, `${CONTEXT_FILE}.bak`), "old copy");
    expect(pruneContext(d, 30, at("2026-11-05T12:00:00-05:00"))).toBe(1);
    expect(existsSync(join(d, CONTEXT_FILE))).toBe(false);
    forgetContext(d);
    expect(existsSync(join(d, `${CONTEXT_FILE}.bak`))).toBe(false);
    rmSync(d, { recursive: true, force: true });
  });

  it("settings validate", () => {
    const cur = loadSettings(null, { COACH_LESSONS_PER_DAY: "20", COACH_LESSON_CONTEXT: "on", COACH_LESSON_CONTEXT_DAYS: "7" });
    expect(cur).toEqual({ context: "on", perDay: 20, contextDays: 7 });
    expect(patchSettings(cur, { context: "maybe" })).toEqual({ error: "context must be on or off" });
    expect(patchSettings(cur, { perDay: 0 })).toHaveProperty("error");
    expect(patchSettings(cur, { contextDays: 14, context: "off" })).toEqual({ context: "off", perDay: 20, contextDays: 14 });
  });
});

describe("source note", () => {
  const now = at("2026-11-05T21:00:00-05:00"); // Thursday evening
  it("says the language, where (French only) and when, never names or places", () => {
    expect(whenWords(at("2026-11-05T09:00:00-05:00"), "2026-11-05", now, TZ)).toBe("this morning");
    expect(whenWords(at("2026-11-04T14:00:00-05:00"), "2026-11-04", now, TZ)).toBe("yesterday afternoon");
    expect(whenWords(at("2026-11-03T18:30:00-05:00"), "2026-11-03", now, TZ)).toBe("on Tuesday evening");
    expect(whenWords(at("2026-10-20T18:30:00-04:00"), "2026-10-20", now, TZ)).toBe("on Tuesday evening, October 20");
    expect(sourceNote({ lang: "en", setting: "casual", spokenAt: at("2026-11-05T09:00:00-05:00"), date: "2026-11-05" }, now, TZ)).toBe("Said in English this morning");
  });
});

describe("hub routes (demo)", () => {
  let s: HubServer;
  let dir: string;
  const get = async (p: string) => {
    const r = await fetch(s.url + p);
    return { status: r.status, body: (await r.json()) as any };
  };
  const send = async (method: string, p: string, b?: unknown) => {
    const r = await fetch(s.url + p, { method, headers: { "content-type": "application/json" }, body: b === undefined ? undefined : JSON.stringify(b) });
    return { status: r.status, body: (await r.json()) as any };
  };
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "lessons-hub-"));
    s = await startHubServer({ maskTerms: [], port: 0, host: "127.0.0.1", quiet: true, setup: demoSetup({ pace: 0.01, stateDir: dir }) });
  });
  afterAll(async () => {
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("GET /api/lessons: synthetic packets latest at the top, context only while it is on, counts hidden with the numbers", async () => {
    const r = await get("/api/lessons");
    expect(r.status).toBe(200);
    expect(r.body.synthetic).toBe(true);
    expect(r.body.packets.map((p: any) => p.date)).toEqual([...r.body.packets.map((p: any) => p.date)].sort().reverse());
    expect(r.body.packets[0]).toMatchObject({ label: "Suggestion", sourceNote: "Said in English this afternoon", context: [] });
    expect(r.body.total).toBe(5);
    expect((await get("/api/lessons?date=2026-10-15")).body.packets[0].sourceNote).toBe("Said in French in class on Thursday evening");
    expect((await get("/api/lessons?date=2026-10-16")).body.message).toBe("No lessons from that day. Lessons come from what you say.");
    expect((await get("/api/lessons?date=yesterday")).status).toBe(400);

    expect((await send("POST", "/api/lessons/settings", { context: "on" })).body).toMatchObject({ context: "on", explain: expect.stringContaining("Keep it off unless the people present know.") });
    expect((await get("/api/lessons")).body.packets[0].context).toEqual([{ who: "Someone else", verb: "asked", text: "Shall we catch the late film at the cinema on Saturday?" }]);
    expect((await send("POST", "/api/lessons/settings", { perDay: 500 })).status).toBe(400);

    await send("POST", "/api/display", { hideNumbers: true });
    const hidden = (await get("/api/lessons")).body;
    expect(hidden).toMatchObject({ numbersHidden: true, total: null, usedToday: null, perDay: null });
    expect(hidden.packets[0].french).toBeTruthy(); // the language stays
    await send("POST", "/api/display", { hideNumbers: false });

    expect((await send("DELETE", "/api/lessons/context")).body).toEqual({ deleted: true, packets: 1 });
    expect((await get("/api/lessons")).body.packets[0].context).toEqual([]);
    await send("POST", "/api/lessons/settings", { context: "off" });
    expect(JSON.parse(readFileSync(join(dir, "live", "lessons-settings.json"), "utf8"))).toMatchObject({ context: "off" });
  });
});

describe("Alexa keeps English cards only", () => {
  it("quiz me and a one-shot line never open a French card on Alexa", () => {
    const setup = demoSetup({ pace: 0.01, stateDir: null });
    try {
      const hub = setup.hub;
      const today = hub.today();
      const en = hub.deck.cards.find((c) => c.lang === "en")!;
      const frCard = { ...en, id: "LESSON:u:test", lang: "fr" as const, resay: "On pourrait déjeuner près de la bibliothèque.", box: 1, relapses: 99, due: today, habit: { kind: "english" as const, targets: [], label: "English words in your French" }, mustSay: [] };
      hub.deck.cards.unshift(frCard);
      expect(hub.nextCard()?.id).toBe("LESSON:u:test");
      expect(hub.nextCard("alexa")?.lang).toBe("en");
      expect(hub.startSession({ by: "alexa" }).card?.lang).toBe("en");
      hub.endSession();
      const views = hub.deck.cards.map((c) => hub.view(c));
      expect(matchDueLine("On pourrait déjeuner près de la bibliothèque.", views)).toBeNull();
    } finally {
      setup.stop();
    }
  });
});

describe("phone lesson model", () => {
  const base: Pick<LessonsResponse, "packets" | "today" | "message" | "numbersHidden"> = { packets: [], today: "2026-10-20", message: "No lessons yet today. Lessons come from what you say.", numbersHidden: false };
  it("says plainly when there is nothing, and steps through lessons one at a time", () => {
    expect(lessonsModel(base, 0).empty).toBe("No lessons yet today. Lessons come from what you say.");
    const p = { key: "k", cardId: "LESSON:k", date: "2026-10-19", lang: "fr" as const, sourceNote: "Said in French while practising at home yesterday evening", said: "à la épicerie", french: "à l'épicerie", label: "Suggestion" as const, vocab: [{ fr: "l'épicerie", en: "the grocery store" }], structure: { name: "Elision", explain: "la becomes l'." }, drill: "Je vais à l'épicerie.", changes: [{ from: "à la épicerie", to: "à l'épicerie", why: "Before a vowel, la becomes l'." }], context: [{ who: "Someone else", verb: "asked" as const, text: "Tu vas où ?" }], synthetic: true };
    const m = lessonsModel({ ...base, packets: [p, { ...p, key: "k2" }] }, 5);
    expect(m.lesson).toMatchObject({ index: 1, position: "2 of 2", context: ["Someone asked: “Tu vas où ?”"], changes: [{ text: "“à la épicerie” becomes “à l’épicerie”" }] });
    expect(m).toMatchObject({ hasPrevious: true, hasNext: false, note: "No lessons yet today. These are from earlier days." });
    expect(lessonsModel({ ...base, packets: [p], numbersHidden: true }, 0).lesson!.position).toBeNull();
    const words = JSON.stringify(m);
    expect(words).not.toMatch(/[→↗›»·;]/);
  });
});
