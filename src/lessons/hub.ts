// The hub's lessons routes (docs/CONTRACT.md, "French lessons"):
//   GET    /api/lessons[?date=YYYY-MM-DD]   recent packets, latest at the top (a paired read: the phone reads it with the pair token)
//   GET    /api/lessons/settings            context on/off, lines a day, days context is kept
//   POST   /api/lessons/settings            change them ({context?, perDay?, contextDays?})
//   DELETE /api/lessons/context             delete every stored context line
// The hub never drafts a lesson (no model call in a request): packets come from `npm run lessons`.
// Live, the packets are read from <stateDir>/lessons/packets.json on each request; stored context
// older than the days set is pruned when the hub starts. Demo mode serves the synthetic packets in
// ./demo.ts. With "hide my numbers" on (GET /api/display), the language is shown but no counts.
import { localDate, TZ } from "../real/deck.js";
import { DEMO_CONTEXT, DEMO_LESSONS } from "./demo.js";
import { CARD_PREFIX, forgetContext, loadContext, loadPackets, loadSettings, newestFirst, packetView, patchSettings, pruneContext, saveSettings, unitsUsed } from "./store.js";
import { CONTEXT_EXPLAIN, type ContextLine, type LessonPacket, type LessonSettings, type LessonSettingsResponse, type LessonsResponse } from "./types.js";

export const LESSONS_SHOWN = 50;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface LessonsReply {
  status: number;
  body: unknown;
}

export class LessonsBook {
  private memSettings: LessonSettings;
  private demoContext: Record<string, ContextLine[]>;
  private tz: string;
  constructor(private o: { stateDir: string | null; demo: boolean; tz?: string; clock: () => number; log?: (event: string, data?: Record<string, unknown>) => void }) {
    this.tz = o.tz ?? TZ;
    this.memSettings = loadSettings(o.stateDir);
    this.demoContext = o.demo ? structuredClone(DEMO_CONTEXT) : {};
    if (!o.demo && o.stateDir) {
      const n = pruneContext(o.stateDir, this.memSettings.contextDays, o.clock());
      if (n) o.log?.("lessons.context-pruned", { packets: n });
    }
  }

  private explain(): string {
    return CONTEXT_EXPLAIN.replace("for 30 days", `for ${this.memSettings.contextDays} day${this.memSettings.contextDays === 1 ? "" : "s"}`);
  }

  settings(): LessonSettings {
    return this.memSettings;
  }

  private packets(): { packets: LessonPacket[]; context: Record<string, ContextLine[]>; usedToday: number } {
    const today = localDate(this.o.clock(), this.tz);
    if (this.o.demo) return { packets: DEMO_LESSONS, context: this.demoContext, usedToday: DEMO_LESSONS.filter((p) => p.date === today).reduce((n, p) => n + p.units, 0) };
    if (!this.o.stateDir) return { packets: [], context: {}, usedToday: 0 };
    const s = loadPackets(this.o.stateDir);
    const c = loadContext(this.o.stateDir);
    return { packets: s.packets, context: Object.fromEntries(Object.entries(c.items).map(([k, v]) => [k, v.lines])), usedToday: unitsUsed(s, today) };
  }

  list(date: string | null, hideNumbers: boolean, dataLabel: string | null): LessonsResponse {
    const now = this.o.clock();
    const today = localDate(now, this.tz);
    const { packets, context, usedToday } = this.packets();
    const shown = packets.filter((p) => !date || p.date === date).sort(newestFirst).slice(0, date ? undefined : LESSONS_SHOWN);
    const message = shown.length ? "" : date === today ? "No lessons yet today. Lessons come from what you say." : date ? "No lessons from that day. Lessons come from what you say." : "No lessons yet. Lessons come from what you say.";
    return {
      dataLabel: this.o.demo ? dataLabel : null,
      synthetic: this.o.demo,
      date,
      today,
      // stored context is shown only while context is on
      packets: shown.map((p) => packetView(p, this.memSettings.context === "on" ? context[p.key] : undefined, now, this.tz)),
      numbersHidden: hideNumbers,
      total: hideNumbers ? null : packets.length,
      usedToday: hideNumbers ? null : usedToday,
      perDay: hideNumbers ? null : this.memSettings.perDay,
      message,
      context: this.memSettings.context,
      contextExplain: this.explain(),
    };
  }

  /** Today's lesson drills (the French line to say), latest at the top: the Watch's Today list. */
  todayDrills(): { cardId: string; drill: string; session: string }[] {
    const today = localDate(this.o.clock(), this.tz);
    return this.packets()
      .packets.filter((p) => p.date === today)
      .sort(newestFirst)
      .map((p) => ({ cardId: `${CARD_PREFIX}${p.key}`, drill: p.drill, session: p.session }));
  }

  settingsView(hideNumbers: boolean): LessonSettingsResponse {
    const stored = Object.keys(this.packets().context).length;
    return { ...this.memSettings, explain: this.explain(), storedContext: hideNumbers ? null : stored };
  }

  forget(): number {
    if (this.o.demo) {
      const n = Object.keys(this.demoContext).length;
      this.demoContext = {};
      return n;
    }
    return this.o.stateDir ? forgetContext(this.o.stateDir) : 0;
  }

  /** Answer a /api/lessons request, or null when the route is not one of these. */
  async route(method: string, path: string, url: URL, readBody: () => Promise<Record<string, unknown>>, o: { hideNumbers: boolean; dataLabel: string | null }): Promise<LessonsReply | null> {
    const route = `${method} ${path}`;
    switch (route) {
      case "GET /api/lessons": {
        const date = url.searchParams.get("date");
        if (date !== null && !DATE.test(date)) return { status: 400, body: { error: "bad_date", message: "date must be YYYY-MM-DD" } };
        return { status: 200, body: this.list(date, o.hideNumbers, o.dataLabel) };
      }
      case "GET /api/lessons/settings":
        return { status: 200, body: this.settingsView(o.hideNumbers) };
      case "POST /api/lessons/settings": {
        const next = patchSettings(this.memSettings, await readBody());
        if ("error" in next) return { status: 400, body: { error: "bad_request", message: next.error } };
        this.memSettings = next;
        if (this.o.stateDir) saveSettings(this.o.stateDir, next);
        this.o.log?.("lessons.settings", { context: next.context, perDay: next.perDay, contextDays: next.contextDays });
        return { status: 200, body: this.settingsView(o.hideNumbers) };
      }
      case "DELETE /api/lessons/context": {
        const n = this.forget();
        this.o.log?.("lessons.context-deleted", { packets: n });
        return { status: 200, body: { deleted: true, packets: o.hideNumbers ? null : n } };
      }
      default:
        return null;
    }
  }
}
