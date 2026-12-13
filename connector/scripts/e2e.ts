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
// 5. delete-my-data for both, account included, and checks the data and sign-ins are gone.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { AdminCreateUserCommand, AdminGetUserCommand, AdminSetUserPasswordCommand, CognitoIdentityProviderClient } from "@aws-sdk/client-cognito-identity-provider";
import { DynamoDBClient, QueryCommand } from "@aws-sdk/client-dynamodb";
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
async function signIn(email: string, password: string, client: "hub" | "chatgpt") {
  const pkce = newPkce();
  const clientId = client === "hub" ? "spee-hub" : CHATGPT_CLIENT;
  const redirectUri = client === "hub" ? "http://127.0.0.1:53682/callback" : CHATGPT_REDIRECT;
  const resource = `${API}/${client === "hub" ? "sync" : "mcp"}`;
  const state = randomBytes(8).toString("hex");
  const q = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirectUri, code_challenge: pkce.challenge, code_challenge_method: "S256", state, resource, scope: client === "hub" ? "spee:sync offline_access" : "spee:read offline_access" });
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
  const t = await fetch(`${API}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", client_id: clientId, code: back.searchParams.get("code")!, redirect_uri: redirectUri, code_verifier: pkce.verifier, resource }) });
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
  // If a delete failed, the synthetic accounts stay so the next run can delete their data through the connector.

  console.log("\nSample tool output (learner A, synthetic):");
  for (const n of ["todays_french_lessons", "habit_trends", "sync_status"]) console.log(`\n${n}\n${samples[n]}`);
  console.log(`\n${failures ? `${failures} check(s) FAILED` : "All checks passed."}`);
  process.exit(failures ? 1 : 0);
}

main().catch(async (e: Error) => {
  console.error(`e2e: ${e.message}`);
  process.exit(1);
});
