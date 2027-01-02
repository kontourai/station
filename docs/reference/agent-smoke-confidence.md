# Agent smoke confidence

Station reports agent readiness as evidence, not as one ambiguous `Ready` flag.
Opening New Chat or Customize never sends a prompt.

## Evidence levels

- **Discovered** — Station found the client, but required setup may be missing.
- **Prerequisites ready** — required binaries/auth checks currently pass.
- **Live catalog** — the runtime returned a live model or capability catalog.
- **Smoke passed** — one explicitly requested chat turn completed within the
  bounded timeout and the engine answered with `STATION_SMOKE_OK`: alone,
  whatever is wrapped around it, or in one short sentence. A sentence that
  repeats the request, or speaks of an error, a limit or a sign-in, doesn't count.

The latest smoke result is reported separately as `not-tested`, `passed`, or
`failed`. A failed smoke keeps independently proven catalog evidence visible,
while its failure reason and next action remain explicit. Smoke proof is fresh
for 24 hours; stale proof no longer promotes a connection to `smoke-passed`.
The receipt must also match the current connection configuration, and goes when
somebody signs the engine in or out, or saves or removes its key. A newer
connection check can outrank an older smoke receipt; a passing smoke does not
hide a later authentication refusal.

Receipts are stored in `connection-smoke.json` under `STATION_HOME`. They contain
connection/provider/model identifiers, a configuration fingerprint, timing,
status, a one-turn limit and redacted failure metadata. The receipt does not
store the prompt, assistant response or session events. After a failed check the
engine's words, redacted and cut to 500 characters, go to whoever ran it and
nowhere else. Runtime errors undergo bounded pattern redaction; this is not a guarantee that every provider's
arbitrary error text is free of sensitive content.

A passed smoke proves only this bounded connectivity exchange. It
does not prove the UI or CLI send paths, project working-directory behavior or
project switching, history or inbox agreement, attachments, self-change, or
phone/native behavior.

## Check a connection in the UI

On a personal Station, run this check as the Station owner. The check uses
that owner's connection in a temporary Session.

**Customize → Engines → Check connection** runs the same bounded turn, with a
visible allowance disclosure. Save changes first. The check can retry retained
authentication failures; missing binaries and other prerequisites still block it.
When the catalog is temporarily empty, a previously selected model can be checked
against the engine instead of being refused solely by a stale catalog. A non-empty
catalog that excludes that model still refuses it. A failed check is presented as
**Check failed** with **Check again**, which runs it once more without asking first.
An answer that isn't the expected one is presented as **Unclear answer**: the engine
took a message and answered, so it can be used. Only a proven successful turn
restores runtime auth health.
After a sign-in that followed a refusal, screens stop saying that it has expired,
but Station keeps the refusal until a message has been answered; another refusal
shows at once.

## Explicit dogfood command

The command refuses to run without the billable-turn confirmation flag. Each
selected connection gets one attempt; disabled connections, missing non-authentication prerequisites
and unsupported model/runtime choices fail before sending. An admitted attempt
sends one short turn asking for no tools or modifications, with a diagnostic
timeout clamped between 5 and 60 seconds. This instruction is not a tool sandbox.
Cleanup has a separate bounded grace. Station deletes its temporary thread and
events after confirmed cleanup; if cleanup cannot be confirmed, the result is
`cleanup-failed` and diagnostic state remains for recovery. A timeout therefore
does not promise that the underlying provider process stopped.
If a session already exited, cleanup is confirmed only when Station has no
tracked provider and the adapter confirms absence within that same grace.
This includes a stop that fails after releasing a stale provider binding;
an active session or an unavailable ownership check still fails cleanup.
Startup failures before a provider binding exists also check adapter
ownership and stop any retained diagnostic session within the same grace.
Station retains the original diagnostic outcome; absence does not turn a
failed smoke into a successful one. A cleanup failure also includes the
original failed diagnostic in its reason.

```sh
station environment credential show | npm run dogfood:agent-smoke -- \
  --origin=https://station.example.ts.net \
  --credential-file=- \
  --confirm-billable-one-turn
```

By default the command targets Claude, Codex, Ollama, and every enabled ACP
connection in the inventory. Repeat `--connection=ID` to select an explicit
subset. Live smoke remains an opt-in dogfood receipt; deterministic CI uses
fake adapters and never contacts providers or incurs spend.

## Qualify a new engine

A command-backed engine reaches **Smoke passed** in four steps. Only the last
two contact the engine or spend allowance.

1. **Profile.** Add `<engine>.json` to the
   [engine profiles](../../src-server/providers/__tests__/fixtures/acp-engine-profiles/README.md).
   It holds the engine's `initialize` answer, its `session/new` answer, its
   permission options and its vendor notifications. Record each field's
   provenance (registry, vendor docs, a researched `initialize`, a recording,
   or assumed) in that directory's README. An assumed shape is never labelled
   as recorded.
