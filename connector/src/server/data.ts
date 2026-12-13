// One learner's data. Every function takes the user id from a verified token (app.ts) and addresses
// only that user's partition; nothing here accepts a user id from a request body or a tool argument.
//
// Retention (DynamoDB TTL deletes expired items):
//   snapshots (habits, before/after, practice)  replaced on each sync; expire 180 days after it
//   recaps                                      180 days after the conversation ended
//   drills                                      replaced on each sync; 180 days after it
//   lesson packets                              180 days after the day the line was said
//   packet context lines (opt-in)               the hub's context retention (default and max 30 days)
//                                               from the day the line was said; stored apart from the
//                                               packet so the packet outlives them
//   the profile                                 until delete-my-data
import type { BeforeAfter, DrillSummary, HabitTrends, Lang, LessonPacket, PracticeCounts, RecapSummary, SyncPayload, SyncResult } from "../shared/types.js";
import { LIMITS } from "../shared/types.js";
import type { IdP } from "./idp.js";
import { userPk, type Item, type Store } from "./store.js";

const DAY = 24 * 3600;
const KEEP_DAYS = 180;
const endOfDaySec = (date: string) => Math.floor(Date.parse(`${date}T23:59:59Z`) / 1000) + DAY; // a day of slack for time zones

export interface Profile {
  userId: string;
  username: string;
  tz: string;
  createdAt: string;
  lastSyncAt: string | null;
  synthetic: boolean;
  syncedKinds: Record<string, string>; // kind -> ISO time of its last sync
  settings: { conversationContext: boolean; contextDays: number } | null;
}

export async function getProfile(store: Store, userId: string): Promise<Profile | null> {
  const p = await store.get(userPk(userId), "PROFILE");
  if (!p) return null;
  return {
    userId,
    username: String(p.username ?? ""),
    tz: String(p.tz ?? "UTC"),
    createdAt: String(p.createdAt ?? ""),
    lastSyncAt: (p.lastSyncAt as string | undefined) ?? null,
    synthetic: Boolean(p.synthetic),
    syncedKinds: (p.syncedKinds as Record<string, string> | undefined) ?? {},
    settings: (p.settings as Profile["settings"]) ?? null,
  };
}

// Replace one collection: delete what the new set no longer has, write the rest.
async function replace(store: Store, pk: string, prefix: string, items: Item[]) {
  const keep = new Set(items.map((i) => i.sk));
  const old = await store.query(pk, prefix);
  await store.deleteMany(old.filter((o) => !keep.has(o.sk)).map((o) => ({ pk, sk: o.sk })));
  await store.putMany(items);
}

export async function writeSync(store: Store, userId: string, p: SyncPayload, nowMs = Date.now()): Promise<SyncResult> {
  const pk = userPk(userId);
  const now = Math.floor(nowMs / 1000);
  const iso = new Date(nowMs).toISOString();
  const keep = now + KEEP_DAYS * DAY;
  const stored: Record<string, number> = {};
  const profile = (await store.get(pk, "PROFILE")) ?? { pk, sk: "PROFILE", userId, createdAt: iso };
  const kinds = { ...((profile.syncedKinds as Record<string, string> | undefined) ?? {}) };

  if (p.habits) {
    for (const lang of ["en", "fr"] as const) {
      const h = p.habits[lang];
      if (h) {
        await store.put({ pk, sk: `SNAP#habits_${lang}`, data: h, syncedAt: iso, expiresAt: keep });
        kinds[`habits_${lang}`] = iso;
        stored[`habits_${lang}`] = 1;
      }
    }
  }
  if (p.beforeAfter) {
    for (const lang of ["en", "fr"] as const) {
      const b = p.beforeAfter[lang];
      if (b) {
        await store.put({ pk, sk: `SNAP#before_after_${lang}`, data: b, syncedAt: iso, expiresAt: keep });
        kinds[`before_after_${lang}`] = iso;
        stored[`before_after_${lang}`] = 1;
      }
    }
  }
  if (p.recaps) {
    const items = p.recaps.slice(0, LIMITS.recaps).map((r) => ({ pk, sk: `RECAP#${r.endedAt}#${r.id}`, data: r, expiresAt: Math.floor(Date.parse(r.endedAt) / 1000) + KEEP_DAYS * DAY }));
    await replace(store, pk, "RECAP#", items.filter((i) => i.expiresAt > now));
    kinds.recaps = iso;
    stored.recaps = items.length;
  }
  if (p.drills) {
    await replace(store, pk, "DRILL#", p.drills.cards.slice(0, LIMITS.drills).map((c) => ({ pk, sk: `DRILL#${c.id}`, data: c, expiresAt: keep })));
    await store.put({ pk, sk: "SNAP#practice", data: p.drills.practice, syncedAt: iso, expiresAt: keep });
    kinds.drills = iso;
    stored.drills = p.drills.cards.length;
  }
  let droppedContextLines = 0;
  if (p.packets) {
    const packets: Item[] = [];
    const contexts: Item[] = [];
    const contextOn = p.settings.conversationContext;
    const days = Math.min(Math.max(1, p.settings.contextDays), LIMITS.maxContextDays);
    for (const pkt of p.packets.slice(0, LIMITS.packets)) {
      const { context, ...rest } = pkt;
      const exp = endOfDaySec(pkt.date) + (KEEP_DAYS - 1) * DAY;
      if (exp <= now) continue;
      packets.push({ pk, sk: `PACKET#${pkt.date}#${pkt.id}`, data: rest, expiresAt: exp });
      if (context?.length) {
        const ctxExp = endOfDaySec(pkt.date) + (days - 1) * DAY;
        if (contextOn && ctxExp > now) contexts.push({ pk, sk: `PCTX#${pkt.date}#${pkt.id}`, data: context.slice(0, LIMITS.contextLinesPerPacket), expiresAt: ctxExp });
        else droppedContextLines += context.length;
      }
    }
    await replace(store, pk, "PACKET#", packets);
    await replace(store, pk, "PCTX#", contexts);
    kinds.packets = iso;
    stored.packets = packets.length;
    stored.contextLines = contexts.reduce((n, c) => n + (c.data as unknown[]).length, 0);
  }
  await store.put({ ...profile, pk, sk: "PROFILE", tz: p.tz, synthetic: p.synthetic, lastSyncAt: iso, syncedKinds: kinds, settings: p.settings });
  return { ok: true, userId, stored, droppedContextLines };
}

