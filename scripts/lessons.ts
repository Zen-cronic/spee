// French lessons from your own day: turns the lines you said (Bee-tagged as you) into small lesson
// packets and French practice cards.
//
//   npm run lessons                                          # today's lessons
//   npm run lessons -- --since 2026-11-03 --until 2026-11-30 # a backfill by local date (BEE_TZ, default America/Toronto)
//   npm run lessons -- --since 2026-11-03 --dry-run          # counts and the expected cost only, no model call
//   npm run lessons -- --since ... --limit 5                 # at most 5 drafts this run
//   npm run lessons -- --since ... --context                 # include conversation context for this run
//   npm run lessons -- --since ... --no-context              # never, whatever the setting says
//   npm run lessons -- --forget-context                      # delete every stored context line
//   npm run lessons -- --measure                             # token use on three synthetic lines (real model calls)
//
// Writes real/lessons/packets.json and adds the cards to real/deck.json (both gitignored). A rerun
// never duplicates a packet: lines are keyed by their Bee line key. Prints counts and ids only, never
// a line's text. Bee is read only.
import { join } from "node:path";
import { CliBeeSource } from "../src/bee/source.js";
import { callTool, llmLog } from "../src/llm/bedrock.js";
import { loadRealCorpus } from "../src/real/corpus.js";
import { addDays, localDate, TZ } from "../src/real/deck.js";
import { zonedToEpoch } from "../src/real/tactiq.js";
import { FrenchSettingMarks, parseClassSlot } from "../src/hub/frenchStats.js";
import { loadMaskTerms } from "../src/hub/mask.js";
import { loadHubDeck, saveHubDeck } from "../src/hub/scheduler.js";
import { REPO_ROOT } from "../src/hub/static.js";
import { buildLessons, costUsd, PRICE_PER_M } from "../src/lessons/build.js";
import { draftLesson } from "../src/lessons/draft.js";
import { scrub } from "../src/lessons/scrub.js";
import { addCards, forgetContext, loadPackets, loadSettings, PACKETS_FILE } from "../src/lessons/store.js";

const args = process.argv.slice(2);
const opt = (n: string) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : undefined;
};
const has = (n: string) => args.includes(n);
const stateDir = opt("--state-dir") ?? "real";
const deckPath = opt("--deck") ?? join(stateDir, "deck.json");
const tz = TZ;
const fail = (msg: string) => {
  console.error(msg);
  process.exit(1);
};
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const usd = (x: number) => `USD ${x < 0.01 ? x.toFixed(4) : x.toFixed(2)}`;

if (has("--forget-context")) {
  const n = forgetContext(stateDir);
  console.log(`Deleted the stored conversation context (${n} lesson(s) had some). Packets and cards are kept.`);
  process.exit(0);
}

if (has("--measure")) await measure();
else await run();

