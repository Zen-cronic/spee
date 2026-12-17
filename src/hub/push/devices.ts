// The Watch and iPhone apps registered for cue pushes, and the wearer's cue switches (pause, and
// English or French cues on or off). Kept in <stateDir>/live/devices.json and
// <stateDir>/live/cue-prefs.json (git-ignored, owner-only); memory only without a state dir.
// A device token is only ever read here and by the push sender: no answer or log carries it.
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { readJsonSafe, writeJsonAtomic } from "../atomic.js";

export const DEVICES_FILE = join("live", "devices.json");
export const CUE_PREFS_FILE = join("live", "cue-prefs.json");
export const PLATFORMS = ["ios", "watchos"] as const;
export type Platform = (typeof PLATFORMS)[number];
export type Track = "en" | "fr";
export const PAUSE_MAX_MINUTES = 1440;

export interface Device {
  id: string;
  platform: Platform;
  token: string; // lower-case hex
  addedAt: string;
}

/** What a device looks like in any answer: never the token. */
export interface DeviceView {
  id: string;
  platform: Platform;
}

// An APNs device token is hex: 32 bytes today, and Apple says the length may grow.
const TOKEN = /^[0-9a-f]{16,400}$/i;

/** Checks a POST /api/devices body. Returns the device fields or the message for a 400. */
export function parseDeviceBody(b: unknown): { platform: Platform; token: string } | { error: string } {
  if (!b || typeof b !== "object" || Array.isArray(b)) return { error: "the body must be a JSON object {platform, token}" };
  const o = b as Record<string, unknown>;
  if (typeof o.platform !== "string" || !(PLATFORMS as readonly string[]).includes(o.platform)) return { error: "platform must be \"ios\" or \"watchos\"" };
  if (typeof o.token !== "string" || !TOKEN.test(o.token) || o.token.length % 2 !== 0) return { error: "token must be the APNs device token in hex" };
  return { platform: o.platform as Platform, token: o.token.toLowerCase() };
}

export class DeviceBook {
  private list: Device[];
  constructor(private stateDir: string | null) {
    const f = stateDir ? readJsonSafe<{ devices?: unknown }>(join(stateDir, DEVICES_FILE), () => ({}), () => {}) : {};
    const raw = Array.isArray(f.devices) ? f.devices : [];
    this.list = raw.filter((d): d is Device => !!d && typeof d.id === "string" && (PLATFORMS as readonly string[]).includes(d.platform) && typeof d.token === "string" && TOKEN.test(d.token));
  }

  views(): DeviceView[] {
    return this.list.map((d) => ({ id: d.id, platform: d.platform }));
  }

  all(): readonly Device[] {
    return this.list;
  }

  /** Registers a device. The same token again is the same device (its platform is updated). */
  add(platform: Platform, token: string): { device: DeviceView; created: boolean } {
    const old = this.list.find((d) => d.token === token);
    if (old) {
      if (old.platform !== platform) (old.platform = platform), this.save();
      return { device: { id: old.id, platform: old.platform }, created: false };
    }
    const d: Device = { id: `dev_${randomBytes(9).toString("base64url")}`, platform, token, addedAt: new Date().toISOString() };
    this.list.push(d);
    this.save();
    return { device: { id: d.id, platform }, created: true };
  }

  remove(id: string): boolean {
    const n = this.list.length;
    this.list = this.list.filter((d) => d.id !== id);
    if (this.list.length === n) return false;
    this.save();
    return true;
  }

  private save() {
    if (this.stateDir) writeJsonAtomic(join(this.stateDir, DEVICES_FILE), { devices: this.list });
  }
}

export interface CuePrefs {
  pausedUntil: number | null; // hub-clock ms
  tracks: Record<Track, boolean>;
}

export class CuePrefsBook {
  prefs: CuePrefs;
  constructor(private stateDir: string | null) {
    const f = stateDir ? readJsonSafe<Partial<CuePrefs>>(join(stateDir, CUE_PREFS_FILE), () => ({}), () => {}) : {};
    const t = (f.tracks ?? {}) as Partial<Record<Track, unknown>>;
    this.prefs = {
      pausedUntil: typeof f.pausedUntil === "number" && Number.isFinite(f.pausedUntil) ? f.pausedUntil : null,
      tracks: { en: typeof t.en === "boolean" ? t.en : true, fr: typeof t.fr === "boolean" ? t.fr : true },
    };
  }

  paused(now: number): boolean {
    return this.prefs.pausedUntil != null && now < this.prefs.pausedUntil;
  }

  /** Pauses pushes for `minutes` from `now`; 0 resumes. */
  pause(minutes: number, now: number): number | null {
    this.prefs.pausedUntil = minutes > 0 ? now + minutes * 60_000 : null;
    this.save();
    return this.prefs.pausedUntil;
  }

  setTracks(patch: Partial<Record<Track, boolean>>): Record<Track, boolean> {
    if (typeof patch.en === "boolean") this.prefs.tracks.en = patch.en;
    if (typeof patch.fr === "boolean") this.prefs.tracks.fr = patch.fr;
    this.save();
    return { ...this.prefs.tracks };
  }

  private save() {
    if (this.stateDir) writeJsonAtomic(join(this.stateDir, CUE_PREFS_FILE), this.prefs);
  }
}

/** Checks a POST /api/cues/pause body: {minutes} an integer from 0 to 1440. */
export function parsePauseBody(b: unknown): { minutes: number } | { error: string } {
  if (!b || typeof b !== "object" || Array.isArray(b)) return { error: "the body must be a JSON object {minutes}" };
  const m = (b as Record<string, unknown>).minutes;
  if (typeof m !== "number" || !Number.isInteger(m) || m < 0 || m > PAUSE_MAX_MINUTES) return { error: `minutes must be a whole number from 0 (resume) to ${PAUSE_MAX_MINUTES}` };
  return { minutes: m };
}

/** Checks a POST /api/cues/tracks body: {en?, fr?} booleans, at least one. */
export function parseTracksBody(b: unknown): Partial<Record<Track, boolean>> | { error: string } {
  if (!b || typeof b !== "object" || Array.isArray(b)) return { error: "the body must be a JSON object {en?, fr?}" };
  const o = b as Record<string, unknown>;
  if (o.en === undefined && o.fr === undefined) return { error: "give en, fr or both (booleans)" };
  for (const k of ["en", "fr"] as const) if (o[k] !== undefined && typeof o[k] !== "boolean") return { error: `${k} must be true or false` };
  return { ...(o.en !== undefined ? { en: o.en as boolean } : {}), ...(o.fr !== undefined ? { fr: o.fr as boolean } : {}) };
}
