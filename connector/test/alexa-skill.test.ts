// The hosted Alexa skill, end to end in memory: real ASK SDK request envelopes, account-linking
// tokens from the connector's OAuth server, and the learner's synced data. Every turn is checked for
// the 2-sentence limit, and two learners are checked never to see each other's data.
import { describe, expect, it } from "vitest";
import type { RequestEnvelope, ResponseEnvelope } from "ask-sdk-model";
import { buildSkill } from "../src/server/alexa/skill.js";
import { sentences } from "../src/server/alexa/speech.js";
import { listAttempts, saveResults } from "../src/server/attempts.js";
import type { Store } from "../src/server/store.js";
import { makeApp, push, samplePayload, signIn, USERS } from "./helpers.js";

const NOW = Date.parse("2026-12-13T18:00:00Z");
const SKILL = "amzn1.ask.skill.11111111-2222-4333-8444-555555555555";

type Attrs = Record<string, unknown>;

function envelope(o: { token?: string; type?: string; intent?: string; slot?: string; attrs?: Attrs; skill?: string; isNew?: boolean }): RequestEnvelope {
  const type = o.type ?? (o.intent ? "IntentRequest" : "LaunchRequest");
  const app = { applicationId: o.skill ?? SKILL };
  const user = { userId: "amzn1.ask.account.TESTUSER", ...(o.token ? { accessToken: o.token } : {}) };
  return {
    version: "1.0",
    session: { new: o.isNew ?? !o.intent, sessionId: "amzn1.echo-api.session.test", application: app, attributes: o.attrs ?? {}, user },
    context: { System: { application: app, user, device: { deviceId: "test-device", supportedInterfaces: {} }, apiEndpoint: "https://api.amazonalexa.com", apiAccessToken: "test-api-token" } },
    request: {
      type,
      requestId: `amzn1.echo-api.request.${Math.random().toString(36).slice(2)}`,
      timestamp: new Date(NOW).toISOString(),
      locale: "en-CA",
      ...(o.intent ? { intent: { name: o.intent, confirmationStatus: "NONE", slots: o.slot !== undefined ? { attempt: { name: "attempt", value: o.slot, confirmationStatus: "NONE" } } : {} } } : {}),
      ...(type === "SessionEndedRequest" ? { reason: "USER_INITIATED" } : {}),
    },
  } as unknown as RequestEnvelope;
}

const ssmlOf = (r: ResponseEnvelope) => (r.response.outputSpeech as { ssml?: string } | undefined)?.ssml ?? "";
// The spoken text with the French voice markup turned back into quotes, for sentence counting.
const spoken = (r: ResponseEnvelope) =>
  ssmlOf(r)
    .replace(/<voice[^>]*><lang[^>]*>(.*?)<\/lang><\/voice>/g, '"$1"')
    .replace(/<[^>]+>/g, "")
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .trim();

async function ready(o: { slowStore?: boolean; progressive?: string[] } = {}) {
  const app = makeApp({ now: () => NOW });
  const hubA = await signIn(app, "a", "hub");
  const hubB = await signIn(app, "b", "hub");
  // A: lessons for today with card ids; B: a different learner's data.
  const pa = samplePayload("ALPHA", {
    packets: [
      { id: "pkt_A1", cardId: "card_A1", date: "2026-12-13", source: { text: "I have to pick up oat milk after work", lang: "en" }, french: "Je dois acheter du lait d'avoine après le travail.", vocabulary: [{ fr: "le lait d'avoine", en: "oat milk" }], drill: "Je dois acheter du lait d'avoine.", due: "2026-12-13", suggestion: true },
      { id: "pkt_A2", cardId: "card_A2", date: "2026-12-13", source: { text: "The bus was late again this morning", lang: "en" }, french: "Le bus était encore en retard ce matin.", vocabulary: [{ fr: "en retard", en: "late" }], drill: "Le bus était encore en retard.", suggestion: true },
    ],
    drills: { cards: [{ id: "card_FR9", lang: "fr", habit: "French fillers", said: "euh on se voit euh samedi", target: "On se voit samedi.", box: 1, due: "2026-12-11", passes: 0, fails: 1 }], practice: null },
    habits: {
      fr: { lang: "fr", from: "2026-12-07", to: "2026-12-13", words: 900, minWords: 400, usualLabel: "your usual in French class", usualWords: 3000, paceWpm: 96, rows: [{ key: "fr:fillers", label: "French fillers", count: 20, per100: 2.2, usualPer100: 3.4, compare: "lower" }, { key: "fr:english", label: "English words in French", count: 9, per100: 1, usualPer100: 1.1, compare: "about the same" }], bySetting: [], note: null },
    },
  });
  expect((await push(app, hubA.access_token, pa)).status).toBe(200);
  expect((await push(app, hubB.access_token, samplePayload("BRAVO"))).status).toBe(200);
  const alexaA = await signIn(app, "a", "alexa");
  const alexaB = await signIn(app, "b", "alexa");
  let store: Store = app.store;
  if (o.slowStore) {
    const base = app.store;
    store = new Proxy(base, { get: (t, k) => (k === "query" ? async (...a: Parameters<Store["query"]>) => (await new Promise((r) => setTimeout(r, 40)), t.query(...a)) : (t as any)[k]?.bind?.(t) ?? (t as any)[k]) });
  }
  const logs: Record<string, unknown>[] = [];
  const skill = buildSkill({ cfg: app.cfg, store, skillId: SKILL, now: () => NOW, log: (e) => logs.push(e), progressiveAfterMs: o.slowStore ? 10 : 1500, sendProgressive: async (_i, speech) => void o.progressive?.push(speech) }).create();
  const ask = async (e: RequestEnvelope) => {
    const r = await skill.invoke(e);
    const text = spoken(r);
    if (text) expect(sentences(text).length, text).toBeLessThanOrEqual(2);
    return { r, text, attrs: (r.sessionAttributes ?? {}) as Attrs, end: r.response.shouldEndSession };
  };
  return { app, hubA, hubB, alexaA, alexaB, ask, logs };
}

