# Spee connector for ChatGPT

Ask ChatGPT about your own Spee practice: today's French lesson packets, what is due for review, your last conversation recap, your habits this week against your usual, your drills, and the before/after check. The connector is a remote MCP server on AWS. It only reads, and it only ever shows the signed-in learner their own data.

```
your Mac                                   AWS (us-east-1, stack SpeeConnector)                     ChatGPT
Spee hub ──npm run connector:sync──▶ API Gateway ─▶ Lambda (sync API, OAuth, MCP) ─▶ DynamoDB      ◀── /mcp, read-only tools
            (your derived data only)                      │
                                                          └─▶ Cognito (your sign-in page)
```

## What ChatGPT can ask

| Tool | Returns |
| --- | --- |
| `todays_french_lessons` | The lesson packets for a day (default today): your line, the suggested French, words, the structure to notice, the line to say. Context lines only if you turned that setting on. |
| `lessons_due_for_review` | Lesson packets and drills due today or overdue, the oldest at the top. |
| `last_session_recap` | Your most recent conversation recap: setting, headline, habits against your usual, pace, one of your own lines said plainly. |
| `habit_trends` | This week's habit rates in English or French against your usual, with how many words each rests on, and the usual per setting. |
| `drill_results` | Your drills: what you said, the target line, box, next due date, passes and fails. |
| `before_after_check` | The pre-registered before/after check: practised habits against habits left alone. A small pilot, not proof. |
| `sync_status` | When you last synced, what the connector holds, and whether context lines are on. |

Every answer is short plain text and ends with when the data was synced, and "SYNTHETIC DEMO DATA" when it came from the demo hub.

## Set up (once)

1. Deploy, from the repo root (needs the AWS CLI and the `hackathon-1` profile, or set `AWS_PROFILE`):

   ```bash
   bash connector/scripts/connector-aws.sh up
   ```

   It prints the MCP URL, for example `https://abc123.execute-api.us-east-1.amazonaws.com/mcp`. `status` prints it again later.

2. Create your sign-in. Cognito emails you a temporary password; signing in with it asks for a new one:

   ```bash
   bash connector/scripts/connector-aws.sh add-user you@example.com
   ```

3. Connect the hub and sync (the hub must be running, `npm run hub`):

   ```bash
   npm run connector:sync -- --login https://abc123.execute-api.us-east-1.amazonaws.com/mcp
   npm run connector:sync
   ```

   `--login` opens the sign-in page in your browser and saves a refresh token in `real/connector/sign-in.json` (gitignored, readable only by you). `--watch` keeps syncing whenever your data changes (it checks every 15 minutes; `--watch 5` checks every 5). `--dry-run` shows what would be sent, as counts.

4. Add it in ChatGPT: open chatgpt.com/plugins, choose Add, paste the MCP URL, and sign in on the Spee page that opens.

## What is stored, where, and for how long

Everything lives in one DynamoDB table in your AWS account (us-east-1), under your own opaque learner id. The connector never stores your email; Cognito keeps it for signing in.

| What | Comes from | Kept |
| --- | --- | --- |
| Habit rates and the before/after check (counts and rates, no text) | `/api/stats`, `/api/settings`, `/api/transfer` | replaced on each sync; deleted 180 days after the latest sync |
| Conversation recaps (headline, narration, rates, one of your own lines and its plain version) | `/api/recaps` | 180 days after the conversation |
| Drills (your line and the target line) | `/api/deck` | replaced on each sync; 180 days after it |
| French lesson packets (your line, the French, words, structure) | `/api/lessons` | 180 days after the day you said the line |
| Packet context lines (at most 4 lines by other people per packet, already scrubbed by the hub) | only when the hub's "conversation context" setting is on | the setting's days (30 at most) after the day of the line, stored apart from the packet |
| Your profile (time zone, last sync time, the context setting) | each sync | until you delete your data |
| Sign-in tokens (stored only as SHA-256 hashes) | sign-in | access 1 hour, refresh 30 days (each refresh replaces it) |
| Request logs (method, path, status, time; never tokens or your text) | CloudWatch Logs | 7 days |

Never sent: raw Bee transcripts, audio, other people's lines (apart from context lines with the setting on), or anything the hub does not already show you. `--my-lines-only` drops context lines even when the setting is on. Expired items stop being served at once; DynamoDB removes them within a few days.

## Delete your data

```bash
npm run connector:sync -- --delete-my-data                  # every item and every token the connector holds for you
npm run connector:sync -- --delete-my-data --and-account    # and your Cognito sign-in
```

ChatGPT's access ends with it. `bash connector/scripts/connector-aws.sh down` removes the whole connector: the API (and so its URL), every sign-in and all data.

## How sign-in works

ChatGPT needs OAuth 2.1 with PKCE, protected resource metadata (RFC 9728), and either a client metadata document or dynamic registration. Cognito alone offers none of the last three, so the Lambda is a small authorization server that uses Cognito's hosted page to sign you in:

- ChatGPT is recognised by its published client document (`https://chatgpt.com/oauth/client.json`), fetched and checked by the connector. Dynamic client registration is off (`DCR=on bash connector/scripts/connector-aws.sh up` turns it on, limited to ChatGPT's callback URLs).
- The hub is the public client `spee-hub`, with a loopback redirect on your machine.
- ChatGPT gets read-only tokens for `/mcp`; the hub gets sync tokens for `/sync/v1`. Neither works on the other.
- Every authorization response carries `iss` (RFC 9207), codes last 2 minutes and work once, refresh tokens rotate, and no client secret exists anywhere.
- Cognito accounts are created by you (`add-user`); nobody can sign up.
- Rate limits: API Gateway caps the endpoint at 10 requests a second (bursts of 20), and the Lambda allows each learner 60 tool calls and 20 syncs a minute.

## Cost

Everything bills per request, so an idle connector costs about nothing. For one learner, about $0.00 to $0.05 a month; for 100 learners syncing every 15 minutes and asking a few questions a day, about $0.50 a month (API Gateway HTTP API, DynamoDB on demand, Lambda and Cognito Lite within their free tiers or near them). `up` adds an alert-only AWS budget of $5 a month on the `project=spee-connector` tag.

## Develop

```bash
npm --prefix connector install
npm --prefix connector test          # OAuth, per-user isolation, tools, sync validation (in memory)
npm --prefix connector run typecheck
npm --prefix connector run synth     # the CloudFormation template
npm run hub -- --demo --fixture-v2 --port 8795 &
npm --prefix connector run e2e -- --hub http://127.0.0.1:8795   # against the deployed stack, synthetic learners only
```

Layout: `src/shared/types.ts` (the payload both sides share), `src/server/` (Lambda: `app.ts` routes, `oauth.ts`, `tools.ts`, `data.ts`, `store.ts`, `schema.ts`), `infra/` (CDK), `scripts/connector-aws.sh` (`status`, `diff`, `up`, `down`, `add-user`), and the hub's side in `src/sync/` at the repo root.
