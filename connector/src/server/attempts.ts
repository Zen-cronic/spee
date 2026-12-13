// Drill attempts said to Alexa, kept per learner until the hub pulls them, and what Bee made of them.
//
//   USER#<userId> / ATTEMPT#<createdAt>#<id>   one attempt; `result` once the hub has sent Bee's verdict
//
// An attempt waiting for the hub keeps Alexa's hearing (a preview) and expires after 7 days. Once a
// result arrives the hearing is dropped and the item keeps only the verdict, for 30 days. Every
// function takes the user id from a verified token, as data.ts does.
import { ATTEMPT_LIMITS, type AlexaAttempt, type AttemptResult } from "../shared/types.js";
import { newId } from "./crypto.js";
import { userPk, type Store } from "./store.js";

const DAY = 24 * 3600;

export interface StoredAttempt {
  attempt: AlexaAttempt;
  result: AttemptResult | null;
}

export async function recordAttempt(store: Store, userId: string, a: Omit<AlexaAttempt, "id" | "createdAt">, nowMs: number): Promise<AlexaAttempt> {
  const createdAt = new Date(nowMs).toISOString();
  const attempt: AlexaAttempt = { ...a, id: `alx_${newId()}`, heard: a.heard.slice(0, ATTEMPT_LIMITS.heard), createdAt };
  await store.put({ pk: userPk(userId), sk: `ATTEMPT#${createdAt}#${attempt.id}`, data: attempt, result: null, expiresAt: Math.floor(nowMs / 1000) + ATTEMPT_LIMITS.pendingDays * DAY });
  return attempt;
}

export async function listAttempts(store: Store, userId: string): Promise<StoredAttempt[]> {
  return (await store.query(userPk(userId), "ATTEMPT#")).map((i) => ({ attempt: i.data as AlexaAttempt, result: (i.result as AttemptResult | null) ?? null })).sort((a, b) => (a.attempt.createdAt < b.attempt.createdAt ? 1 : -1));
}

/** The attempts the hub has not graded yet, oldest to newest (the order Bee should check them). */
export async function pendingAttempts(store: Store, userId: string): Promise<AlexaAttempt[]> {
  return (await listAttempts(store, userId))
    .filter((s) => !s.result)
    .map((s) => s.attempt)
    .reverse()
    .slice(0, ATTEMPT_LIMITS.perPull);
}

/** Store Bee's verdicts. Unknown ids (another learner's, or expired) are skipped, never created. */
export async function saveResults(store: Store, userId: string, results: AttemptResult[], nowMs: number): Promise<{ saved: number; unknown: number }> {
  const pk = userPk(userId);
  const items = await store.query(pk, "ATTEMPT#");
  const byId = new Map(items.map((i) => [(i.data as AlexaAttempt).id, i]));
  let saved = 0;
  for (const r of results) {
    const item = byId.get(r.id);
    if (!item) continue;
    const a = item.data as AlexaAttempt;
    await store.put({ pk, sk: item.sk, data: { ...a, heard: "" }, result: r, expiresAt: Math.floor(nowMs / 1000) + ATTEMPT_LIMITS.resultDays * DAY });
    saved++;
  }
  return { saved, unknown: results.length - saved };
}