describe("hosted Alexa skill", () => {
  it("asks an unlinked learner to link the account, with a link card", async () => {
    const { ask } = await ready();
    const { r, text, end } = await ask(envelope({}));
    expect(text).toContain("link your Spee account");
    expect(r.response.card?.type).toBe("LinkAccount");
    expect(end).toBe(true);
  });

  it("refuses a token that is not an Alexa token (a ChatGPT token)", async () => {
    const t = await ready();
    const gpt = await signIn(t.app, "a");
    const { r } = await t.ask(envelope({ token: gpt.access_token }));
    expect(r.response.card?.type).toBe("LinkAccount");
  });

  it("refuses another skill's request", async () => {
    const { ask, alexaA } = await ready();
    await expect(ask(envelope({ token: alexaA.access_token, skill: "amzn1.ask.skill.99999999-0000-4000-8000-000000000000" }))).rejects.toThrow();
  });

  it("opens with today's counts, labelled as demo data", async () => {
    const { ask, alexaA } = await ready();
    const { text, end } = await ask(envelope({ token: alexaA.access_token }));
    expect(text).toBe("Spee French: 2 lessons today and 2 reviews due from the demo data. Say today's lessons, what's due, drill me, my habits, or my last recap.");
    expect(end).toBe(false);
  });

  it("reads today's lessons one at a time, the French in a French voice", async () => {
    const { ask, alexaA } = await ready();
    const one = await ask(envelope({ token: alexaA.access_token, intent: "TodaysLessonsIntent" }));
    expect(one.text).toContain('Lesson 1 of 2, from your line "I have to pick up oat milk after work": in French, "Je dois acheter du lait d\'avoine après le travail."');
    expect(ssmlOf(one.r)).toContain('<voice name="Celine"><lang xml:lang="fr-FR">Je dois acheter');
    const two = await ask(envelope({ token: alexaA.access_token, intent: "AMAZON.NextIntent", attrs: one.attrs }));
    expect(two.text).toContain("Lesson 2 of 2");
    expect(two.text).toContain("Le bus était encore en retard ce matin.");
    const done = await ask(envelope({ token: alexaA.access_token, intent: "AMAZON.NextIntent", attrs: two.attrs }));
    expect(done.text).toContain("That's all of today's lessons.");
  });

  it("says what's due, oldest to newest", async () => {
    const { ask, alexaA } = await ready();
    const { text } = await ask(envelope({ token: alexaA.access_token, intent: "DueReviewIntent" }));
    expect(text).toBe("2 reviews are due, the oldest from December 11. Say drill me to start.");
  });

  it("runs a drill: Alexa says the French line, the learner repeats it, and the try is saved for Bee", async () => {
    const t = await ready();
    const start = await t.ask(envelope({ token: t.alexaA.access_token, intent: "DrillIntent" }));
    expect(start.text).toBe('Drill, 2 lines. Say after me: "On se voit samedi."');
    expect(start.attrs).toMatchObject({ mode: "drill", i: 0 });
    expect(JSON.stringify(start.attrs)).not.toContain("samedi"); // session attributes hold keys, not text
    const a1 = await t.ask(envelope({ token: t.alexaA.access_token, intent: "AttemptIntent", slot: "on se voit samedi", attrs: start.attrs }));
    expect(a1.text).toBe("Saved for Bee to grade. Next, say after me: \"Je dois acheter du lait d'avoine.\"");
    // French the English model could not map to words arrives as Fallback: still a try, Bee hears it.
    const a2 = await t.ask(envelope({ token: t.alexaA.access_token, intent: "AMAZON.FallbackIntent", attrs: a1.attrs }));
    expect(a2.text).toContain("I didn't catch the words, but Bee may have: saved for Bee to grade.");
    expect(a2.text).toContain("graded when your Spee hub next syncs");
    expect(a2.end).toBe(true);
    const saved = await listAttempts(t.app.store, USERS.a!.sub);
    expect(saved.map((s) => ({ cardId: s.attempt.cardId, heard: s.attempt.heard, target: s.attempt.target, at: s.attempt.speechEndAt })).sort((x, y) => (x.cardId! < y.cardId! ? -1 : 1))).toEqual([
      { cardId: "card_A1", heard: "", target: "Je dois acheter du lait d'avoine.", at: NOW },
      { cardId: "card_FR9", heard: "on se voit samedi", target: "On se voit samedi.", at: NOW },
    ]);
    expect(t.logs.filter((l) => l.event === "alexa.attempt")).toHaveLength(2);
    expect(JSON.stringify(t.logs)).not.toContain("samedi"); // logs never carry what was said
  });

  it("skip moves on without saving, and stop ends the round with the count", async () => {
    const t = await ready();
    const start = await t.ask(envelope({ token: t.alexaA.access_token, intent: "DrillIntent" }));
    const skip = await t.ask(envelope({ token: t.alexaA.access_token, intent: "AMAZON.NextIntent", attrs: start.attrs }));
    expect(skip.text).toBe("Next. Say after me: \"Je dois acheter du lait d'avoine.\"");
    const stop = await t.ask(envelope({ token: t.alexaA.access_token, intent: "AMAZON.StopIntent", attrs: skip.attrs }));
    expect(stop.text).toBe("À bientôt.");
    expect(await listAttempts(t.app.store, USERS.a!.sub)).toEqual([]);
  });

  it("how did I do: not graded until the hub syncs Bee's verdict, then Bee's verdict, labelled as Bee's", async () => {
    const t = await ready();
    const start = await t.ask(envelope({ token: t.alexaA.access_token, intent: "DrillIntent" }));
    await t.ask(envelope({ token: t.alexaA.access_token, intent: "AttemptIntent", slot: "on se voit samedi", attrs: start.attrs }));
    const before = await t.ask(envelope({ token: t.alexaA.access_token, intent: "HowDidIDoIntent" }));
    expect(before.text).toBe("Bee hasn't graded your line from 1:00 PM yet. It does when your Spee hub next syncs, so ask me after that.");
    const [s] = await listAttempts(t.app.store, USERS.a!.sub);
    await saveResults(t.app.store, USERS.a!.sub, [{ id: s!.attempt.id, status: "passed", gradedAt: new Date(NOW).toISOString() }], NOW);
    const after = await t.ask(envelope({ token: t.alexaA.access_token, intent: "HowDidIDoIntent" }));
    expect(after.text).toBe("Bee graded your line from 1:00 PM: a pass.");
    await saveResults(t.app.store, USERS.a!.sub, [{ id: s!.attempt.id, status: "not checked", reason: "Bee had no line of yours matching it in the conversations around that time", gradedAt: new Date(NOW).toISOString() }], NOW);
    const unchecked = await t.ask(envelope({ token: t.alexaA.access_token, intent: "HowDidIDoIntent" }));
    expect(unchecked.text).toBe("Bee couldn't check your line from 1:00 PM: Bee had no line of yours matching it in the conversations around that time, so it doesn't count.");
  });

  it("says this week's French habits against the usual", async () => {
    const { ask, alexaA } = await ready();
    const { text } = await ask(envelope({ token: alexaA.access_token, intent: "HabitsIntent" }));
    expect(text).toBe("This week in French, over 900 words: French fillers 2.2 per 100 words, lower than your usual; English words in French 1 per 100 words, about your usual.");
  });

  it("says the last recap in two sentences", async () => {
    const { ask, alexaA } = await ready();
    const { text } = await ask(envelope({ token: alexaA.access_token, intent: "LastRecapIntent" }));
    expect(text).toBe("Your last conversation, Sunday, Casual, 22 minutes: Coffee with a friend (ALPHA). Unsure words below your usual.");
  });

  it("two learners never see each other's lessons, drills, habits, recaps or attempts", async () => {
    const t = await ready();
    const intents = ["TodaysLessonsIntent", "DueReviewIntent", "DrillIntent", "HabitsIntent", "LastRecapIntent", "HowDidIDoIntent"];
    for (const intent of intents) {
      const a = await t.ask(envelope({ token: t.alexaA.access_token, intent }));
      const b = await t.ask(envelope({ token: t.alexaB.access_token, intent }));
      expect(b.text, intent).not.toMatch(/ALPHA|samedi|retard|French fillers|2 lessons|2 reviews/);
      expect(a.text, intent).not.toContain("BRAVO");
    }
    // B's drill saves only to B, against B's own lines
    const start = await t.ask(envelope({ token: t.alexaB.access_token, intent: "DrillIntent" }));
    expect(start.text).toContain("Je dois acheter du lait d'avoine après le travail."); // B's sample packet (no card)
    await t.ask(envelope({ token: t.alexaB.access_token, intent: "AttemptIntent", slot: "je dois", attrs: start.attrs }));
    expect((await listAttempts(t.app.store, USERS.a!.sub)).length).toBe(0);
    expect((await listAttempts(t.app.store, USERS.b!.sub)).length).toBe(1);
    // A's session attributes replayed with B's token read B's data, never A's
    const startA = await t.ask(envelope({ token: t.alexaA.access_token, intent: "DrillIntent" }));
    const crossed = await t.ask(envelope({ token: t.alexaB.access_token, intent: "AttemptIntent", slot: "x", attrs: startA.attrs }));
    expect(crossed.text).not.toContain("lait d'avoine.\"");
    expect((await listAttempts(t.app.store, USERS.a!.sub)).length).toBe(0);
  });

  it("moves a whole-utterance command out of the catch-all slot, but keeps a line that only contains one", async () => {
    const t = await ready();
    const start = await t.ask(envelope({ token: t.alexaA.access_token, intent: "DrillIntent" }));
    const skip = await t.ask(envelope({ token: t.alexaA.access_token, intent: "AttemptIntent", slot: "skip", attrs: start.attrs }));
    expect(skip.text).toContain("Next. Say after me:");
    const line = await t.ask(envelope({ token: t.alexaA.access_token, intent: "AttemptIntent", slot: "je dois stop acheter", attrs: skip.attrs }));
    expect(line.text).toContain("Saved for Bee to grade.");
    const how = await t.ask(envelope({ token: t.alexaA.access_token, intent: "AttemptIntent", slot: "how did I do" }));
    expect(how.text).toContain("Bee hasn't graded your line");
    const lessons = await t.ask(envelope({ token: t.alexaA.access_token, intent: "AttemptIntent", slot: "today's lessons" }));
    expect(lessons.text).toContain("Lesson 1 of 2");
  });

  it("help, stop, session end and an unknown phrase all answer briefly", async () => {
    const { ask, alexaA } = await ready();
    expect((await ask(envelope({ token: alexaA.access_token, intent: "AMAZON.HelpIntent" }))).text).toContain("drill me");
    expect((await ask(envelope({ token: alexaA.access_token, intent: "AMAZON.StopIntent" }))).text).toBe("À bientôt.");
    expect((await ask(envelope({ token: alexaA.access_token, intent: "AMAZON.FallbackIntent" }))).text).toContain("Sorry, I didn't get that.");
    expect((await ask(envelope({ token: alexaA.access_token, intent: "AttemptIntent", slot: "what's the weather" }))).text).toContain("Sorry, I didn't get that.");
    const end = await ask(envelope({ token: alexaA.access_token, type: "SessionEndedRequest" }));
    expect(end.r.response.outputSpeech).toBeUndefined();
  });

  it("a learner with nothing synced is told to sync", async () => {
    const app = makeApp({ now: () => NOW });
    const alexa = await signIn(app, "a", "alexa");
    const skill = buildSkill({ cfg: app.cfg, store: app.store, skillId: SKILL, now: () => NOW }).create();
    const r = await skill.invoke(envelope({ token: alexa.access_token }));
    expect(spoken(r)).toContain("nothing has synced yet");
  });

  it("sends a progressive response when a read is slow", async () => {
    const said: string[] = [];
    const { ask, alexaA, logs } = await ready({ slowStore: true, progressive: said });
    const { text } = await ask(envelope({ token: alexaA.access_token, intent: "TodaysLessonsIntent" }));
    expect(said).toEqual(["One moment."]);
    expect(text).toContain("Lesson 1 of 2");
    expect(logs.some((l) => l.event === "alexa.progressive")).toBe(true);
  });

  it("does not send one when reads are quick", async () => {
    const said: string[] = [];
    const { ask, alexaA } = await ready({ progressive: said });
    await ask(envelope({ token: alexaA.access_token, intent: "TodaysLessonsIntent" }));
    expect(said).toEqual([]);
  });
});
