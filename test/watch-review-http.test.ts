// Regression tests for the Watch routes after review: a malformed registration body never echoes
// the token in the answer or the logs, and the device limit answers 409 device_limit. A demo hub
// with synthetic data; pushes stay off.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_DEVICES } from "../src/hub/push/devices.js";
import { raw } from "./helpers-http.js";
import { closeAllHubs, hexToken, startHub } from "./watch-helpers.js";

afterEach(async () => {
  vi.restoreAllMocks();
  await closeAllHubs();
});

describe("review: a malformed registration body", () => {
  it("answers 400 with a fixed message, and neither the answer nor any log line holds the token", async () => {
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(" ")));
    vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(" ")));
    const { startHubServer } = await import("../src/hub/server.js");
    const { demoSetup } = await import("../src/hub/setup.js");
    const s = await startHubServer({ maskTerms: [], port: 0, host: "127.0.0.1", quiet: false, setup: demoSetup({ pace: 0.01, stateDir: mkdtempSync(join(tmpdir(), "watch-review-")) }), pairToken: "p".repeat(20), mcpToken: "m".repeat(20) });
    try {
      const token = `a${hexToken().slice(1)}`;
      for (const body of [`{"platform":"ios","token":${token}}`, token.slice(0, 16), `{"platform":"watchos","token":"${token}"`]) {
        const r = await raw(s.port, "/api/devices", { method: "POST", headers: { "content-type": "application/json" }, body });
        expect(r.status).toBe(400);
        expect(JSON.parse(r.text)).toEqual({ error: "bad_request", message: "the body is not valid JSON" });
        for (const n of [8, 16]) expect(r.text.includes(token.slice(0, n))).toBe(false);
      }
      const all = lines.join("\n");
      expect(all.length).toBeGreaterThan(0);
      for (const n of [6, 10, 16]) expect(all.includes(token.slice(0, n)), "a token fragment is in the logs").toBe(false);
    } finally {
      await s.close();
      s.setup.stop?.();
    }
  });
});

describe("review: the device limit over HTTP", () => {
  it(`the device after ${MAX_DEVICES} answers 409 device_limit and is not listed`, async () => {
    const hub = await startHub();
    for (let i = 0; i < MAX_DEVICES; i++) expect((await hub.call("POST", "/api/devices", { platform: "watchos", token: hexToken() })).status).toBe(201);
    const over = await hub.call("POST", "/api/devices", { platform: "ios", token: hexToken() });
    expect(over.status).toBe(409);
    expect(over.body.error).toBe("device_limit");
    expect((await hub.call("GET", "/api/devices")).body.devices).toHaveLength(MAX_DEVICES);
  });
});
