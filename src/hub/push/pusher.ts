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

export interface PushOptions {
  sender: ApnsSender | null; // null: pushes are off (no APNs key set)
  devices: DeviceBook;
  prefs: CuePrefsBook;
  clock: () => number;
  log: (event: string, data?: Record<string, unknown>) => void;
}

export class CuePusher {
  constructor(private o: PushOptions) {}

  describe(): string {
    return this.o.sender ? `on (${this.o.devices.all().length} device(s))` : "off";
  }

  /** A decided cue. Resolves once every device has answered (tests and logs; callers need not wait). */
  async cue(n: { id: string; rule: string; text: string }): Promise<void> {
    const { sender, devices, prefs } = this.o;
    const track = trackOf(n.rule);
    const targets = [...devices.all()];
    if (!sender || targets.length === 0) return;
    if (prefs.paused(this.o.clock())) return void this.o.log("push.held", { cueId: n.id, track, why: "paused" });
    if (!prefs.prefs.tracks[track]) return void this.o.log("push.held", { cueId: n.id, track, why: "track-off" });
    const payload = { aps: { alert: { body: maskOut(pushText(n.text), "screen") }, sound: "default" }, track, cueId: n.id };
    const expirationS = Math.floor(Date.now() / 1000) + CUE_PUSH_TTL_S;
    await Promise.all(
      targets.map(async (d) => {
        let r: ApnsResult;
        try {
          r = await sender.send({ token: d.token, platform: d.platform, payload, expirationS });
        } catch (err) {
          r = { status: 0, reason: String((err as Error)?.message ?? err).slice(0, 60) };
        }
        if (r.status === 200) return void this.o.log("push.sent", { cueId: n.id, track, device: d.id });
        this.o.log("push.failed", { cueId: n.id, track, device: d.id, status: r.status, reason: r.reason });
        if (r.status === 410 && devices.remove(d.id)) this.o.log("push.device-removed", { device: d.id, reason: r.reason });
      }),
    );
  }
}
