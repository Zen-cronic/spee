// Cue pushes: every live cue the hub decides (the `nudge.sent` event, English or French) goes to
// every registered Watch and iPhone as an APNs alert whose body is the cue text, word for word
// without the "[coach] " tag the Bee to-do carries.
// Nothing else: a skipped cue sends nothing, live coaching off sends nothing (the engine decides no
// cue), a pause or a track switched off holds the push back. The body carries only the cue text
// (masked like any screen), its track and the cue id; never transcript text, other speakers' words
// or Bee ids. An answer of 410 (Unregistered) removes that device; any other failure keeps it.
import { maskOut } from "../mask.js";
import type { ApnsResult, ApnsSender } from "./apns.js";
import type { CuePrefsBook, DeviceBook, Track } from "./devices.js";

export const CUE_PUSH_TTL_S = 600; // a cue older than 10 minutes is no use on a wrist

/** The Bee to-do tag. It makes a nudge stand out among the wearer's Bee to-dos; Spee's own app needs none. */
export const BEE_TODO_PREFIX = "[coach] ";

/** What a Watch or iPhone notification shows: the cue text without a leading Bee to-do tag. */
export const pushText = (text: string) => (text.startsWith(BEE_TODO_PREFIX) ? text.slice(BEE_TODO_PREFIX.length) : text);

export const trackOf = (rule: string): Track => (rule.startsWith("fr-") ? "fr" : "en");

/** At most this many APNs requests are open at once; the rest wait their turn. */
export const PUSH_CONCURRENCY = 4;
/** At most this many sends wait for a turn; beyond it a send is dropped and logged. */
export const PUSH_QUEUE_MAX = 100;

export interface PushOptions {
  sender: Pick<ApnsSender, "send"> | null; // null: pushes are off (no APNs key set)
  devices: DeviceBook;
  prefs: CuePrefsBook;
  clock: () => number;
  log: (event: string, data?: Record<string, unknown>) => void;
  liveOn?: () => boolean; // live coaching is on right now (default: on; the hub passes the live plugin's)
}

export class CuePusher {
  private active = 0;
  private waiting: (() => void)[] = [];
  constructor(private o: PushOptions) {}

  private liveOn(): boolean {
    return this.o.liveOn ? this.o.liveOn() : true;
  }

  describe(): string {
    return this.o.sender ? `on (${this.o.devices.all().length} device(s))` : "off";
  }

  /** Sends now, or once a slot frees up; false when the queue is full. */
  private async slot<T>(f: () => Promise<T>): Promise<{ ran: true; value: T } | { ran: false }> {
    if (this.active >= PUSH_CONCURRENCY) {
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
  async cue(n: { id: string; rule: string; text: string }): Promise<void> {
    const { sender, devices, prefs } = this.o;
    const track = trackOf(n.rule);
    const targets = [...devices.all()];
    if (!sender || targets.length === 0) return;
    if (prefs.paused(this.o.clock())) return void this.o.log("push.held", { cueId: n.id, track, why: "paused" });
    if (!prefs.prefs.tracks[track]) return void this.o.log("push.held", { cueId: n.id, track, why: "track-off" });
    if (!this.liveOn()) return void this.o.log("push.held", { cueId: n.id, track, why: "live-off" });
    const payload = { aps: { alert: { body: maskOut(pushText(n.text), "screen") }, sound: "default" }, track, cueId: n.id };
    const expirationS = Math.floor(Date.now() / 1000) + CUE_PUSH_TTL_S;
    await Promise.all(
      targets.map(async (d) => {
        // Asked again just before each request: the device may be gone, cues paused or switched off,
        // or live coaching turned off, while this send waited for a slot or for Apple's first answer.
        const wanted = () => devices.isCurrent(d.id, d.rev) && prefs.allows(track, this.o.clock()) && this.liveOn();
        const out = await this.slot(async (): Promise<ApnsResult> => {
          if (!wanted()) return { status: 0, reason: "not_wanted" };
          try {
            return await sender.send({ token: d.token, platform: d.platform, payload, expirationS }, wanted);
          } catch (err) {
            return { status: 0, reason: String((err as Error)?.message ?? err).slice(0, 60) };
          }
        });
        if (!out.ran) return void this.o.log("push.dropped", { cueId: n.id, track, device: d.id, why: "queue-full" });
        const r = out.value;
        if (r.status === 200) return void this.o.log("push.sent", { cueId: n.id, track, device: d.id });
        if (r.reason === "not_wanted") return void this.o.log("push.held", { cueId: n.id, track, device: d.id, why: "changed-while-sending" });
        this.o.log("push.failed", { cueId: n.id, track, device: d.id, status: r.status, reason: r.reason });
        if (r.status !== 410) return;
        // Only the registration this push went to: one made again since then stays.
        try {
          if (devices.remove(d.id, d.rev)) this.o.log("push.device-removed", { device: d.id, reason: r.reason });
        } catch (err) {
          this.o.log("push.device-remove-failed", { device: d.id, error: (err as NodeJS.ErrnoException).code ?? "write_failed" });
        }
      }),
    );
  }
}
