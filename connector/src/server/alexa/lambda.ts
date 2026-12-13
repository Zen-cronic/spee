// The Alexa skill's Lambda entry point. Alexa invokes it directly through an Alexa Skills Kit trigger
// whose permission names the skill id (EventSourceToken), so no other skill can call it; the ASK SDK
// checks the id again in code. It needs no public URL and no request-signature check: Lambda's IAM
// invocation replaces both. Logs are one JSON line per request with the request type, intent and
// time: never a token, a slot value or the learner's text.
import type { Context } from "aws-lambda";
import type { RequestEnvelope, ResponseEnvelope } from "ask-sdk-model";
import { configFromEnv } from "../config.js";
import { DynamoStore } from "../store.js";
import { buildSkill, describe } from "./skill.js";

const cfg = configFromEnv();
const log = (e: Record<string, unknown>) => console.log(JSON.stringify(e));
const skill = buildSkill({ cfg, store: new DynamoStore(cfg.tableName), skillId: process.env.ALEXA_SKILL_ID ?? "", log }).create();

export async function handler(event: RequestEnvelope, context: Context): Promise<ResponseEnvelope> {
  const t0 = Date.now();
  try {
    return await skill.invoke(event, context);
  } finally {
    log({ event: "alexa.request", ...describe(event), ms: Date.now() - t0 });
  }
}
