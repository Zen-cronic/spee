// R1 device registration for the Spee Watch and iPhone apps: POST /api/devices, GET /api/devices,
// DELETE /api/devices/<id>, the hub's gate, bad bodies, and registrations that survive a restart.
// Acceptance tests written from the spec (2026-12-17), before the feature. A demo hub, a fake
// APNs on loopback and a throwaway key: nothing reaches Apple, no Bee CLI runs.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { brief, closeAllHubs, hexToken, makeApnsKey, playScript, register, setApnsEnv, startFakeApns, startHub, waitForPushes, type ApnsKey, type FakeApns, type Hub } from "./watch-helpers.js";

let fake: FakeApns;
let key: ApnsKey;
let restoreEnv: () => void;

beforeAll(async () => {
  key = makeApnsKey();
  fake = await startFakeApns();
  restoreEnv = setApnsEnv(fake, key);
});
afterEach(async () => {
  await closeAllHubs();
  fake.requests.length = 0;
  fake.respond = () => ({ status: 200 });
});
afterAll(async () => {
  restoreEnv();
  await fake.close();
});

const EVIL = "https://evil.example";
const OUTSIDE = { "x-forwarded-for": "203.0.113.9", "x-forwarded-proto": "https" };

/** The device list, whether the route answers a bare array or { devices: [...] }. */
async function listDevices(hub: Hub): Promise<{ status: number; devices: any[]; text: string }> {
  const r = await hub.call("GET", "/api/devices");
  const devices = Array.isArray(r.body) ? r.body : Array.isArray(r.body?.devices) ? r.body.devices : null;
  if (r.status !== 200 || !devices) throw new Error(`GET /api/devices answered ${r.status} without a device list`);
  return { status: r.status, devices, text: r.text };
}

describe("R1: POST /api/devices", { timeout: 30_000 }, () => {
  it("R1: registers a watchOS device and answers 201 {id, platform}", async () => {
    const hub = await startHub();
    const r = await hub.call("POST", "/api/devices", { platform: "watchos", token: hexToken() });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ id: expect.any(String), platform: "watchos" });
    expect(r.body.id.length).toBeGreaterThan(0);
  });

  it("R1: registers an iPhone (ios) device and answers 201 {id, platform}", async () => {
    const hub = await startHub();
    const r = await hub.call("POST", "/api/devices", { platform: "ios", token: hexToken() });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ id: expect.any(String), platform: "ios" });
  });

  it("R1: the 201 answer does not echo the APNs token (DERIVED from the {id, platform} shape)", async () => {
    const hub = await startHub();
    const token = hexToken();
    const r = await hub.call("POST", "/api/devices", { platform: "watchos", token });
    expect(r.status).toBe(201);
    expect(r.text.toLowerCase()).not.toContain(token);
  });

  it("R1: two devices get two different ids (DERIVED)", async () => {
    const hub = await startHub();
    const a = await register(hub, "watchos");
    const b = await register(hub, "ios");
    expect(a.id).not.toBe(b.id);
  });

  it("R1: a bad body answers 400 and registers nothing", async () => {
    const hub = await startHub();
    const kept = await register(hub, "watchos");
    const tok = hexToken();
    // DERIVED: the cases reviewers usually test for a body of {platform, token}.
    const bad: [string, unknown][] = [
      ["empty object", {}],
      ["missing platform", { token: tok }],
      ["missing token", { platform: "watchos" }],
      ["unknown platform", { platform: "android", token: tok }],
      ["platform in the wrong case", { platform: "watchOS", token: tok }],
      ["platform not a string", { platform: 1, token: tok }],
      ["empty token", { platform: "watchos", token: "" }],
      ["token not hex", { platform: "watchos", token: "zz".repeat(32) }],
      ["token with spaces", { platform: "ios", token: `${tok.slice(0, 32)} ${tok.slice(32)}` }],
      ["token not a string", { platform: "ios", token: 12345 }],
      ["null body", null],
      ["array body", [{ platform: "ios", token: tok }]],
      ["not JSON", "platform=ios"],
    ];
    for (const [what, body] of bad) {
      const r = await hub.call("POST", "/api/devices", body);
      expect(r.status, what).toBe(400);
    }
    const { devices } = await listDevices(hub);
    expect(devices.map((d) => d.id)).toEqual([kept.id]);
  });

  it("R1: a foreign Origin gets 403, like POST /api/sessions/<id>/setting, and nothing is registered", async () => {
    const hub = await startHub();
    const r = await hub.call("POST", "/api/devices", { platform: "watchos", token: hexToken() }, { origin: EVIL });
    expect(r.status).toBe(403);
    expect((await listDevices(hub)).devices).toHaveLength(0);
  });

  it("R1: an outside (tunnel or public) request gets 403, like POST /api/sessions/<id>/setting, and nothing is registered", async () => {
    const hub = await startHub();
    const r = await hub.call("POST", "/api/devices", { platform: "ios", token: hexToken() }, OUTSIDE);
    expect(r.status).toBe(403);
    expect((await listDevices(hub)).devices).toHaveLength(0);
  });

  it("R1: the same token registered twice is one device (DERIVED: idempotent)", async () => {
    const hub = await startHub();
    const token = hexToken();
    await register(hub, "watchos", token);
    const again = await hub.call("POST", "/api/devices", { platform: "watchos", token });
    expect(again.status === 200 || again.status === 201, `status ${again.status}`).toBe(true);
    expect((await listDevices(hub)).devices).toHaveLength(1);
  });
});

