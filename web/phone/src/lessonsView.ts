// The Lessons tab on the page: reads GET /api/lessons (a paired read: the pair token goes in
// x-pair-token, never in the URL) and shows one lesson at a time with Previous and Next, plus the
// conversation context switch with its one-line explanation.
//
// The switch writes POST /api/lessons/settings, and "Delete stored context" DELETE /api/lessons/context.
// Writes are trusted-only on the hub (src/hub/gate.ts): from a phone through the tunnel they are
// refused, and the tab says so in plain words.
// Refresh: on opening the tab (when never fetched or older than a minute) and after a reconnect.
// Privacy: nothing is stored (no localStorage, no cache: no-store, no cookies).
import type { LessonsResponse } from "../../../src/lessons/types.js";
import { lessonsErrorText, lessonsModel, SETTINGS_REFUSED, type LessonModel, type LessonsError } from "./lessons.js";
import { pairHeaders } from "./take.js";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const FETCH_TIMEOUT_MS = 8000;
const FRESH_MS = 60_000;
// The setting's one line without its own name (the heading says it): "Keeps a few lines ..."
const explainLine = (s: string) => {
  const t = s.replace(/^Include conversation context:\s*/, "");
  return t ? t[0]!.toUpperCase() + t.slice(1) : t;
};

export interface LessonsOptions {
  root: HTMLElement; // <section id="lessons">
  token: () => string | null;
  fetchImpl?: typeof fetch;
}