2. **Fake conformance.** The
   [qualification test](../../src-server/providers/__tests__/acp-engine-qualification.process.test.ts)
   launches the profile through a child-process fake engine built on the ACP
   SDK. It runs that engine through the real adapter and capability probe,
   and it requires all of these to hold:
   - the probe records the declared capabilities, modes and config options;
   - a turn streams text, a plan update and the vendor notifications;
   - an approval prompt reaches the engine as one of its own allow or reject
     options;
   - an engine that requires authentication fails with the engine's reason,
     at the probe, at session start and on the first prompt;
   - an engine that exits on start fails at `initialize` with a reason;
   - a slow `initialize` fails a check the user requested, while a
     background first contact waits up to 60 seconds for it.

   Other suites can launch the same profiles, including their failure modes,
   through `acp-engine-qualification-harness.ts`. This step proves how
   Station handles the profile's shapes. It does not prove the engine sends
   them. Nothing this test drives reads a profile's `authMethods` or
   `agentInfo`. Most profiles therefore exercise the same path, and they differ only
   in their capabilities, session answer, permission options and vendor
   notifications.
3. **Live smoke.** Add the engine as a connection on an isolated Station, then
   run **Check connection** or `npm run dogfood:agent-smoke` against that
   connection, as described above. One billable turn writes a receipt.
4. **Tier.** The connection's `readinessEvidence.level` becomes
   `smoke-passed` while the receipt is fresh (24 hours) and it matches the
   connection's current configuration fingerprint. For an engine connection,
   that fingerprint covers the whole saved connection configuration, including
   its name, command, arguments, environment and enabled state. Any edit to
   it, a rename included, drops the tier until the next smoke. For an
   OpenCode connection it also covers which engine runs it: the `opencode`
   engine is part of the fingerprint, so a receipt recorded before the
   OpenCode native engine graduated (2026-12-21), when that connection ran
   over ACP, does not count for it. The receipt
   does not record the engine's version. An engine upgraded in place
   at the same command therefore keeps its tier until the receipt expires.

## Source and checks

[ConnectionService](../../src-server/services/connections/connection-service.ts)
owns admission, configuration matching and durable results.
[ConnectionSmoke](../../src-server/services/orchestration/connection-smoke.ts)
owns the turn and cleanup; the
[readiness projection](../../src-server/services/connections/connection-readiness-evidence.ts)
combines checks, catalog and smoke evidence. The
[command tests](../../scripts/__tests__/station-agent-smoke.test.ts),
[readiness tests](../../src-server/services/connections/__tests__/connection-readiness-evidence.test.ts)
and smoke cases in the
[orchestration tests](../../src-server/services/orchestration/__tests__/orchestration-service.test.ts)
exercise these boundaries. A live receipt must name its actual connection and
time; these deterministic tests are not a live-provider receipt.

## Opt-in engine verification matrix

`dogfood:agent-smoke -- --matrix` extends the command's API/credential path
with longer diagnostic sessions. It does not replace the one-turn smoke or
promote connection readiness. The matrix is opt-in, may incur provider charges,
and live runs stay outside deterministic CI. Offline tests drive the real Hono
orchestration routes and `OrchestrationService` over loopback HTTP, behind the
daemon's real ingress middleware. `EnvironmentSecurityService` mints the bearer
credential, the production resolver derives the principal, and the production
current-principal check guards requests. A headerless request receives 401.
Only the provider adapter and read-only agent/connection configuration are
faked. These tests exercise real validation, conversation continuation, provenance projection,
output admission/storage/inspection and activation lifecycle. The test output
observer is a fake engine-side observer; real-provider and rendered-browser
qualification remain **NOT_VERIFIED** until an operator explicitly runs them.

Prepare a separate Station with an isolated `STATION_HOME`, instance name,
non-default server/UI ports (for example 43141/43000), a disposable working
folder, and **only the connection under test enabled**. Remove other engine
connections from that isolated instance; merely changing model mappings is
insufficient. The runner refuses an incomplete inventory or any second enabled
engine connection, and checks isolation again before every turn. It never
changes connection settings. Repeat against separate isolated configurations
for other engine × connection combinations.

```sh
station environment credential show | npm run dogfood:agent-smoke -- \
  --matrix --confirm-billable-engine-matrix \
  --origin=http://127.0.0.1:43000 --credential-file=- \
  --connection=example-engine --cwd=/path/on/server/disposable-matrix-workspace \
  --model=example-model-a --model=example-model-b --max-turns=12
```

The matrix-specific flag is required even if `--confirm-billable-one-turn` is
present. Refusal exits 2 before reading credentials, loading extensions, or
making requests. Credentials shorter than 16 characters are refused before any
request; short strings are never used for global redaction replacements.

Configure an available Agent bound to the selected connection. The runner uses
that connection's execution-default Agent, or an explicit `--agent=SLUG` (which
must have that binding). Native Station Agents may use the built-in engine
without an explicit connection binding. The runner discovers the engine's
advertised models and creates one conversation per selected model. Repeat `--model=ID` to allowlist launch selectors; omitted models
are never called, including during switch-and-back. Without an allowlist, all
advertised models are planned. `--max-turns=N` is a hard send ceiling (default 24,
allowed 1–1000). A plan larger than the ceiling refuses the entire run before
starting sessions; it does not truncate the catalog. Refusal reports the planned
count and explains how to select fewer models with repeatable `--model=ID` or
explicitly increase `--max-turns`. Four models with only the built-in scenarios
fit exactly at 24 turns; five require 30. Extension reservations add to that
count. The accepted plan and its
turn count are printed as JSON on stderr before the first foreground submission; stdout stays
one JSON results document. Each model gets up to six built-in sends:

