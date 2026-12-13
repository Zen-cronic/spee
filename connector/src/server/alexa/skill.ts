// The hosted Alexa skill ("spee french"), built with the ASK SDK for Node.js. It runs in its own
// Lambda behind an Alexa Skills Kit trigger restricted to the skill id, and reads only the linked
// learner's synced data in the connector's DynamoDB table.
//
// Who the learner is comes from Alexa account linking: Alexa sends the access token our OAuth server
// issued to the "spee-alexa" client (context.System.user.accessToken). A request interceptor looks it
// up (hash only), requires the Alexa resource and scope, and sets the user id; every handler reads
// data through that id and nothing else. No token: the skill asks the learner to link the account.
//
// Intents: Launch, TodaysLessonsIntent, DueReviewIntent, DrillIntent, AttemptIntent (catch-all
// {attempt}, the line said in a drill), HowDidIDoIntent, HabitsIntent, LastRecapIntent, and the
// built-ins Next, Repeat, Help, Stop, Cancel, NavigateHome, Fallback. Session attributes hold only
// keys and positions (never the learner's text).
import * as Alexa from "ask-sdk-core";
import type { HandlerInput, RequestHandler } from "ask-sdk-core";
import type { RequestEnvelope } from "ask-sdk-model";
import { ATTEMPT_LIMITS } from "../../shared/types.js";
import { listAttempts, recordAttempt } from "../attempts.js";
import type { Config } from "../config.js";
import { getHabits, getProfile, listDrills, listPackets, listRecaps, type Profile } from "../data.js";
import { sha256 } from "../crypto.js";
import { OAuth } from "../oauth.js";
import type { Store } from "../store.js";
import { localDate } from "../tools.js";
import { plain, ssml, type Turn } from "./speech.js";
import * as T from "./turns.js";

export interface SkillDeps {
  cfg: Config;
  store: Store;
  skillId: string; // the one skill this function answers (also enforced by the Lambda trigger)
  now?: () => number;
  log?: (event: Record<string, unknown>) => void;
  // How long a data read may take before the skill sends a progressive response ("One moment").
  progressiveAfterMs?: number;
  // Sends the progressive response; default: the ASK SDK's directive service client.
  sendProgressive?: (input: HandlerInput, speech: string) => Promise<void>;
}

