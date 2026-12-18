// The Watch and iPhone apps registered for cue pushes, and the wearer's cue switches (pause, and
// English or French cues on or off). Kept in <stateDir>/live/devices.json and
// <stateDir>/live/cue-prefs.json (git-ignored, owner-only); memory only without a state dir.
// A device token is only ever read here and by the push sender: no answer or log carries it.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { removeCopies, writeJsonAtomic } from "../atomic.js";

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
  rev: number; // bumped each time the same token registers again (an APNs 410 removes only the revision it answered)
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

// A store file is read without the generic backup recovery (atomic.ts): a backup could bring back a
// device the wearer removed, or a switch they turned off. A file that cannot be read is removed and
// the defaults are used (no device registered: nothing is pushed until an app registers again), so
// recovery always fails closed. Leftover backup copies from older versions are removed on start.
function readStore(path: string, log: (event: string, data?: Record<string, unknown>) => void): Record<string, unknown> {
  try {
    removeCopies(path);
  } catch {
    /* best effort */
  }
  if (!existsSync(path)) return {};
  try {
    const v = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
    throw new Error("not an object");
  } catch {
    log("push.store-unreadable", { file: basename(path), using: "defaults" });
    try {
      rmSync(path, { force: true });
    } catch {
      /* the next successful write replaces it */
    }
    return {};
  }
}

export type StoreWrite = (path: string, data: unknown) => void;
const noLog = () => undefined;

export interface StoreOptions {
  write?: StoreWrite; // tests: a write that fails
  log?: (event: string, data?: Record<string, unknown>) => void;
}

/** The most devices kept. Registering one more answers 409 device_limit. */
export const MAX_DEVICES = 20;

export class DeviceLimitError extends Error {
  constructor() {
    super(`at most ${MAX_DEVICES} devices can be registered; remove one first`);
  }
}

// Every change is made on a copy and takes effect only once it is saved: a failed write leaves the
// devices exactly as they were, so a retry saves again and survives a restart.
export class DeviceBook {
  private list: Device[];
  private write: StoreWrite;
  private closed = false;
  constructor(private stateDir: string | null, o: StoreOptions = {}) {
    this.write = o.write ?? ((path, data) => writeJsonAtomic(path, data));
    const f = stateDir ? readStore(join(stateDir, DEVICES_FILE), o.log ?? noLog) : {};
    const raw = Array.isArray(f.devices) ? f.devices : [];
    this.list = raw
      .filter((d): d is Device => !!d && typeof d.id === "string" && (PLATFORMS as readonly string[]).includes(d.platform) && typeof d.token === "string" && TOKEN.test(d.token))
      .map((d) => ({ ...d, rev: typeof d.rev === "number" && Number.isInteger(d.rev) ? d.rev : 0 }))
      .slice(0, MAX_DEVICES);
  }

  views(): DeviceView[] {
    return this.list.map((d) => ({ id: d.id, platform: d.platform }));
  }

  all(): readonly Device[] {
    return this.list;
  }

  /** The device as registered now, or undefined once it is removed. */
  get(id: string): Device | undefined {
    return this.list.find((d) => d.id === id);
  }

  /**
   * True while a push to this token on this platform is still wanted: the device is registered with
   * them. Registering again unchanged keeps it true (a pending cue still goes out); a new platform
   * or a removal makes it false.
   */
  deliverable(id: string, token: string, platform: Platform): boolean {
    return this.list.some((d) => d.id === id && d.token === token && d.platform === platform);
  }

  /**
   * Registers a device. The same token again is the same device and stays deliverable, as a new
   * revision (its platform updated), so an APNs 410 to a push sent before it registered again cannot
   * remove it. Throws
   * DeviceLimitError at MAX_DEVICES, and the write's error when saving fails (nothing changes).
   */
  add(platform: Platform, token: string): { device: DeviceView; created: boolean } {
    const old = this.list.find((d) => d.token === token);
    if (old) {
      this.commit(this.list.map((d) => (d === old ? { ...d, platform, rev: d.rev + 1 } : d)));
      return { device: { id: old.id, platform }, created: false };
    }
    if (this.list.length >= MAX_DEVICES) throw new DeviceLimitError();
    const d: Device = { id: `dev_${randomBytes(9).toString("base64url")}`, platform, token, addedAt: new Date().toISOString(), rev: 0 };
    this.commit([...this.list, d]);
    return { device: { id: d.id, platform }, created: true };
  }

  /** Removes a device; with `rev`, only that revision of it (an APNs answer to an older push changes nothing). */
  remove(id: string, rev?: number): boolean {
    const next = this.list.filter((d) => !(d.id === id && (rev === undefined || d.rev === rev)));
    if (next.length === this.list.length) return false;
    this.commit(next);
    return true;
  }

  /** The hub closed: nothing more is written (a later start owns the file). */
  close() {
    this.closed = true;
  }

  private commit(next: Device[]) {
    if (this.closed) throw new Error("the device list is closed");
    if (this.stateDir) this.write(join(this.stateDir, DEVICES_FILE), { devices: next });
    this.list = next;
  }
}

export interface CuePrefs {
  pausedUntil: number | null; // wall-clock ms (Date.now), so a demo hub's restarted clock cannot bring a pause back
  tracks: Record<Track, boolean>;
}

export class CuePrefsBook {
  prefs: CuePrefs;
  private write: StoreWrite;
  private closed = false;
  constructor(private stateDir: string | null, o: StoreOptions = {}) {
    this.write = o.write ?? ((path, data) => writeJsonAtomic(path, data));
    const f = stateDir ? readStore(join(stateDir, CUE_PREFS_FILE), o.log ?? noLog) : {};
    const t = (f.tracks ?? {}) as Partial<Record<Track, unknown>>;
    this.prefs = {
      pausedUntil: typeof f.pausedUntil === "number" && Number.isFinite(f.pausedUntil) ? f.pausedUntil : null,
      tracks: { en: typeof t.en === "boolean" ? t.en : true, fr: typeof t.fr === "boolean" ? t.fr : true },
    };
  }

  paused(now: number): boolean {
    return this.prefs.pausedUntil != null && now < this.prefs.pausedUntil;
  }

  /** True when a cue of this track may be pushed now (not paused, track on). */
  allows(track: Track, now: number): boolean {
    return !this.paused(now) && this.prefs.tracks[track];
  }

  /** Pauses pushes for `minutes` from `now`; 0 resumes. Throws when saving fails (nothing changes). */
  pause(minutes: number, now: number): number | null {
    const pausedUntil = minutes > 0 ? now + minutes * 60_000 : null;
    this.commit({ ...this.prefs, pausedUntil });
    return pausedUntil;
  }

  setTracks(patch: Partial<Record<Track, boolean>>): Record<Track, boolean> {
    const tracks = { en: typeof patch.en === "boolean" ? patch.en : this.prefs.tracks.en, fr: typeof patch.fr === "boolean" ? patch.fr : this.prefs.tracks.fr };
    this.commit({ ...this.prefs, tracks });
    return { ...tracks };
  }

  /** The hub closed: nothing more is written (a later start owns the file). */
  close() {
    this.closed = true;
  }

  private commit(next: CuePrefs) {
    if (this.closed) throw new Error("the cue switches are closed");
    if (this.stateDir) this.write(join(this.stateDir, CUE_PREFS_FILE), next);
    this.prefs = next;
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
