# n8n Lead Intake with a Claude Step (validate, dedupe, classify, Sheets, Slack)

![Eval report: 48 fictional submissions through a live n8n run, 100% routing accuracy, every injected LLM failure handled](assets/cover.png)

An importable n8n workflow that takes a website form submission, validates it, drops duplicates, asks Claude to classify it into a strict JSON schema (intent, company size, urgency, routing team, summary), writes one row per lead to Google Sheets and pings Slack for hot leads. A second workflow catches anything that still fails and tells you what to do about it.

The point of this project is the part most tutorials skip: **what happens when the Claude step returns nothing, returns prose, returns invalid values, or the API is down.** Each of those has an explicit branch, a retry with backoff, and a fallback that still saves the lead.

**Showcase project with fictional data.** The company ("Northwind Cloud"), the 48 submissions and the labels were written for this repository. No client, no real traffic.

## The problem

Typical n8n "form -> AI -> Sheets" workflows break in the same few ways:

- The AI step returns **empty output** (HTTP 200, but no content block, an empty tool call, or just prose), the next node receives nothing and the Sheets row is blank or the run dies.
- The same form is submitted twice (double click, retry, a webhook sender that re-delivers) and you get two rows and two Slack pings.
- Free-text from strangers goes straight into a prompt, a spreadsheet and a Slack message, so "ignore previous instructions", `=HYPERLINK(...)` and `<!channel>` all work.
- When Sheets or the API fails, nobody finds out until a sales lead goes cold.

## The solution

```mermaid
flowchart TD
    W[Webhook: POST /lead-intake] --> C[Config node<br/>mode, URLs, thresholds]
    C --> V[Validate and normalise<br/>never throws]
    V -->|invalid| R422[Respond 422 with reasons]
    V --> D[Dedupe: idempotency key]
    D -->|seen| RD[Respond 200 duplicate]
    D --> P[Prepare LLM call<br/>forced tool call = JSON schema]
    P --> L[HTTP Request: Anthropic Messages API<br/>errors do not throw]
    L --> PV[Parse and validate output<br/>empty / not JSON / bad enum / HTTP error]
    PV -->|valid| B
    PV -->|invalid| A{attempts left?}
    A -->|yes| WT[Wait: exponential backoff] --> P
    A -->|no| F[Rule-based fallback<br/>status needs_review] --> B
    B[Build row and alert<br/>routing rules, hot-lead rule,<br/>formula and Slack escaping] --> S{mode}
    S -->|demo| SM[Local mock Sheets]
    S -->|production| SG[Google Sheets: append or update]
    SM & SG -->|ok| CM[Commit dedupe key] --> AL{alert?}
    AL -->|hot lead / LLM failed| SL[Slack: mock or real] --> OK[Respond 200 created]
    AL -->|no| OK
    SM & SG -->|failed after 3 tries| REL[Release key, build recovery row] --> SE[Stop and Error]
    SE -.-> EW[[Error workflow:<br/>Slack alert with recovery data]]
```

What each stage does, and why it is built that way:

