// Final close, item 4: a renewal that crosses the session's expiry ends the old session first, and
// an expiry found while deciding a cue ends the session too, so turning live coaching on again
// starts a new one (a cue held from the old session is never pushed). A live engine on a test
// clock with the synthetic demo fixtures; no Bee, no APNs.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CoachHub, type Attempt } from "../src/hub/core.js";
import { LiveEngine } from "../src/hub/live/engine.js";
import { loadPrinciples } from "../src/hub/live/principles.js";
import { ReplayWrist } from "../src/hub/live/wrist.js";
import type { HubDeck } from "../src/hub/scheduler.js";
import { wearerRule } from "../src/hub/setup.js";
import type { StatSession, TransferPrereg } from "../src/hub/stats.js";

const TZ = "America/Toronto";
const T0 = Date.parse("2026-12-15T15:00:00Z"); // 10:00 in Toronto: outside quiet hours
const json = <T>(f: string) => JSON.parse(readFileSync(`fixtures/demo/${f}`, "utf8")) as T;

function rig(clock: () => number) {
  const hub = new CoachHub({
    mode: "demo",
    clock,
    tz: TZ,
    deck: json<HubDeck>("deck.json"),
    deckPath: null,
    attempts: json<{ attempts: Attempt[] }>("attempts.json").attempts,
    attemptsPath: null,
    sessions: json<{ sessions: StatSession[] }>("sessions.json").sessions,
    prereg: json<TransferPrereg>("prereg-transfer.json"),
    preregPath: "fixtures/demo/prereg-transfer.json",
    wearer: wearerRule({ first_name: "Wearer", last_name: null }, ""),
    replay: false,
  });
  return new LiveEngine({ hub, publish: () => {}, pace: 1, demo: true, stateDir: null, wrist: new ReplayWrist({ clock, pace: 1 }), principles: loadPrinciples(), baselineWpm: null });
}

describe("close: a session that ran out never carries on", () => {
  it("a renewal whose clock reads cross the expiry: the session continues only if the renewal came before the end", () => {
    // The first read after `step` is one millisecond before the end, every later read is at the end.
    let now = T0;
    let step: number | null = null;
    const clock = () => {
      if (step == null) return now;
      const t = step;
      step = step + 1 >= T0 + 60_000 ? T0 + 60_000 : step + 1;
      return t;
    };
    const e = rig(clock);
    const on = e.setMode({ enabled: true, minutes: 1, by: "test" }).mode;
    const first = e.liveSession()!;
    expect(first).not.toBeNull();
    step = on.expiresAt! - 1;
    const renewed = e.setMode({ enabled: true, minutes: 60, by: "test" }).mode;
    step = null;
    now = renewed.since! + 1;
    const after = e.liveSession()!;
    expect(after).not.toBeNull();
    if (renewed.since! >= on.expiresAt!) expect(after.id, "renewed after the end, yet the old session carried on").not.toBe(first.id);
    else expect(after.id).toBe(first.id);
  });

  it("an expiry found while deciding a cue ends the session: on again starts a new one", () => {
    let now = T0;
    const e = rig(() => now);
    e.setMode({ enabled: true, minutes: 1, by: "test" });
    const first = e.liveSession()!;
    expect(first).not.toBeNull();
    now = T0 + 61_000;
    // A rule fires after the end: the decision itself finds the mode ran out.
    const d = e.policy.decide({ rule: "hedge-streak", now, conversationMs: 10 * 60_000, drillActive: false, wristDownUntil: null });
    expect(d.allow).toBe(false);
    now += 1000;
    e.setMode({ enabled: true, minutes: 60, by: "test" });
    expect(e.liveSession()!.id, "the expired session carried on").not.toBe(first.id);
  });
});
