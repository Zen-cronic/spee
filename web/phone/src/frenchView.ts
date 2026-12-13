// The French section of the phone's Progress tab: your French this week against your usual, the
// same words as the TV's French tab (tv/web/src/mirror/french.ts), and the "Hide my numbers" switch.
//
// Reads GET /api/french with the pair token in x-pair-token, like the rest of Progress (a paired
// read, src/hub/gate.ts PAIRED_READS). The switch POSTs /api/display {hideNumbers}; that write is
// trusted-only, so a phone through the tunnel shows the week but gets a plain "can't change it here".
// The hub sends stats.updated after a change, and the TV and this page both refetch.
//
// It lives in its own <section> right after #progress (which progressView.ts re-renders whole), and
// is shown and hidden with the Progress tab. Its styles are french.css (linked in index.html).
// Privacy: nothing is stored.
import { FRENCH_PER_100, FRENCH_TITLE, frenchModel, HIDDEN_HELP, HIDDEN_LINE, type FrenchIn, type FrenchRow, type FrenchTone } from "../../../tv/web/src/mirror/french.js";
import { errorOf, type LoadError } from "./progress.js";
import { pairHeaders } from "./take.js";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const FETCH_TIMEOUT_MS = 8000;
const FRESH_MS = 60_000;
const DEBOUNCE_MS = 400;

/** A French habit key's hue class in style.css: each takes its English twin's TV hue (theme.ts HABIT_HUE). */
export function frenchHueClass(key: string): string {
  if (key.startsWith("fr:filler")) return "hue-fillers";
  if (key.startsWith("fr:unsure")) return "hue-hedges";
  if (key === "fr:restart") return "hue-restart";
  if (key === "fr:english") return "hue-vague";
  return "";
}

const PILL: Record<FrenchTone, string> = { good: "good", bad: "bad", neutral: "same", wait: "thin" };

export function frenchLoadText(e: LoadError): string {
  if (e === "forbidden") return "Your French needs the TV’s QR link: it carries this phone’s pairing key.";
  if (e === "offline") return "Can’t reach the TV’s hub right now.";
  return "The hub couldn’t send your French just now.";
}
export function hideErrorText(status: number | null): string {
  if (status === 403 || status === 401) return "This phone can’t change that over this link. Change it on the computer that runs the TV’s hub.";
  return "Couldn’t change that just now. Try again.";
}

export interface FrenchOptions {
  after: HTMLElement; // <section id="progress">: the French section goes right after it
  token: () => string | null;
  fetchImpl?: typeof fetch;
}

