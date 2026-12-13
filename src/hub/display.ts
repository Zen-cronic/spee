// Screen display choices that belong to the learner, not to one screen: "hide my numbers" takes the
// rates, counts and word totals off the French views (GET /api/french, the lessons), so a screen can
// be shown to someone else. Kept in <stateDir>/live/display.json (gitignored); memory only without a
// state dir. COACH_HIDE_NUMBERS=1 starts with numbers hidden.
import { join } from "node:path";
import { readJsonSafe, writeJsonAtomic } from "./atomic.js";

export const DISPLAY_FILE = join("live", "display.json");

export interface DisplaySettings {
  hideNumbers: boolean;
}

export class DisplayBook {
  settings: DisplaySettings;
  constructor(private stateDir: string | null, env: Record<string, string | undefined> = process.env) {
    const fromEnv = env.COACH_HIDE_NUMBERS === "1";
    const f = stateDir ? readJsonSafe<Partial<DisplaySettings>>(join(stateDir, DISPLAY_FILE), () => ({}), () => {}) : {};
    this.settings = { hideNumbers: typeof f.hideNumbers === "boolean" ? f.hideNumbers : fromEnv };
  }
  set(patch: Partial<DisplaySettings>): DisplaySettings {
    if (typeof patch.hideNumbers === "boolean") this.settings.hideNumbers = patch.hideNumbers;
    if (this.stateDir) writeJsonAtomic(join(this.stateDir, DISPLAY_FILE), this.settings);
    return this.settings;
  }
}
