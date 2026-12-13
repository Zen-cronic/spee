import { describe, expect, it } from "vitest";
import { SERVER_INSTRUCTIONS, TOOL_NAMES } from "../src/server/tools.js";
import { callTool, makeApp, mcp, push, samplePayload, signIn } from "./helpers.js";

const NOW = Date.parse("2026-12-13T18:00:00Z");

async function ready(over: Parameters<typeof samplePayload>[1] = {}) {
  const app = makeApp({ now: () => NOW });
  const hub = await signIn(app, "a", "hub");
  const pushed = await push(app, hub.access_token, samplePayload("T", over));
  const gpt = await signIn(app, "a");
  return { app, gpt, hub, pushed };
}

describe("tools", () => {
  it("lists exactly the read-only tools, each marked readOnlyHint", async () => {
    const { app, gpt } = await ready();
    const r = await mcp(app, gpt.access_token, "tools/list");
    const tools = (r.body as any).result.tools as { name: string; annotations: Record<string, boolean> }[];
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
    for (const t of tools) expect(t.annotations.readOnlyHint, t.name).toBe(true);
  });

  it("keeps the server instructions under 512 characters", () => {
    expect(SERVER_INSTRUCTIONS.length).toBeLessThan(512);
  });

  it("todays_french_lessons gives the packet in plain text, labelled synthetic and synced", async () => {
    const { app, gpt } = await ready();
    const t = (await callTool(app, gpt.access_token, "todays_french_lessons")).text;
    expect(t).toContain("today (2026-12-13)");
    expect(t).toContain("In French (suggested): Je dois acheter du lait d'avoine après le travail.");
    expect(t).toContain("Words: le lait d'avoine = oat milk");
    expect(t).toContain("Say it:");
    expect(t).toContain("SYNTHETIC DEMO DATA");
    expect(t).toContain("Synced");
    expect(t).not.toContain("Context"); // the setting is off
  });

  it("a date with no packets says so and names the latest date", async () => {
    const { app, gpt } = await ready();
    const t = (await callTool(app, gpt.access_token, "todays_french_lessons", { date: "2026-12-01" })).text;
    expect(t).toContain("No French lesson packets for 2026-12-01. The latest packets are from 2026-12-13.");
  });

  it("validates every input", async () => {
    const { app, gpt } = await ready();
    for (const [name, args] of [
      ["todays_french_lessons", { date: "13/12/2026" }],
      ["lessons_due_for_review", { limit: 0 }],
      ["lessons_due_for_review", { limit: 999 }],
      ["habit_trends", { language: "de" }],
      ["drill_results", { language: "xx" }],
      ["before_after_check", { language: 3 }],
    ] as const) {
      const r = await callTool(app, gpt.access_token, name, args as Record<string, unknown>);
      expect(r.isError, `${name} ${JSON.stringify(args)}`).toBe(true);
    }
  });

  it("lessons_due_for_review lists packets and drills due, the oldest at the top", async () => {
    const { app, gpt } = await ready();
    const t = (await callTool(app, gpt.access_token, "lessons_due_for_review")).text;
    expect(t).toMatch(/1\. Drill \(unsure words, English\), due 2026-12-12/);
    expect(t).toMatch(/2\. French lesson, due 2026-12-13/);
  });

  it("last_session_recap, habit_trends, drill_results and before_after_check read the synced data", async () => {
    const { app, gpt } = await ready();
    expect((await callTool(app, gpt.access_token, "last_session_recap")).text).toContain('Said plainly: "Let\'s try the noodle bar"');
    const trends = (await callTool(app, gpt.access_token, "habit_trends")).text;
    expect(trends).toContain("unsure words: 1 per 100 words (usual 1.6): lower");
    expect((await callTool(app, gpt.access_token, "habit_trends", { language: "fr" })).text).toContain("No French habit data has been synced yet.");
    expect((await callTool(app, gpt.access_token, "drill_results")).text).toContain("3 passed, 1 failed, box 2");
    const ba = (await callTool(app, gpt.access_token, "before_after_check")).text;
    expect(ba).toContain("unsure words (practised): dropped, 1.8 before, 1.1 after per 100 words");
    expect(ba).toContain("small pilot");
  });

  it("sync_status names the opaque id, counts and the context setting", async () => {
    const { app, gpt } = await ready();
    const t = (await callTool(app, gpt.access_token, "sync_status")).text;
    expect(t).toContain("learner 11111111");
    expect(t).toContain("1 recaps, 1 drills, 1 lesson packets");
    expect(t).toContain("Conversation context: off");
  });

  it("before any sync, tools say nothing is synced yet", async () => {
    const app = makeApp({ now: () => NOW });
    const gpt = await signIn(app, "a");
    expect((await callTool(app, gpt.access_token, "todays_french_lessons")).text).toContain("No data has been synced yet");
  });
});