export function createFrench(o: FrenchOptions) {
  const f = o.fetchImpl ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const root = document.createElement("section");
  root.id = "progress-fr";
  root.hidden = true;
  root.setAttribute("aria-labelledby", "fr-title");
  o.after.insertAdjacentElement("afterend", root);

  let data: FrenchIn | null = null;
  let error: LoadError | null = null;
  let loading = false;
  let stale = true;
  let at = 0;
  let gen = 0;
  let visible = false;
  let how = false;
  let saving = false;
  let saveError: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let bootId: string | null = null;

  async function load() {
    const g = ++gen;
    loading = true;
    render();
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);
    let status: number | null = null;
    try {
      const r = await f("/api/french", { headers: { accept: "application/json", ...pairHeaders(o.token()) }, credentials: "omit", cache: "no-store", signal: ac.signal });
      status = r.status;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const body = (await r.json()) as FrenchIn;
      if (g !== gen) return;
      if (!body?.week) throw new Error("not a French report");
      data = body;
      error = null;
      stale = false;
      at = Date.now();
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

  async function setHidden(hide: boolean) {
    saving = true;
    saveError = null;
    render();
    let status: number | null = null;
    try {
      const r = await f("/api/display", { method: "POST", headers: { "content-type": "application/json", accept: "application/json", ...pairHeaders(o.token()) }, body: JSON.stringify({ hideNumbers: hide }), credentials: "omit", cache: "no-store" });
      status = r.status;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      saving = false;
      await load();
    } catch {
      saving = false;
      saveError = hideErrorText(status);
      render();
    }
  }

  function refresh(force = false) {
    if (force || stale || !at || Date.now() - at > FRESH_MS) void load();
  }
  function later() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (visible) refresh();
    }, DEBOUNCE_MS);
  }

  function render() {
    root.hidden = !visible;
    if (!visible) return;
    root.innerHTML = cardHtml();
    root.querySelector<HTMLButtonElement>("#fr-hide")?.addEventListener("click", () => data && void setHidden(!data.numbersHidden));
    root.querySelector<HTMLButtonElement>("#fr-retry")?.addEventListener("click", () => refresh(true));
    root.querySelector<HTMLButtonElement>("#fr-how-btn")?.addEventListener("click", () => {
      how = !how;
      render();
      root.querySelector<HTMLButtonElement>("#fr-how-btn")?.focus();
    });
  }

  function cardHtml(): string {
    const head = `<div class="pg-head"><h2 id="fr-title">${FRENCH_TITLE}</h2></div>`;
    if (!data) {
      if (error && !loading) return `<div class="card fr-card">${head}<p class="dim">${esc(frenchLoadText(error))}</p>${error === "forbidden" ? "" : `<button id="fr-retry" class="ghost fr-wide">Try again</button>`}</div>`;
      return `<div class="card fr-card">${head}<p class="dim">Loading your French…</p></div>`;
    }
    const m = frenchModel(data);
    const head2 = `<div class="pg-head"><h2 id="fr-title">${FRENCH_TITLE}</h2></div>${m.headline === m.setting ? `<p class="pg-gloss">${esc(m.setting)}</p>` : `<p class="fr-finding">${esc(m.headline)}</p>`}`;
    let top = "";
    if (m.hidden) top = `<p class="fr-hidden"><b>${HIDDEN_LINE}</b>${m.enough ? "" : `<span>${esc(m.neededLabel)}</span>`}</p>`;
    else if (m.enough) top = `<div class="fr-stats"><div><b>${esc(m.words ?? "–")}</b><small>French words</small></div><div><b${m.pace === "–" ? ' class="none"' : ""}>${esc(m.pace ?? "–")}</b><small>${esc(m.paceLabel)}</small></div></div>`;
    else if (m.needed) top = `<div class="fr-need"><b>${esc(m.needed)}</b><span>${esc(m.neededLabel)}</span></div>${m.soFar ? `<p class="pg-note">${esc(m.soFar)}</p>` : ""}`;
    const basis = m.basis ? `<p class="fr-basis">${esc(m.basis)}</p>` : "";
    const rows = `<ul class="pg-rows fr-rows">${m.rows.map((r) => rowHtml(r, m.hidden)).join("")}</ul>${m.hidden ? "" : `<p class="pg-note">Rates are ${FRENCH_PER_100}.</p>`}`;
    const on = !!data.numbersHidden;
    const toggle = `<div class="fr-toggle"><div class="fr-toggle-text"><b id="fr-hide-label">Hide my numbers</b><small>${esc(on ? HIDDEN_HELP : "Hides rates, counts and word totals here and on the TV, for showing your French to someone else.")}</small></div><button id="fr-hide" class="fr-switch${on ? " on" : ""}" role="switch" aria-checked="${on}" aria-labelledby="fr-hide-label"${saving ? " disabled" : ""}><span class="fr-knob" aria-hidden="true"></span></button></div>${saveError ? `<p class="fr-error" role="alert">${esc(saveError)}</p>` : ""}`;
    const note = m.note ? `<div class="fr-note"><b>Before and after</b><p>${esc(m.note)}</p></div>` : "";
    const btn = `<button id="fr-how-btn" class="ghost fr-wide" aria-expanded="${how}" aria-controls="fr-how">${how ? "Hide how habits are counted" : "How habits are counted"}</button>`;
    const howList = how ? `<div class="fr-how" id="fr-how">${m.rows.map((r) => `<div class="pg-detail"><b>${esc(r.name)}</b><p>${esc(r.allExamples)}</p>${r.note ? `<p class="dim">${esc(r.note)}</p>` : ""}</div>`).join("")}</div>` : "";
    return `<div class="card fr-card" id="fr">${head2}${top}${basis}${rows}${toggle}${note}</div>${btn}${howList}`;
  }

  function rowHtml(r: FrenchRow, hidden: boolean): string {
    const nums = hidden ? "" : `<span class="fr-nums">${r.now && r.now !== "–" ? `${esc(r.now)} this week, ` : ""}usual ${esc(r.usual ?? "–")}</span>`;
    return `<li class="pg-row fr-row ${frenchHueClass(r.key)}" data-habit="${esc(r.key)}"><span class="pg-dot" aria-hidden="true"></span><span class="pg-row-name"><b>${esc(r.name)}</b><small>${esc(r.examples)}</small><span class="fr-verdict"><span class="fr-pill ${PILL[r.tone]}">${esc(r.word)}</span>${nums}</span></span></li>`;
  }

  return {
    open() {
      visible = true;
      render();
      refresh();
    },
    hide() {
      visible = false;
      render();
    },
    /** A sequenced hub event from the socket: stats.updated also follows "hide my numbers". */
    onEvent(topic: string, p: Record<string, unknown>) {
      // a hub restart (a new bootId) may bring a different week
      const restarted = topic === "hub.state" && typeof p.bootId === "string" && bootId !== null && p.bootId !== bootId;
      if (topic === "hub.state" && typeof p.bootId === "string") bootId = p.bootId;
      if (topic === "stats.updated" || restarted) {
        stale = true;
        if (visible) later();
      }
    },
    onReconnect() {
      stale = true;
      if (visible) later();
    },
  };
}