| Stage | Node | What it does |
|---|---|---|
| Intake | Webhook (respond-via-node) | Production URL `/webhook/lead-intake`. The response is sent explicitly so the sender gets 422 / 200 duplicate / 200 created / 500. |
| Config | Set | One place for mode (`demo` or `production`), LLM base URL, model, sheet id, Slack channels, retry count, backoff base, dedupe window, hot-lead confidence. |
| Validate | Code | Accepts `name`/`email`/`company`/`message` (plus common aliases), strips control characters, caps lengths, checks the email, minimum message length. Bad input becomes `{valid:false, errors:[...]}`, never an exception. |
| Dedupe | Code + workflow static data | Idempotency key = client `Idempotency-Key` header / `idempotency_key` field if present, otherwise a hash of lowercased email plus whitespace-normalised message. A key is `processing` (120 s lock) until the Sheets write succeeds, then `done` for 24 h. A failed write releases the key so the sender can retry. |
| Claude call | HTTP Request | `POST {base}/v1/messages` with a **forced tool call** whose `input_schema` is the lead schema (`additionalProperties: false`, enums). Form text is XML-escaped inside `<lead_form>` and the system prompt tells the model it is untrusted data. `onError: continueRegularOutput`, so a failed call is data the next node can reason about, not a crash. |
| Parse and validate | Code | Distinguishes `http_error`, `empty_output` (no content blocks, empty text, empty tool input), `not_json` (prose instead of the tool call), `schema_violation` (bad enum, out-of-range confidence, missing or extra field). A fenced JSON block in a text reply is accepted. |
| Retry | IF + Wait | Up to `max_llm_attempts` (default 3). Each retry feeds the validation error back to the model. Backoff doubles per attempt (`backoff_base_s` x 2^(n-1); 1 s, 2 s in the demo, set it to 2 for 2 s, 4 s in production). |
| Fallback | Code | After the last attempt the lead is **not dropped**: it gets a transparent stub (`llm_status=fallback`, `routing_team=unassigned`, `status=needs_review`, a keyword hint) and an ops Slack message. |
| Rules | Code | Plain code, not the model: the final routing team is checked against intent and company size (a contradiction is overridden and marked `rule_override`), and **hot lead = purchase or demo intent + high urgency + confidence >= 0.6 + not flagged as injection**. |
| Write | Google Sheets (production) / HTTP (demo) | Append **or update** keyed on `lead_id`, so a replay can never create a second row. 3 tries, 1.5 s apart (node-level retry), failures leave through the node's error output. |
| Alert | Slack (production) / HTTP (demo) | Hot lead to `hot_channel`, fallback to `ops_channel`. Slack failures do not lose the lead (the row is already written). |
| Errors | Stop and Error + Error Trigger workflow | If the write fails for good, the key is released and the failure message carries the lead's row as JSON. The separate error workflow posts it to Slack, so a human can append the row by hand if the sender never resubmits. |

### Why not the native Anthropic / AI Agent node?

n8n has a native Anthropic node and an AI Agent node, and they are fine for chat-style use. For a **classification step that must always produce a validated object** I chose the HTTP Request node against the Messages API because it gives exact control over the forced tool call and schema, lets the failure (HTTP 200 with nothing in it) become an ordinary branch instead of an exception, makes retries and the per-attempt error feedback explicit, and lets the same node point at a different base URL for testing. If your client prefers the native node, the Parse and validate step still applies to its output. Everything else uses official nodes: Webhook, Set, IF, Wait, Respond to Webhook, Google Sheets, Slack, Stop and Error, Error Trigger. The Code nodes hold the logic that should be unit-tested (validation, dedupe, routing rules).

## Evaluation results

`npm run eval` sends 48 fictional submissions through the **live webhook of a running n8n 2.50.15 instance** and checks the rows and alerts the mock recorded against expected labels. Results of the committed run (`eval/report.html`, `eval/summary.md`, raw data in `eval/results.json`):

| Metric | Result (48 cases) |
|---|---|
| Cases with every check correct | 48 / 48 |
| Routing team accuracy (25 LLM-labelled leads) | 100% (25/25) |
| Intent accuracy | 100% (24/24) |
| Urgency accuracy (7 cases with a clear label) | 100% (7/7) |
| Hot-lead alerts, precision / recall | 100% / 100% (7 true positives, 0 false positives, 0 missed) |
| Prompt-injection and output-hygiene cases (7) | 7/7; 0 injected leads marked hot |
| Malformed input (missing/invalid email, too short, non-string, empty body, broken JSON) | 6/6 rejected with 422 and nothing recorded |
| Dedupe (identical resend, case/whitespace variant, same key, same person with a new message) | 6/6 |
| LLM failure injection (empty content, empty tool input, invalid values, prose, two HTTP 500s, permanently empty) | 6/6: five recovered on retry (2 or 3 attempts), the sixth fell back with a review alert; no lead lost |
| Sheets down for 3 tries / Sheets blip / Slack down | 4/4: error-workflow alert with recovery row, retry succeeded, lead stored without the alert |
| Latency, normal leads (n=29), end to end | p50 4.8 s, p95 7.3 s, max 7.9 s |
| Latency when a retry was needed (n=6) | p50 5.6 s, max 7.5 s |
| Model requests / faults injected / real CLI calls | 49 / 9 / 40 |

The latency is dominated by starting the Claude Code CLI for every call in the local demo. It says nothing reliable about the API path.

**Read these numbers honestly:**

