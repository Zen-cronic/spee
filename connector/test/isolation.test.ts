// One learner can never read, list, overwrite or delete another learner's data.
import { describe, expect, it } from "vitest";
import { TOOL_NAMES } from "../src/server/tools.js";
import { callTool, makeApp, push, samplePayload, signIn } from "./helpers.js";

describe("per-user isolation", () => {
  it("each user's tools see only their own data, for every tool", async () => {
    const app = makeApp({ now: () => Date.parse("2026-12-13T18:00:00Z") });
    const hubA = await signIn(app, "a", "hub");
    const hubB = await signIn(app, "b", "hub");
    expect((await push(app, hubA.access_token, samplePayload("ALPHA"))).status).toBe(200);
    expect((await push(app, hubB.access_token, samplePayload("BRAVO"))).status).toBe(200);
    const gptA = await signIn(app, "a");
    const gptB = await signIn(app, "b");
    for (const tool of TOOL_NAMES) {
      const a = await callTool(app, gptA.access_token, tool);
      const b = await callTool(app, gptB.access_token, tool);
      expect(a.text, tool).not.toContain("BRAVO");
      expect(b.text, tool).not.toContain("ALPHA");
    }
    expect((await callTool(app, gptA.access_token, "todays_french_lessons")).text).toContain("ALPHA");
    expect((await callTool(app, gptB.access_token, "last_session_recap")).text).toContain("BRAVO");
  });

  it("no tool accepts a user id, and unknown arguments cannot pick a user", async () => {
    const app = makeApp({ now: () => Date.parse("2026-12-13T18:00:00Z") });
    const hubB = await signIn(app, "b", "hub");
    await push(app, hubB.access_token, samplePayload("BRAVO"));
    const gptA = await signIn(app, "a");
    const r = await callTool(app, gptA.access_token, "last_session_recap", { userId: "22222222-bbbb-4bbb-8bbb-222222222222", user: "b" });
    expect(r.text).not.toContain("BRAVO");
    expect(r.text).toContain("No conversation recap");
  });

  it("delete-my-data removes only the caller's data and tokens", async () => {
    const app = makeApp({ now: () => Date.parse("2026-12-13T18:00:00Z") });
    const hubA = await signIn(app, "a", "hub");
    const hubB = await signIn(app, "b", "hub");
    await push(app, hubA.access_token, samplePayload("ALPHA"));
    await push(app, hubB.access_token, samplePayload("BRAVO"));
    const gptA = await signIn(app, "a");
    const gptB = await signIn(app, "b");
    const del = await app.call("/sync/v1", { method: "DELETE", headers: { authorization: `Bearer ${hubA.access_token}` } });
    expect(del.status).toBe(200);
    expect([...app.store.items.keys()].some((k) => k.includes("11111111-aaaa"))).toBe(false);
    // A's tokens are gone (both the hub's and ChatGPT's); B is untouched.
    expect((await app.call("/mcp", { method: "POST", headers: { authorization: `Bearer ${gptA.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{}" })).status).toBe(401);
    expect((await callTool(app, gptB.access_token, "last_session_recap")).text).toContain("BRAVO");
    expect(app.idp.deleted).toEqual([]);
  });

  it("delete with account=true also deletes the caller's Cognito sign-in", async () => {
    const app = makeApp();
    const hubA = await signIn(app, "a", "hub");
    await app.call("/sync/v1?account=true", { method: "DELETE", headers: { authorization: `Bearer ${hubA.access_token}` } });
    expect(app.idp.deleted).toEqual(["11111111-aaaa-4aaa-8aaa-111111111111"]);
  });

  it("a ChatGPT token cannot push or delete, and a hub token cannot call tools", async () => {
    const app = makeApp();
    const gptA = await signIn(app, "a");
    const hubA = await signIn(app, "a", "hub");
    expect((await push(app, gptA.access_token, samplePayload("X"))).status).toBe(401);
    expect((await app.call("/sync/v1", { method: "DELETE", headers: { authorization: `Bearer ${gptA.access_token}` } })).status).toBe(401);
    const r = await app.call("/mcp", { method: "POST", headers: { authorization: `Bearer ${hubA.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    expect(r.status).toBe(401);
  });
});