// The catch-all {attempt} slot can swallow a command said as a whole utterance (the hub's skill saw
// "how did I do" arrive as AttemptIntent on a real device). Whole-utterance matches move it back; a
// drill line that merely contains such a word stays a try.
const RESCUE: [string, RegExp][] = [
  ["AMAZON.StopIntent", /^(stop|cancel|quit|exit|i'm done|im done|that's enough|goodbye|bye)$/],
  ["AMAZON.NextIntent", /^(next|skip|skip it|skip this one|next one|another one)$/],
  ["AMAZON.RepeatIntent", /^(repeat|say it again|again|repeat that|one more time)$/],
  ["AMAZON.HelpIntent", /^(help|what can i say)$/],
  ["HowDidIDoIntent", /^(how did i do|did i pass|how was that|what did bee say)$/],
  ["TodaysLessonsIntent", /^(today's lessons|todays lessons|my lessons|lessons)$/],
  ["DueReviewIntent", /^(what's due|whats due|what is due|my reviews)$/],
  ["DrillIntent", /^(drill me|quiz me|start a drill|let's practi[cs]e)$/],
  ["HabitsIntent", /^(my habits|my french habits|habits)$/],
  ["LastRecapIntent", /^(my last recap|last recap|my last conversation)$/],
];
export function rescueIntent(text: string): string | null {
  const t = text.toLowerCase().replace(/[‘’]/g, "'").replace(/[^a-z' ]+/g, " ").replace(/\s+/g, " ").trim().replace(/^(alexa|please|ok|okay|um|uh) /, "");
  return RESCUE.find(([, re]) => re.test(t))?.[0] ?? null;
}

interface Session {
  mode?: "lessons" | "drill";
  keys?: string[]; // lesson packet ids, or drill item keys
  i?: number;
  saved?: number; // drill lines saved this round
}

const PROGRESSIVE = "One moment.";

async function defaultProgressive(input: HandlerInput, speech: string) {
  const client = input.serviceClientFactory?.getDirectiveServiceClient();
  const requestId = input.requestEnvelope.request.requestId;
  if (!client || !requestId) return;
  await client.enqueue({ header: { requestId }, directive: { type: "VoicePlayer.Speak", speech: `<speak>${speech}</speak>` } });
}

export function buildSkill(d: SkillDeps) {
  const now = () => (d.now ? d.now() : Date.now());
  const log = d.log ?? (() => {});
  const oauth = new OAuth({ cfg: d.cfg, store: d.store, idp: { authorizeUrl: () => "", exchange: async () => Promise.reject(new Error("not used")), deleteAccount: async () => undefined }, now: d.now });
  const after = d.progressiveAfterMs ?? 1500;
  const progressive = d.sendProgressive ?? defaultProgressive;

  const userOf = (input: HandlerInput) => input.attributesManager.getRequestAttributes().userId as string | undefined;
  const session = (input: HandlerInput) => input.attributesManager.getSessionAttributes() as Session;
  const setSession = (input: HandlerInput, s: Session) => input.attributesManager.setSessionAttributes(s);

  // Read the learner's data; if it takes longer than `after`, tell the learner we're on it.
  async function load<X>(input: HandlerInput, work: Promise<X>): Promise<X> {
    let timer: NodeJS.Timeout | undefined;
    const slow = new Promise<"slow">((r) => (timer = setTimeout(() => r("slow"), after)));
    const winner = await Promise.race([work, slow]);
    clearTimeout(timer);
    if (winner !== "slow") return winner as X;
    log({ event: "alexa.progressive" });
    await progressive(input, PROGRESSIVE).catch(() => undefined);
    return work;
  }

  async function data(input: HandlerInput) {
    const userId = userOf(input)!;
    return load(
      input,
      (async () => {
        const [profile, packets, drills] = await Promise.all([getProfile(d.store, userId), listPackets(d.store, userId), listDrills(d.store, userId)]);
        return { profile, packets, drills, today: localDate(now(), profile?.tz ?? "UTC") };
      })(),
    );
  }

  const say = (input: HandlerInput, turn: Turn, o: { reprompt?: Turn; end?: boolean } = {}) => {
    const rb = input.responseBuilder.speak(ssml(turn));
    if (o.reprompt && !o.end) rb.reprompt(ssml(o.reprompt));
    rb.withShouldEndSession(o.end ?? !o.reprompt);
    return rb.getResponse();
  };
  // The intent, after moving a whole-utterance command out of the catch-all slot.
  const intentOf = (input: HandlerInput): string | null => {
    if (Alexa.getRequestType(input.requestEnvelope) !== "IntentRequest") return null;
    const name = Alexa.getIntentName(input.requestEnvelope);
    if (name !== "AttemptIntent") return name;
    return rescueIntent(Alexa.getSlotValue(input.requestEnvelope, "attempt") ?? "") ?? name;
  };
  const isIntent = (input: HandlerInput, ...names: string[]) => names.includes(intentOf(input) ?? "");
  const synced = (p: Profile | null) => !!p?.lastSyncAt;

  // Resolve the linked learner from the account-linking token.
  const linkInterceptor = {
    async process(input: HandlerInput) {
      const token = input.requestEnvelope.context?.System?.user?.accessToken;
      if (!token) return;
      const who = await oauth.verify(`Bearer ${token}`, "alexa");
      if (who) input.attributesManager.setRequestAttributes({ userId: who.userId });
    },
  };

  // A per-learner turn limit, in the same fixed-window counter as the connector's other limits.
  const limited = async (kind: "turn" | "attempt", userId: string, perMin: number) => {
    const minute = Math.floor(now() / 60_000);
    return (await d.store.incr(`RATE#alexa-${kind}:${sha256(userId).slice(0, 16)}#${minute}`, "RATE", Math.floor(now() / 1000) + 120)) > perMin;
  };

  const SessionEnded: RequestHandler = {
    canHandle: (i) => Alexa.getRequestType(i.requestEnvelope) === "SessionEndedRequest",
    handle: (i) => i.responseBuilder.getResponse(),
  };

  const NotLinked: RequestHandler = {
    canHandle: (i) => !userOf(i),
    handle: (i) => {
      log({ event: "alexa.not-linked" });
      return i.responseBuilder.speak(ssml(T.NOT_LINKED)).withLinkAccountCard().withShouldEndSession(true).getResponse();
    },
  };

  const TooFast: RequestHandler = {
    canHandle: async (i) => limited("turn", userOf(i)!, 60),
    handle: (i) => say(i, ["You're going a little fast for me.", "Try again in a minute."], { end: true }),
  };

  const Launch: RequestHandler = {
    canHandle: (i) => Alexa.getRequestType(i.requestEnvelope) === "LaunchRequest",
    async handle(i) {
      const { profile, packets, drills, today } = await data(i);
      if (!synced(profile)) return say(i, T.NOTHING_SYNCED, { end: true });
      setSession(i, {});
      return say(i, T.launch(T.todaysPackets(packets, today).length, T.dueItems(packets, drills, today).length, !!profile?.synthetic), { reprompt: T.REPROMPT_MENU });
    },
  };

  const TodaysLessons: RequestHandler = {
    canHandle: (i) => isIntent(i, "TodaysLessonsIntent"),
    async handle(i) {
      const { profile, packets, today } = await data(i);
      if (!synced(profile)) return say(i, T.NOTHING_SYNCED, { end: true });
      const todays = T.todaysPackets(packets, today);
      if (!todays.length) {
        setSession(i, {});
        return say(i, T.noLessonsToday(packets.map((p) => p.date).sort().at(-1) ?? null), { reprompt: T.REPROMPT_MENU });
      }
      setSession(i, { mode: "lessons", keys: todays.map((p) => p.id), i: 0 });
      return say(i, T.lesson(todays[0]!, 0, todays.length), { reprompt: ["Say next, or drill me."] });
    },
  };

  const DueReview: RequestHandler = {
    canHandle: (i) => isIntent(i, "DueReviewIntent"),
    async handle(i) {
      const { profile, packets, drills, today } = await data(i);
      if (!synced(profile)) return say(i, T.NOTHING_SYNCED, { end: true });
      const items = T.dueItems(packets, drills, today);
      const next = [...packets.map((p) => p.due).filter((x): x is string => !!x && x > today), ...drills.filter((x) => x.lang === "fr" && x.due > today).map((x) => x.due)].sort()[0] ?? null;
      setSession(i, {});
      return say(i, T.due(items, next), { reprompt: T.REPROMPT_MENU });
    },
  };

  async function drillItems(i: HandlerInput, keys?: string[]) {
    const { profile, packets, drills, today } = await data(i);
    if (!keys) return { profile, items: T.drillQueue(packets, drills, today) };
    const all = new Map([...packets.map(T.packetItem), ...drills.map(T.drillItem)].map((x) => [x.key, x]));
    return { profile, items: keys.map((k) => all.get(k)).filter((x): x is T.DrillItem => !!x) };
  }

  const Drill: RequestHandler = {
    canHandle: (i) => isIntent(i, "DrillIntent"),
    async handle(i) {
      const { profile, items } = await drillItems(i);
      if (!synced(profile)) return say(i, T.NOTHING_SYNCED, { end: true });
      if (!items.length) return say(i, T.nothingToDrill(), { end: true });
      setSession(i, { mode: "drill", keys: items.map((x) => x.key), i: 0, saved: 0 });
      return say(i, T.drillPrompt(items[0]!, 0, items.length), { reprompt: T.REPROMPT_DRILL });
    },
  };

  // In a drill, whatever the learner says next is their try at the line, including French that the
  // English model could not map to words (FallbackIntent): Bee hears it either way.
  const Attempt: RequestHandler = {
    canHandle: (i) => session(i).mode === "drill" && isIntent(i, "AttemptIntent", "AMAZON.FallbackIntent"),
    async handle(i) {
      const s = session(i);
      const { items } = await drillItems(i, s.keys);
      const idx = s.i ?? 0;
      const item = items[idx];
      if (!item) return say(i, T.drillEnded(s.saved ?? 0), { end: true });
      const heard = isIntent(i, "AttemptIntent") ? (Alexa.getSlotValue(i.requestEnvelope, "attempt") ?? "").trim() : "";
      const ts = Date.parse(String(i.requestEnvelope.request.timestamp ?? ""));
      if (await limited("attempt", userOf(i)!, ATTEMPT_LIMITS.perMinute)) return say(i, ["Too many lines in one minute.", "Take a breath and try again shortly."], { end: true });
      await recordAttempt(d.store, userOf(i)!, { cardId: item.cardId, kind: item.kind, target: item.fr, heard, speechEndAt: Number.isFinite(ts) ? ts : now() }, now());
      log({ event: "alexa.attempt", kind: item.kind, caught: !!heard });
      const next = items[idx + 1] ?? null;
      const saved = (s.saved ?? 0) + 1;
      if (!next) {
        setSession(i, {});
        return say(i, T.drillSaved(null, idx, items.length, !!heard), { end: true });
      }
      setSession(i, { ...s, i: idx + 1, saved });
      return say(i, T.drillSaved(next, idx + 1, items.length, !!heard), { reprompt: T.REPROMPT_DRILL });
    },
  };

  const Next: RequestHandler = {
    canHandle: (i) => isIntent(i, "AMAZON.NextIntent") && !!session(i).mode,
    async handle(i) {
      const s = session(i);
      const idx = (s.i ?? 0) + 1;
      if (s.mode === "lessons") {
        const { packets } = await data(i);
        const byId = new Map(packets.map((p) => [p.id, p]));
        const list = (s.keys ?? []).map((k) => byId.get(k)).filter((p): p is NonNullable<typeof p> => !!p);
        if (idx >= list.length) {
          setSession(i, {});
          return say(i, ["That's all of today's lessons.", "Say drill me to practise them."], { reprompt: T.REPROMPT_MENU });
        }
        setSession(i, { ...s, i: idx });
        return say(i, T.lesson(list[idx]!, idx, list.length), { reprompt: ["Say next, or drill me."] });
      }
      const { items } = await drillItems(i, s.keys);
      if (idx >= items.length) {
        setSession(i, {});
        return say(i, T.drillEnded(s.saved ?? 0), { end: true });
      }
      setSession(i, { ...s, i: idx });
      return say(i, T.drillPrompt(items[idx]!, idx, items.length), { reprompt: T.REPROMPT_DRILL });
    },
  };

  const Repeat: RequestHandler = {
    canHandle: (i) => isIntent(i, "AMAZON.RepeatIntent") && !!session(i).mode,
    async handle(i) {
      const s = session(i);
      const idx = s.i ?? 0;
      if (s.mode === "lessons") {
        const { packets } = await data(i);
        const byId = new Map(packets.map((p) => [p.id, p]));
        const list = (s.keys ?? []).map((k) => byId.get(k)).filter((p): p is NonNullable<typeof p> => !!p);
        if (list[idx]) return say(i, T.lesson(list[idx]!, idx, list.length), { reprompt: ["Say next, or drill me."] });
      } else {
        const { items } = await drillItems(i, s.keys);
        if (items[idx]) return say(i, ["Say after me:", { fr: items[idx]!.fr }], { reprompt: T.REPROMPT_DRILL });
      }
      setSession(i, {});
      return say(i, T.REPROMPT_MENU, { reprompt: T.REPROMPT_MENU });
    },
  };

  const HowDidIDo: RequestHandler = {
    canHandle: (i) => isIntent(i, "HowDidIDoIntent"),
    async handle(i) {
      const userId = userOf(i)!;
      const [profile, attempts] = await load(i, Promise.all([getProfile(d.store, userId), listAttempts(d.store, userId)]));
      const inDrill = session(i).mode === "drill";
      return say(i, T.howDidIDo(attempts[0], profile?.tz ?? "UTC"), inDrill ? { reprompt: T.REPROMPT_DRILL } : { reprompt: T.REPROMPT_MENU });
    },
  };

  const Habits: RequestHandler = {
    canHandle: (i) => isIntent(i, "HabitsIntent"),
    async handle(i) {
      const userId = userOf(i)!;
      const [profile, h] = await load(i, Promise.all([getProfile(d.store, userId), getHabits(d.store, userId, "fr")]));
      if (!synced(profile)) return say(i, T.NOTHING_SYNCED, { end: true });
      setSession(i, {});
      return say(i, T.habits(h?.data ?? null), { reprompt: T.REPROMPT_MENU });
    },
  };

  const LastRecap: RequestHandler = {
    canHandle: (i) => isIntent(i, "LastRecapIntent"),
    async handle(i) {
      const userId = userOf(i)!;
      const [profile, recaps] = await load(i, Promise.all([getProfile(d.store, userId), listRecaps(d.store, userId)]));
      if (!synced(profile)) return say(i, T.NOTHING_SYNCED, { end: true });
      setSession(i, {});
      return say(i, T.recap(recaps[0], profile?.tz ?? "UTC"), { reprompt: T.REPROMPT_MENU });
    },
  };

  const Help: RequestHandler = {
    canHandle: (i) => isIntent(i, "AMAZON.HelpIntent"),
    handle: (i) => say(i, T.HELP, { reprompt: T.REPROMPT_MENU }),
  };

  const Stop: RequestHandler = {
    canHandle: (i) => isIntent(i, "AMAZON.StopIntent", "AMAZON.CancelIntent", "AMAZON.NavigateHomeIntent"),
    handle: (i) => {
      const s = session(i);
      return say(i, s.mode === "drill" && s.saved ? T.drillEnded(s.saved) : T.BYE, { end: true });
    },
  };

  // Outside a drill: anything else (Fallback, a stray catch-all, Next or Repeat with nothing open).
  const Other: RequestHandler = {
    canHandle: () => true,
    handle: (i) => say(i, T.NOT_UNDERSTOOD, { reprompt: T.REPROMPT_MENU }),
  };

  return Alexa.SkillBuilders.custom()
    .withSkillId(d.skillId)
    .withApiClient(new Alexa.DefaultApiClient())
    .addRequestInterceptors(linkInterceptor)
    .addRequestHandlers(SessionEnded, NotLinked, TooFast, Launch, TodaysLessons, DueReview, Drill, Attempt, Next, Repeat, HowDidIDo, Habits, LastRecap, Help, Stop, Other)
    .addErrorHandlers({
      canHandle: () => true,
      handle: (i, e) => {
        log({ event: "alexa.error", error: e.name, message: e.message.includes("skill id") || e.message.includes("SkillId") ? "wrong skill id" : undefined });
        return say(i, T.ERROR, { end: true });
      },
    })
    .withCustomUserAgent("spee-connector/alexa");
}

/** The request type and intent, for logs (never slot values or tokens). */
export function describe(env: RequestEnvelope): Record<string, unknown> {
  const type = env.request.type;
  return { type, intent: type === "IntentRequest" ? (env.request as { intent?: { name?: string } }).intent?.name : undefined };
}

export { plain };
