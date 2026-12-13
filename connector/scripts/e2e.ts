// End-to-end check against the deployed connector, with synthetic learners only.
//
//   npm --prefix connector run e2e -- --hub http://127.0.0.1:8795
//
// Needs: the SpeeConnector stack deployed (AWS_PROFILE=hackathon-1), and a DEMO hub running
// (`npm run hub -- --demo --port 8795`): its data is synthetic.
//
// 1. Creates two synthetic learners in the Cognito pool (no email sent), with a fresh random password
//    held in memory only.
// 2. Signs each in through the real Cognito sign-in page (the form, scripted) for two clients: the
//    hub ("spee-hub", loopback redirect) and ChatGPT (its published client document, fetched by the
//    connector from chatgpt.com).
// 3. Learner A: the real sync CLI pushes the demo hub's data; then a synthetic payload with lesson
//    packets and context lines. Learner B: a different synthetic payload.
// 4. Calls every tool over MCP for both and checks neither ever sees the other's data.
// 5. Alexa: links both learners through the same sign-in as the Alexa app does (client "spee-alexa",
//    HTTP Basic with the client secret read from SSM in this process, never printed; PKCE), then
//    invokes the deployed Alexa skill function with Alexa request envelopes for every feature (the
//    function's IAM invoke, as the Alexa Skills Kit trigger does), checks isolation, saves drill
//    lines, and has each learner's hub pull and grade only its own. `--transcript` prints learner
//    A's session (lessons, then a drill) as Alexa would speak it.
// 6. delete-my-data for both, account included, and checks the data and sign-ins are gone.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { AdminCreateUserCommand, AdminGetUserCommand, AdminSetUserPasswordCommand, CognitoIdentityProviderClient } from "@aws-sdk/client-cognito-identity-provider";
import { DynamoDBClient, QueryCommand } from "@aws-sdk/client-dynamodb";
import { GetPolicyCommand, InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import { newPkce } from "../src/server/crypto.js";
import { TOOL_NAMES } from "../src/server/tools.js";
import { samplePayload } from "../test/helpers.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
process.env.AWS_PROFILE ??= "hackathon-1";
const REGION = "us-east-1";
const argv = process.argv.slice(2);
const hubUrl = argv[argv.indexOf("--hub") + 1] && argv.includes("--hub") ? argv[argv.indexOf("--hub") + 1]! : "http://127.0.0.1:8795";
const CHATGPT_CLIENT = "https://chatgpt.com/oauth/client.json";
const CHATGPT_REDIRECT = "https://chatgpt.com/connector_platform_oauth_redirect";

const out = (k: string) => execFileSync("aws", ["cloudformation", "describe-stacks", "--region", REGION, "--stack-name", "SpeeConnector", "--query", `Stacks[0].Outputs[?OutputKey=='${k}'].OutputValue`, "--output", "text"], { encoding: "utf8" }).trim();
const API = out("ApiUrl");
const POOL = out("UserPoolId");
const TABLE = out("TableName");
const cog = new CognitoIdentityProviderClient({ region: REGION });
const ddb = new DynamoDBClient({ region: REGION });
const lambda = new LambdaClient({ region: REGION });
const ALEXA_FN = out("AlexaFunctionName");
const SKILL_ID = out("AlexaSkillId");
const ALEXA_REDIRECT = "https://pitangui.amazon.com/api/skill/link/M2SPEEE2E01";
const showTranscript = argv.includes("--transcript");
let alexaSecret: string | null = null; // read from SSM when the Alexa client signs in; never printed
const secret = async () => (alexaSecret ??= (await new SSMClient({ region: REGION }).send(new GetParameterCommand({ Name: "/spee-connector/alexa/client-secret", WithDecryption: true }))).Parameter!.Value!);
const basic = async () => `Basic ${Buffer.from(`spee-alexa:${encodeURIComponent(await secret())}`).toString("base64")}`;
const itemsOf = async (userId: string) => (await ddb.send(new QueryCommand({ TableName: TABLE, KeyConditionExpression: "pk = :p", ExpressionAttributeValues: { ":p": { S: `USER#${userId}` } }, Select: "COUNT", ConsistentRead: true }))).Count ?? 0;

let failures = 0;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${what}`);
  if (!ok) failures++;
};

// Cookies for the Cognito sign-in page.
class Jar {
  private c = new Map<string, string>();
  take(r: Response) {
    for (const h of r.headers.getSetCookie()) {
      const [kv] = h.split(";");
      const i = kv!.indexOf("=");
      this.c.set(kv!.slice(0, i).trim(), kv!.slice(i + 1));
    }
  }
  header = () => [...this.c].map(([k, v]) => `${k}=${v}`).join("; ");
}

async function ensureUser(email: string): Promise<string> {
  const password = `Sp-${randomBytes(18).toString("base64url")}9a`;
  try {
    await cog.send(new AdminGetUserCommand({ UserPoolId: POOL, Username: email }));
  } catch {
    await cog.send(new AdminCreateUserCommand({ UserPoolId: POOL, Username: email, MessageAction: "SUPPRESS", UserAttributes: [{ Name: "email", Value: email }, { Name: "email_verified", Value: "true" }] }));
  }
  await cog.send(new AdminSetUserPasswordCommand({ UserPoolId: POOL, Username: email, Password: password, Permanent: true }));
  return password;
}

// The connector's /oauth/authorize, then the Cognito sign-in form, then the connector's callback.
async function signIn(email: string, password: string, client: "hub" | "chatgpt" | "alexa") {
  const pkce = newPkce();
  const clientId = client === "hub" ? "spee-hub" : client === "alexa" ? "spee-alexa" : CHATGPT_CLIENT;
  const redirectUri = client === "hub" ? "http://127.0.0.1:53682/callback" : client === "alexa" ? ALEXA_REDIRECT : CHATGPT_REDIRECT;
  const resource = client === "alexa" ? null : `${API}/${client === "hub" ? "sync" : "mcp"}`; // Alexa sends no resource
  const state = randomBytes(8).toString("hex");
  const scope = client === "hub" ? "spee:sync offline_access" : client === "alexa" ? "spee:alexa" : "spee:read offline_access";
  const q = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirectUri, code_challenge: pkce.challenge, code_challenge_method: "S256", state, scope, ...(resource ? { resource } : {}) });
  const a = await fetch(`${API}/oauth/authorize?${q}`, { redirect: "manual" });
  if (a.status !== 302) throw new Error(`authorize ${a.status}: ${await a.text()}`);
  const jar = new Jar();
  let url = a.headers.get("location")!;
  // Cognito: /oauth2/authorize redirects to /login, which serves the form with a CSRF token.
  for (let i = 0; i < 4; i++) {
    const r = await fetch(url, { redirect: "manual", headers: { cookie: jar.header() } });
    jar.take(r);
    if (r.status >= 300 && r.status < 400) {
      url = new URL(r.headers.get("location")!, url).toString();
      continue;
    }
    const html = await r.text();
    const csrf = /name="_csrf"\s+value="([^"]+)"/.exec(html)?.[1];
    if (!csrf) throw new Error(`no sign-in form at ${new URL(url).pathname} (HTTP ${r.status})`);
    const post = await fetch(url, { method: "POST", redirect: "manual", headers: { cookie: jar.header(), "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ _csrf: csrf, username: email, password, signInSubmitButton: "Sign in" }) });
    if (post.status !== 302) throw new Error(`Cognito sign-in answered ${post.status}`);
    url = post.headers.get("location")!;
    break;
  }
  if (!url.startsWith(`${API}/oauth/callback`)) throw new Error(`Cognito did not return to the connector: ${new URL(url).origin}`);
  const cb = await fetch(url, { redirect: "manual" });
  if (cb.status !== 302) throw new Error(`callback ${cb.status}: ${await cb.text()}`);
  const back = new URL(cb.headers.get("location")!);
  check(back.origin + back.pathname === redirectUri && back.searchParams.get("iss") === API && back.searchParams.get("state") === state, `${client} sign-in for ${email.split("@")[0]} returns code, state and iss to the client's redirect`);
  const code = back.searchParams.get("code")!;
  if (client === "alexa") {
    // what Alexa's token request looks like: HTTP Basic, no client_id or resource in the body
    const form = { grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: pkce.verifier };
    const wrong = await fetch(`${API}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${Buffer.from("spee-alexa:not-the-secret").toString("base64")}` }, body: new URLSearchParams(form) });
    check(wrong.status === 401, "the Alexa token request with a wrong client secret is refused (401)");
    const t0 = Date.now();
    const t = await fetch(`${API}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", authorization: await basic() }, body: new URLSearchParams(form) });
    const ms = Date.now() - t0;
    const body = (await t.json()) as { access_token: string; refresh_token: string; scope: string };
    if (t.status !== 200) throw new Error(`alexa token ${t.status}: ${JSON.stringify(body).slice(0, 200)}`);
    check(body.scope === "spee:alexa" && !!body.refresh_token, `the Alexa token request (HTTP Basic, PKCE) returns an Alexa-only token and a refresh token, in ${ms} ms (Alexa allows 4.5 s)`);
    return body;
  }
  const t = await fetch(`${API}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", client_id: clientId, code, redirect_uri: redirectUri, code_verifier: pkce.verifier, resource: resource! }) });
  const body = (await t.json()) as { access_token: string; refresh_token: string; scope: string };
  if (t.status !== 200) throw new Error(`token ${t.status}: ${JSON.stringify(body)}`);
  return body;
}

