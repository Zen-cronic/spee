// Final review, rule hit: Today's status values. Each documented status from the latest attempt
// made today, the latest attempt winning, and the local-day boundary. Synthetic cards and attempts.
import { describe, expect, it } from "vitest";
import type { Attempt } from "../src/hub/contract.js";
import { attemptsOnDay, watchToday } from "../src/hub/push/today.js";

const card = (id: string, lang = "en", dueNow = true) => ({ id, lang, resay: `line ${id}`, dueNow });
const attempt = (cardId: string, createdAt: number, status: Attempt["status"], pass?: boolean): Attempt =>
  ({ id: `att_${cardId}_${createdAt}`, cardId, sessionId: null, status, counted: true, createdAt, settledAt: null, provisional: null, bee: null, final: pass === undefined ? null : { source: "bee", pass, grade: {} as never }, agreement: null, reason: "", box: null }) as Attempt;

describe("final: Today statuses", () => {
  it("due, checking, passed, not-yet and unverified come from the latest attempt today", () => {
    const t = Date.parse("2026-10-20T15:00:00-04:00");
    const attempts = [
      attempt("checking", t, "pending_bee"),
      attempt("polling", t, "polling"),
      attempt("passed", t, "graded", true),
      attempt("notyet", t, "graded", false),
      attempt("unverified", t, "unverified"),
      // the latest attempt wins, whatever order they come in
      attempt("latest", t + 2000, "graded", true),
      attempt("latest", t + 1000, "graded", false),
    ];
    const r = watchToday({ cards: ["due", "checking", "polling", "passed", "notyet", "unverified", "latest"].map((id) => card(id)), lessonDrills: [], attemptsToday: attempts });
    const status = Object.fromEntries(r.items.map((i) => [i.id, i.status]));
    expect(status).toEqual({ due: "due", checking: "checking", polling: "checking", passed: "passed", notyet: "not-yet", unverified: "unverified" });
    const r2 = watchToday({ cards: [card("latest"), card("x"), card("y"), card("z"), card("w"), card("v")], lessonDrills: [], attemptsToday: attempts });
    expect(r2.items.find((i) => i.id === "latest")!.status).toBe("passed");
  });

  it("a card tried today shows even when not due; one tried only yesterday does not", () => {
    const t = Date.parse("2026-10-20T15:00:00-04:00");
    const r = watchToday({ cards: [card("tried", "en", false), card("idle", "en", false)], lessonDrills: [], attemptsToday: [attempt("tried", t, "graded", true)] });
    expect(r.items.map((i) => [i.id, i.status])).toEqual([["tried", "passed"]]);
  });

  it("the day is the local day: 23:59 counts, 00:00 the next day and 23:59 the day before do not", () => {
    const tz = "America/Toronto";
    const at = (iso: string) => attempt("c", Date.parse(iso), "graded", true);
    const kept = attemptsOnDay([at("2026-10-19T23:59:00-04:00"), at("2026-10-20T00:00:00-04:00"), at("2026-10-20T23:59:59-04:00"), at("2026-10-21T00:00:00-04:00")], "2026-10-20", tz);
    expect(kept.map((a) => new Date(a.createdAt).toISOString())).toEqual(["2026-10-20T04:00:00.000Z", "2026-10-21T03:59:59.000Z"]);
  });
});
