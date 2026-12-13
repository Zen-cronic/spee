# Spee connector for ChatGPT and Alexa

Ask ChatGPT about your own Spee practice: today's French lesson packets, what is due for review, your last conversation recap, your habits this week against your usual, your drills, and the before/after check. The connector is a remote MCP server on AWS. It only reads, and it only ever shows the signed-in learner their own data.

The same connector runs the **Spee French** Alexa skill, so an Echo or the Alexa app can read today's lessons and drill you even when your Mac is off. See [Alexa](#alexa).

```
your Mac                                   AWS (us-east-1, stack SpeeConnector)                     ChatGPT
Spee hub ──npm run connector:sync──▶ API Gateway ─▶ Lambda (sync API, OAuth, MCP) ─▶ DynamoDB      ◀── /mcp, read-only tools
            (your derived data only)                      │                             ▲
                                                          └─▶ Cognito (your sign-in page)│
                                                                                        │
                                       Alexa Skills Kit trigger ─▶ Lambda (Alexa skill) ─┘      ◀── Echo, Alexa app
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
| Alexa drill tries (which drill card, when you finished speaking, the words Alexa caught) | the Alexa skill | 7 days while waiting for Bee; once graded, the words are dropped and the verdict is kept 30 days |
| Sign-in tokens (stored only as SHA-256 hashes) | sign-in | access 1 hour, refresh 30 days, 90 for Alexa (each refresh replaces it) |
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
- Alexa account linking is the confidential client `spee-alexa` (see [Alexa](#alexa)): its client secret is the only one, kept in SSM Parameter Store as a SecureString and never in the repo or the stack.
- Every authorization response carries `iss` (RFC 9207), codes last 2 minutes and work once, and refresh tokens rotate.
- Cognito accounts are created by you (`add-user`); nobody can sign up.
- Rate limits: API Gateway caps the endpoint at 10 requests a second (bursts of 20), and the Lambda allows each learner 60 tool calls and 20 syncs a minute. The Alexa skill allows each learner 60 turns and 30 drill tries a minute, and its function at most 10 at once.

## Alexa

**Spee French** is a custom Alexa skill (invocation name "spee french", en-CA and en-US) built with the ASK SDK for Node.js. It answers from the data your hub last synced, so it works with your Mac off. Each answer is at most two sentences; the French is read in a French voice.

| Say | Alexa answers |
| --- | --- |
| "Alexa, open spee french" | how many lessons today and reviews due |
| "today's lessons", then "next" | each of today's lessons: your line, then the French |
| "what's due" | how many reviews are due and the oldest |
| "drill me" | a French line to say back; then the next, up to 5 |
| "how did I do" | Bee's grade for your last drill line, once your hub has synced it |
| "my habits" | this week's French habits against your usual |
| "my last recap" | your last conversation in two sentences |

### How it fits together

```
Echo / Alexa app ─▶ Alexa service ─▶ Lambda "AlexaSkill" (ASK SDK) ─▶ DynamoDB (your synced data, by learner id)
                         │                 │  checks the skill id         ▲
                         │                 └─ looks up the linked token ──┘ (hash only)
                         └─ account linking ─▶ /oauth/authorize, /oauth/token (this connector) ─▶ Cognito sign-in page
```

- **Endpoint:** a second Lambda in the same stack, invoked directly by an Alexa Skills Kit trigger whose permission names the skill id (`EventSourceToken`). No public URL and no request-signature code: Lambda's IAM invocation replaces both, and the ASK SDK's `withSkillId` checks the id again. Until a skill id is recorded, the function has no trigger at all.
- **Who you are:** Alexa sends the access token from account linking with every request. The skill looks it up (SHA-256 hash), requires the Alexa audience and the `spee:alexa` scope, and reads only that learner's items. ChatGPT and hub tokens do not work on the skill, and Alexa tokens do not work on `/mcp` or `/sync/v1`.
- **Slow reads:** if loading your data takes over 1.5 s (a cold start), the skill sends a progressive response ("One moment.") through the directive service before answering.
- **Session state** holds only positions and item keys, never your text. Logs hold the request type, intent and time, never slot values or tokens.

### Account linking

Authorization code grant with PKCE (S256), set up by `connector/scripts/alexa-skill.sh`:

1. In the Alexa app you enable Spee French and tap Link. Alexa opens `/oauth/authorize?client_id=spee-alexa&redirect_uri=https://pitangui.amazon.com/api/skill/link/<vendor id>&code_challenge=...&scope=spee:alexa`.
2. The connector checks the redirect is one of Alexa's (`pitangui.amazon.com`, `layla.amazon.com`, `alexa.amazon.co.jp`, pinned to your developer account's vendor id once known) and sends you to the Cognito sign-in page.
3. Back at `/oauth/callback`, the connector returns a one-time code (2 minutes) to Alexa's redirect, with `state` and `iss`.
4. Alexa calls `/oauth/token` with HTTP Basic (`spee-alexa` and the client secret) and the PKCE verifier. The connector answers in well under Alexa's 4.5 s with a 1-hour access token and a refresh token that lasts 90 days and rotates on each use.

