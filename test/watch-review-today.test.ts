// Regression test after review: GET /api/watch/today lists the English lines before the French
// ones, each track in its own order, whatever order the deck holds them in. Synthetic cards.
import { describe, expect, it } from "vitest";
import { watchToday } from "../src/hub/push/today.js";

describe("review: Today lists English before French", () => {
  it("a due French card ahead of a due English card still comes after it; each track keeps its order", () => {
    const card = (id: string, lang: string) => ({ id, lang, resay: `line ${id}`, dueNow: true });
    const r = watchToday({ cards: [card("f1", "fr"), card("e1", "en"), card("f2", "fr"), card("e2", "en")], lessonDrills: [{ cardId: "LESSON:x", drill: "une ligne" }], attemptsToday: [] });
    expect(r.items.map((i) => i.id)).toEqual(["e1", "e2", "f1", "f2", "LESSON:x"]);
  });
});
