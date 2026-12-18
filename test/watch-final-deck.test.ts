// Final review, item 2: today's French lesson drills on the Watch go through the same practice
// deck filter (COACH_DECK_SETTING) as the cards. A demo hub with synthetic lessons; pushes stay off.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEMO_LESSONS } from "../src/lessons/demo.js";
import { raw } from "./helpers-http.js";

let prev: string | undefined;
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const s of stops.splice(0)) await s();
  if (prev === undefined) delete process.env.COACH_DECK_SETTING;
  else process.env.COACH_DECK_SETTING = prev;
});

async function today(setting: string) {
  prev = process.env.COACH_DECK_SETTING;
  process.env.COACH_DECK_SETTING = setting;
  const { startHubServer } = await import("../src/hub/server.js");
  const { demoSetup } = await import("../src/hub/setup.js");
  const s = await startHubServer({ maskTerms: [], port: 0, host: "127.0.0.1", quiet: true, setup: demoSetup({ pace: 0.01, stateDir: mkdtempSync(join(tmpdir(), "watch-final-deck-")) }), pairToken: "p".repeat(20), mcpToken: "m".repeat(20) });
  stops.push(async () => {
    await s.close();
    s.setup.stop?.();
  });
  const r = await raw(s.port, "/api/watch/today");
  return { items: JSON.parse(r.text).items as { id: string; track: string }[], hub: s.setup.hub };
}

describe("final: lesson drills follow the practice deck setting", { timeout: 30_000 }, () => {
  it("with COACH_DECK_SETTING=work, a lesson from a conversation the deck leaves out is not on Today", async () => {
    const { items, hub } = await today("work");
    const sessionOf = new Map(DEMO_LESSONS.map((p) => [`LESSON:${p.key}`, p.session]));
    const todays = DEMO_LESSONS.filter((p) => p.date === hub.today());
    const left = todays.filter((p) => !hub.practiceKeeps({ session: p.session }));
    expect(left.length, "the demo has no lesson the work setting leaves out").toBeGreaterThan(0);
    for (const i of items.filter((x) => x.id.startsWith("LESSON:"))) expect(hub.practiceKeeps({ session: sessionOf.get(i.id)! }), i.id).toBe(true);
    for (const p of left) expect(items.map((i) => i.id)).not.toContain(`LESSON:${p.key}`);
  });

  it("with the default setting (all), today's lessons are on Today", async () => {
    const { items, hub } = await today("all");
    const todays = DEMO_LESSONS.filter((p) => p.date === hub.today());
    for (const p of todays) expect(items.map((i) => i.id)).toContain(`LESSON:${p.key}`);
  });
});
