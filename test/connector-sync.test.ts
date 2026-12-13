// The connector sync reads the demo hub's own API and builds a payload the connector accepts: the
// server's validator is the check. Packet context lines go only when the hub's setting is on.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syncPayloadSchema } from "../connector/src/server/schema.js";
import { HubClient } from "../src/mcp/hubClient.js";
import { createPlugins } from "../src/hub/plugins.js";
import { startHubServer, type HubServer } from "../src/hub/server.js";
import { demoSetup } from "../src/hub/setup.js";
import { collect, summarize, toPacket, type HubGet } from "../src/sync/collect.js";

let s: HubServer;
beforeAll(async () => {
  s = await startHubServer({ maskTerms: [], port: 0, host: "127.0.0.1", quiet: true, setup: demoSetup({ pace: 0.05, stateDir: null }), fixtureV2: true, plugins: createPlugins(), pairToken: "p".repeat(20), mcpToken: "m".repeat(20), publicBaseUrl: null });
});
afterAll(async () => s.close());

const lessons = (conversationContext: boolean) => ({
  synthetic: true,
  settings: { conversationContext, contextDays: 14 },
  packets: [{ id: "pkt-1", date: "2026-12-13", source: { text: "I need to buy bread before class", lang: "en" }, french: "Je dois acheter du pain avant le cours.", vocabulary: [{ fr: "le pain", en: "bread" }], drill: "Je dois acheter du pain.", context: [{ who: "a friend", text: "Are you coming to class?" }] }],
});

// The demo hub, plus a stand-in /api/lessons until the French mode's route lands.
function withLessons(hub: HubClient, body: unknown): HubGet {
  return { call: async <T>(m: "GET", p: string) => (p === "/api/lessons" ? { ok: true as const, status: 200, body: body as T } : hub.call<T>(m, p)) };
}

describe("connector sync", () => {
  it("builds a payload from the demo hub that the connector's validator accepts", async () => {
    const p = await collect(new HubClient(s.url), { tz: "America/Toronto" });
    const r = syncPayloadSchema.safeParse(p);
    expect(r.success, JSON.stringify(r.error?.issues.slice(0, 3))).toBe(true);
    expect(p.synthetic).toBe(true);
    expect(p.habits?.en?.rows.length).toBeGreaterThan(0);
    expect(p.recaps?.length).toBeGreaterThan(0);
    expect(p.drills?.cards.length).toBeGreaterThan(0);
    expect(p.packets).toBeUndefined(); // no /api/lessons on this hub yet
    expect(p.settings.conversationContext).toBe(false);
    expect(summarize(p)).toMatch(/^SYNTHETIC, habits: en/);
  });

  it("drops packet context lines when the hub's setting is off", async () => {
    const p = await collect(withLessons(new HubClient(s.url), lessons(false)));
    expect(p.packets?.[0]?.context).toBeUndefined();
    expect(JSON.stringify(p)).not.toContain("Are you coming");
    expect(syncPayloadSchema.safeParse(p).success).toBe(true);
  });

  it("sends context lines only when the setting is on and --my-lines-only is not given", async () => {
    const on = await collect(withLessons(new HubClient(s.url), lessons(true)));
    expect(on.packets?.[0]?.context).toEqual([{ who: "a friend", text: "Are you coming to class?" }]);
    expect(on.settings).toEqual({ conversationContext: true, contextDays: 14 });
    const mine = await collect(withLessons(new HubClient(s.url), lessons(true)), { allowContext: false });
    expect(mine.packets?.[0]?.context).toBeUndefined();
    expect(mine.settings.conversationContext).toBe(false);
  });

  it("cuts long text and caps context lines per packet", () => {
    const p = toPacket({ id: "x", date: "2026-12-13", source: { text: "a".repeat(5000), lang: "en" }, french: "b", drill: "b", context: Array.from({ length: 9 }, (_, i) => ({ who: "w", text: `t${i}` })) }, true)!;
    expect(p.source.text.length).toBe(600);
    expect(p.context?.length).toBe(4);
    expect(toPacket({ date: "13/12/2026", french: "b", source: { text: "a" } }, true)).toBeNull();
  });

  it("reads the hub's lesson view: key, said, lang, sourceNote, vocab and structure {name, explain}", () => {
    const view = { key: "u:1", cardId: "LESSON:u:1", date: "2026-12-11", lang: "fr", sourceNote: "Said in French in class on Thursday", said: "Je suis allé au magasin hier.", french: "Je suis allé au magasin hier.", label: "Suggestion", vocab: [{ fr: "le magasin", en: "the shop" }], structure: { name: "Passé composé with être", explain: "Aller takes être." }, drill: "Je suis allé au magasin hier.", changes: [], context: [{ who: "Someone", verb: "asked", text: "Tu as fait quoi hier ?" }], synthetic: false };
    const p = toPacket(view, false)!;
    expect(p).toMatchObject({ id: "u:1", date: "2026-12-11", source: { text: view.said, lang: "fr", where: view.sourceNote }, french: view.french, vocabulary: [{ fr: "le magasin", en: "the shop" }], structure: "Passé composé with être: Aller takes être.", drill: view.drill });
    expect(p.context).toBeUndefined();
    expect(toPacket(view, true)!.context).toEqual([{ who: "Someone", text: "Tu as fait quoi hier ?" }]);
  });
  it("fails clearly when the hub is not running", async () => {
    await expect(collect(new HubClient("http://127.0.0.1:9", { timeoutMs: 500 }))).rejects.toThrow(/answered 0/);
  });
});
