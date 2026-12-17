// Cue pushes: every live cue the hub decides (the `nudge.sent` event, English or French) goes to
// every registered Watch and iPhone as an APNs alert whose body is the cue text, word for word
// without the "[coach] " tag the Bee to-do carries.
// Nothing else: a skipped cue sends nothing, live coaching off sends nothing (the engine decides no
// cue), a pause or a track switched off holds the push back. The body carries only the cue text
// (masked like any screen), its track and the cue id; never transcript text, other speakers' words
// or Bee ids. An answer of 410 (Unregistered) removes that device; any other failure keeps it.
import { maskOut } from "../mask.js";
import type { ApnsResult, ApnsSender } from "./apns.js";
import { MAX_DEVICES, type CuePrefsBook, type DeviceBook, type Track } from "./devices.js";

export const CUE_PUSH_TTL_S = 600; // a cue older than 10 minutes is no use on a wrist

/** The Bee to-do tag. It makes a nudge stand out among the wearer's Bee to-dos; Spee's own app needs none. */
export const BEE_TODO_PREFIX = "[coach] ";

/** What a Watch or iPhone notification shows: the cue text without a leading Bee to-do tag. */
export const pushText = (text: string) => (text.startsWith(BEE_TODO_PREFIX) ? text.slice(BEE_TODO_PREFIX.length) : text);

export const trackOf = (rule: string): Track => (rule.startsWith("fr-") ? "fr" : "en");

/**
 * At most this many APNs requests are open at once. It equals the device limit, so every device's
 * first request for a cue starts at once: a slow or stalled device never holds another back, and
 * each request goes out well inside the 10-second cue deadline. The rest (retries, a second cue
 * while the first is still out) wait their turn.
 */
export const PUSH_CONCURRENCY = MAX_DEVICES;
/** At most this many sends wait for a turn; beyond it a send is dropped and logged. */
export const PUSH_QUEUE_MAX = 100;

export type LiveSession = { id: number; since: number } | null;

export interface PushOptions {
  sender: Pick<ApnsSender, "send"> | null; // null: pushes are off (no APNs key set)
  devices: DeviceBook;
  prefs: CuePrefsBook;
  clock: () => number; // wall clock for the pause (Date.now; a demo hub's clock restarts with it)
  log: (event: string, data?: Record<string, unknown>) => void;
  // The live coaching session now, null while off (the hub passes the live plugin's). Default: one
  // session that is always on.
  liveSession?: () => LiveSession;
  concurrency?: number; // tests; default PUSH_CONCURRENCY
}

export interface CueToPush {
  id: string;
  rule: string;
  text: string;
  decidedAt: number; // hub clock: when the engine decided the cue (nudge.hops.detectedAt)
}

export class CuePusher {
  private active = 0;
  private waiting: (() => void)[] = [];
  constructor(private o: PushOptions) {}

  private session(): LiveSession {
    return this.o.liveSession ? this.o.liveSession() : { id: 0, since: -Infinity };
  }

  describe(): string {
    return this.o.sender ? `on (${this.o.devices.all().length} device(s))` : "off";
  }

  /** Sends now, or once a slot frees up; false when the queue is full. */
  private async slot<T>(f: () => Promise<T>): Promise<{ ran: true; value: T } | { ran: false }> {
    if (this.active >= (this.o.concurrency ?? PUSH_CONCURRENCY)) {
      if (this.waiting.length >= PUSH_QUEUE_MAX) return { ran: false };
      await new Promise<void>((ok) => this.waiting.push(ok));
    }
    this.active++;
    try {
      return { ran: true, value: await f() };
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }

  /** A decided cue. Resolves once every device has answered (tests and logs; callers need not wait). */
  async cue(n: CueToPush): Promise<void> {
    const { sender, devices, prefs } = this.o;
    const track = trackOf(n.rule);
    const targets = devices.all().map((d) => d.id);
    if (!sender || targets.length === 0) return;
    if (prefs.paused(this.o.clock())) return void this.o.log("push.held", { cueId: n.id, track, why: "paused" });
    if (!prefs.prefs.tracks[track]) return void this.o.log("push.held", { cueId: n.id, track, why: "track-off" });
    // A cue belongs to the live coaching session it was decided in: off (or off and on again) since
    // then, it is not pushed, now or later.
    const live = this.session();
    if (!live || n.decidedAt < live.since) return void this.o.log("push.held", { cueId: n.id, track, why: "live-off" });
    const sameSession = () => this.session()?.id === live.id;
    const payload = { aps: { alert: { body: maskOut(pushText(n.text), "screen") }, sound: "default" }, track, cueId: n.id };
    const expirationS = Math.floor(Date.now() / 1000) + CUE_PUSH_TTL_S;
    await Promise.all(
      targets.map(async (id) => {
        const out = await this.slot(async (): Promise<{ r: ApnsResult; rev: number } | null> => {
          // The device as registered when its turn comes: gone, paused, switched off or live coaching
          // off by then, nothing goes out. Asked again before a retry.
          const d = devices.get(id);
          if (!d) return null;
          const wanted = () => devices.deliverable(d.id, d.token, d.platform) && prefs.allows(track, this.o.clock()) && sameSession();
          if (!wanted()) return { r: { status: 0, reason: "not_wanted" }, rev: d.rev };
          try {
            return { r: await sender.send({ token: d.token, platform: d.platform, payload, expirationS }, wanted), rev: d.rev };
          } catch (err) {
            return { r: { status: 0, reason: String((err as Error)?.message ?? err).slice(0, 60) }, rev: d.rev };
          }
        });
        if (!out.ran) return void this.o.log("push.dropped", { cueId: n.id, track, device: id, why: "queue-full" });
        if (!out.value) return;
        const { r, rev } = out.value;
        if (r.status === 200) return void this.o.log("push.sent", { cueId: n.id, track, device: id });
        if (r.reason === "not_wanted") return void this.o.log("push.held", { cueId: n.id, track, device: id, why: "changed-while-sending" });
        this.o.log("push.failed", { cueId: n.id, track, device: id, status: r.status, reason: r.reason });
        if (r.status !== 410) return;
        // Only the registration this push went to: one made again since then stays.
        try {
          if (devices.remove(id, rev)) this.o.log("push.device-removed", { device: id, reason: r.reason });
        } catch (err) {
          this.o.log("push.device-remove-failed", { device: id, error: (err as NodeJS.ErrnoException).code ?? "write_failed" });
        }
      }),
    );
  }
}
