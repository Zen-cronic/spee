// Regression tests for the device and cue-switch stores after review: a write that fails changes
// nothing (and a retry is saved for good), a damaged file never brings back a removed device, and
// the device list has an upper bound. Temporary state dirs, synthetic tokens.
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { writeJsonAtomic } from "../src/hub/atomic.js";
import { CuePrefsBook, DEVICES_FILE, DeviceBook, DeviceLimitError, MAX_DEVICES, type StoreWrite } from "../src/hub/push/devices.js";
import { hexToken } from "./watch-helpers.js";

const dir = () => mkdtempSync(join(tmpdir(), "watch-review-"));
/** A write that fails while `broken.on` is true, like a full disk. */
const flaky = () => {
  const broken = { on: true };
  const write: StoreWrite = (path, data) => {
    if (broken.on) throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
    writeJsonAtomic(path, data);
  };
  return { broken, write };
};

describe("review: a failed write changes nothing", () => {
  it("a registration whose save failed is not kept, and the retry is saved and survives a restart", () => {
    const d = dir();
    const { broken, write } = flaky();
    const book = new DeviceBook(d, { write });
    const token = hexToken();
    expect(() => book.add("watchos", token)).toThrow(/no space/);
    expect(book.all()).toHaveLength(0);
    broken.on = false;
    const r = book.add("watchos", token);
    expect(r.created).toBe(true);
    expect(new DeviceBook(d).views()).toEqual([{ id: r.device.id, platform: "watchos" }]);
  });

  it("a removal whose save failed keeps the device; pause and track changes whose save failed keep the old switches", () => {
    const d = dir();
    const { broken, write } = flaky();
    broken.on = false;
    const book = new DeviceBook(d, { write });
    const { device } = book.add("ios", hexToken());
    const prefs = new CuePrefsBook(d, { write });
    broken.on = true;
    expect(() => book.remove(device.id)).toThrow();
    expect(book.views()).toEqual([device]);
    expect(() => prefs.pause(60, Date.now())).toThrow();
    expect(prefs.paused(Date.now())).toBe(false);
    expect(() => prefs.setTracks({ fr: false })).toThrow();
    expect(prefs.prefs.tracks).toEqual({ en: true, fr: true });
  });
});

describe("review: recovery never restores a removed device", () => {
  it("after a removal, a damaged device file starts empty instead of restoring an older backup", () => {
    const d = dir();
    const path = join(d, DEVICES_FILE);
    const book = new DeviceBook(d);
    const a = book.add("watchos", hexToken());
    book.add("ios", hexToken());
    // An older start left a backup holding both devices (the generic recovery keeps one).
    writeFileSync(`${path}.bak`, readFileSync(path));
    const restarted = new DeviceBook(d);
    expect(existsSync(`${path}.bak`), "the old backup is removed on start").toBe(false);
    expect(restarted.remove(a.device.id)).toBe(true);
    writeFileSync(path, "{ not json");
    const recovered = new DeviceBook(d);
    expect(recovered.views().map((v) => v.id)).not.toContain(a.device.id);
    expect(recovered.views()).toEqual([]);
  });
});

describe("review: the device list is bounded", () => {
  it(`registering more than ${MAX_DEVICES} devices is refused; the same token again still works`, () => {
    const book = new DeviceBook(null);
    const tokens = Array.from({ length: MAX_DEVICES }, () => hexToken());
    for (const t of tokens) book.add("watchos", t);
    expect(() => book.add("ios", hexToken())).toThrow(DeviceLimitError);
    expect(book.all()).toHaveLength(MAX_DEVICES);
    expect(book.add("ios", tokens[0]!).created).toBe(false);
  });
});