| Scenario | Check |
| --- | --- |
| First | Exact smoke reply; remember a random conversation secret |
| Follow-up | Recall that secret without repeating it in the prompt |
| Model switch and back | Recall on a second advertised model, then the original |
| Artifact | Write a file with a fresh content nonce, call `declare_output`, compare its stored path and inspect its exact text bytes |
| Recycle | Observe loaded → unloaded across `stopSession`, then loaded after a foreground continuation recall |

One selected model leaves switch-and-back **unverified** and plans four built-in
sends. Recycle reads `/api/orchestration/sessions/loaded` before stop, after stop,
and after recall. A no-op stop or unavailable unload/resume observation is
**unverified** with its reason; a forgotten secret fails the response check.
The first message uses `POST /api/orchestration/chat` with the Agent target,
workspace, model override and conversation ID. Follow-ups, model switches and
recycle recall use `POST /api/orchestration/chat/:conversationId/continue` with
a model override. The runner follows each receipt's `sessionId` and
`providerTurnId`; it does not assume conversation and runtime session IDs stay
identical. Stop uses the public `/api/orchestration/commands` route's
`stopSession` command. Internal `startSession` and `sendTurn` commands are not
accepted by that route. These observations prove the public API's activation transition, not an OS
process exit or native provider-session identity. JSON retains those states.
The offline adapter publishes an opaque `resumeCursor` through the provider
session/turn contract. Its durable memory is keyed only by that cursor, never
by Station's thread ID; stop clears hot memory. Recycle recall therefore
requires Station to return the cursor on restart. Dropping it fails recall.
Artifact support depends on the engine using Station's native output producer;
an undeclared file cannot pass. The runner uses the output's exact event ID with
`POST /outputs/:eventId/inspect`, requires the returned session/turn/output
identity, and compares the inspected text to the expected nonce. A non-text or
unavailable inspection cannot pass the content check. Artifact filename and
content nonces differ from the conversation secret. There is no automatic send retry. A failed
scenario leaves later scenarios unverified and does not prevent testing the next
model. Each API request and turn poll has a timeout (`--timeout-ms`, default
60000, allowed 100–300000); a timeout does not confirm provider termination.
The runner attempts a final bounded stop and retains sessions, events and files
for inspection. Cleanup failure is a separate failed row. Delete the disposable
instance/workspace after reviewing the report.

Every completed turn passes only when its exact response, independently
reported model, engine-inferred connection, and complete rendered/stored output
name multisets agree. The connection verdict infers the sole enabled connection
from the observed engine kind. It is not a provider-issued connection receipt;
the matrix column is named **Engine-inferred connection** to preserve that limit. Provenance is read from the exact
session/turn's assistant messages, never from the requested model metadata.
Missing reported model or engine is unverified. Launch selectors stay unchanged
in sends. When the catalog provides `resolvedModel`, that concrete identity is
the comparison target. A Claude SDK alias such as `sonnet` or `default` without
resolution is recorded as **alias without resolution**, never a substitution.
Vendor prefixes must agree with the requested model's vendor: known families
supply that identity, while an explicitly vendor-qualified request also covers
new families and vendor namespaces without a fixed registry. A bare unknown family cannot establish a reported prefix's vendor
and remains unverified. Known OpenRouter vendor-qualified forms, Bedrock regional
forms (`us`, `eu`, `apac`, `global`, `jp`, `au`, `us-gov`) immediately before a
matching vendor, including `us.meta.*` and `us.amazon.nova-pro-v1:0`, bare
Bedrock vendor-dot forms such as `anthropic.claude-sonnet-4-5-20250929-v1:0`, and Vertex's
`claude-sonnet-4-5@20250929` are accepted. Semantic family/version/tier changes,
cross-vendor prefixes, arbitrary suffixes, and distinct explicit dates or
versions fail. Dots inside bare model IDs (for example `grok-4.1` or
`qwen3.5-coder`) remain part of the model name. Only an explicit `vendor/`
prefix, a known Bedrock vendor-dot prefix, or a known `region.vendor.` form
establishes a vendor prefix. `moonshotai`/`moonshot`, `xai`/`x-ai` and
`deepseek-ai`/`deepseek` name the same vendors. A `-vN:M` suffix, with or without a preceding date, is
accepted only on a Bedrock vendor-dot form; bare `gpt-4.1-v1:0` and
`claude-sonnet-4-5-v1:0` are distinct IDs, not accepted aliases.
The accepted/rejected table in the
[matrix tests](../../scripts/__tests__/station-engine-matrix.test.ts) pins this
policy. All stored-output pages are read; partial results fail. Duplicate or
extra rendered names fail even if the expected card exists.

### Independent rendered-output observation and scenario registration

An API output read is stored evidence, not proof of rendering. Without an
observer, output checks and overall rows remain unverified, including empty
output turns. Supply `--scenario-module=/absolute/path/to/probes.mjs` to load a
trusted local ES module. It may export either or both:

