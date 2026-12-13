// npm run connector:sync: sends the learner's own derived data from the running hub to their Spee
// connector, so ChatGPT can answer questions about it. Details: connector/README.md.
//
//   npm run connector:sync -- --login <connector URL>   sign in once in the browser (saves a refresh token)
//   npm run connector:sync                              one sync now from the hub on 127.0.0.1:8791
//   npm run connector:sync -- --watch [minutes]         sync whenever the data changes (checks every 15 min)
//   npm run connector:sync -- --no-alexa-grading        skip grading the drill lines said to the hosted Alexa skill
//   npm run connector:sync -- --dry-run                 print what would be sent (counts only; add --show for the JSON)
//   npm run connector:sync -- --status                  what the connector holds for you
//   npm run connector:sync -- --delete-my-data          delete everything the connector holds for you
//   npm run connector:sync -- --delete-my-data --and-account   ... and your sign-in account too
//   npm run connector:sync -- --logout                  forget the saved sign-in on this machine
//
// Options: --hub <url> (default http://127.0.0.1:8791), --my-lines-only (never send packet context
// lines, whatever the hub's setting), --token-file <path> (default real/connector/sign-in.json).
// What is sent: rates, before/after checks, recaps, drills and lesson packets the hub already shows
// you. Never a raw transcript, and never other people's lines unless the hub's "conversation
// context" setting is on (then at most 4 scrubbed lines per packet, deleted after the setting's days).
// Each sync also hands the drill lines said to the hosted Alexa skill to the hub, which grades them
// from Bee's transcript, and sends back only the verdict (src/sync/attempts.ts).
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { HubClient } from "../mcp/hubClient.js";
import { reconcileAttempts } from "./attempts.js";
import { Connector, forget, login, normalizeUrl, save } from "./client.js";
import { collect, summarize } from "./collect.js";

const args = process.argv.slice(2);
const has = (f: string) => args.includes(f);
const val = (f: string) => {
  const i = args.indexOf(f);
  const v = i >= 0 ? args[i + 1] : undefined;
  return v && !v.startsWith("--") ? v : undefined;
};

const tokenFile = val("--token-file") ?? join(process.cwd(), "real", "connector", "sign-in.json");
const hubUrl = val("--hub") ?? "http://127.0.0.1:8791";
const log = (msg: string) => console.log(`[${new Date().toLocaleTimeString()}] ${msg}`);

function openBrowser(u: string) {
  console.log(`\nOpen this link to sign in (it opens by itself on a Mac):\n${u}\n`);
  if (process.platform === "darwin") spawn("open", [u], { stdio: "ignore", detached: true }).unref();
}

async function main() {
  if (has("--login")) {
    const raw = val("--login");
    if (!raw) throw new Error("usage: --login <connector URL>, for example https://abc.execute-api.us-east-1.amazonaws.com/mcp");
    const url = normalizeUrl(raw);
    const t = await login({ url, open: openBrowser });
    save(tokenFile, { url, refreshToken: t.refreshToken, savedAt: new Date().toISOString() });
    log(`signed in to ${url} (${t.scope}). The sign-in is saved in ${tokenFile} (only you can read it).`);
    return;
  }
  if (has("--logout")) {
    forget(tokenFile);
    log("forgot the saved sign-in on this machine (the cloud copy is unchanged; --delete-my-data removes it)");
    return;
  }
  const conn = new Connector(tokenFile);
  if (has("--status")) {
    console.log(JSON.stringify(await conn.status(), null, 2));
    return;
  }
  if (has("--delete-my-data")) {
    const account = has("--and-account");
    const r = (await conn.deleteAll(account)) as { deleted?: { items: number; tokens: number; account: boolean } };
    if (account) forget(tokenFile);
    const d = r.deleted ?? { items: 0, tokens: 0, account: false };
    log(`deleted ${d.items} items and ${d.tokens} sign-in tokens from the connector${d.account ? ", and the sign-in account" : ""}.`);
    return;
  }

  const hub = new HubClient(hubUrl, { timeoutMs: 20_000 });
  const once = async (last: string | null): Promise<string | null> => {
    const payload = await collect(hub, { allowContext: !has("--my-lines-only") });
    const { generatedAt: _g, ...rest } = payload;
    const hash = createHash("sha256").update(JSON.stringify(rest)).digest("hex");
    if (has("--dry-run")) {
      log(`would send: ${summarize(payload)}`);
      if (has("--show")) console.log(JSON.stringify(payload, null, 2));
      return hash;
    }
    if (hash === last) {
      log("no change since the last sync");
      return hash;
    }
    const r = await conn.push(payload);
    log(`synced (${summarize(payload)}); dropped context lines: ${r.droppedContextLines}`);
    return hash;
  };
  const grade = async () => {
    if (has("--dry-run") || has("--no-alexa-grading")) return;
    const g = await reconcileAttempts(conn, hub);
    if (g.pulled) log(`Alexa drill lines: ${g.graded} graded by Bee (${g.counts.passed} passed, ${g.counts.notYet} not yet, ${g.counts.notChecked} not checked)${g.waiting ? `, ${g.waiting} still with Bee` : ""}`);
  };

  if (!has("--watch")) {
    await once(null);
    await grade();
    return;
  }
  const minutes = Math.max(1, Number(val("--watch") ?? 15));
  log(`watching ${hubUrl}: syncing when the data changes, checking every ${minutes} min (Ctrl-C to stop)`);
  let last: string | null = null;
  for (;;) {
    try {
      last = await once(last);
    } catch (e) {
      log(`sync failed: ${(e as Error).message}`);
    }
    try {
      await grade();
    } catch (e) {
      log(`grading Alexa drill lines failed: ${(e as Error).message}`);
    }
    await new Promise((r) => setTimeout(r, minutes * 60_000));
  }
}

main().catch((e: Error) => {
  console.error(`connector:sync: ${e.message}`);
  process.exit(1);
});