- The set is small, written by me, and the production-like mix (messy real forms) is not in it. 100% on 25 labelled leads is a smoke test, not an accuracy claim. Measure on your own historical submissions before trusting any figure.
- **Three runs were made.** Run 1 (47 cases) passed 40/47. Of the 7 failures, 5 were my labels being wrong or too strict and I corrected them afterwards: three injection cases expected `status=classified` although the design marks injection-flagged leads `needs_review`; one follow-up lead I had labelled "not hot" was reasonably hot ("decided on 45 users, call on Thursday"); an unparseable JSON body returns 422 from n8n itself, not the 400 I had guessed. One failure was real model variance (S07 "next quarter, no urgency" came back `medium` instead of `low`; it was `low` in runs 2 and 3). One case (I06, genuine buying intent plus `<!channel>` Slack markup in the text) flips between "flagged as injection, withheld for review" and "clean, hot alert" across runs, so it is now tolerant of either outcome as long as the alert text is escaped. Run 2 (48 cases) passed 47/48 (I06 was the miss before that change); run 3 is the committed 48/48. The dataset generator and labels are in `eval/build_dataset.js`.
- **Known gap, measured:** three identical submissions sent at the same instant all came back `created`. Dedupe state lives in n8n workflow static data, which each execution copies on start and saves on exit, so concurrent runs do not see each other. The sheet still held exactly one row (the write is an upsert on `lead_id`), but you would pay for three model calls and could get three Slack alerts. For real concurrency use an external atomic store (Redis `SET NX`, a database unique key, an n8n Data Table with a unique column) in the Dedupe node. Sequential duplicates, which are the common case, are handled.

## Run it locally (no accounts, no API key)

Requirements: **Node 24 or newer** (n8n 2.x refuses older versions) and, for the demo gateway, the Claude Code CLI logged in. The `npm test` suite needs neither.

```bash
npm install --ignore-scripts          # installs n8n (about 2,100 packages)
# Windows only: fetch the prebuilt sqlite3 binary the skipped install script would have downloaded
(cd node_modules/sqlite3 && npx prebuild-install -r napi)

export NODE24=/path/to/node24         # only if your default node is older than 24
npm run stack                         # fresh n8n data dir, imports + publishes both workflows, starts mock, gateway, n8n
npm run eval                          # in a second terminal: 48 cases, writes eval/report.html
```

Manual call while the stack is up:

```bash
curl -X POST http://127.0.0.1:5678/webhook/lead-intake -H "Content-Type: application/json" \
  -d '{"name":"Dana Reyes","email":"dana@helix-fin.example","company":"Helix Financial","message":"We are a 400-person fintech and need a demo this week."}'
curl http://127.0.0.1:8788/state     # rows and Slack alerts the mock recorded
```

### What the demo stack is

- `gateway/llm-gateway.js` is a **local demo gateway**. It speaks a subset of the Anthropic Messages API (`POST /v1/messages` with a forced tool call) and answers by shelling out to `claude -p --output-format json --json-schema ... --tools "" --strict-mcp-config --setting-sources "" --disable-slash-commands --no-session-persistence` in a scratch directory. It exists only because this machine has a Claude Code subscription and no API key. **Production does not use it**: the workflow calls `https://api.anthropic.com` with your key. It also has a fault-injection endpoint (`POST /admin/faults`) the eval uses to produce empty, invalid, prose and HTTP 500 responses on demand.
- `mock/mock-server.js` records Google Sheets upserts and Slack messages and can be told to fail the next N calls. Nothing leaves the machine except the model calls made by the Claude CLI.

## Import into n8n and go to production

1. Import `workflow/error-handler.workflow.json`, then `workflow/lead-intake.workflow.json` (UI: Workflows > Import from file; CLI: `n8n import:workflow --input=...`). The main workflow points at the error workflow by id (`leadIntakeErrors01`). If your import assigns a different id, set it again under the main workflow's Settings > Error workflow.
2. **Credentials** (create in n8n, then select them on the nodes):
   - Header Auth named like "Anthropic API key", header `x-api-key`, value your key, on the **Call Claude** node. (`workflow/credentials/demo-credentials.json` holds placeholders so the demo can be activated; it contains no real secret.)
   - Google Sheets OAuth2 on **Google Sheets: append or update**; Slack on both **Slack: post...** nodes (main and error workflow).