export function createLessons(o: LessonsOptions) {
  const f = o.fetchImpl ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  let data: LessonsResponse | null = null;
  let error: LessonsError | null = null;
  let loading = false;
  let at = 0;
  let gen = 0;
  let index = 0;
  let visible = false;
  let settingsNote: string | null = null;
  let busy = false;

  const errorOf = (status: number | null): LessonsError => (status === 401 || status === 403 ? "forbidden" : status !== null && status >= 500 ? "server" : "offline");

  async function load() {
    const g = ++gen;
    loading = true;
    render();
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);
    let status: number | null = null;
    try {
      const r = await f("/api/lessons", { headers: { accept: "application/json", ...pairHeaders(o.token()) }, credentials: "omit", cache: "no-store", signal: ac.signal });
      status = r.status;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const body = (await r.json()) as LessonsResponse;
      if (g !== gen) return;
      data = body;
      error = null;
      at = Date.now();
      index = Math.min(index, Math.max(0, body.packets.length - 1));
    } catch {
      if (g !== gen) return;
      error = errorOf(status);
    } finally {
      clearTimeout(t);
      if (g === gen) {
        loading = false;
        render();
      }
    }
  }

  async function write(method: "POST" | "DELETE", path: string, body?: unknown) {
    if (busy) return;
    busy = true;
    settingsNote = null;
    render();
    try {
      const r = await f(path, { method, headers: { accept: "application/json", "content-type": "application/json", ...pairHeaders(o.token()) }, credentials: "omit", cache: "no-store", body: body === undefined ? undefined : JSON.stringify(body) });
      if (r.status === 401 || r.status === 403) settingsNote = SETTINGS_REFUSED;
      else if (!r.ok) settingsNote = "The hub couldn’t change that just now. Try again.";
      else settingsNote = method === "DELETE" ? "Stored context deleted." : null;
    } catch {
      settingsNote = "Can’t reach the TV’s hub right now.";
    } finally {
      busy = false;
      await load();
    }
  }

  function render() {
    if (!visible) return;
    o.root.innerHTML = [labelHtml(), bodyHtml(), settingsHtml()].filter(Boolean).join("");
    o.root.querySelector<HTMLButtonElement>("#ls-prev")?.addEventListener("click", () => step(-1));
    o.root.querySelector<HTMLButtonElement>("#ls-next")?.addEventListener("click", () => step(1));
    o.root.querySelector<HTMLButtonElement>("#ls-retry")?.addEventListener("click", () => void load());
    o.root.querySelector<HTMLButtonElement>("#ls-context")?.addEventListener("click", () => void write("POST", "/api/lessons/settings", { context: data?.context === "on" ? "off" : "on" }));
    o.root.querySelector<HTMLButtonElement>("#ls-forget")?.addEventListener("click", () => void write("DELETE", "/api/lessons/context"));
  }

  function step(d: number) {
    if (!data) return;
    index = Math.max(0, Math.min(data.packets.length - 1, index + d));
    render();
    o.root.querySelector<HTMLButtonElement>(d < 0 ? "#ls-prev" : "#ls-next")?.focus();
  }

  const labelHtml = () => (data?.synthetic && data.dataLabel ? `<p class="pg-label">${esc(data.dataLabel)}</p>` : "");

  function bodyHtml() {
    if (!data) {
      if (error) return `<div class="card pg-error" role="alert"><p>${esc(lessonsErrorText(error))}</p>${error === "forbidden" ? "" : `<button id="ls-retry" class="ghost">Try again</button>`}</div>`;
      return `<div class="card"><p class="dim">${loading ? "Loading your lessons…" : ""}</p></div>`;
    }
    const m = lessonsModel(data, index);
    if (m.empty) return `<div class="card ls-empty"><div class="kicker">Lessons</div><p class="lead">${esc(m.empty)}</p><p class="dim">Each lesson takes one thing you said today and shows it in natural French, with the words and the grammar to say it again.</p></div>`;
    const l = m.lesson!;
    const nav = `<div class="row ls-nav"><button id="ls-prev" class="ghost"${m.hasPrevious ? "" : " disabled"}>Previous</button>${l.position ? `<span class="ls-pos" aria-live="polite">${esc(l.position)}</span>` : ""}<button id="ls-next" class="ghost"${m.hasNext ? "" : " disabled"}>Next</button></div>`;
    return `${m.note ? `<p class="ls-note">${esc(m.note)}</p>` : ""}${lessonHtml(l)}${nav}`;
  }

  function lessonHtml(l: LessonModel) {
    const context = l.context.length ? `<div class="ls-context">${l.context.map((c) => `<p>${esc(c)}</p>`).join("")}</div>` : "";
    const changes = l.changes.length ? `<div class="ls-block"><h3>What changed</h3><ul class="ls-changes">${l.changes.map((c) => `<li><b>${esc(c.text)}</b><span>${esc(c.why)}</span></li>`).join("")}</ul></div>` : l.isFrench ? `<p class="ls-same">Your French was already natural.</p>` : "";
    const vocab = `<ul class="ls-vocab">${l.vocab.map((v) => `<li><b lang="fr">${esc(v.fr)}</b><span>${esc(v.en)}</span></li>`).join("")}</ul>`;
    return (
      `<div class="card paper ls-lesson" id="ls-lesson">` +
      `<div class="kicker">${esc(l.sourceNote)}</div>${context}` +
      `<div class="ls-pair"><div class="ls-side"><h3>You said</h3><p class="ls-said">${esc(l.said)}</p></div>` +
      `<div class="ls-side"><h3>${esc(l.label)}</h3><p class="ls-french" lang="fr">${esc(l.french)}</p></div></div>` +
      `${changes}</div>` +
      `<div class="card ls-drill"><div class="kicker">Say it again</div><p class="ls-drill-line" lang="fr">${esc(l.drill)}</p><p class="dim">This line comes back in Practice line on its schedule, and Bee checks it when you say it.</p></div>` +
      `<div class="card"><div class="ls-block"><h3>Key words</h3>${vocab}</div><div class="ls-block"><h3>Structure</h3><p class="ls-structure"><b>${esc(l.structure.name)}</b></p><p>${esc(l.structure.explain)}</p></div></div>`
    );
  }

  function settingsHtml() {
    if (!data) return "";
    const on = data.context === "on";
    return (
      `<div class="card ls-settings" id="ls-settings"><div class="ls-setting-row"><h3 id="ls-context-label">Include conversation context</h3>` +
      `<button id="ls-context" class="ls-switch${on ? " on" : ""}" role="switch" aria-checked="${on}" aria-labelledby="ls-context-label"${busy ? " disabled" : ""}>${on ? "On" : "Off"}</button></div>` +
      `<p class="dim">${esc(explainLine(data.contextExplain))}</p>` +
      `<button id="ls-forget" class="ghost ls-forget"${busy ? " disabled" : ""}>Delete stored context</button>` +
      `${settingsNote ? `<p class="ls-settings-note" role="status">${esc(settingsNote)}</p>` : ""}</div>`
    );
  }

  return {
    open() {
      visible = true;
      render();
      if (!at || Date.now() - at > FRESH_MS) void load();
    },
    hide() {
      visible = false;
    },
    onReconnect() {
      at = 0;
      if (visible) void load();
    },
  };
}