describe("sync", () => {
  it("drops packet context lines when the setting is off", async () => {
    const { pushed } = await ready();
    expect(pushed.status).toBe(200);
    expect(pushed.body.droppedContextLines).toBe(1);
  });

  it("keeps context lines when the setting is on, apart from the packet, with a shorter expiry", async () => {
    const { app, gpt, pushed } = await ready({ settings: { conversationContext: true, contextDays: 7 } });
    expect(pushed.body.droppedContextLines).toBe(0);
    expect((await callTool(app, gpt.access_token, "todays_french_lessons")).text).toContain('Context, a friend said: "Is the gym open on Sunday?"');
    const items = [...app.store.items.values()];
    const pkt = items.find((i) => i.sk.startsWith("PACKET#"))!;
    const ctx = items.find((i) => i.sk.startsWith("PCTX#"))!;
    expect(ctx.expiresAt!).toBeLessThan(pkt.expiresAt!);
    expect(ctx.expiresAt! - Math.floor(Date.parse("2026-12-13T23:59:59Z") / 1000)).toBe(7 * 86400);
  });

  it("refuses unknown fields, oversized text, too many items and bad time zones", async () => {
    const app = makeApp({ now: () => NOW });
    const hub = await signIn(app, "a", "hub");
    const base = samplePayload("T");
    for (const bad of [
      { ...base, transcript: "raw text" },
      { ...base, recaps: [{ ...base.recaps![0]!, narration: "x".repeat(5000) }] },
      { ...base, recaps: Array.from({ length: 21 }, (_, i) => ({ ...base.recaps![0]!, id: `r${i}` })) },
      { ...base, tz: "Mars/Olympus" },
      { ...base, settings: { conversationContext: true, contextDays: 90 } },
      { ...base, packets: [{ ...base.packets![0]!, speakers: ["someone"] }] },
    ]) {
      const r = await push(app, hub.access_token, bad as never);
      expect(r.status).toBe(400);
    }
  });

  it("refuses a body over the size cap", async () => {
    const app = makeApp({ now: () => NOW });
    const hub = await signIn(app, "a", "hub");
    const r = await app.call("/sync/v1", { method: "PUT", headers: { authorization: `Bearer ${hub.access_token}`, "content-type": "application/json" }, body: "x".repeat(600 * 1024) });
    expect(r.status).toBe(413);
  });

  it("a second sync replaces collections instead of piling up", async () => {
    const { app, hub } = await ready();
    const p2 = samplePayload("T");
    p2.drills = { cards: [{ ...p2.drills!.cards[0]!, id: "card_new" }], practice: null };
    await push(app, hub.access_token, p2);
    const drills = [...app.store.items.values()].filter((i) => i.sk.startsWith("DRILL#"));
    expect(drills.map((d) => d.sk)).toEqual(["DRILL#card_new"]);
  });

  it("logs never carry tokens or synced text", async () => {
    const { app, gpt } = await ready();
    await callTool(app, gpt.access_token, "todays_french_lessons");
    const logs = JSON.stringify(app.logs);
    expect(logs).not.toContain(gpt.access_token);
    expect(logs).not.toContain("avoine");
  });
});
