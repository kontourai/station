# Bounded agent work

Station can reduce repeated context and tool-schema loading while keeping the
source, authority and result of each operation visible. Reviewed Project working
configuration is available on personal hosts without a preview switch. Learning,
compaction, supervision and automations remain independent, default-off
[Feature previews](../user/settings.md#feature-previews); enabling one grants no
additional tool permission.

## Review a Project's working configuration

In **Files → Folder and repositories → Working configuration**, discover the
repository guidance, then choose **Review defaults** to select instruction
files and validation commands. **Advanced defaults** opens source previews,
editable instruction excerpts, completion criteria, checkpoints and evidence
pointers.
Only the operator in person can discover or change this host-filesystem
configuration. Applying it saves defaults; it runs no setup, installation,
validation command or model.

Until a configuration is reviewed, Task briefing skips repository-source
discovery. Projects without a local repository can still dispatch Tasks. Once
reviewed, guidance remains mandatory and is checked again before model effects;
losing its root or source access does not silently remove the rules.

Discovery follows bounded files inside the selected execution root and reports
incomplete reads. It pins the Project incarnation, root identity and source
content digest. Rediscovery preserves authored choices. A changed source or
Project refuses a stale apply or mandatory Task context read; review the new
snapshot instead of silently proceeding without guidance.

Workflow suggestions include bounded single-line `run` declarations. Multiline
YAML blocks and comment-only values are not presented as executable commands;
read the retained source before selecting a validation procedure.

The [Task brief owner](../../src-server/services/projects/task-brief-source.ts)
serves new dispatches and `get_task_brief`. With Task answer handoff enabled,
it also supplies the first turn after an engine handoff. In another Session's brief,
a chat an automation rule started keeps its line and state but not its last
request or outcome. It shares one 16K-character bound
across Task state, reviewed Project rules, guidance and source pointers. Scoped
repository rules without a known relevant path stay lazy pointers. Omission
counts and exact reviewed revisions remain visible. A smaller brief alone does
not establish a smaller whole model prompt or measured savings.

## Tool loading compatibility

Station's tool-family protocol initially lists only `list_tool_families` and
`load_tool_family` (about 420 bytes, against roughly 77 KB for the full
delegated listing) for a credential minted at the family index. Loading a
family exposes the existing registrations and schemas under that credential's
private incarnation. Source selection, custody filters and call-time
authorization remain in force. Another credential starts with its own index;
rotation and revocation invalidate the old capability. Codex is the only engine
admitted, behind the **Codex tool families** preview (see
[Admit Codex to tool families](#admit-codex-to-tool-families)). Loading a family announces `notifications/tools/list_changed` on the
`load_tool_family` call's own response stream, because the stateless HTTP route
keeps no standing stream for a later notification.

Each tool's family is stated in one map
([`station-control-tool-families.ts`](../../src-server/tools/station-control-tool-families.ts)),
not inferred from its name; device and browser tools have their own Devices and
Browser families. The same family is the Tools catalog's `ai.kontour/tool-group`.

Station lists its tool schemas without what tells a model nothing: the `$schema`
dialect URL, zod's safe-integer bounds, `propertyNames: {type: "string"}` and
`additionalProperties: {}`. It also omits the arguments only Station's runtime
writes (`_userId`, `_sourceContext`), and `_delegation` and
`_delegationAttestation`, which Station's engine no longer writes and strips
from a model's call (the route derives a child's context from the caller).
Calls are still validated by each tool's own schema, so the runtime's values
still arrive and a value a model writes anyway is judged as before.

Claude keeps its existing native on-demand tool search. Station's orchestration
instructions tell Claude to load the named tools with ToolSearch only when the
Agent's loading is **On demand**, the one setting under which Station turns that
search on. Under **Harness default**, Claude Code decides and names the tools it
defers itself. External leases, ACP engines and Claude retain their static
selection, and so does Codex whenever it is not admitted. MCP transport
notification fixtures do not establish engine compatibility: an admission must
prove an actual family tool call before hiding the static catalog. Current
Claude tool search needs no Station preview switch.

Codex built-in Control and Knowledge credentials travel in private thread
JSON-RPC configuration as HTTP headers. They stay outside spawn argv and retain
**delegated-custody** assurance. With the **Codex browser and device tools**
preview on, a new Codex Session's Control tools travel on its bound
`dynamicTools` channel instead: no header token, the full catalog on every
thread, and no family loading. Only Station's in-process credential supplies
bound assurance; private delivery does not itself authorize browser or device
control.

### Admit Codex to tool families

Turn on **Codex tool families** in Settings > Feature Previews. It is off by
default and uses a new preview id (`codex-tool-families`), so a host that saved
the withdrawn progressive-tools choice is not opted in. With it on, a new Codex
Session gets Station Control as tool families when all of these hold:

- the installed Codex reports `codex-cli 0.167.0` or later (the version the
  [qualification](#qualify-tool-family-loading) passed). Station reads
  `codex --version` from the binary a Session spawn uses. An answer stands for
  60 seconds, because a mise or asdf shim can switch the Codex behind one path,
  and a probe that fails or hangs stands for 30 seconds before a retry. An
  older, pre-release `0.167.0`, unreadable or unrecognised version keeps the
  static catalog;
- Station Control travels on the header-token path. The bound catalog of the
  **Codex browser and device tools** preview never has families. A
  coordinator-derived Control server is on the header path, has a per-Session
  credential like any other, and is admitted;
- the Session is not an adopted fork of a thread Station did not start.

An admitted Session's credential starts at the family index, Station adds
`features.mcp_tool_list_changed: true` to the same private `thread/start`
configuration that carries the credential, and the orchestration instructions
gain the family-loading line. The instructions and the Session start share one
admission answer per start (one version probe at most), so the line appears
when the listing starts at the index. A start whose instructions were composed
without the line, including one composed for the bound catalog, holds a no, so
a preview change before the engine starts cannot admit it. The one exception
narrows: if this preview is switched off between composing the instructions
and starting the engine, the Session gets the full catalog. Knowledge keeps its
full listing.

Every start and resume mints a new credential, and loaded families belong to a
credential, so a resumed thread starts at the index again. Codex rejects a
family tool the model still holds from the thread's history with
`unsupported call` before it reaches Station; the model reloads the family and
continues (the qualification's resume case). A resume keeps families only when
its thread started with them (the resume cursor's `toolFamilies`); a thread
started with the full catalog keeps it, so its tools never disappear under it.
Changing the preview applies to new and resumed Sessions. A running Session
keeps what its credential was minted with: Codex re-lists only after
`list_changed`, which a switch-off could not send, so withdrawing families
mid-Session would leave it holding an index whose tools no longer answer. A
resume after the preview is off starts with the full catalog.

## Qualify tool-family loading

Run the live qualification before admitting an engine to tool families and again
after each engine upgrade:

```sh
npm run qualify:tool-disclosure
npm run qualify:tool-disclosure -- --codex /path/to/codex --receipt receipt.json
```

The [qualification command](../../scripts/qualify-tool-disclosure.ts) runs the
installed `codex` binary (the one Station's resolver finds, or `--codex`)
against Station's real station-control route with loading on for one fixture
credential. A local scripted Responses endpoint plays the model, so no paid
model is called and no operator configuration or credential is read. The script
calls `load_tool_family` for Agents, then calls `list_agents` only if Codex
offers it in a later model request. A case qualifies only when every step is
observed: the first request offers just the index, the route loads the family,
Codex lists tools again, a later request offers `list_agents`, that call reaches
Station and runs its read, and the result returns to the model.

It runs `codex exec`, and `codex app-server` with the station-control server in
`thread/start` configuration as Station delivers it, each with the feature off
and on. A resume case loads a family in one `app-server`, ends it, resumes the
thread in a new one with a newly minted credential, and requires the index
first, the held `list_agents` call refused, and a reload that works. Every case
mints its credential with Station's own Codex mint. Exit status 0 means every required case qualified, 1 means one did not,
and 3 means no binary was found (SKIPPED, not a pass). The feature-on cases
are required; the feature-off cases are reported controls.

Result on 2026-11-16 with codex-cli 0.167.0:

| Case | Result |
| --- | --- |
| `exec` or `app-server`, feature off | Not qualified: no list after loading, `list_agents` never offered |
| `exec -c features.mcp_tool_list_changed=true` | Qualified |
| `app-server -c features.mcp_tool_list_changed=true` | Qualified |
| `app-server`, `features.mcp_tool_list_changed: true` in `thread/start` configuration | Qualified |
| Resume in a new `app-server` with a new credential, feature in `thread/resume` configuration | Qualified: index first, held `list_agents` refused as `unsupported call`, reload works |

The qualifying configuration needs both halves: Codex's
`features.mcp_tool_list_changed=true` (an under-development flag, default off)
and Station's `list_changed` on the load call's own stream. Without either, the
qualification fails at the list-after-loading step. It does not establish that a
real model chooses to load a family, or recovers from a refused held name, as
the scripted model does. Engines
Station reaches over ACP (OpenCode, Kiro and custom engines) each bring their
own MCP client and remain unqualified. Claude keeps native tool search and is
not a candidate.

## Review and use a learning

In **Files → Folder and repositories → Learning review**, choose an exact standing
record from a done Task, or a rated response whose canonical turn belongs to
this Project. Edit the candidate's wording and expected effect, inspect its
supporting and conflicting evidence, then submit an evaluation and decision.
Knowledge Kit owns the revisioned lifecycle through its published API. Station
stores no parallel candidate index or activation state.

Approval and activation are separate owner intents. Activation registers a
revision for Project context consumers; it does not install a Skill, deploy a
rule, establish consumption or prove a successful effect. A Task brief quotes
only currently active, readable revisions, with their owner references and a
bounded omission disclosure. Trusted first-turn composition receipts retain
the included learning revisions. Review shows up to 100 recent Task turns, not a
complete historical consumption census; opening one still requires current
conversation access. Withdrawal and retirement remove future contribution.
Feedback edits retain exact bounded raw revisions; explicit deletion withdraws
every revision. A changed standing Task source needs review again. Retained
receipts preserve prior history.

No effect observations means no effect was observed. Source timestamps that the
owner did not capture remain unknown. A replaced Project slug or revoked source
cannot expose a cached candidate's identity or body. A refused index, detail,
evidence or prepared-source read clears the protected query namespace and closes
an open inspector or copied proposal. A fresh authoritative read is required to
reopen it. An initial unsupported-host read retains update guidance. This preview uses the
owner's private POSIX file adapter; hosted and Windows hosts do not offer it.

## Compact without rewriting history

The context-compaction preview offers a manual action and `/compact` only when
Station owns that operation. Declared native and ACP commands take precedence.
Engine-owned compaction stays attributed to its engine. Station checks that
the caller can change the current Session. Before sending chat history
to a summary model, it also checks that the engine may run for the chat's
owner. If that check fails, Station sends nothing to the model.

For a Task-bound conversation, **Refresh Task context** reads the current bounded
Task brief without calling a summary model. It also works before the first turn
when the canonical boundary owner confirms there is no active or uncertain
effect. Interactive conversations use the semantic-summary path. Both pin their
data in the existing durable boundary. The successor cuts prior native
and canonical model history; the original transcript remains append-only and
readable. It does not carry native tool, attachment or approval state forward.
Summary generation is a separate model effect and can fail or remain unknown. Its retained
input/output token observation is separate from provider receipt totals; missing
account, price and quota data stay unknown.
A boundary with uncertain execution is not retried under a new identity.

Automatic compaction requires an explicitly enabled, persisted per-conversation
policy and a confirmed current-session model-generation observation. Its
threshold is limited to 5–90 percent. Model identity, input accounting and fresh
capacity must match the actual connection; configured capacity or cumulative
billing totals cannot supply that evidence. Unsupported or unknown combinations
stay unavailable. Safe-turn admission, coalescing and retained backoff prevent
repeated summary attempts on the turn's critical path.

Turning the preview off holds a request that has not started generating a
summary and refuses a policy change still in progress. A boundary already
reserved still applies at the next cold start.

### Reuse the prompt prefix

Station Agent on VoltAgent puts stable instructions and tool definitions
ahead of the conversation. Live template values, memory and briefs join the
current user turn. If the active model, instructions or tool roster changes,
the provider sees a different prefix. Each provider decides whether it can
reuse cached input.

### Fold completed tool work

Enable **Tool folding** in **Settings → Advanced → Feature previews** to
shorten Station Agent prompts on VoltAgent. On a later turn, a completed client
tool call and its result become a one-line status summary. Authored messages,
assistant replies, and the full transcript stay intact. Active tool exchanges
still reach the model in full. Folding makes no model call and works alongside
summary compaction. Changing the switch affects the next turn.

### Inspect context and cache

Enable **Context and cache inspector** on a personal Station and open the
Usage tab from the context meter in a Station Agent chat. **Context and cache**
refreshes while Usage is open and shows the latest observed model step for the current turn. The token
breakdown estimates prompt parts independently of the provider's token count.
Delegated work counts delegation tool content included in the prompt. The
child conversation's own model usage remains in the usage tree.

A positive reported cache read is **Warm**. A reported zero is **Cold**.
Missing cache read data stays **Unknown**. The hit rate is the reported share
of input tokens read from cache. A context percentage requires a matching
capacity observation for the model that served the request. The panel also
shows the enabled compaction mode and automatic summary threshold. Live prompt
observations are held in memory and refill as the model serves new requests
after a restart.

## Measure what reaches the next Session

Run the continuation matrix from a prepared checkout. The two **long
handoff** cases start a scripted Codex conversation, then inspect the first
request sent to a scripted OpenCode adapter. They use the normal Station
handoff and an isolated event store. No provider credentials are needed.

```sh
STATION_HANDOFF_REPORT=1 npm run test:focused -- src-server/routes/orchestration/__tests__/conversation-continuation-matrix.qualification.test.ts
```

The fixture sends 40 user messages with 40 replies and one tool call per
turn. The first message limits a booking to 10 guests. Turn 39 changes that
to 27. With the default 8,000-token handoff budget, the observed counts were

| Extra characters per user message | Delivered | Omitted | Instructions delivered |
| --- | ---: | ---: | --- |
| 0 | 80 | 0 | Original and correction, in order |
| 1,600 | 37 | 43 | Correction only |

The test checks the omission notice against the actual messages, looks for
the complete corrected instruction exactly once, and compares the stored
source before and after the switch. Counts can change with the handoff
format. These observations measure text delivery. They do not measure model
recall, native provider resumption or cost.

## Retain supervision and question delivery

Supervision wakes the person's coordinator, so it also needs the
`coordinator-session` preview. Opted-in Task supervision retains the Task
incarnation, coordinator identity, checkpoint and known wait state. If no
coordinator is designated, open an existing chat from **Chats** or use
**Start a project chat**. In the chat’s **More** menu, select **Make this Houston**.
Open Task Details to set the wake limit and enable supervision. For a
fixed plan, [hand off the Task](../user/away.md) to stop new follow-ups
if the plan changes.
Reconciliation reads canonical Task and Session facts; an idle Session does not
prove unfinished work. Approval, capacity, quota
and indeterminate delivery remain waits, not invitations to launch duplicates.
The existing durable inbox places eligible work under the original request key.
For an uncertain wake, **Check original delivery** reads the receipt and
**Open original chat** opens the conversation that received the request.
Neither action sends another wake.

A supervision observation records the checkpoint wait and, when available,
the time Station checked it. The separate `hold` explains the last wake
decision. A duplicate needs a different update. Pending delivery needs
the original receipt. Unconfirmed delivery needs review and cannot be
resent. The minimum interval can show the next eligible time if it falls
before supervision stops. The total wake limit requires reviewing the
policy and restarting supervision. The no-progress limit requires a new
checkpoint. A timestamp describes eligibility at the last observation.
Recheck the source and original receipt before acting on an old observation.

Task-question versions are also a durable wake outbox. A restart between the
question commit and inbox submission can recover the original version and key.
Each attempt rechecks the lead and its current source access. Failed versions
remain pending with bounded deferral; they are not acknowledged as delivered.

## Compare usage and outcomes honestly

Open **Usage across Stations** and select a provider bar to see its reported
input and output tokens. Expand **Tokens & costs** to compare all groups,
including those without token counts. **Partially priced** means that the
estimate covers only some of the usage. Choose **View receipts** to inspect
individual records and their rate sources.

**Reported cost** comes from a saved engine receipt. For example, when Claude
Code supplies a cumulative USD total, Station keeps the latest amount in that
segment. A dash means the engine did not supply a value. A reported zero is
still a measurement. **Show estimates** displays estimates where the recorded
usage and rates permit them. It does not fetch missing rates or billing data.

Check the provider account for charges, subscription fees and quota use.
Station does not allocate a monthly subscription across chats. Neither a
reported cost nor a published-rate retail value establishes what you paid.
A current Task status is an owner fact, not an independent quality
score or proof that a learning saved money.

Retail capture uses reviewed Bearing catalog bytes and route/model-revision
bindings. Source artifact, URL, review time, effective/freshness bounds and cache
and reasoning semantics travel with the frozen snapshot. Missing or conflicting
route/category evidence stays unpriced. Historical reads never fetch today's
prices. Station supplies no invented price table or automatic direct-provider
mapping; the host operator must review an applicable owner observation first.

[Automation actions](../design/automations.md) reuse the same Task dispatcher,
budgets and inbox. Observing GitHub runs alone invokes no model. Action rules
need their own preview, enabled source and matching source grant. Automatic
repair publication additionally needs a proven credential-free repair execution
boundary and a separate deterministic publisher; a prompt or scrubbed environment
cannot establish that separation on a host with ambient write credentials.

Source and fixture evidence for these mechanisms does not establish provider
compatibility, installed/native behavior, live account billing, human usability
or causal cost savings. Those remain separate acceptance observations.

[Controlled visual captures](../learn/media/agent-efficiency-captures.json) retain
390/1440 light/dark examples. The learning comparisons show access granted →
read refused in the same captured component, with synthetic owner data. They do
not establish a live account, installed app or causal savings result. The
learning comparisons show the current dialogs, with the formatted source time,
the shared dialog layout and the **Review proposal** step.
Use them to compare access states. The compaction and usage examples show
an earlier layout. Automatic compaction now uses a switch, and token and cost
rows appear under **Tokens & costs**.

## Run an isolated GitHub repair

Enable **GitHub automation observations** and **Isolated GitHub repairs**
(`isolated-github-repairs`) in Settings → Advanced → Feature previews. Both start
off. This is a personal-host operator API preview: it has no agent/MCP grant
surface or hosted-tenant execution. Running the model can spend provider credits.
Docker, Python 3 and an immutable image containing the pinned Codex CLI must be
available. Repairs in Docker don't work on Windows yet: there the preview, a
repair profile and a `live` repair rule cannot be turned on, and a matching
failure starts nothing. The command below prepares and separately qualifies that image.
Under a [managed policy](managed-policy.md#network-exposure) that allows no
remote clients, the worker's relay binds loopback, and repairs are refused on
Linux (`repair-network-local-only`), where Docker reaches the host over its
bridge instead.

Use the authenticated operator API at `/api/isolated-repairs`. Requests use the
same current operator credential/session as other host administration; a paired
device's management scope alone cannot act as the operator in person. An older
host returns 404/not supported. The Project must name an admitted local Git
repository whose origin matches `owner/repo` exactly and whose local
`refs/remotes/origin/main` contains the selected base. Station does not fetch or
run the Project's setup commands while preparing it.

1. `POST /profiles` creates a disabled execution profile. Supply
   `{ "expectedRevision": 0, "profile": { "kind": "execution", "projectId": "…",
   "agentId": "…", "repository": "owner/repo", "repositoryId": 123,
   "image": "sha256:<immutable-image-id>", "model": "<explicit-model>",
   "reasoningEffort": "medium", "providerAuth": { "env": "REPAIR_PROVIDER_KEY" } } }`.
   Credential references may use Datum's `env`, `keychain` or `op` shapes;
   API responses omit those references and never carry the key. External secret
   tools have a ten-second deadline and bounded output.
2. Create a separate disabled `publisher` profile with repository/repositoryId,
   `appId`, `installationId` and `privateKeyAuth`. It can be configured after the
   repair without another model run. Its credential reference must differ from
   provider references. No App key is materialized while the repair worker runs.
3. Read `GET /profiles` for current revisions. Enable a profile with `POST /profiles/<id>/enable`, sending its current
   `expectedRevision` and `enabled:true`. Reconfiguration increments its revision
   and disables it; profile changes invalidate old execution/publication bindings.
4. `POST /sources` creates a disabled `github-poll` source: name, repository,
   optional existing `credentialSecretBinding`/poll interval, and grants naming
   the exact Project/Agent pair and `isolated-repair`. Also grant `publish-branch`
   if this source may later request publication. The poll credential is the
   existing integration-secret binding, separate from model and App references.
5. `POST /rules` creates a disabled rule with name, sourceId, exact matcher,
   episode policy, rateLimit, and this action:
   `{ "kind":"isolated-repair", "projectId":"…", "agentId":"…",
   "profileId":"<execution-profile-id>", "instructions":"<operator instructions>",
   "budget":{"maxProviderRequests":4,"maxWallRuntimeMs":300000} }`.
   Match the intended workflow path, same head repository, main branch,
   schedule/workflow_dispatch/push event and failure/timed_out conclusion. The
   episode needs keyFields and a green closeOn matcher. This budget limits
   requests and wall time; it is not a token or billing reservation.
6. Read `GET /configuration`, then enable the exact source through
   `POST /configuration/enable` with `{kind:"source",id,enabled:true,
   expectedFingerprint}`. A new rule starts in `observe` mode: it records
   `would-start` or `suppressed` decisions in the delivery history but never
   starts a repair. Observing still polls the source for GitHub runs (using
   API quota) as soon as the source is enabled. Each observed run also takes
   its dedupe key, so turning the rule `live` later does not act on that run. When those decisions look right, send
   `{kind:"rule",id,mode:"live",expectedFingerprint}`. Earlier observed events
   are not replayed. Read a new fingerprint between writes. A stale one
   refuses the change. Source, rule, profile and preview checks remain separate.
   A repair is bound to the rule's authority-bearing fields only (see
   [policy changes](../design/automations.md#policy-changes-and-the-start-mandate)):
   renaming the rule or changing its rate limit does not stop it, while any
   change to its source grant, matcher or action does. A pending repair whose
   rule was deleted or changed to another action kind is refused and never
   dispatches, even if the identical rule is restored later.

A matching failure creates one canonical Task and one durable repair run. The
worker receives source files and a short-lived, model-bound provider capability;
it receives no host home, App key or GitHub publishing token. The selected base,
failing run attempt, Task incarnation, policy/profile and source digest are bound
before execution. A regular-file census after verified worker removal produces
the patch and published blobs from the same bytes. Changes are limited to forty
paths with UTF-8 text content changes, 128 KiB per changed old/new file and 1 MiB of new content. Symlinks,
submodules, unsafe/colliding paths and protected controls refuse the proposal.

Use `GET /` to find the run by Task id, then `GET /<run>/artifact` to inspect its
source manifest, patch, worker evidence and digests. A candidate Task enters
Review. `POST /<run>/review` takes bindingDigest, resultDigest, verdict
(`approve`/`reject`) and rationale. Approval completes the Task. Read the artifact again to obtain `review.id`. It still cannot
publish: `POST /<run>/grant` separately pins bindingDigest, resultDigest, reviewId
and publisherId for fifteen minutes. `POST /<run>/publish` consumes that grantId
once. Turning the preview off ends an unused grant, so grant again after turning
it back on. The trusted publisher opens a draft PR; ordinary checks, human review and
the normal landing policy still apply. Main moving requires new reviewable
source; publication never silently rebases or overwrites a different branch.

A repair that fails blocks its Task, which says what stopped it and what helps:
Docker isn't running, the provider's key can't be read, the time limit is
reached. What another program reported is behind **Details**, without folders or
keys. Station's own relay decides what happens to the next failure:

- It passed on no model request. Nothing ran and nothing was spent, the run is
  `canceled`, and the next matching failure starts a new repair. It still counts
  toward the rule's hourly limit.
- It passed on at least one, or the Station that ran it ended. The result is
  unknown and may have cost credits. The run is `indeterminate` and holds back
  the next failure until an operator resolves it.

Moving the Task on clears the reason.

`revoke` and `cancel` accept an empty JSON object. Cancellation cannot undo an
unknown remote effect. A crash or ambiguous result stays **indeterminate** and
cannot replay or consume its grant again. `POST /<run>/followup` records a
rationale. Once the exact worker is stopped and the owning operation is settled,
`POST /<run>/resolve` requires `acknowledgeUnknownEffects:true` and rationale to
release global admission while retaining indeterminate evidence and its episode
fence. A failed durable release is retryable and cannot be archived as released.
`POST /<run>/archive` retains terminal records; an indeterminate record additionally
requires explicit resolution. Sixteen unarchived run records and 128 archived records
bound retention; export retained state through normal operator home-management
procedures before exceeding the archive ceiling. Repair-run history is not automatically
pruned to make room.

Preview/source revocation stops future execution and publication. Current
operators can still inspect retained evidence and disable, revoke, cancel,
resolve or archive it. Every route is private/no-store. Desktop host UID mapping, live model/account billing and causal savings need
separate qualification. The fixture suite and container command do not establish
those claims or authorize enabling a source on the operator's behalf.

## Qualify the container boundary

With Docker running, build the public generic worker using an explicit Codex CLI
version, then supply the immutable local image ID it prints:

```sh
npm run qualify:isolated-repair:prepare -- --codex-version 0.156.0
npm run qualify:isolated-repair -- --image sha256:<image-id>
```

Then try whole repairs, from a failed run on GitHub to the Task a person reads:

```sh
npm run qualify:isolated-repair:journey -- --image sha256:<image-id>
```

The [journeys](../../scripts/qualify-repair-journey.ts) use the real controller,
ledger, Task graph, container and command line; only the provider is pretended,
so no model runs and no key is needed. Docker cannot be reached and the next
failure is repaired; a person stops a repair; the Station that runs one is killed
and another starts. Run both commands for each new version of
`@kontourai/flow-agents`. Without `--image` only the part that needs no Docker
runs.

The [qualification command](../../scripts/qualify-isolated-repair.mjs) uses an
isolated fixture workspace and synthetic provider credentials. A local Responses
fixture directs the real CLI to change one file. It also exercises the public
worker's credential-root mount refusal before provider dispatch, verifies absent
host paths and credential channels, checks read-only root/source mounts, and
requires container cleanup. It removes only its own temporary workspace and
network. It does not call a live model or publish anything.

The generated private receipt and patch are under
`.kontourai/repair-worker-qualification/<invocation>/`; `--output-root` selects
another parent. A clean source snapshot is required for a `PASS` receipt. A dirty
snapshot is labelled `DIAGNOSTIC_ONLY` and exits 3. The source revision, Git status and script
digest are checked again before writing the result. A completed worker invocation
retains its captured stdout, stderr and public receipt; admission failures can
leave no receipt. Missing completion or failed cleanup cannot produce a `PASS`.

The named bridge is pinned by its observed Docker network ID. It permits outbound
network access; this is credential-mount qualification, not an egress firewall.
Desktop UID mapping remains unverified. The authenticated repair API above is
a separate consumer with its own Task/source/review/grant checks. This command
does not configure that consumer, enable sources or change the CI selector.
