// A line said away from the hub (the Spee connector's Alexa drill while the Mac was off) and handed
// to the hub later as a late attempt: no card opens, no session takes it, Bee checks it with one
// poll of the conversations around the time, and a repeat submit returns the same attempt.
import { describe, expect, it } from "vitest";
import { BeeVerifier, type Verification } from "../src/hub/bee.js";
import type { Attempt } from "../src/hub/core.js";
import { demoSetup, wearerRule } from "../src/hub/setup.js";

const T0 = Date.parse("2026-12-13T18:00:00Z");
const SAID = T0 - 3 * 3600_000; // three hours earlier, while the hub was off
const FR = "On se voit samedi.";

function rig(poll: (q: { conversationIds: number[]; fromMs: number; toMs: number }) => Promise<any[]>) {
  const out: Verification[] = [];
  const v = new BeeVerifier({ clock: () => T0, rule: wearerRule(null, ""), poll: poll as never, onVerification: (x) => out.push(x), onBeeAttempt: () => {}, onLine: () => {} });
  return { v, out };
}

describe("late attempts in the verifier", () => {
  it("polls once at once, around the time it was said, with no conversation ids, and grades Bee's line", async () => {
    const asked: { conversationIds: number[]; fromMs: number; toMs: number }[] = [];
    const r = rig(async (q) => (asked.push(q), [{ id: 41, text: "on se voit samedi", startMs: SAID - 2000, endMs: SAID }]));
    r.v.expect({ attemptId: "a1", cardId: "c1", text: "(not caught)", speechStartMs: SAID - 2000, speechEndMs: SAID, late: true, lang: "fr", resay: FR });
    await r.v.tick();
    expect(asked).toHaveLength(1);
    expect(asked[0]!.conversationIds).toEqual([]);
    expect(asked[0]!.fromMs).toBeLessThan(SAID - 2000);
    expect(r.out).toMatchObject([{ attemptId: "a1", status: "verified", via: "poll" }]);
  });

  it("is unverified when Bee has no matching line, without waiting for the live timers", async () => {
    const r = rig(async () => [{ id: 42, text: "il fait froid ce matin", startMs: SAID - 2000, endMs: SAID }]);
    r.v.expect({ attemptId: "a1", cardId: "c1", text: "(not caught)", speechStartMs: SAID - 2000, speechEndMs: SAID, late: true, lang: "fr", resay: FR });
    await r.v.tick();
    expect(r.out).toMatchObject([{ status: "unverified", reason: "Bee had no line of yours matching it in the conversations around that time" }]);
  });

  it("retries once if the Bee CLI cannot be reached, then gives up", async () => {
    let calls = 0;
    const r = rig(async () => {
      calls++;
      throw new Error("bee: not reachable");
    });
    r.v.expect({ attemptId: "a1", cardId: "c1", text: "x", speechStartMs: SAID - 2000, speechEndMs: SAID, late: true, lang: "fr", resay: FR });
    await r.v.tick();
    expect(r.out).toEqual([]);
    await r.v.tick();
    expect(calls).toBe(2);
    expect(r.out).toMatchObject([{ status: "unverified", reason: "the Bee CLI could not be reached to check the line" }]);
  });
});

describe("late attempts in the hub", () => {
  it("open no card, join no session, and a repeat with the same ref returns the same attempt", () => {
    const { hub } = demoSetup({ pace: 0.01, stateDir: null });
    const cardId = (hub as any).deck.cards[0].id as string;
    const before = (hub as any).open;
    const a = hub.submit({ text: "(not caught)", source: "alexa", cardId, speechEndAt: SAID, late: true, ref: "alx_0001" }) as Attempt;
    expect(a.provisional).toMatchObject({ source: "alexa", late: true, ref: "alx_0001", speechEndAt: SAID });
    expect(a.sessionId).toBeNull();
    expect(a.openingSeq).toBeUndefined();
    expect((hub as any).open).toBe(before);
    const again = hub.submit({ text: "(not caught)", source: "alexa", cardId, speechEndAt: SAID, late: true, ref: "alx_0001" }) as Attempt;
    expect(again.id).toBe(a.id);
    hub.dispose();
  });
});