let id = 0;
async function rpc(token: string, method: string, params: Record<string, unknown> = {}) {
  const r = await fetch(`${API}/mcp`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) });
  return { status: r.status, body: r.status === 200 ? ((await r.json()) as any) : null };
}
const tool = async (token: string, name: string, args: Record<string, unknown> = {}) => ((await rpc(token, "tools/call", { name, arguments: args })).body?.result?.content?.[0]?.text as string) ?? "";
const push = async (token: string, p: unknown) => (await fetch(`${API}/sync/v1`, { method: "PUT", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(p) })).json() as Promise<any>;

// One Alexa request envelope, as the Alexa service sends it to the skill's Lambda.
function envelope(o: { token?: string; intent?: string; slot?: string; attrs?: Record<string, unknown>; skill?: string; type?: string }) {
  const type = o.type ?? (o.intent ? "IntentRequest" : "LaunchRequest");
  const app = { applicationId: o.skill ?? SKILL_ID };
  const user = { userId: "amzn1.ask.account.E2E", ...(o.token ? { accessToken: o.token } : {}) };
  return {
    version: "1.0",
    session: { new: !o.intent, sessionId: "amzn1.echo-api.session.e2e", application: app, attributes: o.attrs ?? {}, user },
    context: { System: { application: app, user, device: { deviceId: "e2e-device", supportedInterfaces: {} }, apiEndpoint: "https://api.amazonalexa.com" } },
    request: { type, requestId: `amzn1.echo-api.request.${randomBytes(6).toString("hex")}`, timestamp: new Date().toISOString(), locale: "en-CA", ...(o.intent ? { intent: { name: o.intent, confirmationStatus: "NONE", slots: o.slot !== undefined ? { attempt: { name: "attempt", value: o.slot, confirmationStatus: "NONE" } } : {} } } : {}) },
  };
}
const spokenOf = (ssml: string) => ssml.replace(/<voice[^>]*><lang[^>]*>(.*?)<\/lang><\/voice>/g, '"$1"').replace(/<[^>]+>/g, "").replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").trim();
async function alexa(e: ReturnType<typeof envelope>) {
  const t0 = Date.now();
  const r = await lambda.send(new InvokeCommand({ FunctionName: ALEXA_FN, Payload: Buffer.from(JSON.stringify(e)) }));
  const ms = Date.now() - t0;
  const body = JSON.parse(Buffer.from(r.Payload ?? new Uint8Array()).toString() || "{}");
  const ssml = body.response?.outputSpeech?.ssml ?? "";
  return { error: r.FunctionError ?? null, ms, ssml, text: spokenOf(ssml), attrs: body.sessionAttributes ?? {}, card: body.response?.card?.type ?? null, end: body.response?.shouldEndSession };
}
const torontoDate = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