async function run() {
  const since = opt("--since") ?? localDate(Date.now(), tz);
  const until = opt("--until") ?? (opt("--since") ? localDate(Date.now(), tz) : since);
  if (!DATE.test(since) || !DATE.test(until) || until < since) fail("usage: npm run lessons -- [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--context | --no-context] [--dry-run] [--limit N] [--forget-context]");
  const limit = opt("--limit") !== undefined ? Number(opt("--limit")) : undefined;
  if (limit !== undefined && !(Number.isInteger(limit) && limit >= 0)) fail("--limit must be a whole number");
  const at = (d: string) => zonedToEpoch({ y: +d.slice(0, 4), mo: +d.slice(5, 7), d: +d.slice(8, 10), h: 0, mi: 0, s: 0 }, tz);
  const sinceMs = at(since);
  const untilMs = at(addDays(until, 1));
  const settings = loadSettings(stateDir);
  const useContext = has("--context") ? true : has("--no-context") ? false : settings.context === "on";
  const dryRun = has("--dry-run");

  console.log(`Reading your Bee conversations from ${since} to ${until} (${tz})...`);
  const { corpus, context } = await loadRealCorpus(new CliBeeSource(), { sinceMs, untilMs, includeVoiceNotes: false });
  if (!corpus.wearer.labels.length) fail(`No line is tagged as you in this range (${corpus.wearer.note ?? "no wearer label"}). Set BEE_WEARER_LABELS if Bee uses another label for you.`);
  const conversations = corpus.sessions.filter((s) => s.kind === "conversation" && !s.skipped).length;
  console.log(`${corpus.lines.length} of your lines in ${conversations} conversation(s). Context: ${useContext ? "on" : "off"}. Cap: ${settings.perDay} lines a day sent to the model.`);

  const res = await buildLessons({
    lines: corpus.lines,
    sessions: corpus.sessions,
    context,
    speakerNames: Object.keys(corpus.wearer.counts),
    privateTerms: loadMaskTerms(join(REPO_ROOT, "coach")),
    settings,
    useContext,
    stateDir,
    nowMs: Date.now(),
    tz,
    classSlot: parseClassSlot(process.env.COACH_FR_CLASS),
    marks: new FrenchSettingMarks(stateDir).marks,
    dates: { from: since, to: until },
    limit,
    dryRun,
    llm: callTool,
    log: (event, data) => {
      if (event === "lessons.model-error") console.error(JSON.stringify({ event, ...data }));
    },
  });

  const rows = res.days.filter((d) => d.candidates || d.usedBefore);
  console.log("");
  console.log(dryRun ? "date        lines worth a lesson  would draft  cap used  left for later" : "date        lines worth a lesson  drafted  packets  dropped  left for later");
  for (const d of rows)
    console.log(
      dryRun
        ? `${d.date}  ${String(d.candidates).padStart(20)}  ${String(d.picked).padStart(11)}  ${String(d.usedBefore + d.units).padStart(8)}  ${String(d.overCap).padStart(14)}`
        : `${d.date}  ${String(d.candidates).padStart(20)}  ${String(d.picked).padStart(7)}  ${String(d.made).padStart(7)}  ${String(d.dropped).padStart(7)}  ${String(d.overCap).padStart(14)}`,
    );
  if (!rows.length) console.log("(no lines worth a lesson in this range, or every one already has a packet)");
  console.log("");
  if (dryRun) {
    console.log(`Would draft ${res.expected.calls} lesson(s) (${res.expected.contextLines} context line(s)). Expected model cost: about ${usd(res.expected.usd)} (Claude Haiku 4.5 on Bedrock, USD ${PRICE_PER_M.input}/${PRICE_PER_M.output} per million input/output tokens).`);
    console.log("Dry run: nothing was sent to the model and nothing was written.");
    return;
  }
  const deck = loadHubDeck(deckPath);
  const store = loadPackets(stateDir);
  const added = addCards(deck, store.packets, localDate(Date.now(), tz));
  if (added.length) saveHubDeck(deckPath, deck);
  console.log(`Made ${res.made.length} packet(s), dropped ${res.dropped.length}${Object.keys(res.dropReasons).length ? ` (${Object.entries(res.dropReasons).map(([r, n]) => `${n}: ${r}`).join("; ")})` : ""}.`);
  console.log(`Model calls ${res.calls} (cached ${res.cacheHits}), tokens ${res.tokens.input} in / ${res.tokens.output} out, about ${usd(costUsd(res.tokens.input, res.tokens.output))}.`);
  if (res.contextPruned) console.log(`Removed stored context older than ${settings.contextDays} days from ${res.contextPruned} lesson(s).`);
  console.log(`Wrote ${join(stateDir, PACKETS_FILE)} (${store.packets.length} packets) and ${deckPath} (${added.length} new French card(s)). Restart the hub to see new cards in practice.`);
  for (const e of llmLog.filter((x) => x.event !== "call_error")) console.error(JSON.stringify({ event: e.event, modelId: e.modelId }));
}

// Token use on three synthetic lines about everyday life (one English with names to scrub, one
// French, one English with two context lines), straight from the model's usage counts.
async function measure() {
  {
    const cases = [
      { lang: "en" as const, text: "Could you ask Wendell Okonjo to send the Pellucid notes before lunch tomorrow?", ctx: [] as string[] },
      { lang: "fr" as const, text: "Hier soir je suis allé au marché et j'ai acheté des pommes pour faire un tarte.", ctx: [] },
      { lang: "en" as const, text: "I think we should leave a bit earlier because the bus is always late on Fridays.", ctx: ["Are we still meeting at the bowling alley tonight?", "I can get there by seven if the bus is on time."] },
    ];
    let inT = 0;
    let outT = 0;
    for (const c of cases) {
      const s = scrub(c.text, { lang: c.lang });
      const ctx = c.ctx.map((t) => ({ who: "Someone else", text: scrub(t, { lang: "en" }).text }));
      const r = await draftLesson({ said: s.text, lang: c.lang, context: ctx }, { removed: s.removed, privateTerms: [], speakerNames: [], context: ctx }, callTool, `lesson-measure:${c.lang}:${ctx.length}`);
      const i = r.usage?.inputTokens ?? 0;
      const o = r.usage?.outputTokens ?? 0;
      inT += i;
      outT += o;
      console.log(`${c.lang} line, ${ctx.length} context line(s): ${i} input + ${o} output tokens (${r.cached ? "from cache" : "live call"}), ${r.draft ? "kept" : `dropped: ${r.reason}`}, ${usd(costUsd(i, o))}`);
    }
    const n = cases.length;
    console.log(`Average per lesson: ${Math.round(inT / n)} input + ${Math.round(outT / n)} output tokens, about ${usd(costUsd(inT / n, outT / n))}.`);
    const perDay = loadSettings(null).perDay;
    console.log(`At the cap (${perDay} a day, context off): about ${usd(costUsd((inT / n) * perDay, (outT / n) * perDay))} a day.`);
  }
}