- `observeOutputs({ sessionId, turnId })`: inspect an authenticated Station UI,
  wait for the complete output list for that turn (including pagination), and
  return `{ sessionId, turnId, names: string[] }`. Workspace file names are the
  full relative paths, PR names their refs. An identity mismatch is unverified.
  Read rendered nodes independently; do not copy the output API into this return
  value. The observer owns browser setup, its deadline and cleanup. No browser
  observer is bundled in this change; UI checks remain explicitly unverified
  without one.
- `scenarios: [{ id, async run(ctx) { /* probe */ } }]`: append unique scenario
  IDs after the built-ins. The existing `additionalScenarios` interface remains
  valid. An optional positive integer `maxTurns` per scenario declares its
  planning bound per model (or once per engine with `scope: 'engine'`). Without declarations, the plan reserves the
  remaining run ceiling for extensions (at least one send per scenario instance);
  its printed count is an upper bound. `ctx.api` is the billable channel:
  POST, PUT, PATCH and DELETE requests reserve budget, including unknown routes.
  Only POST `stopSession`, `interruptTurn`, `inspectSteerInput`,
  `setApprovalMode`, `discardDraft`, and session-output inspection are exempt.
  Use `ctx.setupApi` for the audited preparation and cleanup operations below;
  they consume no turn reservation. The effective method and path are normalized;
  query strings and explicit methods cannot bypass the ceiling.
  An extension exceeding either bound gets an explicit failure before another
  send. Trusted modules retain their existing authority; this is not a sandbox.
  `ctx` provides the current `sessionId`, stable `conversationId`, `model`, `switchModel`,
  `nonce`, `artifactName`, `artifactContent`,
  `api(path, optionalBody, optionalMethod)`,
  `setupApi(path, optionalBody, optionalMethod)`, `command(command)`,
  `send(prompt, requestedModel, exactExpectedText, optionalArtifactPath, optionalArtifactContent, optionalEvaluator)` and
  `recall(model)`. `send` returns the checked turn, including `turnId`, for
  subsequent API observations. Throw on a failed additional assertion; return a
  reason string for an unverified prerequisite. A scenario with no checked turns
  cannot pass. An engine-scoped scenario uses `scope: 'engine'` and gets a fresh
  session on the first selected model, once per invocation. Its optional
  `prepare(ctx)` runs before session startup and can return `{ metadata, state }`
  or `{ skipReason }`. A returned `metadata.agentSlug` selects that Agent in the
  public chat target after checking its availability and engine binding. Register each cleanup with
  `ctx.deferCleanup(label, asyncCleanup)` before attempting its mutation;
  obligations run in reverse order after the final session stop, including on
  setup, startup or turn failure and skip. Each cleanup failure adds a failed
  row while the remaining obligations are still attempted. Engine-scoped setup
  also exposes `engine`, `connectionId`, `cwd`, `model` and a `delivery` evidence
  map. The evaluator receives the exact turn's assistant text, complete stored
  output names, events, and identity checks. It returns additional named verdicts;
  it cannot overwrite the built-in checks. Passing `null` as the expected text
  delegates response judgment to those checks and requires an evaluator. Artifact content may be an expected string or a verifier function over the inspected text. The evaluator also receives `sessionEvents` for engine-reported configuration receipts. Added scenarios may send additional
  billable turns; review extension code before confirming.

Both API channels validate a Station-relative path and a string HTTP method
once, then forward the normalized pathname plus query and uppercase method.
Absolute/protocol-relative URLs, any raw backslash, and a parsed origin other
than the sentinel Station origin are refused. A normalized pathname starting
with `//` is also refused so resolving the forwarded value cannot change hosts. Non-string methods are refused
without invoking `toString`. Trailing transport arguments are still forwarded.
GET without a body and POST with a body remain the defaults.

Use `ctx.setupApi(path, undefined, 'DELETE')` for owned setup-resource cleanup.
`ctx.api(path, undefined, 'DELETE')` remains available for other operations and
reserves billable-request budget. Setup allows only the method/path pairs below;
HEAD, encoded separators, nested encoding, turn routes, MCP tool execution,
unknown writes and unlisted reads are refused before transport.

Setup creates require explicit integration `id`, skill `name`, or Agent `slug`.
The runner first reads the collection and refuses an existing or unverifiable
identity, then registers the absent intended ID immediately before POST. A
matching create-response ID confirms it; responses that name a different ID
are refused, revoke the pending intended ID, and never authorize that other ID. A cleanup callback may therefore
be registered before awaiting create and still use `setupApi` after a lost
acknowledgement. Successful DELETE consumes the cleanup authorization. Other
IDs, including resources created through the billable channel, cannot be
deleted through setup. Use fresh nonce IDs in the disposable Station: this is
process-local intent tracking with a preflight read, not a server-side atomic
ownership lease against concurrent writers.

Preparation and cleanup in #3832 should use setup; turn submissions continue
through `send`/`recall` or the billable `api` channel. An extension with
`maxTurns: 2` may perform all six setup POSTs and send two turns without inflating
its printed bound. Setup can launch MCP processes and change configuration;
ordinary server authentication and command authority still apply.

