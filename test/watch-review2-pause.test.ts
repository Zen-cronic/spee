// Review round 2, finding 5: a pause that has ended stays ended when the hub restarts, the demo hub
// included (its clock starts over at each start). Temporary state dir, a fake Date.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { closeAllHubs, startHub } from "./watch-helpers.js";

afterEach(async () => {
  vi.useRealTimers();
  await closeAllHubs();
});

describe("review 2: an ended pause stays ended after a restart", { timeout: 30_000 }, () => {
  it("pause 1 minute, wait 2, restart the demo hub: cues are not paused", async () => {
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true, now: Date.now() });
    const dir = mkdtempSync(join(tmpdir(), "watch-r2-pause-"));
    const first = await startHub({ stateDir: dir });
    const p = await first.call("POST", "/api/cues/pause", { minutes: 1 });
    expect(p.status).toBe(200);
    expect(typeof p.body.pausedUntil).toBe("string");
    expect((await first.call("GET", "/api/cues")).body.pausedUntil).not.toBeNull();
    vi.setSystemTime(Date.now() + 2 * 60_000);
    expect((await first.call("GET", "/api/cues")).body.pausedUntil, "the pause has ended").toBeNull();
    await first.close();
    const second = await startHub({ stateDir: dir });
    expect((await second.call("GET", "/api/cues")).body.pausedUntil, "the ended pause came back").toBeNull();
  });

  it("a pause still running survives a restart (DERIVED: the fix keeps real pauses)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "watch-r2-pause-"));
    const first = await startHub({ stateDir: dir });
    expect((await first.call("POST", "/api/cues/pause", { minutes: 30 })).status).toBe(200);
    await first.close();
    const second = await startHub({ stateDir: dir });
    expect((await second.call("GET", "/api/cues")).body.pausedUntil).not.toBeNull();
  });
});