The client secret is generated by `connector-aws.sh alexa-secret` straight into SSM Parameter Store (SecureString, AWS-managed key). The server Lambda reads it (cached 5 minutes); the setup script hands it to Alexa through a private 0600 file that is deleted at once. It is never printed, logged or committed.

### Drills and who grades them

Alexa's speech recognition runs in English for this skill, so it cannot judge French pronunciation or habits fairly. So Alexa never grades: it says "Saved for Bee to grade" and stores the try as pending (which drill card, when you finished speaking, and the few words Alexa caught, if any). On its next sync, your hub pulls those (`GET /sync/v1/attempts`), checks the Bee conversation from that time with one poll, grades Bee's own transcript exactly as for any drill, and posts back only the verdict: passed, not yet, or not checked, with a short reason (`POST /sync/v1/attempts/results`). Then "how did I do" reports Bee's grade, and says so. A line Bee did not record (Bee not linked to your phone, say) is "not checked", never a pass. Pending tries expire after 7 days; once graded, Alexa's words are dropped and the verdict is kept 30 days.

### What stays on your Mac

Raw Bee transcripts never leave your Mac: grading happens in the hub, and the connector receives only the verdict. Alexa reads only what the hub already synced for ChatGPT (lessons, due dates, habit rates, recaps). Delete-my-data removes the drill tries and ends the Alexa link too.

### Set it up

You need the ASK CLI signed in to your Amazon developer account (`npm install -g ask-cli`, then `ask configure`).

```bash
bash connector/scripts/alexa-skill.sh dry-run   # the plan, nothing changed
bash connector/scripts/alexa-skill.sh setup     # creates the development skill, adds its trigger, sets the model, account linking and testing
```

Then in the Alexa app: More, Skills & Games, Your Skills, Dev, Spee French, Enable, and sign in with your Spee account. Say "Alexa, open spee french". The skill stays in development (testing on your own devices); the script never submits or publishes it.

## Cost

Everything bills per request, so an idle connector costs about nothing. For one learner, about $0.00 to $0.05 a month; for 100 learners syncing every 15 minutes and asking a few questions a day, about $0.50 a month (API Gateway HTTP API, DynamoDB on demand, Lambda and Cognito Lite within their free tiers or near them). The Alexa skill adds no fixed cost (no API Gateway, a standard SSM parameter, the AWS-managed KMS key): for 100 learners at 10 Alexa turns a day, about 30,000 Lambda invocations and 200,000 DynamoDB reads and writes a month, roughly $0.10 before the free tier. `up` adds an alert-only AWS budget of $5 a month on the `project=spee-connector` tag.

## Develop

```bash
npm --prefix connector install
npm --prefix connector test          # OAuth, per-user isolation, tools, sync validation (in memory)
npm --prefix connector run typecheck
npm --prefix connector run synth     # the CloudFormation template
npm run hub -- --demo --fixture-v2 --port 8795 &
npm --prefix connector run e2e -- --hub http://127.0.0.1:8795   # against the deployed stack, synthetic learners only
npm --prefix connector run e2e -- --hub http://127.0.0.1:8795 --transcript   # also prints an Alexa session as spoken
```

The end-to-end run signs two synthetic learners in through the real Cognito page for the hub, ChatGPT and Alexa (HTTP Basic with the secret read from SSM in-process), invokes the deployed Alexa function with Alexa request envelopes for every intent, checks neither learner hears the other's data, saves drill lines and has each hub pull and grade only its own, then deletes both learners and checks the table is empty.

Layout: `src/shared/types.ts` (the payload both sides share), `src/server/` (Lambda: `app.ts` routes, `oauth.ts`, `tools.ts`, `data.ts`, `store.ts`, `schema.ts`, `attempts.ts`), `src/server/alexa/` (the Alexa skill: `skill.ts` handlers, `turns.ts` what it says, `speech.ts` SSML, `lambda.ts`), `alexa/skill-package/` (manifest and interaction model), `infra/` (CDK), `scripts/connector-aws.sh` (`status`, `diff`, `up`, `down`, `add-user`, `alexa-secret`, `alexa-skill-id`), `scripts/alexa-skill.sh` (the skill's setup), and the hub's side in `src/sync/` at the repo root (`attempts.ts` grades Alexa drill lines through the hub).
