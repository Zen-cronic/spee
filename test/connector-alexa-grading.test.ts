// The sync hands drill lines said to the hosted Alexa skill to the hub as late attempts and posts
// back only Bee's verdict: passed, not yet or not checked, with a short reason, never Bee's text.
import { describe, expect, it } from "vitest";
import type { AlexaAttempt, AttemptResult } from "../connector/src/shared/types.js";
import { reconcileAttempts } from "../src/sync/attempts.js";
import { toPacket } from "../src/sync/collect.js";

const T0 = Date.parse("2026-12-13T18:00:00Z");
const att = (id: string, cardId: string | null, heard = "on se voit samedi"): AlexaAttempt => ({ id, cardId, kind: "drill", target: "On se voit samedi.", heard, speechEndAt: T0 - 3600_000, createdAt: new Date(T0 - 3600_000).toISOString() });

function fakes(attempts: AlexaAttempt[], verdicts: Record<string, any>) {
  const posted: AttemptResult[][] = [];
  const submitted: any[] = [];
  const conn = { pullAttempts: async () => attempts, postResults: async (r: AttemptResult[]) => (posted.push(r), { saved: r.length, unknown: 0 }) };
  const hub = {
    async call(method: string, path: string, body?: any): Promise<any> {
      if (method === "POST" && path === "/api/attempt") {
        submitted.push(body);
        if (body.cardId === "gone") return { ok: false, status: 404, body: { error: "unknown_card", message: "unknown cardId" } };
        return { ok: true, status: 202, body: { attempt: { id: `att_${body.ref}` } } };
      }
      const id = decodeURIComponent(path.split("/").pop()!).replace(/^att_/, "");
      const v = verdicts[id];
      return v ? { ok: true, status: 200, body: { verdictReady: true, attempt: v } } : { ok: true, status: 200, body: { verdictReady: false, attempt: { status: "polling" } } };
    },
  };
  return { conn, hub, posted, submitted };
}

describe("grading Alexa drill lines through the hub", () => {
  it("submits each as a late attempt with its ref and posts Bee's verdicts", async () => {
    const f = fakes([att("alx_1", "card_1"), att("alx_2", "card_2", ""), att("alx_3", null), att("alx_4", "gone")], {
      alx_1: { status: "graded", final: { pass: true, grade: { reasons: [] } }, bee: { text: "on se voit samedi" }, reason: "" },
      alx_2: { status: "graded", final: { pass: false, grade: { reasons: ["a French filler: euh"] } }, bee: { text: "euh on se voit samedi" }, reason: "" },
    });
    const r = await reconcileAttempts(f.conn, f.hub, { now: () => T0, sleep: async () => {} });
    expect(f.submitted.map((s) => ({ source: s.source, late: s.late, ref: s.ref, text: s.text }))).toEqual([
      { source: "alexa", late: true, ref: "alx_1", text: "on se voit samedi" },
      { source: "alexa", late: true, ref: "alx_2", text: "(not caught)" },
      { source: "alexa", late: true, ref: "alx_4", text: "on se voit samedi" },
    ]);
    expect(f.posted[0]!.map(({ gradedAt: _g, ...x }) => x)).toEqual([
      { id: "alx_1", status: "passed" },
      { id: "alx_2", status: "not yet", reason: "a French filler: euh" },
      { id: "alx_3", status: "not checked", reason: "this lesson has no drill card on your hub" },
      { id: "alx_4", status: "not checked", reason: "that drill card is no longer on your hub" },
    ]);
    expect(JSON.stringify(f.posted)).not.toContain("euh on se voit"); // Bee's text never leaves the Mac
    expect(r).toMatchObject({ pulled: 4, graded: 4, waiting: 0 });
  });

  it("an unverified attempt is not checked, with the hub's reason", async () => {
    const f = fakes([att("alx_1", "card_1")], { alx_1: { status: "unverified", final: null, reason: "not counted: Bee had no line of yours matching it in the conversations around that time" } });
    await reconcileAttempts(f.conn, f.hub, { now: () => T0, sleep: async () => {} });
    expect(f.posted[0]![0]).toMatchObject({ status: "not checked", reason: "Bee had no line of yours matching it in the conversations around that time" });
  });

  it("leaves an attempt pending when Bee is still checking, for the next sync", async () => {
    let t = T0;
    const f = fakes([att("alx_1", "card_1")], {});
    const r = await reconcileAttempts(f.conn, f.hub, { now: () => t, sleep: async (ms) => void (t += ms), waitMs: 10_000, pollMs: 2000 });
    expect(r).toMatchObject({ graded: 0, waiting: 1 });
    expect(f.posted).toEqual([]);
  });

  it("stops with an error when the hub is not running (nothing is marked)", async () => {
    const f = fakes([att("alx_1", "card_1")], {});
    const hub = { call: async () => ({ ok: false, status: 0, body: { error: "hub_unreachable", message: "the hub is not reachable" } }) } as any;
    await expect(reconcileAttempts(f.conn, hub, { now: () => T0, sleep: async () => {} })).rejects.toThrow("not reachable");
    expect(f.posted).toEqual([]);
  });
});

describe("lesson packets carry their drill card", () => {
  it("maps the hub's cardId", () => {
    const p = toPacket({ key: "pkt_1", cardId: "card_77", said: "I have to pick up oat milk", lang: "en", date: "2026-12-13", french: "Je dois acheter du lait d'avoine." }, false);
    expect(p?.cardId).toBe("card_77");
    expect(toPacket({ key: "pkt_2", said: "x", lang: "en", date: "2026-12-13", french: "y" }, false)?.cardId).toBeUndefined();
  });
});
