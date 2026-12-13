// The French habit lists (src/hub/frenchHabits.ts): each rule, and the ordinary uses of the same
// words that must not count. Every line here is synthetic, about everyday life.
import { describe, expect, it } from "vitest";
import { englishWords, frFillers, frRestarts, frUnsure, isEnglishWord, stripFrFillers, stripFrUnsure, FRENCH_HABITS } from "../src/hub/frenchHabits.js";
import { countHabitKey, habitKeysOf, keyLang, parseHabitKey, umbrellaOf } from "../src/hub/habits.js";
import { grade } from "../src/hub/grade.js";

describe("French fillers", () => {
  it("counts each filler on the list, with Bee's um and uh as euh", () => {
    expect(frFillers("Euh, je vais au marché samedi.")).toEqual(["euh"]);
    expect(frFillers("Uh je travaille um demain matin.")).toEqual(["euh", "euh"]);
    expect(frFillers("Ben, on se voit au café, bah oui.")).toEqual(["ben", "bah"]);
    expect(frFillers("Du coup j'ai raté le bus.")).toEqual(["du coup"]);
    expect(frFillers("En fait, le cours commence à six heures.")).toEqual(["en fait"]);
    expect(frFillers("C'était genre trop cher au magasin.")).toEqual(["genre"]);
    expect(frFillers("J'ai fini mes devoirs, tu vois ?")).toEqual(["tu vois"]);
    expect(frFillers("On a mangé au restaurant et voilà.")).toEqual(["voilà"]);
  });
  it("leaves the ordinary uses alone", () => {
    expect(frFillers("C'est le genre de film que j'aime.")).toEqual([]);
    expect(frFillers("Tu vois le bus là-bas ?")).toEqual([]);
    expect(frFillers("Voilà le métro qui arrive.")).toEqual([]);
    expect(frFillers("Il a fait ses courses en fin de journée.")).toEqual([]);
  });
  it("reports fillers in the order they were said", () => {
    expect(frFillers("Du coup, euh, en fait je sais pas.")).toEqual(["du coup", "euh", "en fait"]);
  });
  it("strips fillers for a drill target", () => {
    expect(stripFrFillers("Euh, du coup je vais au cinéma ce soir.")).toBe("Je vais au cinéma ce soir.");
  });
});

describe("French unsure words", () => {
  it("counts each phrase on the list", () => {
    expect(frUnsure("Je pense que le magasin ferme à neuf heures.")).toEqual(["je pense"]);
    expect(frUnsure("Je crois qu'il pleut, peut-être.")).toEqual(["je crois", "peut-être"]);
    expect(frUnsure("C'est un peu loin de l'école.")).toEqual(["un peu"]);
    expect(frUnsure("Le bus ? Je sais pas. L'horaire, j'sais pas. La gare, je ne sais pas.")).toEqual(["je sais pas", "je sais pas", "je sais pas"]);
    expect(frUnsure("On peut être en retard, peut être.")).toEqual(["peut-être", "peut-être"]);
  });
  it("leaves the ordinary uses alone", () => {
    expect(frUnsure("Je pense à mes amis le week-end.")).toEqual([]);
    expect(frUnsure("Je prends un peu de fromage pour samedi.")).toEqual([]);
  });
  it("strips unsure words, and a following que, for a drill target", () => {
    expect(stripFrUnsure("Je pense que le magasin ferme à neuf heures.", ["je pense"])).toBe("Le magasin ferme à neuf heures.");
  });
});

describe("Starting over in French", () => {
  it("counts a repeated word after fillers are taken out", () => {
    expect(frRestarts("Je je vais au travail en bus.")).toBe(1);
    expect(frRestarts("J'ai j'ai acheté du lait.")).toBe(1);
    expect(frRestarts("Je euh je vais au parc.")).toBe(1);
    expect(frRestarts("Je vais au parc avec Malik.")).toBe(0);
  });
});

describe("English words in French", () => {
  it("counts English content words inside a French line", () => {
    expect(englishWords("Le meeting était actually assez long.")).toEqual(["meeting", "actually"]);
    expect(englishWords("Anyway, on va au cinéma ce soir.")).toEqual(["anyway"]);
  });
  it("leaves out sound-alikes Bee writes for French, and words French uses", () => {
    for (const w of ["and", "the", "a", "on", "who", "so", "ok", "weekend", "question", "restaurant", "message"]) expect(isEnglishWord(w), w).toBe(false);
    expect(englishWords("Mardi the cours de yoga and la piscine.")).toEqual([]);
  });
  it("is on the screens' list of habits with an example and a note", () => {
    expect(FRENCH_HABITS.map((h) => h.key)).toEqual(["fr:fillers", "fr:unsure", "fr:restart", "fr:english"]);
    for (const h of FRENCH_HABITS) expect(h.examples.length).toBeGreaterThan(0);
  });
});

describe("French habit keys", () => {
  it("parse, count on French text and roll up to their umbrella", () => {
    expect(keyLang("fr:fillers")).toBe("fr");
    expect(keyLang("hedges")).toBe("en");
    expect(parseHabitKey("fr:english")?.kind).toBe("english");
    expect(parseHabitKey("fr:unsure:un peu")?.targets).toEqual(["un peu"]);
    expect(parseHabitKey("fr:nope")).toBeNull();
    expect(countHabitKey("fr:fillers", "Euh, du coup on va au parc.")).toBe(2);
    expect(countHabitKey("fr:filler:du coup", "Euh, du coup on va au parc.")).toBe(1);
    expect(countHabitKey("fr:english", "Le meeting est fini.")).toBe(1);
    expect(umbrellaOf("fr:filler:genre")).toBe("fr:fillers");
    expect(umbrellaOf("fr:unsure:un peu")).toBe("fr:unsure");
    expect(habitKeysOf({ kind: "filler", targets: ["euh"], label: "" }, "fr")).toEqual(["fr:filler:euh", "fr:fillers"]);
    expect(habitKeysOf({ kind: "english", targets: [], label: "" }, "fr")).toEqual(["fr:english"]);
  });
  it("leaves the English keys and counts as they were", () => {
    expect(countHabitKey("fillers", "Um, like, I went to the store.")).toBe(2);
    expect(countHabitKey("hedges", "I guess it was kind of late.")).toBe(2);
    expect(habitKeysOf({ kind: "hedge", targets: ["i guess"], label: "" })).toEqual(["hedge:i guess", "hedges"]);
  });
});

describe("Grading a French drill", () => {
  const card = { lang: "fr" as const, resay: "Je vais au marché samedi matin.", habit: { kind: "filler" as const, targets: [], label: "French fillers" } };
  it("passes a clean re-say and names the rule when a French filler comes back", () => {
    expect(grade(card, "Je vais au marché samedi matin.").pass).toBe(true);
    const g = grade(card, "Du coup je vais au marché samedi matin.");
    expect(g.pass).toBe(false);
    expect(g.reasons[0]).toMatch(/^FAIL (habit|fillers)/);
    expect(g.fillers).toContain("du coup");
  });
  it("fails an English-words card when the English word comes back", () => {
    const en = { lang: "fr" as const, resay: "La réunion était longue.", habit: { kind: "english" as const, targets: ["meeting"], label: "English words" } };
    expect(grade(en, "La réunion était longue.").pass).toBe(true);
    const g = grade(en, "Le meeting était long.");
    expect(g.pass).toBe(false);
    expect(g.habit.found).toEqual(["meeting"]);
  });
});
