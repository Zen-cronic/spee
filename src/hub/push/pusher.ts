// Cue pushes: every live cue the hub decides (the `nudge.sent` event, English or French) goes to
// every registered Watch and iPhone as an APNs alert whose body is the cue text, word for word
// without the "[coach] " tag the Bee to-do carries.
// Nothing else: a skipped cue sends nothing, live coaching off sends nothing (the engine decides no
// cue), a pause or a track switched off holds the push back. A cue decided while cues are paused is
// dropped for good: never sent after the pause ends, even when its Bee to-do finishes later. The body carries only the cue text
// (masked like any screen), its track and the cue id; never transcript text, other speakers' words
// or Bee ids. An answer of 410 (Unregistered) removes that device; any other failure keeps it.
import { maskOut } from "../mask.js";
import { isExpiredToken, type ApnsResult, type ApnsSender } from "./apns.js";
import { MAX_DEVICES, type CuePrefsBook, type Device, type DeviceBook, type Track } from "./devices.js";

export const CUE_PUSH_TTL_S = 600; // a cue older than 10 minutes is no use on a wrist

/** The Bee to-do tag. It makes a nudge stand out among the wearer's Bee to-dos; Spee's own app needs none. */
export const BEE_TODO_PREFIX = "[coach] ";

/** What a Watch or iPhone notification shows: the cue text without a leading Bee to-do tag. */
export const pushText = (text: string) => (text.startsWith(BEE_TODO_PREFIX) ? text.slice(BEE_TODO_PREFIX.length) : text);

export const trackOf = (rule: string): Track => (rule.startsWith("fr-") ? "fr" : "en");

/**
 * At most this many APNs requests are open at once: twice the device limit, so the first requests
 * of two overlapping cues all start at once. A slot that frees up goes straight to the next waiting
 * request (first requests ahead of retries), so the limit holds when many answers come at once. A
 * retry holds no slot while it waits; so a slow or stalled device never holds another back past the 10-second
 * cue deadline (a request Apple does not answer is cancelled after 8 s).
 */
export const PUSH_CONCURRENCY = 2 * MAX_DEVICES;
/** At most this many sends wait for a turn; beyond it a send is dropped and logged. */
export const PUSH_QUEUE_MAX = 100;

export type LiveSession = { id: number; since: number } | null;

export interface PushOptions {
  sender: Pick<ApnsSender, "attempt" | "renewAfterExpired"> | null; // null: pushes are off (no APNs key set)
  devices: DeviceBook;
  prefs: CuePrefsBook;
  clock: () => number; // wall clock for the pause (Date.now; a demo hub's clock restarts with it)
  log: (event: string, data?: Record<string, unknown>) => void;
  // The live coaching session now, null while off, and the session a cue was decided in (the hub
  // passes the live plugin's). Default: one session that is always on.
  liveSession?: () => LiveSession;
  cueSession?: (cueId: string) => number | null;
  concurrency?: number; // tests; default PUSH_CONCURRENCY
}

/** How many recent cue ids are remembered as decided while paused. */
const PAUSED_CUES_KEPT = 200;

export interface CueToPush {
  id: string;
  rule: string;
  text: string;
  decidedAt?: number; // hub clock: when the engine decided the cue (logs only)
}

type Priority = "first" | "retry";

export class CuePusher {
  private active = 0;
  // Waiting requests. Each is woken with true when a slot is handed to it, false at close.
  private queues: Record<Priority, ((handed: boolean) => void)[]> = { first: [], retry: [] };
  private closed = false;
  // Cues decided while cues were paused: dropped for good (oldest forgotten past PAUSED_CUES_KEPT).
  private pausedAtDecision = new Set<string>();
  constructor(private o: PushOptions) {}

  private session(): LiveSession {
    return this.o.liveSession ? this.o.liveSession() : { id: 0, since: -Infinity };
  }

  describe(): string {
    return this.o.sender ? `on (${this.o.devices.all().length} device(s))` : "off";
  }

  /** After this nothing is sent and nothing is written: an answer that arrives later is ignored. */
  close() {
    this.closed = true;
    for (const q of Object.values(this.queues)) q.splice(0).forEach((go) => go(false));
  }

  /**
   * The engine decided a cue (called at the decision, before its Bee to-do is made). Decided while
   * cues are paused, it is never pushed, even when its to-do finishes after the pause ends.
   */
  decided(cueId: string) {
    if (!this.o.prefs.paused(this.o.clock())) return;
    this.pausedAtDecision.add(cueId);
    if (this.pausedAtDecision.size > PAUSED_CUES_KEPT) this.pausedAtDecision.delete(this.pausedAtDecision.values().next().value!);
  }