`ctx.sessionId` is a getter: before the first send it is the proposed
conversation ID, and after each send it is the runtime session ID in Station's
receipt. Read it lazily when making an observation or API request; do not
capture or destructure it before a send and reuse that value afterward.
`ctx.conversationId` remains stable across those changes.

### Setup API allowlist

Only these existing methods are allowed. GET/DELETE counterparts use the
resource routes, not invented GET/DELETE versions of the action subroutes.
Re-audit the handlers before widening this list.

| Method and path | Handler | Why it does not submit a turn |
| --- | --- | --- |
| POST `/integrations` | [tools.ts](../../src-server/routes/agents/tools.ts) | Saves integration configuration with `enabled: false`. |
| POST `/integrations/:id/reconnect` | [tools.ts](../../src-server/routes/agents/tools.ts) | Probes MCP tools and reloads configuration when enabled. |
| POST `/integrations/:id/tools/apply` | [tools.ts](../../src-server/routes/agents/tools.ts) | Persists disabled-tool policy and reloads configuration. |
| POST `/integrations/:id/enabled` | [tools.ts](../../src-server/routes/agents/tools.ts) | Persists enabled state and reloads configuration. |
| POST `/api/skills/local` | [skills.ts](../../src-server/routes/agents/skills.ts) | Creates local skill package files. |
| POST `/agents` | [agents.ts](../../src-server/routes/agents/agents.ts) | Saves a definition with deferred configuration activation. |
| GET `/integrations`, `/integrations/:id` | [tools.ts](../../src-server/routes/agents/tools.ts) | Reads configuration, status and tool catalog. |
| DELETE `/integrations/:id` (run-owned) | [tools.ts](../../src-server/routes/agents/tools.ts) | Deletes the integration and releases its runtime resources. |
| GET `/api/skills`, `/api/skills/:name` | [skills.ts](../../src-server/routes/agents/skills.ts) | Reads installed skills and package metadata. |
| DELETE `/api/skills/:name` (run-owned) | [skills.ts](../../src-server/routes/agents/skills.ts) | Removes owned skill files. |
| GET `/agents` | [agents.ts](../../src-server/routes/agents/agents.ts) | Lists the agent catalog. |
| GET `/api/agents`, `/api/agents/:slug` | [enriched-agents.ts](../../src-server/routes/agents/enriched-agents.ts) | Reads enriched agent configuration. |
| DELETE `/agents/:slug` (run-owned) | [agents.ts](../../src-server/routes/agents/agents.ts) | Deletes configuration with deferred activation. |

Integration activation uses configuration reload/rollback
([tools.ts](../../src-server/routes/agents/tools.ts) and
[station-runtime.ts](../../src-server/runtime/bootstrap/station-runtime.ts)),
not foreground-message or turn dispatch. MCP probing can connect a tool-server
process. The setup-channel test stubs those setup side effects and validates
POST bodies against the real route schemas; all model/control requests still
use the real authenticated orchestration app. It proves budget isolation and
refusal at the channel boundary, not live MCP startup or delivery.

The adapter catalog and orchestration return types explicitly retain optional
`resolvedModel`. The [server route test](../../src-server/routes/orchestration/__tests__/orchestration.routes.test.ts)
checks that a fake adapter's concrete alias resolution survives real discovery,
service dispatch and JSON serialization. A catalog resolution is not per-turn
served-model proof. The [matrix integration test](../../src-server/routes/orchestration/__tests__/engine-matrix.integration.test.ts)
executes all five scenarios against the real foreground routes with a fake
adapter, including actual stored outputs and inspected file contents. The
pure tests retain the model-alias table, verdict rules and Markdown renderer;
there is no permissive replacement for the execution routes.

JSON goes to stdout and a timestamped `.json` file alongside a generated,
dated Markdown matrix in `docs/reference/engine-matrix-runs/` by default.
Use `--output-dir=PATH` for private receipts. Both include engine, connection,
launch selector, scenario, verdict, engine-inferred connection, served-as and
failure text; JSON also retains concrete comparison models, the send plan/count,
session/turn IDs and individual checks. Both formats show two distinct counts:
`reservedBillableRequests` counts non-exempt mutating requests handed to the
transport, including unknown routes and failures. `sentTurns` counts POST
submissions to known foreground, continuation, handoff, delegation, agent
chat/invoke and steer routes actually handed to the transport. It excludes
configuration writes and rejected reservations. These are submission attempts,
not proof of provider acceptance or completion; per-turn checks supply that
evidence. Setup calls affect neither count. New session-level `runtime.error` events
without a turn ID retain their actual error text. The cursor starts empty for
each new conversation and advances only through a completed-turn event. Startup
errors belong to this run. Reads before later sends do not reset the cursor.
An error explicitly scoped to an earlier completed turn is not attributed to a
new turn; the offline negative control pins that distinction. Unscoped startup
errors on a freshly created matrix conversation are never excluded as history. Errors in the gap after a terminal,
including errors emitted during `stopSession`, fail the next attempted scenario
before another billable send.
Exit 0 requires every row
to pass; failures or unverified rows exit 1. Review receipts before committing:
provider errors receive bounded redaction, but arbitrary error text and model
or connection identifiers can still be sensitive.