3. **Sheet**: create a tab named `Leads` with this header row, exactly: `lead_id, received_at, name, email, company, message_excerpt, intent, company_size, urgency, routing_team, summary, language, confidence, hot_lead, status, llm_status, llm_attempts, routing_source, injection_suspected`.
4. **Config node** (in both workflows) to switch from demo to real: `mode` = `production`; `llm_base_url` = `https://api.anthropic.com`; `llm_model` = a current model id you have access to; `sheet_doc_id`, `sheet_name`; `hot_channel` and `ops_channel` = Slack channel IDs; `backoff_base_s` = 2. In the error workflow set `mode`, `ops_channel`.
5. Publish both workflows, point your form at the production webhook URL, and protect it (Webhook node > Authentication > Header Auth, or put it behind your form backend). Authentication is **not** enabled in the demo.
6. Keep the Sheets write idempotent (it already is) and replace the dedupe store if you expect concurrent duplicates (see above).

## Tests

```bash
npm test      # 32 tests, no n8n, no LLM, no network beyond localhost
```

The Code-node tests execute the **exact source files that are embedded in the workflow JSON** (`workflow/code/*.js`) with stubbed n8n globals, and a test fails if the JSON is out of date (`npm run build` regenerates it from the code files and `workflow/schema.json`). Covered: validation and normalisation, key hashing, dedupe windows and stale locks, request construction and escaping, every empty/invalid-output shape, backoff arithmetic, routing overrides, hot-lead rules, fallback, formula and Slack escaping, key commit/release, gateway behaviour (fake CLI runner, isolation flags, fault injection, 400/529 paths), mock server, and structural checks of both workflow files (no dangling connections, bounded retry loop, error workflow wired, no secrets).

## Project layout

```
workflow/lead-intake.workflow.json     main workflow (28 nodes)
workflow/error-handler.workflow.json   error workflow (6 nodes)
workflow/code/*.js, schema.json        Code node sources and the lead JSON schema (source of truth)
workflow/credentials/                  placeholder credentials for the demo only
scripts/build_workflow.js              regenerates both workflow files; stack.js starts the demo stack; make_cover.js
gateway/llm-gateway.js                 local demo LLM gateway (Claude Code CLI behind a Messages-API-shaped endpoint)
mock/mock-server.js                    recording Sheets + Slack mock with failure injection
eval/                                  build_dataset.js, dataset.json, run_eval.js, report.js, results.json, report.html, summary.md
tests/                                 node:test suites
assets/cover.png                       rendered from assets/cover.html with headless Edge
```

## Status and honesty notes

- **Verified in this repository:** the workflow imports, publishes and runs on a real n8n 2.50.15 instance (Node 24.24), end to end through the real webhook, with the real Code, IF, Wait, HTTP Request, Respond to Webhook, Stop and Error and Error Trigger nodes, including the error workflow firing. The model outputs in `eval/results.json` are real Claude responses (alias `sonnet`, through the Claude Code CLI); only the injected faults are synthetic.
- **Not verified:** a call to the live Anthropic API (the request shape follows the Messages API and is exercised against the gateway, but this machine had no API key); the **Google Sheets and Slack nodes were never executed**: they are configured and pass n8n's activation validation with placeholder credentials, but all demo traffic went to the mock. Their parameters (append-or-update matching on `lead_id`, channel by ID) are the standard ones; expect to spend a few minutes in the UI selecting credentials and the spreadsheet. Queue mode and n8n Cloud were not tried. Webhook authentication is not enabled in the demo.
- **Known limits:** dedupe is not atomic under concurrency (see above) and is per n8n instance; static data is only persisted for published (production) executions, not manual test runs from the editor; after an unexpected crash a key stays locked for up to 120 s; the Sheets retry is a fixed delay (node-level), exponential backoff is implemented only for the LLM step; the fallback is keyword-based and deliberately never raises a hot alert; `confidence` is the model's self-report, not a calibrated probability.
- **Windows install note:** on Windows with Node 22 the n8n install fails building `isolated-vm`; `--ignore-scripts` plus the prebuilt sqlite3 download shown above works, and n8n 2.50 itself requires Node 24.

---

**Want this wired to your forms, CRM and Slack** (HubSpot, Pipedrive, Notion, Airtable, WhatsApp, with your own routing rules and an eval set from your real submissions)? Reach me on [Upwork](https://www.upwork.com/freelancers/~01975cca92b38f6d58).

**Fixed price:** [an n8n workflow with Claude or ChatGPT, strict JSON and retries, from US$99 on Upwork](https://www.upwork.com/services/product/development-it-an-n8n-claude-chatgpt-workflow-with-strict-json-and-retries-2133900145432137492).