async function main() {
  console.log(`Connector ${API}\nDemo hub ${hubUrl}\n`);
  const hubAlive = await fetch(`${hubUrl}/api/stats`).then((r) => r.ok).catch(() => false);
  if (!hubAlive) throw new Error(`no demo hub at ${hubUrl}: start one with npm run hub -- --demo --port 8795`);

  const A = "spee-e2e-a@example.com";
  const B = "spee-e2e-b@example.com";
  const pwA = await ensureUser(A);
  const pwB = await ensureUser(B);

  const unauth = await fetch(`${API}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  check(unauth.status === 401 && (unauth.headers.get("www-authenticate") ?? "").includes("resource_metadata="), "MCP without a token answers 401 with the metadata challenge");

  const hubA = await signIn(A, pwA, "hub");
  const gptA = await signIn(A, pwA, "chatgpt");
  const hubB = await signIn(B, pwB, "hub");
  const gptB = await signIn(B, pwB, "chatgpt");
  check(gptA.scope.includes("spee:read") && !gptA.scope.includes("spee:sync"), "ChatGPT's token is read-only");

  // A: the real CLI, with A's hub sign-in in a temporary token file.
  const dir = mkdtempSync(join(tmpdir(), "spee-e2e-"));
  const tokenFile = join(dir, "sign-in.json");
  execFileSync("node", ["-e", `require("fs").writeFileSync(${JSON.stringify(tokenFile)}, JSON.stringify({url:${JSON.stringify(API)},refreshToken:${JSON.stringify(hubA.refresh_token)},savedAt:new Date().toISOString()}), {mode:0o600})`]);
  const cli = spawnSync("npx", ["tsx", "src/sync/cli.ts", "--token-file", tokenFile, "--hub", hubUrl], { cwd: ROOT, encoding: "utf8" });
  console.log(cli.stdout.trim().split("\n").map((l) => `      cli: ${l}`).join("\n"));
  check(cli.status === 0 && /synced \(SYNTHETIC/.test(cli.stdout), "the sync CLI pushes the demo hub's data for learner A");
  const st = spawnSync("npx", ["tsx", "src/sync/cli.ts", "--token-file", tokenFile, "--status"], { cwd: ROOT, encoding: "utf8" });
  const status = JSON.parse(st.stdout || "{}");
  check(status.counts?.recaps > 0 && status.counts?.drills > 0, `the connector holds A's demo recaps (${status.counts?.recaps}) and drills (${status.counts?.drills})`);
  const recapFromHub = await tool(gptA.access_token, "last_session_recap");
  check(recapFromHub.includes("SYNTHETIC DEMO DATA") && recapFromHub.includes("Last conversation"), "ChatGPT's view of A shows the demo hub's last recap, labelled synthetic");
  rmSync(dir, { recursive: true, force: true });

  // Then lesson packets with context lines (setting on) for A, and different data for B.
  const pa = await push(hubA.access_token, samplePayload("ALPHA", { settings: { conversationContext: true, contextDays: 7 } }));
  const pb = await push(hubB.access_token, samplePayload("BRAVO"));
  check(pa.ok && pa.droppedContextLines === 0 && pb.ok && pb.droppedContextLines === 1, "context lines are kept only for the learner whose setting is on");

  const list = await rpc(gptA.access_token, "tools/list");
  const tools = (list.body?.result?.tools ?? []) as { name: string; annotations?: { readOnlyHint?: boolean } }[];
  check(tools.length === TOOL_NAMES.length && tools.every((t) => t.annotations?.readOnlyHint === true), `tools/list shows ${tools.length} tools, all read-only`);

  const samples: Record<string, string> = {};
  for (const name of TOOL_NAMES) {
    const a = await tool(gptA.access_token, name);
    const b = await tool(gptB.access_token, name);
    samples[name] = a;
    check(a.length > 0 && b.length > 0 && !a.includes("BRAVO") && !b.includes("ALPHA"), `${name}: each learner sees only their own data`);
  }
  check(samples.todays_french_lessons!.includes("ALPHA") && samples.todays_french_lessons!.includes("Context, a friend said"), "A's lesson packet shows its context line");
  check(!(await tool(gptB.access_token, "todays_french_lessons")).includes("Context"), "B's packet has no context line (setting off)");
  check((await rpc(hubA.access_token, "tools/list")).status === 401, "a hub (sync) token cannot call the ChatGPT tools");
  check((await fetch(`${API}/sync/v1`, { method: "PUT", headers: { authorization: `Bearer ${gptA.access_token}`, "content-type": "application/json" }, body: "{}" })).status === 401, "a ChatGPT token cannot push data");

  // Alexa: account linking and every feature, against the deployed skill function.
  const today = torontoDate();
  const alexaPayload = (tag: string) =>
    samplePayload(tag, {
      generatedAt: new Date().toISOString(),
      habits: {
        ...samplePayload(tag).habits,
        fr: { lang: "fr", from: today, to: today, words: 900, minWords: 400, usualLabel: "your usual in French class", usualWords: 3000, paceWpm: 96, rows: [{ key: "fr:fillers", label: "French fillers", count: 20, per100: 2.2, usualPer100: 3.4, compare: "lower" }], bySetting: [], note: null },
      },
      packets: [
        { id: `pkt_${tag}1`, cardId: `card_${tag}fr1`, date: today, source: { text: `I have to pick up oat milk after work ${tag}`, lang: "en" }, french: "Je dois acheter du lait d'avoine après le travail.", vocabulary: [{ fr: "le lait d'avoine", en: "oat milk" }], drill: "Je dois acheter du lait d'avoine.", due: today, suggestion: true },
        { id: `pkt_${tag}2`, cardId: `card_${tag}fr2`, date: today, source: { text: `The bus was late again this morning ${tag}`, lang: "en" }, french: "Le bus était encore en retard ce matin.", vocabulary: [{ fr: "en retard", en: "late" }], drill: "Le bus était encore en retard.", suggestion: true },
      ],
      drills: { cards: [{ id: `card_${tag}fr9`, lang: "fr", habit: "French fillers", said: `euh on se voit euh samedi ${tag}`, target: "On se voit samedi.", box: 1, due: today, passes: 0, fails: 1 }], practice: null },
    });
  const qa = await push(hubA.access_token, alexaPayload("ALPHA"));
  const qb = await push(hubB.access_token, alexaPayload("BRAVO"));
  check(qa.ok && qb.ok, "pushed French lessons with drill cards for both learners");
  const policy = await lambda.send(new GetPolicyCommand({ FunctionName: ALEXA_FN })).then((p) => p.Policy ?? "").catch((e: Error) => (e.name === "ResourceNotFoundException" ? "" : `error ${e.name}`));
  check(SKILL_ID.endsWith("000000000000") ? policy === "" : policy.includes("alexa-appkit.amazon.com") && policy.includes(SKILL_ID), SKILL_ID.endsWith("000000000000") ? "no skill recorded yet: the Alexa function has no trigger, so only IAM callers can invoke it" : "the Alexa Skills Kit trigger names only this skill id");
  const alexaA = await signIn(A, pwA, "alexa");
  const alexaB = await signIn(B, pwB, "alexa");
  const refreshed = await fetch(`${API}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", authorization: await basic() }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: alexaA.refresh_token }) });
  const rA = (await refreshed.json()) as { access_token: string; refresh_token: string };
  check(refreshed.status === 200 && !!rA.refresh_token && rA.refresh_token !== alexaA.refresh_token, "Alexa's refresh (HTTP Basic) rotates the refresh token");
  const tokA = rA.access_token;
  check((await rpc(tokA, "tools/list")).status === 401, "an Alexa token cannot call the ChatGPT tools");
  check((await fetch(`${API}/sync/v1`, { headers: { authorization: `Bearer ${tokA}` } })).status === 401, "an Alexa token cannot read or push sync data");

  const unlinked = await alexa(envelope({}));
  check(unlinked.card === "LinkAccount" && unlinked.text.includes("link your Spee account"), "an unlinked request gets the link-account card");
  const notAlexa = await alexa(envelope({ token: gptA.access_token }));
  check(notAlexa.card === "LinkAccount", "a ChatGPT token sent to the skill is treated as not linked");
  const otherSkill = await alexa(envelope({ token: tokA, skill: "amzn1.ask.skill.99999999-0000-4000-8000-000000000000" }));
  check(!!otherSkill.error || otherSkill.text.includes("went wrong"), "a request for another skill id is refused");

  const transcript: string[] = [];
  const say = (who: string, line: string) => transcript.push(`${who}: ${line}`);
  const turn = async (label: string, tok: string, o: Parameters<typeof envelope>[0], user: string) => {
    const r = await alexa(envelope({ token: tok, ...o }));
    if (tok === tokA) say("Learner", user), say("Alexa", `${r.text}  [${r.ms} ms]`);
    return r;
  };
  const launch = await turn("launch", tokA, {}, "Alexa, open spee french");
  check(launch.text.startsWith("Spee French: 2 lessons today") && launch.text.includes("demo data"), "Launch: today's counts, labelled as demo data");
  const l1 = await turn("lessons", tokA, { intent: "TodaysLessonsIntent" }, "today's lessons");
  check(l1.text.includes("Lesson 1 of 2") && l1.ssml.includes('xml:lang="fr-FR"') && l1.text.includes("ALPHA"), "Today's lessons: lesson 1 of 2, the French in a French voice");
  const l2 = await turn("next", tokA, { intent: "AMAZON.NextIntent", attrs: l1.attrs }, "next");
  check(l2.text.includes("Lesson 2 of 2"), "Next: lesson 2 of 2");
  const due = await turn("due", tokA, { intent: "DueReviewIntent" }, "what's due");
  check(/reviews? (is|are) due/.test(due.text), "What's due: the reviews due");
  const d0 = await turn("drill", tokA, { intent: "DrillIntent" }, "drill me");
  check(d0.text.startsWith("Drill, ") && d0.attrs.mode === "drill" && !JSON.stringify(d0.attrs).includes("samedi"), "Drill: Alexa says the opening French line; session attributes hold keys only");
  const d1 = await turn("attempt", tokA, { intent: "AttemptIntent", slot: "je dois acheter du lait", attrs: d0.attrs }, "je dois acheter du lait d'avoine");
  check(d1.text.startsWith("Saved for Bee to grade."), "Attempt: the line is saved for Bee to grade, and the next line follows");
  const d2 = await turn("fallback", tokA, { intent: "AMAZON.FallbackIntent", attrs: d1.attrs }, "on se voit samedi  (Alexa's English model maps no words)");
  check(d2.text.includes("saved for Bee to grade"), "French Alexa could not map to words (Fallback) is still saved for Bee");
  const d3 = await turn("stop", tokA, { intent: "AMAZON.StopIntent", attrs: d2.attrs }, "stop");
  const how = await turn("how", tokA, { intent: "HowDidIDoIntent" }, "how did I do");
  check(how.text.startsWith("Bee hasn't graded your line"), "How did I do (before the hub syncs): not graded yet, said plainly");
  const habits = await turn("habits", tokA, { intent: "HabitsIntent" }, "my habits");
  check(habits.text.startsWith("This week in French") && habits.text.includes("French fillers"), "My habits: this week's French habits against the usual");
  const recap = await turn("recap", tokA, { intent: "LastRecapIntent" }, "my last recap");
  check(recap.text.startsWith("Your last conversation") && recap.text.includes("ALPHA"), "My last recap: the last conversation in two sentences");
  void d3;

  for (const intent of ["TodaysLessonsIntent", "DueReviewIntent", "DrillIntent", "HabitsIntent", "LastRecapIntent", "HowDidIDoIntent"]) {
    const b = await alexa(envelope({ token: alexaB.access_token, intent }));
    check(!b.text.includes("ALPHA") && !b.error, `${intent}: learner B hears only B's data`);
  }
  const bDrill = await alexa(envelope({ token: alexaB.access_token, intent: "DrillIntent" }));
  await alexa(envelope({ token: alexaB.access_token, intent: "AttemptIntent", slot: "on se voit", attrs: bDrill.attrs }));

  // Each hub pulls only its own learner's drill lines, and grades them.
  const pullOf = async (t: string) => ((await (await fetch(`${API}/sync/v1/attempts`, { headers: { authorization: `Bearer ${t}` } })).json()) as { attempts: { id: string; target: string; cardId: string | null }[] }).attempts;
  const attA = await pullOf(hubA.access_token);
  const attB = await pullOf(hubB.access_token);
  check(attA.length === 2 && attB.length === 1 && attA.every((x) => x.cardId?.startsWith("card_ALPHA")) && attB.every((x) => x.cardId?.startsWith("card_BRAVO")), `each hub pulls only its learner's drill lines (A ${attA.length}, B ${attB.length})`);
  const postR = (t: string, results: unknown[]) => fetch(`${API}/sync/v1/attempts/results`, { method: "POST", headers: { authorization: `Bearer ${t}`, "content-type": "application/json" }, body: JSON.stringify({ results }) }).then((r) => r.json() as Promise<{ saved: number; unknown: number }>);
  const cross = await postR(hubB.access_token, [{ id: attA[0]!.id, status: "passed", gradedAt: new Date().toISOString() }]);
  check(cross.saved === 0 && cross.unknown === 1, "B's hub cannot grade A's drill line");
  const newest = attA[attA.length - 1]!; // the last line said
  const own = await postR(hubA.access_token, attA.map((x) => ({ id: x.id, status: x.id === newest.id ? "passed" : "not checked", ...(x.id === newest.id ? {} : { reason: "Bee had no line of yours matching it in the conversations around that time" }), gradedAt: new Date().toISOString() })));
  check(own.saved === 2, "A's hub posts Bee's verdicts for A's lines");
  // B's hub: the real sync CLI grades B's line through the demo hub. The demo hub has no card with
  // that id, so Bee cannot check it: the verdict comes back "not checked", never a pass.
  const dirB = mkdtempSync(join(tmpdir(), "spee-e2e-"));
  const fileB = join(dirB, "sign-in.json");
  execFileSync("node", ["-e", `require("fs").writeFileSync(${JSON.stringify(fileB)}, JSON.stringify({url:${JSON.stringify(API)},refreshToken:${JSON.stringify(hubB.refresh_token)},savedAt:new Date().toISOString()}), {mode:0o600})`]);
  const cliB = spawnSync("npx", ["tsx", "src/sync/cli.ts", "--token-file", fileB, "--hub", hubUrl], { cwd: ROOT, encoding: "utf8" });
  rmSync(dirB, { recursive: true, force: true });
  console.log(cliB.stdout.trim().split("\n").map((l) => `      cli: ${l}`).join("\n"));
  check(cliB.status === 0 && /Alexa drill lines: 1 graded by Bee \(0 passed, 0 not yet, 1 not checked\)/.test(cliB.stdout), "the real sync CLI hands B's Alexa line to the hub and posts the verdict (not checked: no such card on the demo hub)");
  const bHow = await alexa(envelope({ token: alexaB.access_token, intent: "HowDidIDoIntent" }));
  check(bHow.text.startsWith("Bee couldn't check your line") && bHow.text.includes("no longer on your hub") && bHow.text.endsWith("so it doesn't count."), "B's how did I do: not checked, so it doesn't count");
  const after = await turn("how2", tokA, { intent: "HowDidIDoIntent" }, "how did I do");
  check(after.text.startsWith("Bee graded your line from") && after.text.includes("a pass"), "How did I do (after the hub's grade): Bee's verdict, labelled as Bee's");
  const slow = transcript.filter((l) => / \[(\d+) ms\]$/.test(l)).map((l) => Number(/ \[(\d+) ms\]$/.exec(l)![1]));
  check(Math.max(...slow) < 6000, `every Alexa turn answered in under 6 s (slowest ${Math.max(...slow)} ms, cold start included)`);

  // delete-my-data, account included.
  const idOf = async (t: string) => ((await (await fetch(`${API}/sync/v1`, { headers: { authorization: `Bearer ${t}` } })).json()) as { userId: string }).userId;
  const idA = await idOf(hubA.access_token);
  const idB = await idOf(hubB.access_token);
  const delB = (await (await fetch(`${API}/sync/v1?account=true`, { method: "DELETE", headers: { authorization: `Bearer ${hubB.access_token}` } })).json()) as any;
  check(delB.ok && delB.deleted.account === true && delB.deleted.items > 0, `delete-my-data for B removed ${delB.deleted?.items} items, ${delB.deleted?.tokens} tokens and the account`);
  check((await rpc(gptB.access_token, "tools/list")).status === 401, "B's ChatGPT token stops working after the delete");
  check((await tool(gptA.access_token, "last_session_recap")).includes("ALPHA"), "A's data is untouched by B's delete");
  const goneB = await cog.send(new AdminGetUserCommand({ UserPoolId: POOL, Username: B })).then(() => false).catch(() => true);
  check(goneB, "B's Cognito sign-in is gone");
  const delA = (await (await fetch(`${API}/sync/v1?account=true`, { method: "DELETE", headers: { authorization: `Bearer ${hubA.access_token}` } })).json()) as any;
  check(delA.ok && delA.deleted.account === true && delA.deleted.items > 0, `delete-my-data for A removed ${delA.deleted?.items} items, ${delA.deleted?.tokens} tokens and the account`);
  check((await itemsOf(idA)) === 0 && (await itemsOf(idB)) === 0, "DynamoDB holds nothing for either learner afterwards (checked in the table)");
  check((await alexa(envelope({ token: tokA }))).card === "LinkAccount", "A's Alexa link stops working after the delete");
  // If a delete failed, the synthetic accounts stay so the next run can delete their data through the connector.

  if (showTranscript) console.log(`\nAlexa session, learner A (synthetic), as spoken by the deployed skill function:\n${transcript.map((l) => `  ${l}`).join("\n")}`);
  console.log("\nSample tool output (learner A, synthetic):");
  for (const n of ["todays_french_lessons", "habit_trends", "sync_status"]) console.log(`\n${n}\n${samples[n]}`);
  console.log(`\n${failures ? `${failures} check(s) FAILED` : "All checks passed."}`);
  process.exit(failures ? 1 : 0);
}

main().catch(async (e: Error) => {
  console.error(`e2e: ${e.message}`);
  process.exit(1);
});