describe("R1: GET /api/devices", { timeout: 30_000 }, () => {
  it("R1: lists each device with its id and platform", async () => {
    const hub = await startHub();
    const w = await register(hub, "watchos");
    const p = await register(hub, "ios");
    const { devices } = await listDevices(hub);
    expect(devices).toHaveLength(2);
    expect(devices).toEqual(expect.arrayContaining([expect.objectContaining({ id: w.id, platform: "watchos" }), expect.objectContaining({ id: p.id, platform: "ios" })]));
  });

  it("R1: never shows the token, in any field or case", async () => {
    const hub = await startHub();
    const w = await register(hub, "watchos");
    const p = await register(hub, "ios");
    const { devices, text } = await listDevices(hub);
    for (const d of devices) expect(Object.keys(d)).not.toContain("token");
    for (const t of [w.token, p.token]) {
      expect(text.toLowerCase().includes(t), "a token is in the list").toBe(false);
      expect(text.includes(t.toUpperCase()), "a token is in the list").toBe(false);
    }
  });

  it("R1: an empty hub lists no devices (DERIVED: empty collection)", async () => {
    const hub = await startHub();
    expect((await listDevices(hub)).devices).toEqual([]);
  });

  it("R1: a foreign Origin cannot read the list (DERIVED: same gate)", async () => {
    const hub = await startHub();
    await register(hub, "watchos");
    expect((await hub.call("GET", "/api/devices", undefined, { origin: EVIL })).status).toBe(403);
  });
});

describe("R1: DELETE /api/devices/<id>", { timeout: 30_000 }, () => {
  it("R1: answers 200 and the device leaves the list", async () => {
    const hub = await startHub();
    const w = await register(hub, "watchos");
    const p = await register(hub, "ios");
    const r = await hub.call("DELETE", `/api/devices/${encodeURIComponent(w.id)}`);
    expect(r.status).toBe(200);
    const { devices } = await listDevices(hub);
    expect(devices.map((d) => d.id)).toEqual([p.id]);
  });

  it("R1: an unknown id answers 404", async () => {
    const hub = await startHub();
    expect((await hub.call("DELETE", "/api/devices/dev_does_not_exist")).status).toBe(404);
  });

  it("R1: deleting the same id twice answers 404 the second time (DERIVED)", async () => {
    const hub = await startHub();
    const w = await register(hub, "watchos");
    expect((await hub.call("DELETE", `/api/devices/${encodeURIComponent(w.id)}`)).status).toBe(200);
    expect((await hub.call("DELETE", `/api/devices/${encodeURIComponent(w.id)}`)).status).toBe(404);
  });

  it("R1: a foreign Origin or an outside request cannot delete, and the device stays (DERIVED: same gate, no side effect)", async () => {
    const hub = await startHub();
    const w = await register(hub, "watchos");
    expect((await hub.call("DELETE", `/api/devices/${encodeURIComponent(w.id)}`, undefined, { origin: EVIL })).status).toBe(403);
    expect((await hub.call("DELETE", `/api/devices/${encodeURIComponent(w.id)}`, undefined, OUTSIDE)).status).toBe(403);
    expect((await listDevices(hub)).devices.map((d) => d.id)).toEqual([w.id]);
  });

  it("R1: after DELETE nothing is pushed to that device, while a registered one still gets the cue", async () => {
    const hub = await startHub();
    const gone = await register(hub, "watchos");
    const kept = await register(hub, "watchos");
    expect((await hub.call("DELETE", `/api/devices/${encodeURIComponent(gone.id)}`)).status).toBe(200);
    const run = await playScript(hub, "story");
    expect(run.cues.length, "the demo story decided no cue").toBeGreaterThan(0);
    const keptPushes = await waitForPushes(fake, kept.token, 1);
    expect(keptPushes.length, brief(fake.requests)).toBeGreaterThan(0);
    expect(fake.requests.filter((r) => r.token === gone.token)).toHaveLength(0);
  });
});

describe("R1: registrations survive a hub restart", { timeout: 40_000 }, () => {
  it("R1: a device registered before a restart is listed after it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "watch-restart-"));
    const first = await startHub({ stateDir: dir });
    const w = await register(first, "watchos");
    const p = await register(first, "ios");
    await first.close();
    const second = await startHub({ stateDir: dir });
    const { devices } = await listDevices(second);
    expect(devices).toEqual(expect.arrayContaining([expect.objectContaining({ id: w.id, platform: "watchos" }), expect.objectContaining({ id: p.id, platform: "ios" })]));
    expect(devices).toHaveLength(2);
  });

  it("R1: a cue after a restart still reaches the device (DERIVED)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "watch-restart-"));
    const first = await startHub({ stateDir: dir });
    const w = await register(first, "watchos");
    await first.close();
    const second = await startHub({ stateDir: dir });
    const run = await playScript(second, "story");
    expect(run.cues.length, "the demo story decided no cue").toBeGreaterThan(0);
    const pushes = await waitForPushes(fake, w.token, 1);
    expect(pushes.length, brief(fake.requests)).toBe(run.cues.length);
  });

  it("R1: a deleted device stays deleted after a restart (DERIVED)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "watch-restart-"));
    const first = await startHub({ stateDir: dir });
    const w = await register(first, "watchos");
    expect((await first.call("DELETE", `/api/devices/${encodeURIComponent(w.id)}`)).status).toBe(200);
    await first.close();
    const second = await startHub({ stateDir: dir });
    expect((await listDevices(second)).devices).toEqual([]);
  });
});