export async function getHabits(store: Store, userId: string, lang: Lang) {
  const i = await store.get(userPk(userId), `SNAP#habits_${lang}`);
  return i ? { data: i.data as HabitTrends, syncedAt: String(i.syncedAt) } : null;
}
export async function getBeforeAfter(store: Store, userId: string, lang: Lang) {
  const i = await store.get(userPk(userId), `SNAP#before_after_${lang}`);
  return i ? { data: i.data as BeforeAfter, syncedAt: String(i.syncedAt) } : null;
}
export async function getPractice(store: Store, userId: string) {
  const i = await store.get(userPk(userId), "SNAP#practice");
  return i ? (i.data as PracticeCounts | null) : null;
}
export async function listRecaps(store: Store, userId: string): Promise<RecapSummary[]> {
  return (await store.query(userPk(userId), "RECAP#")).map((i) => i.data as RecapSummary).sort((a, b) => (a.endedAt < b.endedAt ? 1 : -1));
}
export async function listDrills(store: Store, userId: string): Promise<DrillSummary[]> {
  return (await store.query(userPk(userId), "DRILL#")).map((i) => i.data as DrillSummary);
}
export async function listPackets(store: Store, userId: string): Promise<LessonPacket[]> {
  const pk = userPk(userId);
  const ctx = new Map((await store.query(pk, "PCTX#")).map((i) => [i.sk.slice("PCTX#".length), i.data as LessonPacket["context"]]));
  return (await store.query(pk, "PACKET#")).map((i) => {
    const key = i.sk.slice("PACKET#".length);
    const c = ctx.get(key);
    return { ...(i.data as LessonPacket), ...(c?.length ? { context: c } : {}) };
  });
}

// Delete-my-data: every item under the user, and every token they hold. With `account`, also the
// Cognito sign-in. Returns how many items went.
export async function deleteAll(store: Store, idp: IdP | null, userId: string, account: boolean): Promise<{ items: number; tokens: number; account: boolean }> {
  const pk = userPk(userId);
  const items = await store.query(pk, "");
  const profile = items.find((i) => i.sk === "PROFILE");
  const tokens = items.filter((i) => i.sk.startsWith("TOKREF#")).map((i) => ({ pk: `TOKEN#${i.sk.slice("TOKREF#".length)}`, sk: "TOKEN" }));
  await store.deleteMany(tokens);
  await store.deleteMany(items.map((i) => ({ pk, sk: i.sk })));
  let deletedAccount = false;
  if (account && idp && profile?.username) {
    await idp.deleteAccount(String(profile.username));
    deletedAccount = true;
  }
  return { items: items.length, tokens: tokens.length, account: deletedAccount };
}
