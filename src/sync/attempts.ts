// Bee grades the drill lines said to the hosted Alexa skill. The connector keeps each line Alexa
// heard as a pending attempt (which card, when it ended). On each sync this hands them to the
// running hub as late attempts: the hub checks the Bee conversation from that time with one poll
// and grades Bee's own transcript, as for any drill. Then it sends back only the verdict (passed,
// not yet, not checked, and a short reason), never Bee's text.
import type { AlexaAttempt, AttemptResult } from "../../connector/src/shared/types.js";
import type { VerdictResponse } from "../hub/contract.js";
import type { HubResult } from "../mcp/hubClient.js";

export interface AttemptConnector {
  pullAttempts(): Promise<AlexaAttempt[]>;
  postResults(results: AttemptResult[]): Promise<{ saved: number; unknown: number }>;
}
export interface AttemptHub {
  call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<HubResult<T>>;
}

export interface ReconcileOptions {
  waitMs?: number; // per attempt, for Bee's verdict (default 90 s)
  pollMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const short = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 120);

async function gradeOne(hub: AttemptHub, a: AlexaAttempt, o: Required<ReconcileOptions>): Promise<AttemptResult | null> {
  const at = () => new Date(o.now()).toISOString();
  if (!a.cardId) return { id: a.id, status: "not checked", reason: "this lesson has no drill card on your hub", gradedAt: at() };
  const r = await hub.call<{ attempt: { id: string } }>("POST", "/api/attempt", { text: a.heard || "(not caught)", source: "alexa", cardId: a.cardId, speechEndAt: a.speechEndAt, late: true, ref: a.id });
  if (!r.ok) {
    if (r.status === 404) return { id: a.id, status: "not checked", reason: "that drill card is no longer on your hub", gradedAt: at() };
    if (r.status === 0) throw new Error(`the hub is not reachable: ${r.body.message}`);
    return { id: a.id, status: "not checked", reason: short(`the hub refused it: ${r.body.message}`), gradedAt: at() };
  }
  const id = r.body.attempt.id;
  const until = o.now() + o.waitMs;
  for (;;) {
    const v = await hub.call<VerdictResponse>("GET", `/api/attempts/${encodeURIComponent(id)}`);
    if (v.ok && v.body.verdictReady) {
      const x = v.body.attempt;
      if (x.status === "graded" && x.final) return { id: a.id, status: x.final.pass ? "passed" : "not yet", ...(x.final.pass || !x.final.grade.reasons[0] ? {} : { reason: short(x.final.grade.reasons[0]) }), gradedAt: at() };
      return { id: a.id, status: "not checked", reason: short(x.reason.replace(/^not counted: /, "")), gradedAt: at() };
    }
    if (o.now() >= until) return null; // still with Bee: left pending, tried again on the next sync
    await o.sleep(o.pollMs);
  }
}

/** Grades every pending Alexa attempt through the hub and posts the verdicts. */
export async function reconcileAttempts(conn: AttemptConnector, hub: AttemptHub, opts: ReconcileOptions = {}) {
  const o: Required<ReconcileOptions> = { waitMs: 90_000, pollMs: 2000, now: Date.now, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), ...opts };
  const pending = await conn.pullAttempts();
  const results: AttemptResult[] = [];
  let waiting = 0;
  for (const a of pending) {
    const r = await gradeOne(hub, a, o);
    if (r) results.push(r);
    else waiting++;
  }
  const posted = results.length ? await conn.postResults(results) : { saved: 0, unknown: 0 };
  return { pulled: pending.length, graded: results.length, waiting, saved: posted.saved, counts: { passed: results.filter((r) => r.status === "passed").length, notYet: results.filter((r) => r.status === "not yet").length, notChecked: results.filter((r) => r.status === "not checked").length } };
}