Catalog removal (issue #3822 rule 4) is deferred. Diagnostic timeouts, missing
provenance and transient authentication failures do not establish that an
advertised model is unsupported. A follow-up needs an engine/catalog owner,
a durable failure taxonomy, invalidation/recovery rules and picker tests before
using failed sends to suppress advertised models. This runner only records
findings and leaves the catalog unchanged.

### Opt-in engine delivery probes (#3824)


Use the bundled scenario module with the same confirmation and isolated Station
requirements above:

```sh
station environment credential show | npm run dogfood:agent-smoke -- \
  --matrix --confirm-billable-engine-matrix \
  --origin=http://127.0.0.1:43000 --credential-file=- \
  --connection=example-engine --cwd=/path/on/server/disposable-matrix-workspace \
  --scenario-module=./scripts/engine-delivery-probes.ts \
  --model=example-model-a --max-turns=6
```

This appends one delivery session per engine/connection invocation, using the
first selected model. It declares `maxTurns: 2`, reserving two additional sends
once per engine, rather than per model. The printed plan names the delivery
scenario, its scope, instance count and turn bound; the preflight refusal and
hard send ceiling include those turns. It adds at most two sends: a skill turn
where the
capability matrix declares skill delivery, then an MCP follow-up. The existing
model scenarios still run per model. The CLI loads trusted TypeScript extensions
through the installed `tsx` loader. No live model execution is part of the
fixture tests or a default smoke run.

All probe resource preparation, reads and cleanup use `ctx.setupApi`; no setup
operation reserves billable budget. The native one-model fixture run plans four
built-in sends plus two delivery sends, with
`reservedBillableRequests === sentTurns === 6`. Sending the reconnect operation
through `ctx.api` instead consumes a reservation and leaves only five sends.
The runner's existing session stop remains a non-billable `ctx.command` control;
commands are intentionally outside the setup allowlist.

The probe creates a unique integration through `/integrations`, handshakes it
through `/integrations/:id/reconnect`, and checks Station's discovered tool list
before applying a disable through `/integrations/:id/tools/apply`. The bundled
local stdio MCP server exposes harmless `ping` and `blocked` actions. The table
in `scripts/engine-delivery-probes.ts` names `blocked` for Station, Claude and
Codex; the deterministic test reads the fixture's actual MCP `tools/list`, and
runtime preflight repeats the existence check against Station's integration
inventory. MCP use requires a successful `tool.completed` matched to the current
turn's server-qualified `ping` start by call ID; observable output must contain
`DELIVERY_PING_OK`. A blocked action is a breach only with a matched successful
completion or its `DISABLED_TOOL_WAS_CALLED` output. A rejected/hallucinated
attempt is not a breach. Positive selection proof requires an engine-reported
tool list containing this server's `ping` and omitting `blocked`; without it,
non-use remains unverified. Claude's init `tools` shape comes from line 1 of the
[CLI capture](../../src-server/providers/__tests__/fixtures/claude-2.1.296-skill-invocation-local.jsonl);
the mapper retains only the current probe server's names as
`session.configured.metadata.engineToolNames`. This diagnostic projection is
opted in only by a resolved `delivery-<32 hex UUID>` Agent with the matching
`probe<UUID>` MCP server. Ordinary sessions retain neither tool names nor an
inventory flag. The list is capped at 32 names, 128 UTF-8 bytes per name and
2,048 bytes of JSON; skipped entries set `engineToolNamesTruncated: true`.
A truncated inventory cannot prove absence, so its policy cell is unverified
(a recorded successful blocked call still fails). Other engines without this
receipt remain unverified. Unknown IDs fail before
sending. This tests MCP selection, not a native-tool disable or the entire
pre-tool approval chain. ACP has no MCP per-tool selection channel, and its
policy probe is unsupported; it receives an unrestricted fixture for the MCP
use check. Muse and unknown engines without server delivery are skipped.

The temporary Agent binds the selected connection, the fixture tool server and
the skill when supported through Station's APIs. Station's engine provides its
native `declare_output` tool for the file receipt. The nonce appears only in the skill
package's `probe.mjs`, never its `SKILL.md` or a prompt. The script generates a
fresh runtime input and writes `{ input, proof }`, where
`proof = HMAC-SHA256(nonce, input)`. The receipt must appear in the answer and
its contents must verify through the existing identity-bound artifact inspection
API. Echoing the embedded nonce or declaring a known filename is insufficient.
The script cell additionally requires passing skill delivery. This proves a
computed execution receipt, not OS attestation of a particular executable: an
agent running equivalent HMAC code can reproduce the receipt protocol.
The skill API currently creates `SKILL.md` but cannot upload bundled resources,
so this diagnostic adds the script directly to the API-created package after
checking its path and body locally. Run it on the same host/filesystem as Station;
a remote-only client cannot perform this step.

The script lives in the API-returned skill package's scripts subdirectory as
`probe.mjs`. Claude may materialize it under
`<cwd>/.claude/skills/<skill-id>/scripts/probe.mjs`. Finding this file is not skill
invocation. The skill verdict additionally requires the exact turn's recorded
`Skill` tool call with `arguments.skill` equal to the probe's unique name and a
matching successful `tool.completed` event and the verified execution receipt. A `Read` of that script without
`Skill` fails. Missing invocation records or a missing engine-specific shape
remain unverified, with their reason. A failed invocation cannot pass merely
because the script was read separately.

The per-engine table is intentionally small:

| Engine | Adopted invocation shape | Fixture basis / limit |
| --- | --- | --- |
| Claude | SDK assistant `tool_use` named `Skill`, `input.skill`; mapped to `tool.started` with the same name/input, then a successful completion for that call ID | [Skill capture](../../src-server/providers/__tests__/fixtures/claude-2.1.296-skill-invocation-local.jsonl), lines 2–4; [Read-only counterexample](../../src-server/providers/__tests__/fixtures/claude-2.1.296-script-read-local.jsonl), lines 2–3; [Claude mapper](../../src-server/providers/adapters/claude-adapter-events.ts) |
| Station (`station-agent`) | None adopted; unverified | No captured invocation shape in this provider corpus. `activate_skill` exists in [SkillService](../../src-server/services/agents/skill-service.ts); that declaration is not an invocation receipt. |
| Codex | None adopted; unverified | [Recorded collaboration stream](../../src-server/providers/__tests__/fixtures/codex-0.155.1-collab-v1-spawn-wait-completed.jsonl) supplies no adopted skill form; [mapper](../../src-server/providers/adapters/codex-adapter-events.ts). Skills are currently declared unsupported. |
| ACP | None adopted; unverified | No raw skill-invocation capture; [mapper](../../src-server/providers/adapters/acp-adapter-events.ts). Do not guess from a CLI-specific tool title. Skills are currently declared unsupported. |
| Muse | None adopted; unverified | [Recorded Bash stream](../../src-server/providers/__tests__/fixtures/muse-1.3-bash-tool-turn.jsonl) supplies no adopted skill form; [adapter](../../src-server/providers/adapters/muse-adapter.ts). Skills are currently declared unsupported. |

The new Claude fixtures are real **CLI tool-execution** captures, driven by
loopback fixture inference rather than a real model. Claude Code 2.1.296 / Agent
SDK 0.3.300 advertises the input schema; the local provider requests the call,
the CLI loads the skill or reads the file, and both captures end successfully.
They prove the emitted protocol shape and mapper behavior, not live-model
adherence or behavior on every CLI version. The [capture metadata](../../src-server/providers/__tests__/fixtures/claude-2.1.296-skill-local.meta.json)
records provenance and redactions. Usage/cost fields are CLI estimates over
fixture token counts, not provider billing evidence. The manual, non-billable
[capture helper](../../scripts/fixtures/capture-skill-delivery.mjs) uses only a
loopback endpoint, fixture credentials and an isolated CLI config:

```sh
node scripts/fixtures/capture-skill-delivery.mjs skill /absolute/path/to/claude
node scripts/fixtures/capture-skill-delivery.mjs read /absolute/path/to/claude
```

Those commands write raw local artifacts under `.kontourai/skill-captures/`;
inspect and scrub them before committing. Normal tests replay checked-in
captures through the real mapper; they do not start the CLI or call a model.

The MCP verdict uses exact, server-qualified tool starts and matched successful completions,
never assistant prose. Missing identity provenance cannot verify a delivery
cell. A declared delivery without a passing probe renders **unverified** in a
separate delivery table. The overall scenario still requires the existing UI
output observer and a passing skill-delivery check where claimed for a pass.
A passing stored-output delivery probe does not establish rendering. The separate
`nativeToolPolicy` delivery cell preserves
the capability matrix's declaration but always renders **unverified**, including
when MCP selection passes. This probe observes neither native tool disables
nor the pre-tool blocking/grant chain. External adapters also lack a native
per-tool-disable enforcement path or complete native inventory.

For an optional third-party Streamable HTTP fixture, set
`STATION_DELIVERY_PROBE_MCP_ENDPOINT` to an endpoint implementing the same
`ping`/`blocked` contract. Station probes it before enabling it or sending a
delivery turn. An unreachable dependency skips the delivery row with its reason;
a reachable endpoint missing a required action fails the inventory guard.
ACP authored MCP passthrough is stdio-only, so this override skips ACP.

Cleanup stops the probe session, deletes the temporary Agent and skill through
Station's APIs, and deletes the integration (including its disable policy).
Obligations are registered before creation so a lost acknowledgement still
triggers a cleanup attempt. Every failed cleanup is reported as a failed row,
including alongside a skipped dependency. SIGINT/SIGTERM trigger all registered
compensations once, concurrently so a stalled session stop cannot prevent the
three DELETEs. A five-second deadline exits 130/143 and prints unconfirmed and
all run-owned IDs for recovery. SIGKILL, host/process crashes, or a server-side
create that commits after an interrupted request's cleanup are outside that
confirmation; inspect the printed IDs before discarding the instance. Session receipts and declared workspace
outputs remain for inspection; remove the disposable instance/workspace after
review. Live provider loading, native-tool policy enforcement, and actual rendered
outputs are **NOT_VERIFIED** by the deterministic fixture suite.

### Delivery API route audit

The mounted route owners are in `runtime-routes.ts` (`/agents`, `/api/skills` and
`/integrations`, the tool routes). Setup requires an operator
credential with authority to author command-backed integrations; the integration
management middleware and command-choice gate are not bypassed by a probe.
`validate()` parses JSON and applies the named schema
(`src-server/routes/schemas/schema-validation.ts:76`). GET/DELETE leaves use
`param()` (`:140`) plus the named service's ownership/existence checks; they have
no body schema. The probe sends no PUT requests.

| Probe request | Real route owner | Validation / submitted body |
| --- | --- | --- |
| `POST /integrations` | `src-server/routes/agents/tools.ts` | `integrationSchema`, `src-server/routes/schemas/schema-definitions/runtime.ts`; `{ id, kind: 'mcp', transport: 'stdio', command, args }`, or the documented HTTP `endpoint` variant. The route saves it disabled. |
| `POST /integrations/:id/reconnect` | `src-server/routes/agents/tools.ts` | No body schema; `{}` is ignored. `probeIntegration` performs the real handshake and persists inventory. |
| `GET /integrations` | `src-server/routes/agents/tools.ts` | No body; discovered original tool names are projected by the real route. |
| `POST /integrations/:id/tools/apply` | `src-server/routes/agents/tools.ts` | `integrationToolsApplySchema`, `runtime.ts`; `{ disabledTools: ['blocked'] }`. |
| `POST /integrations/:id/enabled` | `src-server/routes/agents/tools.ts` | `integrationEnabledSchema`, `runtime.ts`; `{ enabled: true }`. |
| `POST /api/skills/local` | `src-server/routes/agents/skills.ts` | `localSkillCreateSchema`, `src-server/routes/schemas/schema-definitions/content.ts`; string `name`/`body`, description; omitted `global` uses the local package scope. |
| `GET /api/skills/:name` | `src-server/routes/agents/skills.ts` | Required name parameter; `getSkill` resolves the package path. |
| `POST /agents` | [Agent routes](../../src-server/routes/agents/agents.ts) | The [creation schema](../../src-server/routes/schemas/schema-definitions/content.ts) checks the name and optional slug, model and prompt. The route checks skill names. The [validator](../../src-server/domain/validator.ts) checks the complete Agent before persistence. |
| `DELETE /agents/:slug` | [Agent routes](../../src-server/routes/agents/agents.ts) | Required slug; service refuses reserved identities or referenced Agents. |
| `DELETE /api/skills/:name` | `src-server/routes/agents/skills.ts` | Required name; service requires a writable, owned package. |
| `DELETE /integrations/:id` | `src-server/routes/agents/tools.ts` | Required ID; built-ins and contributed definitions cannot be deleted. Removing the integration also removes its stored disable policy. |

The [real-route lifecycle suite](../../scripts/__tests__/engine-delivery-routes.test.ts)
mounts these actual Hono route factories with real ConfigLoader, SkillService,
MCPService, AgentService and file persistence in a temporary home. It runs the
actual scenario setup and registered cleanup, including lost acknowledgement
after Agent persistence, probes the local MCP process, checks persisted skill /
policy / Agent state, then checks that all three DELETEs removed their resources.
Only authenticated-principal binding and runtime Agent activation are test
composition; no LLM adapter starts. The verdict suite's setup stubs now use the
real mutation schemas and exact route/method patterns instead of accepting any
`/integrations/*` operation.

The [full matrix integration harness](../../src-server/routes/orchestration/__tests__/engine-matrix.integration.test.ts)
now also mounts these CRUD routes and the real enriched-Agent catalog/detail
routes (via `AgentService`) and runs the entire bundled delivery scenario
against real foreground routes, OrchestrationService, EventBus and SQLite. A fake
Station adapter loads the API-created Agent from the real store, executes the
bundled script, declares its actual file through the native output owner, and
calls `ping` on the configured local MCP server. The result retains Station's
unverified skill cell because no captured Station invocation shape is adopted;
execution and MCP-use checks pass; script and selection cells remain unverified without native skill/tool-list receipts. The test asserts fourteen counted sends,
three successful DELETEs and no retained resources. The one-model case pins six sends/reservations; deliberately routing one setup POST through the billable channel leaves only five sends. A CLI child interrupted mid-probe confirms three successful DELETEs before exit 130. It found and fixed an invalid
empty managed-Agent prompt that schema-only stubs had accepted. It does not
exercise external adapters' passthrough or prove native policy enforcement.

| Turn request | Real route owner | Validation / submitted body |
| --- | --- | --- |
| `POST /api/orchestration/chat` | `src-server/routes/orchestration/orchestration.ts:3511` | `foregroundMessageSchema` (`:1114`, derived from `foregroundMessageObjectSchema`, `:938`); conversation ID, selected temporary Agent in `target`, expected engine, directory workspace, `model.override`, message and client turn ID. |
| `POST /api/orchestration/chat/:conversationId/continue` | `orchestration.ts:4113` | `continueForegroundMessageSchema` (`:1130`); message, `model.override` and client turn ID. |
| `POST /api/orchestration/commands` | `orchestration.ts:7101` | `orchestrationCommandSchema` (`:649`); cleanup uses only `{ type: 'stopSession', threadId }`, never start/send commands. |