  /** Runs one request now, or once a slot frees up (first requests before retries); false when the queue is full. */
  private async slot<T>(p: Priority, f: () => Promise<T>): Promise<{ ran: true; value: T } | { ran: false }> {
    if (this.active >= (this.o.concurrency ?? PUSH_CONCURRENCY)) {
      if (this.queues.first.length + this.queues.retry.length >= PUSH_QUEUE_MAX) return { ran: false };
      // A slot handed over stays counted in `active`: nothing can take it in between.
      const handed = await new Promise<boolean>((ok) => this.queues[p].push(ok));
      if (!handed) return { ran: false };
      if (this.closed) {
        this.release();
        return { ran: false };
      }
    } else this.active++;
    try {
      return { ran: true, value: await f() };
    } finally {
      this.release();
    }
  }

  /** A slot frees up: it goes straight to the next waiting request (first requests ahead of retries). */
  private release() {
    const next = this.closed ? undefined : (this.queues.first.shift() ?? this.queues.retry.shift());
    if (next) next(true);
    else this.active--;
  }

  /** A decided cue. Resolves once every device has answered (tests and logs; callers need not wait). */
  async cue(n: CueToPush): Promise<void> {
    const { sender, devices, prefs } = this.o;
    const track = trackOf(n.rule);
    const targets = devices.all().map((d) => d.id);
    if (this.closed || !sender || targets.length === 0) return;
    if (prefs.paused(this.o.clock()) || this.pausedAtDecision.delete(n.id)) return void this.o.log("push.held", { cueId: n.id, track, why: "paused" });
    if (!prefs.prefs.tracks[track]) return void this.o.log("push.held", { cueId: n.id, track, why: "track-off" });
    // A cue belongs to the live coaching session it was decided in: off since then (expired, or
    // off and on again), it is not pushed, now or later.
    const live = this.session();
    const decidedIn = this.o.cueSession ? this.o.cueSession(n.id) : live?.id ?? null;
    if (!live || decidedIn !== live.id) return void this.o.log("push.held", { cueId: n.id, track, why: "live-off" });
    const sameSession = () => this.session()?.id === live.id;
    const payload = { aps: { alert: { body: maskOut(pushText(n.text), "screen") }, sound: "default" }, track, cueId: n.id };
    const expirationS = Math.floor(Date.now() / 1000) + CUE_PUSH_TTL_S;
    await Promise.all(targets.map((id) => this.deliver(n.id, track, id, payload, expirationS, sameSession)));
  }

  private async deliver(cueId: string, track: Track, id: string, payload: Record<string, unknown>, expirationS: number, sameSession: () => boolean) {
    const { sender, devices, prefs } = this.o;
    if (!sender) return;
    // The registration each request goes to, as it is when the request starts (a 410 removes only that one).
    let sentTo: Device | null = null;
    const wanted = () => {
      if (this.closed) return false;
      const d = devices.get(id);
      if (!d || !prefs.allows(track, this.o.clock()) || !sameSession()) return false;
      // A retry goes only to the registration the first request went to: the same token and
      // platform (registering again unchanged keeps it; a new platform or token ends it).
      const first: Device | null = sentTo;
      if (first && !devices.deliverable(id, first.token, first.platform)) return false;
      sentTo = d;
      return true;
    };
    const once = (p: Priority) =>
      this.slot(p, async () => {
        // Asked just before each request: the device gone, cues paused or switched off, live
        // coaching off or the hub closed while this send waited, nothing goes out.
        if (!wanted()) return null;
        const d = sentTo!;
        let out: { result: ApnsResult; jwt: string };
        try {
          out = await sender.attempt({ token: d.token, platform: d.platform, payload, expirationS });
        } catch (err) {
          out = { result: { status: 0, reason: String((err as Error)?.message ?? err).slice(0, 60) } as ApnsResult, jwt: "" };
        }
        // A token Apple calls expired is dropped before this slot goes to the next request, so no
        // waiting request is sent with it (made again once, shared with every request it refused).
        if (!this.closed && isExpiredToken(out.result)) sender.renewAfterExpired(out.jwt);
        return out;
      });
    let out = await once("first");
    // The retry waits for a slot behind any first request.
    if (out.ran && out.value && isExpiredToken(out.value.result)) out = await once("retry");
    if (this.closed) return;
    if (!out.ran) return void this.o.log("push.dropped", { cueId, track, device: id, why: "queue-full" });
    if (!out.value) return void this.o.log("push.held", { cueId, track, device: id, why: "changed-while-sending" });
    const r = out.value.result;
    if (r.status === 200) return void this.o.log("push.sent", { cueId, track, device: id });
    this.o.log("push.failed", { cueId, track, device: id, status: r.status, reason: r.reason });
    if (r.status !== 410 || !sentTo) return;
    // Only the registration this request went to: one made again since then stays.
    try {
      if (devices.remove(id, (sentTo as Device).rev)) this.o.log("push.device-removed", { device: id, reason: r.reason });
    } catch (err) {
      this.o.log("push.device-remove-failed", { device: id, error: (err as NodeJS.ErrnoException).code ?? "write_failed" });
    }
  }
}
