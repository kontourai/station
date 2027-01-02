# Session API: the programmatic chat surface

This is the reference for driving a Station chat session (any agent — Station agent,
External agent, ACP-connected — see [glossary](../glossary.md)) entirely over HTTP, with
no UI in the loop. It is the API-parity contract for the composer: every action a human
takes in the chat dock has a documented, scriptable equivalent here
(`docs/design/chat-composer.md` §4).

The default-off **Session goals** preview adds inspection and paused-objective
editing in Details › Setup. Its scriptable equivalent is
`GET` or `POST /api/orchestration/sessions/:threadId/goal`; use the current
execution Session ID rather than the Conversation ID. Reads do not start or
resume an engine. Writes require an authenticated person with
`orchestration:operate`. Setting a Goal requires permission to change
the Session. Permission to end work there suffices to pause or clear it.
The current Codex adapter supports save
paused, pause and clear; a Muse Session on `muse serve` supports read, pause
and clear. Resume and Station-managed execution are unavailable.
See [Session Goals](api.md#session-goals) for commands and uncertain outcomes.

A Session that started in a worktree of its own records what became of its
output once: `GET` or `POST /api/orchestration/sessions/:threadId/worktree-settlement`
(discarded, kept, released or cleaned up without a decision), and which
branches still have commits of it. Any Session of
the conversation names it. A chat's Details calls it to discard the chat's
worktree. See [Worktree output settlement](api.md#worktree-output-settlement).

For foreground chat, the canonical execution surface is
`POST /api/orchestration/chat`. It accepts an
Environment + Agent target and a message. Station resolves the Agent's engine,
model, and workspace binding on the target Environment. A bound continuation
uses `POST /api/orchestration/chat/:conversationId/continue`; it preserves the
Environment, workspace and current Agent/engine binding. Supported per-turn model
overrides remain explicit choices. Two separate read paths show
what happened: a point-in-time JSON replay and a live SSE feed.

On a personal Station, reading a chat does not let you send to it. A
device with limited access can change only its owner's Sessions. When
the Station owner has identified part of a chat as somebody else's,
they can still stop work there, but cannot continue the chat
(`chat-part-somebody-elses`). Nobody can approve a request in that chat.
A person who can answer it can still deny it. Start a new chat to continue
working. While the owner hasn't said yet whose a chat is, their message in it is
refused with `owner_answers_first`. Project membership alone does not let a
person run a coding engine on the owner's computer (`engine_owner_only`).

When a turn runs with normal approvals in a chat set to full access,
`turn.started.fullAccessRefused` says why. The value is `device` when
the sending device cannot use full access, `outside` for an unknown
sender, or `choice` when Station can no longer rely on the earlier
full-access decision for automatic work.

With [Private memory](api.md#private-memory-preview) enabled on a personal
host, query `GET /api/knowledge/memory/chat-modes` when the picker opens.
A new chat with a restriction uses `POST /api/orchestration/chat/with-private-memory`.
Send the same foreground body with `initialChatMemoryMode` set to `read-only`
or `temporary`. This route requires a person typing on a recognized Station
client. An older host can refuse the request. Keep the mode and client turn
ID together through delivery lookup and manual retry. Never retry by dropping
the restriction. For a recorded conversation, read or update its preference
with `GET` or `PUT /api/knowledge/memory/chats/:conversationId`.
When others can read the answers, Station leaves the owner's private
memory and profile out of the turn regardless of this preference.

For a new Session that announces `session.started` before its adapter start
returns, an accepted start awaits that event’s durable commit. Built-in adapter
queues report the announcement synchronously at enqueue, so an earlier event
blocking the consumer cannot bypass the wait. A per-thread commit signal yields
while publication retries. Each built-in adapter queue permits one active consumer.
Closing its EventStore or abandoning runtime initialization revokes that service’s
consumer and registry subscription. Permanent loss of the consumer or settlement by another
service ends the wait immediately with a typed indeterminate error. A recoverable
stream fault settles only an announcement already pulled and lost; other pending
starts keep waiting for the replacement consumer. A start already committed
retains accepted truth after a later stream fault.
If the announcement settles
without a durable append, or five seconds pass without confirmation, the command
returns `indeterminate`, attempts provider cleanup, and retains no in-memory
start-owner send authority. Event settlement and failed-start cleanup share the
same interim-owner revocation path. Inspect the Session before
retrying. Adapters that defer their `session.started` announcement until after
the adapter start returns retain their deferred-start semantics: acceptance
does not promise that later event is already durable, and the accepted owner
can still send through the in-memory fallback while it publishes.

Provider handoffs retain the Conversation ID and append linked execution
Sessions. Returning to a compatible built-in engine can resume its earlier
native thread with a bounded seed of the intervening conversation, after the
previous engine confirms retirement. Unsupported or unbound history uses
bounded replay. An explicit fork creates a separate Conversation. A handoff
while the current Session still has a turn running, or has not settled, is
refused (`409`) with `code: "conversation_handoff_predecessor_busy"`
(`CONVERSATION_HANDOFF_PREDECESSOR_BUSY_CODE`).
The handoff routes refuse a request that conflicts with the conversation's
state with `409` and a code from `CONVERSATION_HANDOFF_REFUSAL_CODES`:
`conversation_handoff_idempotency_conflict` (the key already names a different
target or message), `conversation_handoff_awaiting_target` (an earlier handoff
is reserved and its target Session has not started),
`conversation_handoff_session_changed` (a staged handoff named a Session the
conversation has moved past) and `conversation_handoff_context_change_pending`
(a staged handoff met an unsent context change). An ordinary `/chat` send that
meets a reserved handoff is refused the same way, `409` with
`conversation_handoff_awaiting_target`.

An ordinary follow-up is refused while the native return's seed-bearing turn
has no observed completion, including a failed or uncertain turn. Acceptance of
the native Session start alone does not confirm delivery of its catch-up context.
This refusal does not automatically resend the seed or reopen the start boundary.
Delivery and current native identity are checked again synchronously at provider
dispatch, including resumption of a prepared turn. An identity replacement after
continuation resolution cannot borrow the earlier identity's completion.

A handoff that is not a native return, or a plain continuation with no
deliberate context boundary, is not stranded by a failed or stopped seed-bearing
turn: the next ordinary follow-up starts a successor Session with a freshly
pinned bounded seed of the whole conversation, never the failed Session's native
cursor. That holds again if the redelivery's own turn is stopped. Neither is
stranded when the engine refuses to start the new Session (a model it does not
offer, a missing sign-in): no turn carried the seed, so the next follow-up starts
another successor with it. A seed turn that is still open or
uncertain is refused, as is a failed native return, context-boundary seed or
fork seed. These refusals carry the code `conversation-context-unavailable`.
When the engine refused the start after a context boundary that carries history
or a summary, the message asks the person to choose again how to continue.

New native-return reservations pin the exact catch-up text and its SHA-256 digest
alongside ordered source Session cutoffs and omission facts in the existing event
store. Each cutoff is an exclusive `afterSequence` and inclusive `throughSequence`
within that Session; sequence numbers from different Sessions are not comparable.
An intervening source append refuses reservation before a successor is created.
A retry rechecks source authorization and native ownership and uses the pinned
text. A legacy reservation with no pin refuses rather than reconstructing new
context under its old identity.

The authorized handoff status projection exposes `contextDelivery` for these
reservations: `seedDigest`, `sourceCutoffs`, `omission` and observed `status`,
without the seed text. `acceptedTextThrough` appears only after the correlated
seed-bearing turn completes with a matched native identity and no omitted or
shortened text messages. Non-text rows remain counted and excluded by the text
projection. Failed, pending or uncertain delivery and truncated seeds never
acknowledge the complete text range. These are Station observations, not proof
that a provider retains its transcript indefinitely. A known native identity is
captured in the prepared invocation. If the first identity arrives during the
turn, the exact correlated engine completion can supply its opaque identity key;
absent or conflicting observations leave delivery unverified. A witness never
derives that identity from a later mutable carrier binding. A rebind before
completion cannot credit the replacement
identity with context sent to its predecessor. Context-start consumption
remains a separate boundary; ordinary context replacement and fork delivery are
not qualified by this native-return receipt.

A `continue-from-history` context boundary starts a fresh engine Session and
carries the chat text. It skips native resume even when the predecessor
recorded a cursor. Both these starts and seed-backed ordinary continuations
pin their exact text and source cutoffs before the replacement provider
starts. A seed reads each message at its full size, including a reply Station
stored out of line, so a long reply is seeded whole or disclosed as omitted,
never cut to its preview. Retries recheck source access and use that pin, even if a cursor becomes
available later. Ordinary reuse requires the seed-bearing invocation's exact
completion witness and, where required, its current native identity. Failed or
ambiguous delivery refuses further ordinary turns rather than silently dropping
history. The start boundary remains consumed by its accepted start receipt; that
is separate from seed delivery and is not reopened by a failed first turn.
`empty-next-cold-start` deliberately carries no prior transcript, while retaining
Agent instructions. Context witnesses are derived proof: a failed projection rolls back its own
update and cannot roll back an observed canonical provider terminal. Missing
proof still refuses continuation. Native cursor and structured native-memory paths retain
their own contracts and do not acquire a literal-seed acknowledgement by inference.

Saved forks reserve their selected copied context in the same EventStore before
creating the file transcript. The first native turn carries that saved seed; an
ordinary follow-up refuses if the seed-bearing turn failed or has uncertain
completion. Later native transcript reads include both the copied parent rows
and new runtime turns. This is an independent Conversation, with explicit parent
provenance, rather than another child Session in the parent's lineage.

A fork may be recorded as a side chat of its source (`relation: 'side-chat'`,
behind the `side-chats` Feature Preview). It is an ordinary fork with a marker:
its saved context, first send and delivery are those of any fork. The fork is
recorded on the side chat alone, so the source conversation gains no event and
keeps its history time and archive state; a source that was archived stays
archived, and still lists its side chats. The side chat is saved under an
ordinary fork's title, and it never wrote a fact to its source, so deleting an
unsent one leaves none there. `read_conversation` does not return the marker. With
the preview on or off it names a side chat's parent and branch turn as it does
any fork's, and carries no `sourceSessionId` for it. With the preview off the
conversation list and point reads carry no fork facts for a side chat, and its
source's `forkedTo` does not list it.

An authorized fork with no provider Session opens as `fork-ready`, with
`transcript.owner: 'fork-context'`. First send creates the real provider Session;
opening alone does not. The engine replay is text-only; non-text entries stay
in the saved history and attachment references retain their existing retention
rules. Mutable titles are read from the owner/digest-checked file record; after
handoff, lookup uses the current authorized execution projection. These display
updates do not change the pinned context. Deleting an unstarted fork tombstones its saved seed
under the existing lifecycle guard before file cleanup, so a failed cleanup
cannot make it eligible for later activation. Runtime-owned history remains
read-only through that file deletion route. These paths have scripted local
qualification; live installed-provider acceptance remains unverified.

The compact conversation reader used by `read_conversation` and the SDK's
`readConversation` preserves message Session attribution. Versioned `provenance`
reports the ordered Sessions, providers, handoffs, requested native returns and
explicit fork ancestry. A requested native return is separate from observed
native identity and turn completion. Missing or unavailable provenance means
unknown; history access remains scoped to the caller, including every linked
Session. Pagination and truncation still apply.

Independent [Task room agent requests](../design/task-room-agent-requests.md)
use the existing delegation route with a separate durable request journal.
They do not replace foreground chat or the Task's current-session association.

## External clients using Station tools

For a local app that needs conversation history across Sessions or optional
turn control, see the paired [stdio server preview](cli.md#local-conversation-server).
The following HTTP recipe grants selected tools for one Session.

The lease is personal-host, loopback-only tool access. Its
[operator routes](../../src-server/routes/mcp/station-control-external-client-routes.ts)
compose the existing token registry, server-recorded caller, selected-tool MCP
server and per-tool authority. They do not create a Session or Environment,
expose the internal API token, transfer provider sign-in, or turn an external
client into a Station-managed engine. Remote OAuth/TLS onboarding is outside
this surface. Station consuming an external MCP server is a different journey.

**Authority.** The explicit personal-host setup action is authorized by a current
device credential minted through the owner-home file-proven local-grant path.
`access:manage` is an additional route gate, not sufficient authority by itself;
personal tokens are refused. This action does not require a second per-issuance
ConsentTransaction. Browser/plugin-origin consent flows retain their own
transactions and decisions; they cannot inherit this setup authority.
UI-bootstrap/browser approval and the internal process credential are not this
authority. The requested Session must already have a recorded operator owner,
Conversation and Project ID, and the current Project must still match that ID.
The caller cannot provide actor, Project, Environment, assurance or server fields.
Legacy slug-only Project lookup does not authorize issuance.

The Session may be stopped or historical: it is an existing recorded context,
not a liveness claim or an execution grant. Issuance does not start, resume or
revive its engine. An earlier stop is not replayed as revocation of a newly
authorized lease. A subsequent Session-token revocation hook removes leases
then bound to that Session; expiry, explicit lease revocation, issuer standing,
current scope and process restart remain independent invalidation paths. This
is the precise meaning of `process-and-session-bound` in the response.

| Operation | Request | Result |
| --- | --- | --- |
| `POST /api/orchestration/station-control/external-clients` | `{sessionId, allowedTools, ttlSeconds}` | `201 {success:true,data:{leaseId,sessionId,project,allowedTools,expiresAt,lifetime,config}}` |
| `DELETE /api/orchestration/station-control/external-clients/:leaseId` | Exact lease ID; no bearer needed in the body | `{success:true,data:{revoked:true,leaseId}}`, or non-disclosing `lease_not_found` |

The request is bounded to 4096 bytes. Tools and TTL are required: choose one or
more of `read_conversation`, `board_read`, and `board_pin`, without duplicates,
and an integer lifetime from 60 through 3600 seconds. `config` contains the
actually bound loopback URL and an `Authorization` header with a separate scoped
bearer. It is returned once with `Cache-Control: no-store`; do not log it, put it
in argv or a URL, or commit it. The [CLI](cli.md#mcp-clients) stores this response
in a new private file and prints only metadata.

Each lease has independent identity. Runtime token refresh and other client
setup do not replace it. Explicit lease revocation leaves other credentials
alone; Session revocation removes its runtime and client credentials. The
registry is in memory, so process restart loses all leases. The issuing device
must still hold access administration and valid account standing under the
existing grant owner; revocation or narrowing refuses descendant leases. This
check retains only server-side device identity/time, not its bearer. Replacing
that operator grant can therefore invalidate its existing client leases.
Owner/Project/Conversation binding is rechecked from current Session records on each request
and call, including current Project identity; changes refuse instead of silently
rebinding the client. Initial tools retain their existing data scopes:
conversation reads use owner/reference rules, and Board tools address the
operator's own Boards. Recorded Project context does not turn self-owned Boards
into a Project partition. These tokens
are header-only and retain `delegated-custody` assurance. They never acquire the
`bound` assurance required by browser tools, nor replace their approval flow.

### Configure an existing local client

Select an already-created operator-owned Session in the intended Project. Run
`station mcp-clients authorize` for the saved installed local profile when it
needs a file-proven grant, then create a private configuration as shown in the
CLI reference. Do not create a fictitious Session or export the process-wide
internal credential to make setup succeed.

For Codex CLI, use the returned URL and an environment-backed bearer, preserving
client-side mutation approval. The following starts a fresh Codex client under
its own existing sign-in; it does not resume or take control of Station's native
thread. Only run it when you intend to start that client:

```bash
node --input-type=module - /absolute/private/path/station-client.json <<'JS'
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const lease = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const token = lease.config.headers.Authorization.slice('Bearer '.length);
const clientEnvironmentKeys = [
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TMP', 'TEMP',
  'LANG', 'LC_ALL', 'TERM', 'COLORTERM', 'CODEX_HOME',
  'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME',
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS',
];
const env = Object.fromEntries(clientEnvironmentKeys
  .filter(key => process.env[key] !== undefined)
  .map(key => [key, process.env[key]]));
env.STATION_CLIENT_TOKEN = token;
const child = spawnSync('codex', [
  '-c', `mcp_servers.station.url=${JSON.stringify(lease.config.url)}`,
  '-c', 'mcp_servers.station.bearer_token_env_var="STATION_CLIENT_TOKEN"',
  '-c', 'mcp_servers.station.default_tools_approval_mode="prompt"',
  '-c', `mcp_servers.station.enabled_tools=${JSON.stringify(lease.allowedTools)}`,
], {
  stdio: 'inherit', windowsHide: true,
  env,
});
if (child.error) throw new Error('Could not launch Codex.');
process.exitCode = child.status ?? 1;
JS
```

The command uses the client configuration described by the [official OpenAI MCP
documentation](https://learn.chatgpt.com/docs/extend/mcp?surface=cli); installed
`codex mcp add --help` also exposes `--bearer-token-env-var`. This recipe avoids
writing a plaintext token into Codex's global configuration. Its explicit
environment list excludes Station's internal/operator credentials and provider
API keys; the client uses its own existing sign-in. The scoped bearer
is intentionally entrusted to the client process; that is not in-process caller
assurance or protection from the client itself.

Verify the selected tools are visible before asking for a scoped conversation
read. Obtain the client's approval before a Board mutation and verify the
result separately. Configuration success is not operation success. A disconnected
client may still have an unexpired lease; revoke it explicitly when done. A lost
mutation acknowledgement remains unknown and must not be automatically replayed.
Expired, revoked, restarted or changed-authority leases refuse and require a new
explicit setup; this endpoint does not provide an OAuth login or silent renewal.

**Evidence limit.** Scripted API/CLI tests cover issuance/refusal, selected MCP
catalog delivery, private-file handling, token isolation, revocation, expiry and
restart. The earlier independently maintained Codex consumer receipt used the
private lab SPI. It does not qualify this new public onboarding path. A fresh
operator/client journey, actual mutation approval and independent persisted
result check remain required before claiming that journey qualified.

---

Execution summaries can include `modelRoute: {connectionId, label, endpoint}`.
It is a safe route snapshot from the engine launch: `endpoint` is an HTTP(S)
origin without credentials, and no proxy key is included. Older sessions may
omit it. Changing saved connection settings alone does not rewrite the snapshot;
a new configured execution records its actual route.

## Visual Skill presentation

Installed [Skill experiences](skill-experiences.md) use this same foreground
Session lifecycle. A supported inventory advertises `executionContract: "1.0"`.
An explicit composer send may carry `skillExperience` with pinned installed
identity, validated inputs and a client turn ID. Project Environment defaults are
resolved normally; remote execution is refused for this contract.

`GET /api/orchestration/sessions/:threadId/skill-experience` projects immutable
invocation history across existing conversation lineage. Canonical turns,
requests, answers, decisions and outputs remain the execution facts. A removed
source leaves history readable and refuses subsequent source-backed effects.
Rich frame reads/answers additionally bind `{identity, eventId}` in
`expectedSkillExperience` and require its fresh `agents.invoke` grant. Ordinary
user controls omit that frame-specific admission.

## Start a conversation

```
POST /api/orchestration/chat
Content-Type: application/json
```

```jsonc
{
  "target": {
    "environment": { "kind": "current" },
    "agent": "codex",
    "model": {
      "override": "optional model id",
      "options": { "effort": "high" }
    },
    "workspace": {
      "kind": "project",
      "projectSlug": "station",
      "cwd": "/work/project/subdir"
    }
  },
  "message": "Inspect this change",
  "clientTurnId": "unique-key-for-this-turn",
  "conversationId": "optional caller-chosen continuation id"
}
```

`workspace.cwd` is optional for a Project target. When supplied, its path must
exist and resolve inside that Project's configured working directory,
including symlink resolution and whole path segments. The example assumes the
selected Project contains `/work/project/subdir`. An outside or unresolvable
override refuses before execution. A separately verified remote workspace keeps
its remote-path admission; the controlling Station does not resolve that path
against its own filesystem.

A plain-folder workspace (`{ "kind": "directory", "cwd": "..." }`) starts the
engine in a folder that is not confined to a Project, so a paired device needs
the operator's `coding:exec` grant to name one (one of the owner's own devices
with owner-device standing counts as the operator in person); without it the route answers
`403` with `code: "working-directory-not-granted"` and starts nothing. This
applies to `/chat`, `/chat/delegated`, `/chat/background`,
`/conversations/:conversationId/handoff`, `/conversations/:conversationId/staged-handoff`
and `POST /api/orchestration/delegations`;
the other routes the rule covers are listed in the [API reference](api.md#choosing-a-working-folder).
The operator credential is unaffected, and so is the roundtrip script at the end
of this page when it runs with the operator credential (a paired device's
credential needs the grant).

For a saved Environment use `{ "kind": "saved", "id": "..." }`. The
controlling Station reaches that Environment through its configured peer or SSH
access, rewrites the forwarded target to `current`, and the target Station resolves
its own Agent. Tunnel URLs, provider IDs, and connection IDs are never request
inputs that choose where work runs; the one place a connection ID appears in a
request is the `expectedEngine` precondition below, which can only refuse.
Tunnel URLs are never response data.

Calls made by a station-control Agent also pass the
[dispatch authority checks](../guides/self-configuring-agent.md#dispatch-authority):
owner and Project scope constrain local work, and remote reach requires a bound
operator caller. These checks also cover input replies and follow-ups. They do
not replace the operator UI or paired Device's own request authorization. A new
Session such an Agent starts on this Station with no `workspace` runs in the
calling Session's own Project when that Project has a working directory and
the Session's owner may dispatch there, and a refusal for scope is
`station_control_out_of_scope` with a `reason`.
For a new Session, Station repeats the folder decision immediately before it
starts the engine. If the folder no longer resolves to the admitted canonical
path, or the directory the engine would start in belongs to another scope, the
request returns the same typed `403` and no engine starts.

On a machine whose [managed policy](../guides/managed-policy.md#engines) does
not allow the target engine, `/chat`, its continue route and a handoff answer
`403` with `code: "managed-policy-engine-refused"` (`kind:
"permission_denied"`, not retryable): no Session starts and no turn reaches an
existing Session on that engine, which is kept.

An Agent that messages, interrupts, or waits on an existing Session uses
station-control's [Session control](../guides/self-configuring-agent.md#session-control)
tools, which call their own agent-only routes under
`/api/orchestration/session-control` rather than the routes above. That guide
also distinguishes ordinary idle from a verified requested-work settlement,
including the history-dependent limit on untagged terminal acknowledgement.
Its read-only companions, `list_project_activity` and `get_session_digest`, call
`/api/orchestration/session-activity` (see
[Station Control Project Activity](api.md#station-control-project-activity)) and
read as the calling Session's owner within the caller's Project. A person waits
on, digests and lists their own Sessions through separate person-facing leaves
under `/api/orchestration/session-reads` (see
[Person Session Reads](api.md#person-session-reads)), which refuse every
station-control request.

The response is a foreground handle containing `conversationId`, `sessionId`,
`providerTurnId`, the
resolved Agent target, and an `ExecutionResolutionReceipt` describing the Environment,
Agent, engine kind, provider, and honest model launch plan. When the send started
its Session (a new conversation, a successor, or a handoff target), the handle also
carries `sessionStarted: true`, and the receipt's engine is that Session's. A turn
sent to an already-running Session omits it: the receipt then describes the Agent's
current binding, which can differ from the engine that Session runs on. A replay
answered from an earlier attempt's turn says the same as that attempt: a handoff
replay carries it, and a same-key retry carries it when that Session's recorded
start was for this key on the engine the receipt names (not after the Agent was
repointed, and not for a Session started before Station recorded the key). A validated continuation
without an owned-worktree binding reports its server-read bound directory rather
than the Project's current default, including an accepted-key retry. Owned-worktree
bindings retain the existing repository-root receipt form. Changing the default
affects new Sessions; continuing a qualified retained Session still requires
current authorization for its recorded directory. The receipt itself grants no
authority.

Station derives delegation lineage from the verified calling Session. A child
can call `delegate_task` to start another child in its current Project on
this Station, subject to its inherited tool and depth limits. The request never
chooses its own parent or root. A child calling `send_message` still receives
`403` with `delegated_tool_blocked`. A child at its depth limit receives
`delegation_depth_exceeded` if it tries to delegate. See [tool-policy
delivery](../conformance/tool-policy-delivery.md).

A delegation's dispatch response (`POST /api/orchestration/delegations`) also
carries `resolution.confinement` once its session has started (#2494). It is
the session's confinement record, read back from that session's own
`session.started`: the level, whether it was required, the posture the engine
reported applying at that start (`confined`, `no-mechanism` or
`configured-but-failed`), the mechanism (`codex-sandbox`, `seatbelt` or
`bubblewrap`), workspace access and policy basis. A Seatbelt or bubblewrap
record also lists the kinds of writes its profile grants (`writeGrants`), and
says `network: 'restricted'` when the Station's
[`confinedNetwork`](config.md#optional-fields) policy limited the started
process to Station's egress broker (#4769). An absent field means the network
was open. On Linux `leftOutFiles` says how many single files of a crowded home
folder the session can't read. New starts fail when required confinement is unavailable, including
when full access comes from a delegating session. Older records can describe a
downgrade to Auto without a sandbox. In those records `fallback` names the reason
(`confined-credential-unavailable`, `config-root-pinned`,
`resume-bound-elsewhere` or `workspace-too-broad`). It
describes the start: a later per-turn re-tightening or grant revocation does
not update it until the next start. It is absent when the start recorded none
or its record was not readable when the response was built. A refused start
answers with the refusal's closed code (`confinement_mechanism_unavailable`,
`confinement_workspace_incompatible`, `confinement_not_observed`) and leaves
the conversation able to start again.
A start whose required confinement has no mechanism on this host is refused
before anything starts, as is one whose restricted network no mechanism here
can enforce (`confinement_mechanism_unavailable`, naming why). See
[confinement providers](../design/approval-posture-server-ordered.md#410-confinement-providers-2494).

### Find out what became of a send

An existing keyed send with different submitted input returns HTTP `409`,
`success: false`, and `code: client_turn_input_conflict`; it does not accept a
new turn. The original input can still replay its provider turn. This applies
to the foreground, background, continue and explicit handoff orchestration routes.
Conversation-wide replay and live-key joins compare retained original proof
before returning a prior turn or reserving a successor Session. Inbox admission
also compares known proof before answering queued; queued placement retains that
server-captured digest through restart. Accepted handoff replay compares retained
original input proof without starting or sending again. While the inbox is actively placing a key, its route guard
may refuse a retry with `client_turn_in_flight` before this comparison; that
transient refusal accepts, queues and replays nothing. The legacy handoff marker
alone binds prepared effects, including trimmed text; it cannot establish the original raw input. Legacy rows
without original digest proof remain unknown, and older binaries cannot enforce
these conflicts. Foreground, delegated, background and continuation sends
require `clientTurnId`; a missing key is refused before dispatch with
`client_turn_key_required`. Other surfaces retain their own key contracts.
See [TurnDeduplicator](../architecture/module-map.md#turndeduplicator) for
the exact submission scope, unsupported-input refusal and mixed-version limits.

A send that names its own idempotency key (`clientTurnId`, up to 200
characters, not starting `memory-continue-`, which Station reserves for its
own continuation after a memory kill and refuses with `400`) and its
`conversationId` can be looked up afterwards, for example by a device whose
connection dropped before the answer arrived, or that was closed mid-send:

```
GET /api/orchestration/conversations/<conversationId>/turn-deliveries/<clientTurnId>[?projectSlug=<slug>]
```

The lookup is read-only: it never sends, claims or releases anything. An empty
id, a `conversationId` over 512 characters or a `clientTurnId` over 200 is
refused with `400`. A successful lookup answers `200` with `data.outcome`:

| `outcome` | Meaning | Send the same key again? |
| --- | --- | --- |
| `not-received` | Nothing on this Station holds the key for you: no request carrying it is being handled, and no Session of the conversation holds a turn claim for it, except one whose owner died before it began invoking the engine (the next send of the key takes that claim over). Also the answer for a message the conversation's [inbox](#let-station-hold-a-follow-up) refused or that was withdrawn. | Yes — the same key can only ever make one turn. A refused held message is likely to be refused again: read its `reasonCode` in the inbox first. |
| `received` | A request carrying the key is being handled now (its Session may still be starting), or a live owner holds its turn claim. An unresolved claim reads `received` for at most 15 minutes, then `indeterminate` (an engine accepts a turn in seconds). A message the conversation's inbox is sending right now also reads `received`. | No — wait and ask again. |
| `queued` | The conversation's [inbox](#let-station-hold-a-follow-up) holds the message you sent behind a running turn, and Station sends it itself when that turn ends. It is safe to close the app. | No — withdraw it through the inbox instead. |
| `started` | The engine accepted the turn; `data.sessionId` and `data.turnId` name it. | No. |
| `indeterminate` | The turn may have reached the engine and nothing can prove it either way (its owner died after it began invoking, or gave the claim up after a failed engine call). | No — inspect the conversation. |
| `expired` | The turn was sent and retention evicted its record. | No. |
| `unknown` | Nothing here holds the key, and this Station forwards the conversation's sends to another Station or Environment, so it can prove nothing: the Project named by `projectSlug` defaults to another Environment, or this Station process forwarded a keyed send for the conversation (also when the conversation began here). | No — treat it like `indeterminate`. |

An authorized lookup that finds an explicitly settled prepared turn instead
answers `409` with this error envelope, not a successful delivery outcome:

```json
{
  "success": false,
  "error": "This turn was cancelled. A new request requires a new turn key.",
  "code": "client_turn_settled",
  "disposition": "cancelled"
}
```

The actual disposition is `cancelled` or `definitively-refused`. For the latter,
the fixed message is `This turn was definitively refused. A new request requires
a new turn key.` Neither case invents a provider turn ID or represents settlement
as `started`, `expired` or `indeterminate`. An ordinary POST that retries the
retained settled key is also refused with `client_turn_settled`; a deliberate
new request must use a new `clientTurnId`. The successful foreground handle and
lookup DTO are unchanged. This compatibility contract adds no HTTP operation
for preparing, cancelling or resuming a turn.

A conversation you may not read answers like a key nothing holds, so the
lookup reveals nothing about other callers' conversations. Read authorization
precedes claim inspection: an unreadable local conversation still answers
`200` with `not-received`, without a settlement code or disposition. The existing
forwarding rules above still apply to an absence answer. `received` comes
from the request being handled in this Station process, so a Station that
restarted answers from the turn ledger alone; pass `projectSlug` when the send
named a Project, so a Project that runs elsewhere answers `unknown` rather than
`not-received` after a restart too. The lookup is on no Station Control tool's
route table (an Agent cannot call it); a paired device reaches it with
`orchestration:read`. `@kontourai/station-sdk/client` exposes it as
`getTurnDelivery(apiBase, conversationId, clientTurnId, { projectSlug })`.

While a keyed send is being handled it is recorded for this lookup; if more than
1,024 keyed sends are in flight at once, a new one is refused with `503` and
`code: "foreground_delivery_capacity"` before anything runs (send it again).
This applies to `/chat`, `/chat/delegated` and `/chat/background`.

The `turn.started` event a keyed send produces carries the key the client sent
it with, stamped by Station (an engine cannot supply one): the send's
`clientTurnId`, or for a handoff `handoff:<idempotencyKey>`, the key the
handoff dialog names its message by, rather than the conversation-derived key
Station deduplicates the handoff under.

A key is one send for the whole conversation, not only for one of its
Sessions. A continuation can move to a new Session (the one it used ended, or
the request names a model its engine cannot switch to mid-Session), so before
it may do that Station reads the turn ledger for the key across every Session
of the conversation. Known original input is compared before replay or a new
provider effect. Changed input returns `client_turn_input_conflict`. An exact
staged retry can replay a started turn (`providerTurnId`) without reading its
bytes. The turn claim identifies the authenticated uploader and ordered refs.
Different refs conflict even if the bytes are the same. Unverifiable legacy
turns cannot acknowledge a staged retry. Station binds the refs only for a
fresh provider send or the first queue submission. The production continuation
uses the caller's read authority across every materialized Session. An
unavailable or unreadable lineage fails closed before key inspection or staged
hydration. The same rule applies before inbox admission and to the recorded
sender's inspections during placement and abandoned-start recovery. Retention
tombstones preserve the key without preserving input proof.
An identical key another attempt still holds
joins that attempt: the retry waits (bounded) for its turn and answers with
it, or is refused `409` with the retryable `code: "client_turn_in_flight"` if
it does not resolve in time. That includes a claim the delivery lookup calls
`indeterminate` only because it is old, its owner alive or unknown (#3660): it
may still deliver. Only a key that may have reached the agent with nothing left
to resolve it (the attempt gave it up after a possible effect, its process
died after it may have invoked the engine, or its record expired) is refused
`409` with `code: "foreground_message_indeterminate"`. Nothing new is sent in
any of these cases. A handoff is deduplicated under its own key and is not
part of this check.

### Let Station hold a follow-up

A follow-up sent without a queue request may be refused while the
conversation's turn is running. A send to `POST /chat` that adds `"whenBusy": "queue"` (with its `conversationId` and `clientTurnId`)
asks Station to hold it instead, in the conversation's durable inbox when eligible. A queued receipt means the message was stored
before the answer and survives a closed tab, another device and a restart.
The request can instead take the live path and return a started receipt or a
refusal; a request alone does not prove storage.

- When the conversation is busy (its current Session has a turn open, or
  earlier follow-ups are still waiting), the send is held and answered `202`
  with `data.outcome: "queued"` and the held `entry`. Otherwise it is sent at
  once, with the usual receipt. A send refused because the engine opened a turn
  itself or is rewinding the conversation in place
  (`provider_turn_in_progress`) or is still starting
  (`provider_session_starting`) can be held before its keyed dispatch begins.
  If the keyed dispatch has begun and is definitively refused, it closes that
  key: HTTP `409`, `success: false`, `code: "client_turn_settled"`, and the
  actual `disposition`. It is never queued again under that key. A new explicit
  user request needs a new key; clients must not generate one automatically.
- The same body sent again under the same key, while the conversation is still
  busy or holds other messages, answers the same entry (`sent`, with its
  `turnId`, once Station sent it). Sent when the conversation is idle and
  holds nothing, it takes the live path, whose turn claim answers with the
  turn already started. The same key with a different message is refused
  `409` with `code: "client_turn_input_conflict"` when original submitted
  identity is known; queue submissions against older entries without that proof
  retain the inbox's `inbox_key_conflict` payload comparison. A live retry by the same sender under
  a waiting key also stays in the inbox: matching input returns its existing
  `202` receipt, and different known input returns the typed conflict before
  any provider effect. A send to `POST /chat` or
  `POST /chat/<conversationId>/continue`, held or not, under a key
  the inbox holds for someone else in a state it may still send (`queued`,
  `sending`, `unconfirmed`) is refused `409` with `code: "inbox_key_held"`,
  so nobody takes the turn another person's message waits for. For a
  Continue key (`continue-interrupted:<boundary id>`), whether Station queued
  it after a restart (#4512) or another member holds it, the error reads
  "This interrupted turn is already being continued." rather than asking for
  a new key. Only a caller
  who may read the conversation is told so; anyone else gets the dispatch's
  ordinary refusal for a conversation they may not read. While Station is
  sending a held message (from the moment its send begins, and past the point
  where Station gives up waiting for it, below), a send under its key that
  would take the live path is refused `409` with the retryable
  `code: "client_turn_in_flight"`. That goes to its own sender (anyone else
  is refused `inbox_key_held` first), or to anyone once the message is
  dismissed: dismissing it does not stop a send already under way, so the
  key stays refused until that send answers or Station restarts. Retry with
  the same key after that. While a conversation is moving to a new Session,
  Station cannot hold a follow-up, so a `whenBusy` send then takes the live
  path too. An inbox holds at most 50 unsettled
  messages; past that a send is refused `409` with
  `code: "conversation_inbox_full"`.
- Only a plain continuation can be held: no approval pick, input
  reply, visual skill start, engine or Agent-definition precondition
  (`expectedEngine`, `expectedDefinitionFingerprint`), delegated send, and no
  target on another Station. Files (`attachments` or staged `attachmentRefs`)
  can be held only on a host that advertises `followUpAttachments` (absent on
  hosted Stations): their bytes go to the attachment blob store, a staged
  reference is accepted for the held entry (released if it is not queued), the
  entry lists them as `attachments` descriptors (kind, name, MIME type, size;
  never bytes), and placement sends them with the message. The same key with
  different file bytes or different staged refs is a different message. An
  older inbox entry without exact stage identity cannot acknowledge a staged
  retry. Without the flag a busy send with
  files is not held. Plain automatic replay may queue; its background
  resource-admission class persists through placement. Its `target.agent` and
  `target.workspace` must name exactly the conversation's binding, since that
  binding is what the message is sent through later. The sender must be one
  Station would let send it then: the conversation's owner, or a reader the
  personal Station lets continue it, from a paired device or personal access
  token that is still live and still holds the scope `POST /chat` requires
  (`orchestration:operate`). A device or token tied to an account also needs
  that account enabled; Station checks this through its own local-account
  directory, so a Station without one (an account-tied person signed in
  through any other provider) never holds a follow-up from an account-bound
  device, and that send takes the live path. Any other busy send, and every send to a Station
  without an inbox (a hosted Station, or one that predates it, which ignores
  the field), is answered as before.

Station sends held messages one at a time, in the order received, each after
the turn before it ends, as the person who sent it, through the conversation's
persisted binding. Just before sending it checks again that the sender may
still send to the conversation and that their device is still paired with
the scope to (for one tied to an account, that the account is enabled and
was not signed out everywhere since the message was queued); otherwise the message is `refused` (`not_permitted` or
`device_not_permitted`) and nothing is sent. Station's own coordinator wakes
(#3628) are also checked against their sender's policy at that moment, and a
refused one carries `coordinator_retired`, `coordinator_wake_expired`,
`coordinator_source_unreadable` or `coordinator_preview_disabled`. Station
also rechecks its own [restart continuations](../user/settings.md#feature-previews)
before sending. A replacement Session causes `conversation_binding_changed`,
except for a person's message after the engine refused the earlier Session's
sign-in: it goes to the Session that continues the conversation when Agent,
engine and folder are unchanged. Messages wait behind such a refusal until the
engine has taken another one.
An automatic continuation without its original Session binding, with the
preview off, or for work that is no longer eligible is `refused` with
`restart_continuation_stale`. A person's **Continue** uses the same turn key
but does not require the automatic preview. Station never stores a full-access
grant: an engine restarted to take a held message starts confined. Each
message keeps its `clientTurnId`, so the
[delivery lookup](#find-out-what-became-of-a-send) follows it, and Station
reads that same ledger, across every Session of the conversation, before each
send: a message an earlier attempt already started is settled `sent` without
sending it again, even when the conversation has since moved to a new
Session. A message that may have reached the agent without Station being able
to prove it (it stopped mid-send) is `unconfirmed`: it is never sent again,
and the messages behind it wait until someone dismisses it. One whose send
did not answer within ten minutes is `unconfirmed` with `start_deadline`
until Station can tell: it becomes `sent` if the ledger shows its turn
started, or waits again if no Session took its key, but only once that send
has answered, so the abandoned send and a new one never run together. A
send that never answers at all leaves its message `unconfirmed`, holding the
messages behind it, until someone dismisses it or Station restarts (after a
restart the old send is gone, and the ledger decides). While a held message
waits on a Session that is starting, Station looks again when the Session
reports a change, and on a schedule (2, 10, 30 and 120 seconds, then every two
minutes). Sending or accepting a message resets the limit of 30 scheduled
checks. Checks continue past the limit while the owner decides whether a
device is theirs. The first time that wait ends, Station grants another 30
checks. Further device waits do not renew that allowance until a message
is sent or accepted. After a restart, a follow-up whose connected engine is still starting
stays `queued`. Its sender can edit or withdraw it. The first waiting entry
shows `reasonCode: "engine_starting"` and a `reason` naming the engine. Station
checks the queue again when engines change or Station finishes loading its
agents, even after the scheduled checks end. After about two minutes the
message suggests checking the engine in Engines. It still goes out
automatically when the engine connects. One slow engine does not hold up
Station startup or other chats. A missed check deadline or an unreadable
configuration alone leaves the message waiting.

A start that failed before sending, without a known final reason, returns
to `queued` with `start_waiting`. After two minutes the sender sees that
they can edit or remove their message while Station keeps trying.
Station spaces attempts by 2, 10, 30 and
then 120 seconds. Events during an attempt respect that pause. A later
engine change can shorten it to two seconds per failed attempt. After 30
failed attempts, the entry is `refused`
with `start_retry_limit`. Editing the message or restarting Station resets
the count. Each attempt checks the original message key first. An uncertain
delivery stays `unconfirmed` and is never replayed on an engine change.

If the engine was removed, disabled or blocked by policy, Station keeps the
text and reports `engine_removed`, `engine_disabled` or `engine_not_allowed`.
A failed check can also report `engine-sign-in-required`, `engine_not_installed`,
`engine_update_required` or `engine_start_failed`. These entries are `refused`
and include a next step. A held message whose key another attempt still holds, including a
claim that is only old (owner alive or unknown, which may still deliver),
stays `queued` and is never sent twice. It holds the messages behind it until
that attempt resolves or its sender withdraws it.

A message a person queued is held when its model is gone. After accepting it,
Station notes whether the engine's own live, complete list offers that model.
Just before sending, and again if the engine refuses the start with
`model_not_advertised`, Station checks the list (one read serves every message
for 30 seconds, or two for Station's own agent). If the model was offered then and is missing now, the entry
stays `queued` with `heldModel`, nothing is sent, and the messages behind it
wait. Everything less clear is sent or refused as usual: a name the list never
had, a failed, partial or older list, a rate limit, or any other sender (an
automation, a delegated result, a wake). Station's own agent
takes only models its connection lists, so there the list alone decides, also for
a message that names no model. If nobody answers at that connection, the entry
waits with `heldConnection` instead. The hold is part of the stored entry, so
it survives a restart. While it lasts, Station looks at the list again every two
minutes, and for Station's own agent every 15 seconds during the first five; once the list names the model, the message goes in its order without an
answer. The conversation's current Session carries
`heldQueue: { model }`, which chat lists show as needing the person.

A different message can be blocked by an earlier start in the same chat.
With `conversation_start_unconfirmed` or `conversation_continuation_unstarted`,
the new entry is `refused` and has no `canResend`. Station keeps its text and
files and offers its sender **Continue in a new chat**. The earlier start
keeps its own status.

```
GET    /api/orchestration/conversations/<conversationId>/inbox
DELETE /api/orchestration/conversations/<conversationId>/inbox/<clientTurnId>
```

`GET` lists the conversation's held messages (`ConversationInboxEntry`:
`state` is `queued`, `sending`, `sent`, `unconfirmed`, `refused` or
`cancelled`, with `position` among the follow-ups still waiting). A message
waiting for its engine, a `refused` message or an `unconfirmed` one can carry
a `reasonCode` and Station's `reason`. Besides the engine codes above,
`reasonCode` can be `not_permitted`, `device_not_permitted`,
`may_have_been_sent`, `start_deadline`, `unreadable_entry`, `session_ended`,
`execution_engine_changed`, `execution_credential_changed`,
`model_not_advertised`, `continuation_workspace_unbound`,
`continuation_workspace_direct_mismatch`,
`continuation_workspace_project_context_missing`,
`continuation_workspace_corrupt_worktree_binding`,
`continuation_workspace_worktree_gone`,
`continuation_workspace_different_project`,
`continuation_workspace_worktree_moved`, `attachment_unavailable` (a held
file was no longer stored when it was due to be sent; nothing was sent),
`attachment_input_unsupported` (the engine cannot take a file or image), `attachment_disk_low`
(the computer Station runs on is almost full), `attachment_limit_reached` (the
Station's own limit for files is reached), `client_turn_input_conflict`,
`client_turn_input_unsupported`, `inbox_key_conflict`, `owner_answers_first`
(the owner hasn't said yet whose the chat is), `engine_owner_only`,
`access_ended`, or `start_refused` for another known final refusal. Older entries can also have
`provider_session_start_failed` or a generic `start_refused`.

For `attachment_input_unsupported`, `unsupportedAttachmentKinds` lists the
kinds Station knows the agent refused (`image`, `file` or both). Older entries
and refusals that don't identify a kind omit this field. The original message
keeps all its files.

Every client of the conversation sees the same list, except that
someone else's message that may still be sent (`queued`, `sending`,
`unconfirmed`) is shown without its `clientTurnId`. A
conversation you may not read, or a Station without an inbox, answers `404`.
`DELETE` withdraws a waiting message (its sender only), or dismisses an
`unconfirmed` or `refused` one (anyone who may send to the conversation, so
one person's possibly-sent message cannot hold everyone's). Anyone else gets
`404`. A message being sent right now answers `409` with
`code: "inbox_entry_sending"`, and one already sent `inbox_entry_sent`.

Committed inbox transitions emit `orchestration:inbox-changed` with
`{ conversationId }` on `/api/orchestration/events`, only to readers of that
Conversation. The general `/api/events` route does not relay it. The UI
invalidates that exact inbox query, with a 30-second foreground safety poll
when no entries are pending or uncertain. Queued, sending and unconfirmed
entries use 2 seconds (10 seconds on an explicitly constrained network).
Background polling pauses; HTTP 401/403/404 stops interval retries.

Deleting the conversation deletes its held messages. `@kontourai/station-sdk/client`
exposes these as `queueExecutionMessage`, `listConversationInbox` and
`cancelConversationInboxEntry`.

An Agent whose provider cannot be selected can refuse a foreground
`/api/orchestration/chat` or `/api/orchestration/chat/:id/continue` request with
HTTP 400 and `code: 'model_provider_ambiguous'`, `kind: 'model_unavailable'`,
`retryable: false`, and `failurePhase: 'refused'`. The per-agent
`/api/agents/:slug/chat` may answer HTTP 409 with the same diagnostic code.
Its pre-effect marker is reserved for Station’s own authenticated local relay.
The catalog and foreground refusal use fixed provider wording. The new
foreground response omits the internal diagnostic. A response that cannot
establish custody keeps the caller’s key unresolved. A Station-marked HTTP 409
`client_turn_in_flight` reports existing custody. Inspect delivery for that key.
`client_turn_input_conflict` instead reports a different input for the same key.

### Submit steer, follow-up or display input

Read `GET /api/orchestration/conversations/<conversationId>/inbox` for
`data.currentHead` and `data.entries`. The head is opaque and identifies both
the current execution Session and its event sequence.

`POST` to that same path accepts `{kind, key, message, expectedHead?}`.
`kind` is `steer`, `follow-up` or `display`; steer requires the observed head.
A message must contain non-whitespace text. Station rejects a blank message
with HTTP 400 before reserving the key. It preserves whitespace in valid messages.
The key is idempotent over kind, sender, text and the supplied head. A matching
retry returns its retained entry even after the head advances. Changed input
returns HTTP409 `inbox_key_conflict`. A new entry with a stale head returns
HTTP409 `inbox_stale_head` and `currentHead`, without a write.

- **Steer:** Station records the active Session and the turn's opening event
  with the text before handoff. If the head has no active turn, admission
  answers `inbox_stale_head`. If the target ends before placement, the entry
  is refused with `steer_turn_ended`. Native placement is
  engine-defined and disclosed, including OpenCode and ACP sessions whose
  handshake selects a native channel. Other ACP sessions can interrupt the
  active prompt, wait for its terminal answer, and re-prompt with a continuation
  instruction on the same turn. Where Station owns the loop,
  input waits for its next observed post-tool boundary in that turn.
  The current VoltAgent loop observes the boundary
  after the preceding step's tools settle. Prompt injection leaves the entry
  claimed. It becomes sent only after the carrying model request returns and
  its user message and steer event are recorded durably. A crash before that
  acknowledgement remains unknown; a failed placement-policy check is refused.
  A request error or a turn ending before acknowledgement also becomes
  `unconfirmed` immediately. It can be reviewed and dismissed without a restart;
  follow-ups resume after that review barrier and the turn's terminal.
  Later model steps retain the steer after its tool-result boundary and before
  the model's response to it, including when earlier history is compacted.
  Steering waits only while Session materialization has not registered its
  adapter. Once the adapter is registered, a missing declaration or a declared
  placement of `none` settles queued steering `refused` with reason code
  `unsupported-engine` before any handoff. Direct steer dispatch still refuses missing declarations before effect.
  A missing registered adapter also refuses before effect. A confirmed missing
  Session returns `no-active-turn`; a Session still materializing retains its
  existing unavailable outcome rather than claiming no turn can arrive.
- **Follow-up:** waits for the current turn's terminal, then starts the next
  turn through the conversation's recorded binding.
- **Display:** appears immediately as a server inbox note and is never model
  input. An inbox retains at most 50 display notes (`inboxMaxDisplay`); a new
  note at capacity returns HTTP409 `conversation_inbox_full`. Matching-key
  retries still answer the retained note. The next submission prunes display
  notes older than seven days (`inboxSettledRetentionMs`). Steer replay fences
  remain until conversation deletion.

Only someone who may change the chat can edit, move or promote a
follow-up. A message queued or edited on a device with limited access
keeps that limit through delivery, even after another edit from a device
with more access.

When the inbox read includes `data.queueControls: true`, the same POST
supports these actions on the caller's follow-ups:

- `{kind: 'resend', key, previous, message}` explicitly sends a refused follow-up
  again when the entry reports `canResend: true`. Station checks the sender's
  current rights, the original text and the saved files. It retires the old
  key and queues the new text at the tail in one transaction, keeping the
  original files and `ambientContext`. The new send uses the chat's current
  settings. A matching repeat returns
  the same `data.clientTurnId` (HTTP 200), even if that send was refused too.
  Only for this action, a definitive refusal of the original key counts
  as unsent. A started, pending or uncertain delivery in any Session blocks
  replacement, as does a cancelled claim or an unreadable ledger (HTTP 409).
  A missing file, changed text or full queue leaves the notice in place.
  For unsupported attachments, Edit copies the text alone into an empty
  draft. The refused message keeps its files.

- `{kind: 'edit', key, previous, message}` replaces the text if the previously
  read text still matches. It preserves the key, attachments and position.
- `{kind: 'move', key, neighbor, direction}` swaps two adjacent entries from
  the same sender if the observed order still matches. Direction is `up` or
  `down`.
- `{kind: 'choose-model', key, held, model, all?}` answers a held entry: `held`
  is its `heldModel` and `model` the replacement. With `all`, Station also
  tries each of the caller's other queued personal follow-ups in that chat
  individually. It skips refused messages and other entries with a held model.
  Options chosen for the old model are dropped. Of two answers to the same
  held entry, one applies and the other gets 409.
- `{kind: 'promote', key, source, message, expectedTurn}` uses a fresh UUID for
  `key`, the waiting entry's key for `source`, and the inbox read's opaque
  `data.queueSteerTarget` for `expectedTurn`. The target stays stable as the
  turn streams. Station withdraws the source and admits an attachment-free
  steer in the same transaction. The source key stays retired so an older
  client retry cannot restore the follow-up. A changed turn or unavailable
  steering leaves the source queued.

Edit, move and choose-model return 200, while accepted promotion returns 202 with the steer
entry. An entry already claimed for placement cannot be edited or moved. A device
the owner has yet to confirm gets 403 with `device_waiting` for these actions and
for `DELETE` on a follow-up it did not queue itself.

A handoff occurs at most once per durable claim. A crash between claim and
acknowledgement leaves `unconfirmed`: the UI says **May have been sent** and
never automatically replays it. **Review and resend** restores text into an
empty composer and dismisses the old entry; sending again requires an explicit
new action and key. Dismissed uncertain claims retain their replay fence.
A confirmed receipt settles the outcome without another handoff. Exactly-once
external effects are not claimed without an engine idempotency or receipt
protocol.

The browser hands eligible busy sends and IndexedDB replay to the server inbox
with `whenBusy: 'queue'`; a definitive unqueued refusal of a composer send
puts the text back in front of what was typed since. A replay neither clears nor restores the composer.
Legacy sessionStorage records lack a Station/authority identity and remain
review-only, without automatic drain or reassignment to the current account.
New hosts expose `steerHead` in the inbox snapshot. Pass it as the steer’s
`expectedHead`. It identifies the running turn and stays valid while that turn
streams; a different turn refuses it. A null value means there is no running
turn to steer. Older hosts expose only `currentHead`. Offline steering can
retain an already observed, authority-scoped head; without one the text stays
in the composer.

### State the engine you expect

A client that shows an Agent to a user knows which engine the Agent ran on *when
it was shown*. A request may state that as a precondition:

```json
{ "expectedEngine": { "kind": "station" } }
```

or `{ "kind": "connection", "connectionId": "<engine connection id>" }`. It has
the shape of the receipt's `engine`, and it never selects: the target Station
still resolves the Agent's binding itself. When that resolution names a
different engine, the request is refused with `409` and
`code: "execution_engine_changed"` before anything is started or reserved, and
the message names the two engines. Absent, no expectation is stated. The fields
are strict: nothing beside `kind` (and `connectionId` for a connection) is
accepted, so it cannot carry an endpoint or credential.

### While the agents are being read again

After a sign-in or a settings change, Station reads its Agents again. A message
or continuation waits for that read before reserving a key or sending anything.
If the caller leaves during this wait, nothing has been sent. The Agent read,
engine checks and local relay share 25 seconds. If the Agent list is still
refreshing when time runs out, Station returns `code: "agents_refreshing"`.
The caller can retry with the same `clientTurnId`.
A follow-up the conversation holds keeps its place instead, and Station tries it again
by itself.

A direct request to `POST /api/agents/station/chat` also waits while Station
first looks for the Assistant's engine, even before a reload begins. Stop ends
that request's wait. If Station selects an external engine automatically, the
direct route returns 409 and points to `POST /api/orchestration/chat` with
Agent `station`. It does not send the message on either engine.

A reload can also begin after Station reserves the message and before its own
engine receives it. Station gives that reload up to 20 seconds of the time left.
A reserved message never switches engines during this wait. If the Agent
changed, disappeared or did not finish loading, the local relay can
confirm a refusal with `code: "agent_configuration_changed"` and
`failurePhase: "refused"`. Nothing was sent to the engine. Keep the text for
the person to send again with a new `clientTurnId`. The earlier key is settled.
Stop with the waiting message's `clientTurnId` cancels that start before
preparation. Its refusal carries `agent_start_cancelled` and the same
`failurePhase`. A 409 alone does not prove that nothing was sent.

### While the Agent's engine is being asked

Station checks the Agent's own engine at start, even if a list showed it as ready.
It waits only for the time left. Either refusal below means nothing was sent.

- `engine_no_answer` means the engine has not answered. Station keeps checking,
  so the same request can succeed later. A held follow-up keeps its place.
- `engine_not_ready` means the engine reported it cannot run or is turned off.
  The error explains what is missing.

Handing work to an Agent is refused with the same two codes.

### State the account you signed in to

A client that has just had a person sign an engine in, and starts their message on
it, states the credential selection it was shown as a second precondition:

```json
{ "expectedCredential": { "profileRef": null, "namespace": "<opaque name>" } }
```

`profileRef` is the saved account (`null` is the engine's default account) and
`namespace` the opaque name the accounts read gave the default account's
credential namespace. It never selects. The target Station resolves the credential
selection itself, from the Agent's own pin and the connection's saved settings, at
the point it prepares the engine, and when that is another account (a saved account
became the active one, the Agent selects one, the namespace moved), or cannot be
read, the request is refused with `409` and `code: "execution_credential_changed"`
before anything is started. It is judged twice, from two reads: when the target is
resolved, and again where the engine's adapter selects its credential and builds its
launch environment, against the very settings the spawn is built from, so a change
made between the two refuses the start before a process is created. The Agent's own
saved account wins over the connection's active one, as it does when a session
starts. A default-account expectation also holds only while the launch still
authenticates with the engine's CLI login: a Runs through proxy key or an explicit
credential selected after the sign-in was shown refuses the start with the same code.
The refusal's message is one plain sentence for its reason (a saved proxy, the
connection's custom settings, the Agent's saved account, another active account, a
moved namespace, or a selection that could not be read); it names no Agent, account or
path and says once that nothing was sent. The fields are strict (nothing beside `profileRef` and
`namespace`), so it carries no path and no secret. A Station that predates the field
ignores it, so a caller that needs the guarantee must know its receiver's version;
one that cannot check it refuses rather than run on an unverified selection. The
Station UI states it only on the first send of a chat started from "Sign in and
start".

The Station UI keeps what a first send was shown (the engine and the account) in
its durable outbox row, and a replay of that row after the app lost its answer
states them again unchanged, so a replay never runs on an engine or account the
person was not shown. The Station UI states `expectedEngine` only on a chat's first send, only to this Station
(an explicit current Environment, not a Project's default Environment), and
only when its Agent catalog snapshot is settled; it re-reads the catalog and
asks the user to look again after a refusal. A receiver from before this field
ignores it, so a caller that needs the guarantee must know its receiver's
version.

### Preserve an Agent profile with an execution override

`ExecutionTarget.agent` normally contains the clean Agent ID. An explicit
receiver-owned execution binding uses this discriminated variant:

```json
{
  "kind": "agent-execution-override",
  "agent": "reviewer",
  "executionAgent": "codex",
  "expectedDefinitionFingerprint": "<receiver-computed SHA-256>"
}
```

`agent` remains the authored profile; `executionAgent` must be a registered
execution default on the destination Station. It selects the engine connection
and its account, never a caller-provided URL or credential. The profile's
instructions, skills and tool policy must be deliverable; missing delivery is a
refusal rather than a substituted profile. The optional fingerprint fences the
loaded authored definition, excluding execution and display provenance. The
reserved built-in names `Station` and `Station Assistant` have one canonical
fingerprint. Genuine name or prompt edits still change it. The comparison
includes reviewed tool server names and approval rules. Each Station verifies
its own installed instances. A session saved with an older fingerprint
retains its exact installation check on continuation. A fingerprint cannot
verify installed tool or skill contents. An older string-only receiver
rejects this object instead of silently ignoring an engine selector.

Accepted execution/handoff receipts and conversation-open projections retain the
binding and expected fingerprint. Continuation reconstructs them from persisted
session metadata. Changing the engine on a bound conversation requires an
explicit handoff; omitting the override on that handoff restores the authored
binding and model default.

### Change an engine mode during a session

`POST /api/orchestration/sessions/:threadId/engine-mode` accepts
`{ "modeId": "plan" }` for the exact live session. This request applies an
advertised mode without sending a message. The route requires a person with
session control. An unavailable session returns HTTP 404 with the
`session-unavailable` code. Busy sessions and modes outside the live catalog are
refused.
Station checks confinement, the full-access grant and managed policy before
applying a mode that grants full access.

An applied result includes the engine mode ID and publishes
`session.engine-mode-observed`. If the result is indeterminate, check the
observed mode in the chat before trying again. A successful mode change is
retained across credential recovery for that session.

### Send a staged Agent change

With **Stage chat Agent changes** enabled, submit the first message with
`POST /api/orchestration/conversations/:conversationId/staged-handoff`. Supply
the ordinary handoff target and idempotency key, `target.expectedEngine`, and
`stagedHandoff: { expectedCurrentSessionId, contextPolicy: "continue-from-history" }`.
A selected model travels as `target.model.override` on that exact connection.
A receiver-owned engine default with its own engine connection uses the Agent
selector for engine changes. General-purpose profiles can use a compatible
execution override under the same profile checks as other handoffs.

Station requires an idle, current source Session and refuses while a follow-up
is queued. A successful Send starts a fresh Session with bounded authorized
conversation text, a short record of recent work, and the submitted first
message. The record includes the source working directory, settled turn outcomes,
reported tool names and counts, reported file changes and pull requests, and a
redacted excerpt of the latest recorded source error when those facts are available.
Tool arguments and outputs stay with the source. Prior attachment bytes,
engine-native cursors and engine-local tool state stay with the source.
The message can include attachments supported by the selected engine. If the
response is lost, check the handoff status using the same key before trying
another Send. A same-key retry must identify the same request.
A conversation owner can withdraw a request that has no reservation with
`DELETE /api/orchestration/conversations/:conversationId/handoffs/:idempotencyKey`.
The withdrawal is durable. A late request under the same key cannot reserve
a successor. Station refuses withdrawal after the reservation exists.

The optional conversation-open `execution.environment: { kind: "current" }`
requires the authorized current child's persisted start Environment identity to
match this receiver's existing Environment record. Peer activity, foreign,
legacy/unknown or unavailable identities omit it. It does not consult mutable
Project defaults or borrow the predecessor's identity. The UI uses this fact to
restore current-Station placement without reinterpreting an existing binding.

## Continue a conversation

Continuation retains the original Environment/workspace and follows the current linked Session:

```jsonc
POST /api/orchestration/chat/<conversationId>/continue
{
  "message": "Continue",
  "ambientContext": "optional, max 4000 chars",
  "attachments": "optional ChatAttachmentInput[], max 5",
  "clientTurnId": "required idempotency key"
}
```

There is no replacement target on continuation. Station loads the persisted
binding, verifies the caller and current Environment, resolves the current Agent,
and only then sends the turn. Optional `model.override` and `model.options` apply
only when that engine supports them; omission retains the current model choice.

On either route, when the bound engine is an ACP engine, a send whose
attachments it cannot take (its handshake did not advertise image input, or a
non-image file) is refused before any engine effect with
`code: "attachment_input_unsupported"`. The same request is refused again, so it
is not a retry candidate. Staged uploads the refused send had bound are released
from that turn, so the same references can be sent on another turn. The same holds
for a send refused with `attachment_disk_low` or `attachment_limit_reached` (see
[chat attachments](config.md#chat-attachments)). Station also returns
`attachment_input_unsupported` when an engine does not declare support for
the attachment type, including a non-image file sent to Codex or Muse.
A waiting message stops at that refusal and the next message can go through.

A start or send to an engine that takes only a person's own chat (the
remote task engine, behind its Feature Preview) answers 400 with
`code: "person-authored-turn-required"` before any approval pick, worktree or
engine effect, unless the request is the composer's own `/chat` with a message
the person typed. A delegated send, a Task dispatch, an automatic background
send or an agent's request is refused the same way.

A start or send on a chat whose recorded approval pick is above the machine's
managed approval ceiling is refused before any engine effect with
`code: "managed-policy-approval-ceiling"` until the mode is lowered
([ceiling](../guides/managed-policy.md#approval-mode-ceiling)). A recorded
personal default (`source: "personal-default"`) is lowered to the ceiling
instead. A start whose engine could only run above the ceiling
(Muse Code on `muse exec` under `ask`) is refused the same way, with status
`403`, whether a new chat starts it or a send restarts a parked session; the
`error` leads with the engine's reason before the managed sentence. No engine
session started, so there is no uncertain start to inspect; a parked session
keeps its history. An inbound webhook gets the same
`403` with `retryable: false`. A delegation with staged files reports
`delegation_files_start_refused` instead, like any other refused start.

A start or send that Station cannot run under the chat's approval mode on
OpenCode is refused before any engine effect with
`code: "acp_approval_governance_refused"`: OpenCode's resolved rules override
Station's, the chat runs an agent Station does not govern
([which side decides](../guides/acp.md#which-side-decides-which-calls-ask)), or
the project's OpenCode configuration declares code OpenCode runs at launch
([what the modes cannot govern](../guides/acp.md#what-ask-and-auto-cannot-govern-on-opencode)).
On OpenCode 2 over ACP, confined approval modes are refused because Station
cannot verify saved approvals; host Never ask is supported without a launch
overlay ([OpenCode 2 and OpenCode 1](../guides/acp.md#opencode-2-and-opencode-1)).
On the `opencode` engine's native transport, it is refused when OpenCode has
saved approvals that would let a governed action run without asking
([OpenCode native transport](../decisions/opencode-native-transport.md#governance)).
The message names the setting and says what picking Default would do in that
chat. A refused start keeps that code: it is checked before Station claims the
start, so it is never reported as a start that may have happened
(`SESSION_START_INDETERMINATE`). The same request is refused again until that configuration or the
chat's mode changes, so it is not a retry candidate.

A send that starts a new ACP session on a model the engine's fresh session
options did not offer is refused with `code: "model_not_advertised"`. The start
is settled, not uncertain: the thread is not fenced behind an inspection, the
receipt is `rejected`, and the refused session has ended with the engine's
refusal as its cause. It is not a retry candidate as sent. Sending again in the
same conversation (another model, the same one, or no override) continues in a
successor session; a start naming a model on the refused session id itself is
refused.

A completed turn does not discard the conversation. If the next turn needs a new
execution Session, it remains linked beneath the same Conversation. Station-native
prompt history reads existing authorized native memory segments across that
lineage. This preserves structured messages without copying earlier records into
the new Session or changing its approval/write identity. Earlier harness or Agent
legs contribute their authorized user/assistant transcript, not provider-private
tool state. An explicit empty-context boundary excludes earlier model context even
while the historical transcript remains visible. Callers never supply native
memory paths or another Session's memory identity.

When a running conversation is designated as the person's coordinator, its
next turn also acquires Station tools. An engine with per-Session refresh
updates that Session; another supported engine starts a successor through this
same continuity path. The chat identifies a restart to acquire tools. An
engine that cannot carry a coordinator's tool server (one declaring tool
servers unsupported, or one that takes only a chat's default Station tools,
as Muse and the Copilot SDK do) can remain designated; the chat and
Home explain that it can receive updates but cannot act through those tools.

## Lifecycle control commands

`POST /api/orchestration/commands` is a control surface, not an execution selector.
It accepts `adoptSession`, `interruptTurn`, `steerTurn`, `steerTurnOnce`, `steerChildWork`, `inspectSteerInput`, `respondToRequest`,
`setApprovalMode`, `discardDraft`, `deleteConversation`, `stopSession`, and `releaseUnknownOwnedWork`. Commands use the execution
Session ID as `threadId`, not an assumed copy of the Conversation ID.
Public `startSession` and `sendTurn` commands do not exist; adapter dispatch remains
an internal service primitive.

### `releaseUnknownOwnedWork`

For an at-rest parent with unknown child custody, send `threadId` and
`confirmation: 'child-process-may-still-be-running'` after explicit user
confirmation that child processes may still be running and will no longer be
tracked by this Session. The command rechecks custody before removing the
parent and its unknown cleanup; known owners or changed custody refuse it.
Child history and cancellation fences remain. Success does not mean the child
stopped. Older hosts reject this command type. See
[delegated ownership](contracts.md#delegated-execution-ownership).

### `respondToRequest`

Resolve an in-flight tool-approval/permission prompt — the programmatic equivalent of
clicking Allow/Deny on an approval card. Requests surface as `request.opened` canonical
runtime events (see [Reading session activity](#reading-session-activity)); resolve them
by `requestId`.

For Codex, this is Station's canonical string ID. The
[adapter](../../src-server/providers/adapters/codex-adapter-transport.ts)
maps it to Codex's original wire ID and preserves that ID's value and type in
the reply. Numeric `0` and string `"0"` are different IDs: converting between
them previously left an approval resolved in Station while Codex kept waiting
([#562](https://github.com/kontourai/station/issues/562)). The
[adapter tests](../../src-server/providers/__tests__/codex-adapter-rpc-id.test.ts)
cover explicit decisions, session grants, interrupt cancellation, and unsupported
requests through simulated process streams; they are not a live Codex receipt.

```jsonc
{
  "type": "respondToRequest",
  "threadId": "string, required, min length 1",
  "requestId": "string, required, min length 1 — from the request.opened event",
  "decision": "'accept' | 'acceptForSession' | 'decline' | 'cancel'",
  "sessionGrantScope": "'server' | 'rule' | 'all', optional, only with acceptForSession",
  "expectedRequestEventId": "string, optional — the exact request.opened event answered",
  "viewedContentDigest": "'sha256-<hex>', required to allow a request with spilledContent"
}
```

An approval of any size is delivered whole. When its content is too large
to keep inside the event, Station stores it out of line and the event carries
`spilledContent` plus a reference in place of each large value
([design](../design/event-content-spill.md)). Allowing such a request needs
`viewedContentDigest`: the `sha256-` digest of the stored request event (and,
when the tool call it gates holds spilled arguments, of their references:
a Codex file change's diff lives only in its `tool.started`).
`GET /api/orchestration/sessions/:threadId/requests/:requestId/content-binding`
returns what an allow must load: the `request` projected for the caller, its
`bound` `tool.started` events, whether the digest is `required`, and the
`viewedContentDigest`. A client loads every reference in them through
`GET /api/orchestration/sessions/:threadId/content/:ref`, checks the digest
against its own computation, and sends it. Without it the
server answers 409 `request_content_not_loaded`; a client answered 409 after
loading refetches the binding (a bound call can arrive after the request). Declining never needs it,
and neither does answering a form (`payload.inputRequest`, or a legacy
`mcpElicitation`/`questionnaire`): the form itself is never stored out of
line and the answer is validated against it.
A client that has not loaded the content therefore cannot allow the request.

Harness questions and a tool server's form elicitation carry a
`station.input-request/v1` form as `payload.inputRequest` on `request.opened`
(see [shared input request helpers](shared.md#input-request-helpers)). An
event stored before #3390 carries `payload.questionnaire` instead and is read
as the same form. To answer, send the exact `expectedRequestEventId` and one
of `accept` (with `content`, keyed by field name), `decline` or `cancel`;
`acceptForSession` is refused:

```json
{
  "type": "respondToRequest",
  "threadId": "session-id",
  "requestId": "request-id",
  "expectedRequestEventId": "opened-event-id",
  "decision": "accept",
  "content": {
    "target": "0",
    "checks": ["1", { "custom": "Smoke tests" }],
    "name": "Ada"
  }
}
```

A choice field takes an option value, a multi-choice field a list of them,
and a field with `allowCustom` also takes `{ "custom": "text" }` in an
option's place. Accepted content is validated against the form the person was
shown: an unknown or missing required field, or a value outside its type,
length, format, range or choices, is refused with a reason before the
request is resolved; nothing is coerced or cut to fit. Limits are 32 fields,
64 options per field and 12,000 characters per text answer. A decline or
cancel cannot carry content. Claude answers map back to question text; Codex
answers retain question IDs and the original RPC ID; cancellation sends Codex
an empty answer map.

The pre-#3390 `answers` field (`{ "question-id": { "optionIds": [...],
"custom": "..." } }`) is deprecated since 0.9.0 and remains accepted in
0.10.0 for compatibility. It is translated to `content` and validated the
same way; new callers should send `content`, never both.

`blocking: false` means an optional question: opening or resolving it does
not change turn progress. Snapshots expose `blockingOpenRequestIds` separately
from all `openRequestIds`; older hosts omit that field and retain the legacy
blocking interpretation. A snapshot carries ids only, so after a reload a
client reads the conversation's newest turn to rebuild each open approval's
tool, preview and grant label. When a request is not in that turn, the client
follows the event window's `nextCursor` to older turns, at most three further
pages of five turns, and stops as soon as every open request is found. It keeps
a generic placeholder when the host cannot supply the request, including one
older than that bound. Request inspection sets `requiresAnswers` so clients
route to the Session instead of offering a generic approval button.

A tool server's form elicitation during a Station-agent turn (#3284) is the
same form request, with source `mcp:<serverId>`:

```json
{
  "type": "respondToRequest",
  "threadId": "session-id",
  "requestId": "elicitation-id",
  "expectedRequestEventId": "opened-event-id",
  "decision": "accept",
  "content": { "name": "Ada", "age": 36 }
}
```

Accepted content is validated against the form the person was shown: an
unknown or missing required field, or a value outside its type, length,
format, range or choices, is refused with a reason before the request is
resolved. Values are never coerced or truncated (text at most 12,000
characters). `decline` and `cancel` cannot carry content. Inspection sets
`requiresAnswers` for these requests too. The
[MCP host design](../design/mcp-ui-host.md#mcp-client-feature-support) records
the supported form subset.

For a Claude request marked `payload.singleCallApproval: true`, offer a
decision for this call only. A per-tool `acceptForSession` answer from an older
client approves this call once.

`acceptForSession` also grants later calls to the same tool in that Session
when the request offers a tool grant. The grant never covers an escalation
beyond the call. In a Claude Session, a
request that suggests a directory, reports a blocked path or matches a user
ask rule still prompts. Answering one for the session mints no tool grant and
forwards only the engine's directory suggestions, and the same holds for
every Read, Glob, Grep and LSP request. For a plain file edit outside plan
mode and full access it forwards only the engine's `acceptEdits` mode change
and mints no tool grant. Sent through this command, which carries
`setApprovalMode` authority, it also records an `auto`
`session.approval-mode-set` decision for the conversation once the engine has
taken it, as a `setApprovalMode` of Auto based on the decision standing
before the answer would. If any decision was recorded after the answer was
sent, that decision stands and nothing is recorded. It is not recorded over a
standing Auto or full access. It then lasts until the next approval-mode
decision. Under a managed approval ceiling of Ask it is sent as `accept` and
records nothing, because Auto is above the ceiling. Through the delegated-task respond route for a task on this Station,
or the inbox, the same answer is sent as `accept` and records nothing. A
delegated answer for a task on a saved Environment reaches that Station as
this command, and that Station applies the same rule. Where nothing can be
forwarded, for a file edit in plan mode or under full access, and for
`ExitPlanMode`, `acceptForSession` counts as `accept` (#2915, #2916). In an
ACP Session it also counts as `accept` for a plan exit (a `switch_mode` tool
call or `ExitPlanMode`), which mints no Station session grant (#2933).
OpenCode approval prompts offer a decision for the current call. The adapter
still accepts the legacy session decision for a governed edit. OpenCode
configuration and outside-project edits stay subject to the person-approval
rules (#3924). A
`cursor/create_plan` plan review is a form, so `acceptForSession` is refused
for it like any form.
For interactive ACP tool approvals, Station sends the engine's `allow_once`
option and holds session grants locally. An explicit Kiro request is for the
current call. If the engine offers only `allow_always`, Station refuses either
allow decision and leaves the request open. Claude's plan exit uses its own
one-call mapping (#2916).

`sessionGrantScope: 'server'` widens an `acceptForSession` answer from the one
tool to every later call to the built-in `station-browser` server in that
Session. A Claude Session offers it only on a request whose `request.opened`
payload carries `stationBrowserServer: true`, which the adapter sets only for an
authentic call: the engine-generated `mcp__station-browser__<tool>` name, the
built-in in-process server delivered to that Session, and no authored tool
server using the id, and an engine `init` report listing exactly one
`station-browser` server whose source is `sdk` (fail closed when the source is
absent or the name is shared; the grant also covers subagents in the Session).
A server merely named like it, an ACP-reported name or a
Session without the built-in server never gets the flag. The grant lives with
the Session record, as the per-tool grant does: it is not shared with another
Session or server, and a stopped or restarted Session starts with none. It
covers only plain calls, so an escalation still prompts. The server choice
does not mint an independent tool-name grant or SDK permission rule: every
later call still passes the current browser authenticity check. It does not change
the #90 N2 policy: auto mode and `tools.autoApprove` patterns such as `*` or
`station-*` still never cover a sensitive browser tool. A request without the
flag, an answer that omits the field (every older client) and every other
decision keep the per-tool `acceptForSession` behaviour; an engine that does
not read the field, and a Station that predates it, grant the one tool. The
inbox offers it as the `acceptForSessionServer` action, which sends the same
typed decision. The delegated-task respond route does not accept the field.

`sessionGrantScope: 'rule'` narrows an `acceptForSession` answer to the Bash
command prefixes the engine suggested. A Claude Session offers it on a plain
Bash call whose suggestions carry one or two `addRules` allow rules for Bash
in prefix form (`npm ls *` or `npm ls:*`); an exact-command rule offers
nothing. The adapter forwards only those rules, with `destination:
'session'`, so the engine allows later matching commands itself, and Station
mints no tool grant. A `rule` answer to a request that offered none, or to
an engine that does not declare the scope (every engine but Claude), is a
one-call accept, never a wider grant. A prefix containing `*` or `"` is
not offered. The inbox offers it as the
`acceptForSessionRule` action.

`sessionGrantScope: 'all'` ("Allow everything for this session") widens an
`acceptForSession` answer to every later request in that Session that a
grant may answer. It is for a Session that cannot run at full access, such
as a confined, automation-dispatched one, and changes neither its
confinement nor its approval mode. Claude, Codex and eligible ACP Sessions
offer it when their adapter supports it for the request and the
`request.opened` payload carries `sessionGrantAll: true`. Requests addressed to a person (a plan exit,
a question, a Station authority change) are excluded. ACP requires an
allow-once option and rejects an `all` answer without one, leaving the request
open. Orchestration keeps `sessionGrantAll` only for adapters that declare the
scope. The adapter keeps the grant itself and mints no tool
grant with it. It answers the answered request and each later one once
(never OpenCode's `always` or an ACP engine's allow-always; an ACP request
offering only allow-always goes to a person), after Station's own
rejections and staged policy, and never for a request addressed to a
person, an OpenCode configuration edit Station gives a person, or a
delegated child that may not grant approvals. A change of approval mode
drops it, and a reply still in flight across that change grants nothing.
An engine that does not declare the scope
takes the answer as the plain per-tool `acceptForSession`, which is
narrower. The inbox offers it as the `acceptForSessionAll` action.

A Claude Session also treats these as escalations that always prompt, even
under a tool grant or an agent's `autoApprove` of `*` (#2932): the sandbox
network-host ask (`SandboxNetworkAccess`), which offers no session option and
names the host in its title, so every new host prompts; a call with
`dangerouslyDisableSandbox: true`; a request whose `decisionReason` is
exactly `dangerouslyDisableSandbox`, `requiresUserInteraction` or `Your
organization requires approval for this tool`; and a request flagged
`suppressAlwaysAllowRule`, `defaultToNo` or `requiresUserInteraction`. Agent
SDK 0.3.278 forwards the first two; Station reads `requiresUserInteraction`
from the engine's own request. `request.opened` carries the sanitised
`decisionReason` and any of the flags that are set.

An approval-guardian allow is held to the same rule (#2947). In a Claude
Session it answers a plain call with no `request.opened`, unless an effective
authored `askBeforeUse` rule requires approval; an escalation, a
plan exit or a question opens a request even when the guardian allowed the
call. In an ACP Session it answers no plan exit, question or sandbox
network-host ask.

Station also reads the engine's structured reason and classifier facts for
each ask from the engine's `can_use_tool` request (#2932). The current SDK
forwards reason and interaction fields, while the tap retains the classifier
approval fact and the complete recorded ask. The same rule applies: these
always prompt, under a tool grant or `autoApprove`
of `*`, and offer no session option unless the engine suggested a directory
to forward.

- An ask with a reason type other than `other` and `subcommandResults`: an
  ask rule (`rule`), a safety check (`safetyCheck`), a sandbox override, a
  path outside the working directories, and the mode, hook, classifier,
  permission-prompt-tool and headless-agent types, plus any type a later
  engine adds.
- An ask whose `classifier_approvable` is set, which the engine does exactly
  when a safety check is involved, in any part of a chained command too.
- An ask with a `decision_reason_code`.
- Every PowerShell ask. PowerShell wraps an ordinary command and one with a
  security warning in the same `subcommandResults` shape.
- A chained Bash command (`subcommandResults`: `a && b`, `a; b`, a pipeline)
  whose request carries `classifier_approvable`, a `matchedAskRule`, a
  blocked path, a directory suggestion, a sandbox override or an ask flag.
- An ask of type `other` whose reason is not exactly `This command requires
  approval`, and a chained Bash command with any reason text. One exception:
  a person's own Bash session grant answers the engine's Bash
  command-analysis warnings ("A variable in this command can't be checked
  before it runs", …), which say a command-prefix rule cannot be checked; a
  whole-tool grant checks none. `autoApprove` and the guardian still prompt
  for them.
- An ask whose request Station could not read. This fails closed: a changed
  or missing request costs a prompt, never a grant.

An ask with no reason type is a plain call: that is what the engine sends for
an ordinary MCP tool call, WebFetch, and a file edit inside the working
directories. A Bash or PowerShell ask with no reason type prompts: the
ordinary Bash ask carries `other`, and the Bash asks the engine sends without
a type are path checks, which carry a blocked path. `request.opened` carries the result as `claudeAsk`: an object
with `decisionReasonType`, `classifierApprovable` and `decisionReasonCode`
where the engine set them, or `null` when the request could not be read.
Other engines send no `claudeAsk`.

A chained Bash command with none of those signals is a plain call, so a Bash
grant or an `autoApprove` pattern answers it. The engine does not send the
reasons of a chain's parts, which leaves an accepted gap. A safety check on
any part always prompts, and an ask rule on a single command always prompts.
Inside a chained command these carry no signal and are answered: (i) any
`permissions.ask` rule that applies to the chain or to one of its parts,
exact or prefix, whenever more than one part needs approval; (ii) a write or delete outside the working directories in an
`&&` or `;` chain, or in a pipeline with an output redirect; (iii) a part's
warning that is not a safety check. These gaps exist on `main` today, and
closing them needs the engine to send the nested reasons (the
[delivery boundary](../conformance/tool-policy-delivery.md) has the captured
shapes). The ordinary Bash ask is recognised by its text: if a later engine
rewords it, ordinary Bash calls prompt until Station is updated.

A session answer never writes the engine's settings files: every forwarded
suggestion is sent with `destination: 'session'`.

The command records the decision: the adapter publishes `request.resolved`
when Station records it, on every engine. Whether the engine then received it
is a separate fact (#2880), declared per adapter as
`approvalAcknowledgement` and stamped on each decision's `request.resolved`
as `acknowledgement`:

- `engine` (Codex, Muse): a later `request.delivery` event reports
  `outcome: 'acknowledged'` when the engine closes the request after
  Station's well-formed reply, or `outcome: 'unacknowledged'` with `reason:
  'no-acknowledgement'` (none within the adapter's window, or the session
  ended first; Station does not re-send) or `'invalid-reply'` (Station refused a reply outside the
  engine's decision vocabulary and never sent it). A late `acknowledged`
  supersedes an earlier `unacknowledged`. "Acknowledged" never means the
  engine applied the decision as given; Muse's `engineStatus` carries the
  engine's own outcome. A request Codex closes itself before Station
  answers resolves `cancelled` with `response.reason: 'closed-by-engine'`
  and no `acknowledgement`; a later decision on it is refused. A close that
  crosses Station's reply in flight still reads `acknowledged`, although
  Codex discarded that reply: its close does not say which came first.
- `in-process` (Station's own engine, and the GitHub Copilot (SDK)
  engine's permission callback): consumed in-process; no delivery event
  follows.
- `none` (Claude Code, ACP): the protocol has no acknowledgement, so
  delivery is not reported.

An open request in the attention inbox closes on `request.resolved`, so an
answered request leaves the inbox when the decision is recorded; an
unacknowledged decision surfaces as a `runtime.warning` on its session, not
as a reopened request.

A different case is a terminal event that Station saw but could not store.
When Station can still write a separate receipt for that accepted turn,
the authorized Session and event-page summaries carry `turnObservationLost`
and a `blockedReason`. The lifecycle reads `blocked`, `hasActiveTurn` is
false and the conversation no longer reports that turn as open. Its run
reads `outcome_unknown` without a completion time or permission to retry.
Check the engine's result and any effects before sending more work.

The history keeps partial output and the `session.state-changed` receipt.
A later matching terminal takes precedence. An adapter warning alone
establishes neither the outcome nor a lost observation. The receipt does
not resolve an approval, stop the engine or start another turn.

A request also closes, with no decision, when the turn it belonged to is
aborted. Two aborts count, and they settle different sets
([`requestIdsSettledByTurnAbort`](../../packages/shared/src/request-settlement.ts)):

- **Station restarted mid-turn.**
  [Interrupted-turn recovery](../../src-server/services/orchestration/interrupted-turn-recovery.ts)
  records `request.resolved` with status `expired` and `response.reason:
  'turn-interrupted'` for every request still open that was opened since the
  dead turn started and before any other turn started, then aborts the turn
  (`turn.aborted` with `recoveryTerminal`). The session reads `needs_input` with transition reason
  `runtime_exit`, not `review_pending`. A turn still running at a normal stop
  takes the same path on the next boot: the `session.exited` Station writes as
  it shuts down (`reason: 'orchestration_shutdown'`) does not retire the
  turn's boundary, so recovery finds it as it would after a crash. The session
  stays `closed` with its folder and resume cursor, so the next message
  continues the conversation. No `session.state-changed` reopens a `closed`
  or `dead` session, whatever its source; only a new `session.started` does. A log written before recovery recorded
  those resolutions holds the abort with the request still open; every server
  read treats that request as settled all the same.
- **A live turn was stopped**: `turn.aborted`, or the
  `turn.completed` with `finishReason: 'cancelled'` an engine publishes to
  confirm a stop. This settles only a request whose `request.opened` names
  that turn in `turnId`. Claude Code stamps it on the main thread's requests,
  and Muse and Station's own engine on their turn's. A request with no
  `turnId` (native Codex and ACP prompts, or a subagent's on Claude Code or Muse) is
  left open by this rule, because work that outlives the turn may still be
  waiting on it. Separately, the adapters read for this change (Claude Code,
  Codex, ACP) resolve the requests they hold `cancelled` when they stop a
  turn or session, a subagent's included on Claude Code; that publication,
  not this rule, is what normally closes them. ACP resolves only the requests
  the stopped turn opened (on interrupt, steer and prompt end); one opened
  outside any turn, such as an MCP reconnect's consent link, stays open until
  it is answered or the session stops.

The shared abort rule leaves requests open on an ordinary `turn.completed`,
`runtime.error` or `session.exited` alone. Work can outlive the turn.

Codex's [bound dynamic tools](../decisions/browser-agent-actions-and-bound-channel.md)
require the current turn. When Codex closes a dynamic call or ends its turn,
the adapter publishes `request.resolved` with status `cancelled` and reason
`closed-by-engine` for each matching pending approval. An error that Codex
will retry keeps the approval open. If the channel has been retired when a
decision arrives, Station refuses the decision and cancels the stale request.
The [simulated Codex stream tests](../../src-server/providers/__tests__/codex-bound-catalog.test.ts)
also cover a separate request that remains answerable.

A settled request is refused by Station itself: `respondToRequest` returns
`409` with code `request_event_changed`, with or without
`expectedRequestEventId`, and no adapter is called.
[Request inspection](#inspect-an-exact-attention-request) reports it `resolved`. The session summary
(`pendingReview`, `openRequestIds`), the attention inbox, the request's
replayed outcome, and the CLI's `approvals list` and `operate` leave it out.
A client that folds raw events without the shared rule still sees it open.

### Other command types

The remaining controls are defined by
`src-server/routes/orchestration/orchestration.ts`:

- `steerTurn`: `{ type: 'steerTurn', threadId, input, turnId?, clientInputId }` sends steering
  input where the engine supports it. An ACP engine whose handshake matches a
  prompt hand-off entry (Antigravity) takes the steer as a second prompt on the
  running turn, cancelling nothing. Any other ACP engine without a native steer
  method is steered by cancelling and re-prompting the running turn; that
  steer's `turn.started` carries `steerInterruptedRun: true`. A Muse Session
  on `muse serve` steers natively with `turn/steer`; one on the `muse exec`
  fallback is refused `unsupported-engine` before the engine is called.
  On this server, a stable `clientInputId` makes acknowledgement retries safe: a durable claim
  precedes the adapter call, confirmed same-ID input returns its stored result,
  and an unresolved claim returns `outcome: 'indeterminate'` without invoking
  the engine again. Different input under the same key returns HTTP `409`
  with `code: client_turn_input_conflict`. Retain the original `threadId`, `turnId`
  and input on retry. Never turn an indeterminate steer into an automatic new
  turn; retain it for review. The digest-only claim survives restart and is
  removed with its Session. This server requires the key before dispatch.

- `steerTurnOnce`: `{ type: 'steerTurnOnce', threadId, input, turnId?, clientInputId }`
  requires a stable ID and normalizes to the same internal `steerTurn` command
  before authorization and dispatch. Older servers reject this distinct wire
  type before any engine invocation; they cannot silently discard the ID. The
  receipt's `commandType` remains `steerTurn`. Use this variant for retry-safe
  clients that may connect to older servers.
- `steerChildWork`: `{ type: 'steerChildWork', threadId, childId, turnId, input, clientInputId }`
  targets an owned running child and its active turn, not the parent turn. The
  paired credential needs `orchestration:operate`; the current principal must
  be able to read and mutate the Session. Hosted ownership and tenant checks,
  Station Control caller authority, and confinement checks still apply and are
  rechecked before dispatch. A missing or revoked authority is refused. The
  server requires durable storage and does not fall back to steering the parent.
  A stable `clientInputId` binds the parent, child, turn and input: an identical
  confirmed retry returns its result without another engine call. Different
  input under the same key returns HTTP `409` with
  `code: client_turn_input_conflict`; an uncertain claim returns `indeterminate`. Deletion removes instruction text
  but retains a key tombstone so the ID cannot be reused for another Session.
  An acknowledgement timeout or lost acknowledgement is not proof of delivery;
  do not retry with a new ID automatically. Explicit `unsupported` and
  `no-active-task` refusals are retained. `childWorkSteering` in the host
  handshake advertises this command and instruction history; an absent flag or
  an older host rejecting the unknown command is not permission to fall back.

  With `controls.steer.images`, input may be `{ text, attachmentRefs }`.
  Stage images using the same Station credential. The references, their order
  and text are bound to the child instruction receipt. Text may be empty for
  an image-only instruction. Expired or foreign stages fail before dispatch.

  Codex support follows observed child protocol and active turn facts, not model
  names. Captures with Codex 0.164 show v1 accepting child `turn/steer` and v2
  rejecting direct app-server input. With codex-cli 0.167.0, the Station
  adapter sent a PNG to an active v1 child and a local model endpoint received
  its pixels in that child's next request. This provider evidence does not establish
  an end-to-end Station HTTP or deployed-device journey.

  A Muse workflow's turn ends when it launches its children, so the Muse
  serve adapter declares `childSteerOutlivesParentTurn`. With no running
  parent turn, the server then admits a child steer only for a child the
  child-work projection still holds running under that `turnId` (its steer
  token); the dormant-session and confinement checks still apply. Muse
  receives it as `subagent/sendMessage`.

- `inspectSteerInput`: `{ type: 'inspectSteerInput', threadId, input, turnId?, clientInputId }`
  reads the original journal identity and returns `steered`, `indeterminate` or
  `not-received`. It creates a standard command audit receipt, but never resolves
  an adapter or invokes an engine. Inspect uncertain delivery first; only
  `not-received` permits a protected same-ID first attempt. An unsupported lookup
  or unresolved claim must remain held.

- `setApprovalMode`: `{ type: 'setApprovalMode', threadId, approvalMode,
  basedOnSequence }` records an ordered posture decision. `basedOnSequence` is
  required: use the latest observed decision sequence, or `null` when none was
  observed. A stale basis refuses the change. A mode above the machine's
  managed approval ceiling is refused with `403` and
  `code: "managed-policy-approval-ceiling"`
  ([ceiling](../guides/managed-policy.md#approval-mode-ceiling)). An engine with no approval
  control refuses it; on ACP that is decided per connection, and only an
  engine whose approval rules Station sets at launch (OpenCode) has one
  ([which side decides](../guides/acp.md#which-side-decides-which-calls-ask)).
- `discardDraft`: `{ type: 'discardDraft', threadId }` asks the server to verify
  and discard a Draft; it is not a general Session deletion. After committed
  thread deletion, the server emits `orchestration:sessions-changed` with an
  empty payload on the orchestration SSE stream. This invalidates connected
  clients' lists only if they could read the Session before deletion. The server
  captures that audience before removing ownership records, keeps it internal
  through commit, and rechecks request authority at delivery. A thread-filtered
  stream receives only its own deletion; the general `/api/events` route never
  relays this notice. Deleting a nonexistent thread emits nothing. The same
  post-commit notification covers attached-alias and other
  thread cleanup paths. It is a live invalidation, not a durable replay event;
  reconnect/list reads and the client's safety poll recover a missed notice.
- `deleteConversation`: `{ type: 'deleteConversation', threadId }` deletes a
  whole chat for good, with its own subagents' chats. `threadId` may be the
  Conversation's id or any of its Sessions'. See
  [Deleting a chat](#deleting-a-chat).

The other lifecycle controls are `adoptSession`
(`{ type: 'adoptSession', sourceThreadId, idempotencyKey?, target?, continueWhileSourceActive? }`, create an independent continuation of a
read-only attached session; a UUID idempotency key safely replays the same
Continue intent and returns the existing continuation with
`alreadyAdopted: true`; `target` is described below),
`interruptTurn` (`{ type: 'interruptTurn', threadId, turnId? }`, cancel an in-flight turn),
and `stopSession` (`{ type: 'stopSession', threadId }`).

### Deleting a chat

It is meant for a person in one of Station's apps. The CLI, an agent's Station
tool, another Station and a request without a person's credential get `403` with
`code: "person_only"`. The chat must be the caller's own. The Station's operator
may also delete what the operator's own devices started, unless a device's
pairing names a person.

`GET /api/orchestration/conversations/:conversationId/deletion` answers what the
question before it says. It writes nothing, and an archived chat stays in the
archive. The answer holds `refusal` (why the chat would stay),
`engineCopy` (`deleted`, `stays` or `none`), `engineCopyStays` (why it stays:
`other-messages`, `began-outside`, `no-way`, `not-found` or `unreadable`; absent
when there are several reasons), `copiedFrom` (the engine, when the
chat was copied from another tool), `continuedChats` (the names of the chats
somebody went on with from that copy; they stay), `subagentChats`, `waitingMessages`,
the `automations` that would be paused, the `closedTasks` it led, and
`otherStations` it handed work to. `sharedAnswers` counts the links to its answers
that still work; they end with it. `separateCopies` names the folders of its own
copies of the repository, each with `uncommittedChanges`; they stay, with
everything in them. `memories` and `projectNotes` count what it
left in the person's memory and in its Project's, which stays. Each of these is
absent when it can't be read, which is not "none".

The command answers `200` with `data: { threadId, outcome, left? }`. `deleted` means it
is gone everywhere Station can reach, or was gone before. `finishing` means its
messages are gone and Station clears what is left beside them by itself, also
after a restart. Asking again is safe and says how far it is. `left` is there
only when waiting does not help: it says what may be left and what a person can
do, as when the archive is damaged.

A chat that something still depends on stays. The answer is `409`, the message
names what to do, and `code` is one of:

| `code` | Why the chat stays |
| --- | --- |
| `chat_working` | A turn, a subagent or a check-back is running in it |
| `chat_busy` | It is being started, changed or deleted elsewhere |
| `chat_leads_task` | It leads an open Task |
| `chat_in_orbit` | An agent in Orbit lives in it |
| `chat_automation_running` | An automation is running in it |
| `chat_remote_work` | Another Station is still working for it |
| `chat_needed_by_split` | A chat split from it still needs it |
| `chat_kept_as_file` | It is an older chat kept as a file, with its own delete |
| `chat_not_yours` | It belongs to somebody else, this device may not delete chats, or the Station's owner has still to say whose device it was started on |
| `chat_unreadable` | Station can't check what depends on it right now, or the archive that holds the chat is damaged or missing |

Its messages, search entries, archived copy, saved summaries, attached files that
no other chat uses, notifications and marks go, and so does what an agent on
Station's own engine remembers of it. Links to its answers stop working. A chat split from it and whatever quotes it
elsewhere stay, as do files an agent wrote into a Project, usage numbers, a
separate copy of the repository and the snapshots Station keeps in a repository
for each turn. Tasks,
their outputs and reviews stay, and a review comment keeps what it quotes.
Automations that ran in it are paused (`pausedBecause: "chat-deleted"`), can't be
turned on until they have another place to run, and keep their history with the
results of their runs. Claude Code's own copy goes when Station
started the chat, finds the copy in its own Claude folder, the copy is not
older than the chat and Station sent every message in it. One message a person
wrote in Claude Code itself keeps it, and so does one Station can't read or
compare. Every other engine's copy stays, and is not listed again as
a chat from outside. Of a chat that was copied from another tool, only Station's
copy goes: the original is never touched, also not when the chat was continued in
Station, and it is not copied again. Backups,
other Stations and alerts that were already sent can't be reached.

`GET /api/orchestration/copied-chats?project=<slug>` counts the chats Station
copied from other tools into a Project; without `project`, those from folders in
no Project. It answers `deletable`, `continued` (somebody went on with them in
Station), `needed` (other work needs them), `shared` (their folder belongs to
several Projects, this one included) and the last `deletion` with `state`
(`running`, `done` or `stopped`), `total`, `deleted` and `waiting`. `DELETE` on the
same path deletes the `deletable` ones, one after the other, and answers at once;
Station goes on by itself, also after a restart. Both are for the operator in one
of Station's apps. While copying is on there, `DELETE` gets `409` with
`code: "copying_is_on"`, and turning it on ends a deletion that runs: what has not
begun stays. Chats deleted this way are copied again once copying is on; one that
was deleted alone is not. A `shared` chat stays and can be deleted alone.

Station keeps the ids of a deleted chat and whose it was, without any of its
words. A message, start or answer that arrives for one later gets `410` with
`code: "chat_deleted"` and `retryable: false`, so a device that was offline drops
it. That is the answer for the chat's own person and, for the operator's own
chats, the operator; everybody else gets the one for an unknown id.

External transcript observation does not grant control of the original terminal
process.

When Station builds a conversation index for older events, it picks the newest
text value for owner, Agent, and Project metadata. Startup can also recover a
missing Project label in a bounded batch of already-indexed conversations.
Existing owner and Agent bindings are kept during that Project-label repair.

On cold follow, Station reads at most 64 recent configuration events to find
the attachment's prior Project attribution. A full window without a claim
leaves that attribution unknown. A new Project observation can record a
recovery tied to the newest configuration in the window. An unattributed
observation alone leaves a possibly older Project label in place. The follower
advances its remembered attribution only after the configuration event commits.

A read-only attached session's summary carries `attachedSourceActivity`
(`{ state: 'active' | 'quiet' | 'idle', lastWriteAt? }`), derived at read time
by [`deriveAttachedSourceActivity`](../../src-server/services/orchestration/attached-source-activity.ts)
from what Station observed of the transcript. `active` means the latest turn has no
completion and the session was written within
`ATTACHED_SOURCE_ACTIVE_WINDOW_MS` (five minutes). `quiet` means a turn is open
but nothing was written for longer than that, so it was interrupted, crashed, or is running a
silent tool; Station cannot tell which. `idle` means the latest turn ended.
`lastWriteAt` is the later of the newest imported event's source time and
`attachedSource.lastWriteAt`, the newest write the source itself reported
(recorded in 30-second steps), which covers writes that produce no event:

- Claude Code: the transcript's modification time and, while that changed in
  the last two hours, the newest `<session>/subagents/*.jsonl`. A directory
  with more than 1024 transcripts or 4096 entries is not read at all, and a
  scan is reused for up to 25 seconds while no subagent is added, so an append
  can be seen that much later.
- OpenCode: the session row, the messages read, and the parts of a message
  still being written (`time_updated`).
- Codex and Grok report none; their imported records' times are used.

A write dated more than `ATTACHED_SOURCE_CLOCK_SKEW_MS` (one minute) after the
read is not counted. Station does not
read process state: Claude Code holds no handle on its transcript, and a Codex
app-server holds every loaded rollout open whether it is working or not.

`adoptSession` re-derives this from the same projection before reserving. When
it reads `active`, the command is refused with HTTP 409,
`code: 'continuation_source_active'`, `kind: 'busy'`, `retryable: true`, and
nothing is created. The same command with `continueWhileSourceActive: true`
proceeds. A retry that names an existing continuation's idempotency key still
returns that continuation. Continuing never stops the original: the child is an
independent native session that misses whatever the original writes later.
Station has no "take over" action because it does not own, and cannot
reliably identify, the process that writes the transcript.

The engine capability matrix declares independent continuation support;
known unsupported and unknown engines keep the conversation's message box
disabled with a reason. The adoption owner enforces the same declaration before
invoking an adapter, then checks current source, Project, ownership, and runtime
requirements. A native continuation declaration does not guarantee readiness of
any particular source.

Codex rollout observation reads the local `CODEX_HOME/sessions` directory
(`~/.codex/sessions` by default) through bounded, read-only pages. It imports
supported turn boundaries, user messages, assistant text, public reasoning
summaries, tool activity, cumulative token snapshots, and compaction markers.
Claude transcript discovery
([`claude-transcript-session-source.ts`](../../src-server/providers/sessions/claude-transcript-session-source.ts))
lists `projects/<project>/<session>.jsonl` under the Claude config home and
keeps the 128 most recently modified transcripts. Its traversal bound (4,096
by default) charges each folder opened and each entry statted; entries skipped
by name cost no system call and count against a separate bound four times as
large. Passing either bound ends the pass as `candidate_limit`, even when
some transcripts it reached were refused. Within the
bound, project folders are visited in order of the newer of their own
modification time and the newest transcript the previous pass saw in them. It does not descend into a
session's own folder: the `subagents/` transcripts there repeat the parent's
session ID and are part of that session. Current Claude Code starts a
transcript with title, owner and queue records that carry no working
directory. Discovery reads at most 16 leading records and 4 MiB of each file,
skipping any record over the line limit (a pasted image can make the first
prompt megabytes long), to reach the first one that names both the session
and its working directory. The session's creation time is the earliest
timestamp among those records, normally when its first prompt was queued.
Station imports a Claude background task notice as a transcript marker
followed by a promptless turn with `metadata.trigger: "provider"`. Claude's
tool calls, reply and usage after the notice belong to that turn. Consecutive
notices reuse the same provider turn while it is waiting for content. A marker
immediately before a provider start appears with that start when history is
paged, even if the marker carries the previous turn ID. A person prompt displaces an empty provider turn without adding a reply row. Replay
also ignores a late terminal for an older empty provider turn when the history
window includes the start and its displacement. A late duration record for
an earlier reply completes that reply in place. If the reply is outside the
history window, the record adds no row and leaves the following turn open.
Older
Station imports that stored a notice as prompt text show the corresponding
marker when replayed. Stored notice origin takes precedence, including for truncated notices. When
a truncated notice body is stored out of line, its bounded preview can supply
the status label. Truncation alone does not establish notice origin. For rows without
origin or prompt provenance, replay recognizes standalone Claude notices with
task ID, status, and summary fields, or Monitor notices with task ID, summary,
and event fields in that order, optionally followed by Claude's notification
guidance line. Other layouts still appear as prompt text. The stored host observation must also
predate the first #6120 implementation because older rows carry no writer
version and the Claude transcript date can be older than its import. An exact
notice pasted as a prompt before that cutoff is indistinguishable from an
actual notice. History keeps out-of-line prompts as references. For those
rows, Station checks for a single final closing tag in SQLite and reads a
512-character header (at most 2,048 bytes). A spilled notice whose summary
ends beyond that header still appears as prompt text. Old imports made after
the cutoff and notices without enough surviving markup can also show as prompt
text.
Leading records that name different sessions, an identity past either bound,
or a sidechain record in a session's place refuse the file. A file's result
is reused until it is replaced, shrinks, or, for a refusal, changes size.
When a pass finds transcripts but accepts none, the source logs one warning
naming the outcome and counting refusals by reason, and logs again only when that outcome changes or after a
pass accepts a session. On a home larger than the bound, a folder the
previous pass did not reach is ranked by its own modification time only, so a
long-running session in it can stay outside the bound.
Every discovered transcript enters the shared follower
([`AttachedSessionFollowService`](../../src-server/services/orchestration/attached-session-follow-service.ts)),
which attributes it with `resolveAttachedSessionProject`: first a Project whose
working directory contains the transcript's cwd (longest root; two Projects on
one root are `ambiguous` with both named), then a Project whose working
directory is in the same git repository, read from the `.git` entry and its
`commondir` pointer without running git
([`attached-session-repository.ts`](../../src-server/services/orchestration/attached-session-repository.ts)).
The cwd's path inside its worktree is compared with the Project's path inside
its own, so any worktree of the repository matches. A transcript neither
step claims is followed with `projectAttribution: 'unattributed'` and no
`projectSlug`; the summary then carries neither field. An unattributed result
never replaces an attribution the log already records, unless a project that
attribution names is no longer configured while the project set is non-empty
(an empty set, which `listProjects()` also returns when the projects
directory is missing, is not treated as a deletion). A repository match counts only a
genuine checkout: a real `.git` directory that is its own common directory, or
a linked worktree whose git-written `gitdir` back-pointer names that `.git`.
A symlinked `.git` or a submodule's `.git` file matches by folder only.
Discovery reads these folders (the real path of each cwd and Project
directory, and the repository walk) in one helper process
([`attached-session-path-probe.ts`](../../src-server/services/orchestration/attached-session-path-probe.ts)),
never on the server's main thread. When that process answers nothing for
1.5 seconds, as on a network or FUSE mount that has stopped responding, it is
killed and replaced, and every folder it still owed is unread for that poll.
An unread folder takes no part in matching: a transcript in one is followed
as `unattributed` (which never replaces a recorded attribution), and a
Project whose directory is unread is not matched. A folder that does not
exist is different: it keeps its path as written. The folder the process was
stuck on is not read again for 60 seconds, nor while that process is still
alive. At most four killed helpers may still be alive before no new one
starts; until one exits, which is logged, only folders under one they hung on
are unread, and every other folder is matched as a missing folder is. A
transcript in an unread folder that the log already files under a Project is
still followed under it even where unattributed transcripts are not. The next
poll that reads the folder corrects a new transcript's
attribution. `adoptSession` still resolves its folder, and walks to its
repository, with synchronous `realpath` and `lstat` calls on the main thread
([`attached-session-continuation-place.ts`](../../src-server/services/orchestration/attached-session-continuation-place.ts)),
so adopting a transcript whose folder is on a hung mount can still block the
server. The
local operator owns every attached transcript whatever its attribution, so the
operator's paired devices with `orchestration:read` can read it through
`personalConversationAccess`. Imported turns enter the owner-scoped message
search projection. `AppConfig.attachedSessionsOutsideProjects` other than `true` stops
following unattributed transcripts from the next poll, already listed ones
included; it deletes no imported event, search entry or read grant. A Project with
`copyEngineChats: false` keeps out every transcript attributed to it, whatever that
setting says. While such a Project exists, a transcript is read only when
`chatIsOutsideForCertain` says so: `readRepository` returns each lookup with whether
it is certain, and a missing folder, an unread one, a `.git` it does not understand
or a helper that did not answer is not. Undecided transcripts are looked at again on
the next poll; one the log already files under a Project that copies goes on. A hosted runtime
(`STATION_HOSTED_TENANT_REGISTRY_FILE` set) never follows unattributed
transcripts. It does follow attributed ones, but without a tenant binding no
account can read them.

A poll that finds no new event and no change to the stored attachment writes
nothing. A real change (new events, cursor, source handle, affinity, completed
turn boundary) stamps `updatedAt` with the latest imported source-event time,
or the creation time when there is none, never the poll time. Server-owned
facts on the row (model, persistence posture, tenant and lineage) are kept only
while the source subject (provider, kind, native id and source-home affinity)
is unchanged. A transcript new to a thread id, or a changed subject, is
imported only after startup session recovery has finished, and never under a
thread that is quarantined, failed recovery, or holds a tenant binding. If
recovery fails, no new subject is imported until restart, while existing
attachments keep following; each refusal counts as a `rejected_candidate`
discovery outcome.

`adoptSession` decides where the child runs from the transcript's cwd at
adoption time, not from the stored attribution
([`attached-session-continuation-place.ts`](../../src-server/services/orchestration/attached-session-continuation-place.ts)).
The cwd must still exist as a directory; it is symlink-resolved and attributed
again with `resolveAttachedSessionProject` and a fresh repository lookup, and
checked once more just before the engine is started. The child's cwd is always
that resolved folder, and the engine is confined to it under the request's
`workspace`/`host` grant as for any adoption. Station never relocates a
conversation to another folder.

- Attributed (by folder, or by repository from a worktree outside the Project
  folder): the child records the Project's `projectSlug` and `localProjectId`.
  `target` may be omitted or `{ kind: 'project', projectSlug }` naming that
  same Project; `{ kind: 'own-folder' }` is refused.
- Ambiguous: refused, naming the candidates.
- Unattributed: refused unless `target` is `{ kind: 'own-folder' }`, which
  creates a No project child (no `projectSlug`) confined to the cwd. That is
  refused on a hosted runtime. Otherwise the resolved cwd must be strictly
  inside the resolved home folder (`noProjectFolderRefusal`), and not inside a
  dot-folder directly under home (every one, not a list of credential
  stores), `~/Library` or `~/AppData`, not the system temporary folder or a
  folder containing it, and not overlapping the Station runtime home. The
  recorded cwd must not reach its folder through a symbolic link inside the
  home folder, so the folder the person confirmed is the one the child runs
  in. A different letter case or Unicode normalization of the same folder,
  and links above the home folder (a linked or automounted home), are
  accepted. Every refusal message names no path.
  `{ kind: 'project', projectSlug }` is refused, because the cwd is not part of
  any Project.

Every adopted child records its resolved folder as
`dispatchCanonicalCwd`, so a later engine start for it (a restart's
recovery) refuses a folder that no longer resolves there
(`assertDispatchCwdUnmoved`).

An adopted child also records the execution binding a chat started from the
dock records: the engine's own Agent (`agentSlug`, `targetKind: 'agent'`,
`targetId`, `connectionId`, found by the rule New Chat's Enable uses, never
created by adoption), this Station's `environmentId`, and itself as its
`conversationId`. A child in a Project also records
`workspaceIsolation: { mode: 'shared' }`. `GET /api/conversations/:id/open`
then resolves it, and a `POST /api/orchestration/chat` follow-up whose
workspace names only the child's Project continues it in its recorded
`dispatchCanonicalCwd` (the Project folder, a folder inside it, or a
worktree), never the Project folder instead. A follow-up that names a folder
or an isolation meets the ordinary exact checks. A later Session of the
conversation, started after the child's engine exited, starts in that same
recorded folder, even a worktree outside the Project folder, only while the
folder still resolves to the record and still passes adoption's check (the
Project folder or a genuine worktree of its repository); otherwise it is
refused as outside the Project. When the engine has no Agent
on this Station, the child is created without a binding: Activity continues
it, and the dock reports why it cannot open it.

A refusal of the folder or Project answers 400 with
`code: 'continuation_place_refused'` and `retryable: false`: the same request
is refused again until the folder or the Projects change, so clients show the
reason and offer no retry. The Starter Work launch reports it with
`retrySafe: false`. An engine that fails its readiness check before
anything is created answers 400 with `code: 'continuation_engine_not_ready'`,
`retryable: true` and the engine's readiness report in `error`; the Starter
Work launch settles it as `failed` with `retrySafe: true`. A source still
running answers 409 with `code: 'continuation_source_active'` (above); the
Starter Work launch settles it as `failed` with `retrySafe: true` and the same
`code`, and `AdoptSessionError.code` carries it in the SDK. Other adoption
failures keep their retryable answers.

`target` accepts only these two shapes; any other field, such as a path, is
refused at the route. The Starter Work `continue-session` launch accepts the
same `target`.
Encrypted content and subagent sidechain traversal are outside this importer.
Additional user input after observed assistant or tool activity keeps the same
native turn identity and is marked as steering. When the rollout does not
establish that phase, the text remains in a bounded diagnostic without a guessed
initial-input or steering classification.
A tool-output body alone does not establish success or failure; it is retained
as observed progress without inventing a verdict. Discovery and parser limits
are reported as incomplete observations. Cursor progress is saved after the
page's events, so an interrupted import replays through durable event-id
deduplication.
Import loops yield after 32 completed operations or 16 ms of elapsed work,
whichever comes first. Each event is committed before publication, and the
page cursor advances only after the page is stored. A single synchronous
SQLite operation can exceed that work budget; it is not a latency guarantee.

Grok observation reads `GROK_HOME/sessions` (`~/.grok/sessions` by default)
through the same bounded, read-only follower
([`grok-session-source.ts`](../../src-server/providers/sessions/grok-session-source.ts)).
Each session's `updates.jsonl` is Grok's append-only log of ACP session updates,
so a byte offset resumes it. The working directory comes from the session's
`summary.json`, never from its folder name, which Grok shortens to a lossy
slug-plus-hash for long paths. A session is listed once its log holds a user
prompt; this excludes the prompt-less sessions Station's own engine probes
leave behind. Subagent child sessions are not listed. A Station chat on the
Grok engine runs through ACP; the follower treats the Grok session named by its
resume cursor as Station-owned and does not import it again. Prompts, reasoning,
assistant messages, tool calls and results with their success or failure,
plans, per-turn token usage, stop reasons and compaction markers are imported;
a mid-turn interjection is a steer. Where Grok records what the user typed
separately (`displayText`, for interjections and locally expanded slash
skills), Station shows that rather than the model-facing text. A new prompt
after a turn that never recorded its completion ends that turn as aborted and
its open tools as unresolved. User text Grok writes without a prompt index while
a turn is open (interjections, echoed host turns and direct `!command` runs) is
imported as a steer on that turn and never starts or aborts one. A
rewind appends a marker rather than removing turns; Station keeps the rewound
turns, because a live follower has already published them and the event log
has no retraction. The marker is recorded as an extension notification and
shown in the transcript as a quiet line ("Rewound to an earlier prompt"), after
its turn when it arrives during one; compaction markers from both sources are
shown the same way ("Context compacted"). A log
or summary in an unrecognized shape is skipped with one logged warning per
file kind, never guessed at. Discovery skips every working directory that is one of
Station's own ACP workspaces, for this or another Station home (the layout
`runtime/acp-workspaces/<session|probe>/<digest>` that
[`managed-acp-workspace.ts`](../../src-server/services/acp/managed-acp-workspace.ts)
creates), before reading it. Of the rest, it re-reads a working directory's
folder list only when it changed, newest first, and per poll reads at most
131,072 entries, stats at most 16,384 folders and inspects at most 1,024. New
folders in a changed working directory and folders with new activity come
first, so a new session is found on the poll it appears. The index holds at
most 131,072 folders; past that it slides over the tree no faster than it can
inspect, so an untouched old session in such a tree can take a few minutes to
appear. A single working directory with more session folders than that is
only partly listed.

Before observing a Claude transcript page, the follower persists its initial
window start (the last 2 MiB by default, or an explicit zero for a smaller file)
through the yielding EventStore write path. Failed page writes replay from that
anchor even after the file grows, the source is rediscovered, the follower's
bounded cache evicts the thread, or Station restarts. The anchor is reusable
only for the same source handle and configuration-home affinity. It stores no
page contents and cannot recover deleted or truncated source bytes. If the file
shrinks below the saved offset, the source logs a warning and the follower pins a
new initial window on the next poll so following resumes; bytes before that window
remain outside retention. Records without a `uuid` are identified by byte offset,
so after a rewrite one may be skipped as a duplicate or imported twice. A legacy attachment without configuration-home affinity keeps
its migration anchor in memory until its first read that does not throw,
preserving the old durable cursor and affinity when the read throws. Codex and Grok start at byte zero;
OpenCode starts before the first message in its ordered database query. Their
cold cursors do not move with append-only growth.

Claude transcript observation also persists a bounded, source-owned ancestry map
with its cursor. Late turn-duration records close their known parent turn;
unknown or evicted parents leave the current turn's usage accumulator intact.
An older aggregation cursor without ancestry uses one bounded look-behind to
recover identities after its exact active user boundary. It replays no counters
or events; a boundary outside that window remains unknown.
An event-limited page that stops within a record retains that record's incoming
turn and usage state so replay resumes coherently. The per-turn conversation
window retains all per-turn Claude and Muse usage observations within its
existing bounds; it coalesces session-cumulative Codex observations to the latest
snapshot. See [Profile usage](../guides/monitoring.md#profile-usage-and-paired-people)
for measurement scopes and remaining coverage limits.

Claude and Codex continuation require a verified source configuration identity.
The local sources expose an opaque reference to the configured home; the native
adapter resolves that reference again before use. A replaced or mismatched home
refuses continuation instead of falling back to another account. Source identity
is a provider-neutral contract: remote sources can supply their own connection
identity without exposing a filesystem path.

Codex continuation forks an independent native thread at a completed turn
observed in Station's durable history. The original terminal session remains
read-only in Station and can keep running independently. Until a completed
boundary exists, the message box that continues it stays disabled with a reason. Claude
uses its SDK's independent session snapshot; it does not claim the same native
turn-cutoff semantics. Both paths retain the source binding in the adoption
ledger before native child creation and retain unresolved cleanup for recovery
rather than blindly retrying an ambiguous fork.

Codex continuation requires an available, authenticated local Codex adapter.
The adapter validates the native fork and completed-turn cutoff; its fixture
tests do not establish compatibility with a particular installed CLI version.
This audit has not run a live native fork. Forked Codex
sessions can replay inherited cumulative usage. Station marks continuation
usage unavailable until it can establish a durable child-only baseline, rather
than reporting inherited tokens as new spending. This limitation does not
prevent transcript observation or continuation.

`STATION_EXTERNAL_CODEX_SOURCE_ROOT`, `STATION_EXTERNAL_CLAUDE_SOURCE_ROOT` and
`STATION_EXTERNAL_GROK_SOURCE_ROOT` can select separate history roots for
observation. Each root contains the engine's `sessions`, `projects` or
`sessions` directory, respectively. Grok observation otherwise uses `GROK_HOME`,
then `~/.grok`; Grok sessions offer no continuation. Discovery does not change the
process environment or ordinary launch configuration. Continuation has an
additional binding: Codex adoption and resume set the child process's
`CODEX_HOME` to the verified source home, ahead of a credential-profile home.
That home therefore also supplies the continued process's account/configuration.
Claude continuation requires the source home to match the SDK's globally
configured home; an independently overridden observation root is not enough.
Without an override, observation uses `CODEX_HOME` or `CLAUDE_CONFIG_DIR`, then
the engine's default home directory. Codex observation also reads the homes
Station runs Codex in ([`configuredEngineHomes`](../../src-server/providers/app-home/credential-profile-env.ts):
the connection's config home, the legacy app home and every credential-profile
home), unless `STATION_EXTERNAL_CODEX_SOURCE_ROOT` is set. Each home has its
own source affinity and thread ids, so continuation resumes in the home the
rollout was found in, with a credential profile's env overlay applied
(`credentialProfileEnvForHome`; an invalid overlay refuses the continuation, and so does an app home that is no current profile's, the legacy app home or the connection's config home, such as a deleted profile's).
A native session id present in two homes is two threads, one per home. Each
home reads its own newest 128 rollouts, up to 512 in all, default home first.
An affinity resolves only for a currently configured home; on a miss the home
list is re-read once, so a continuation right after a restart does not wait
for discovery. `STATION_EXTERNAL_OPENCODE_SOURCE_ROOT`
selects the folder holding OpenCode's session database for observation only;
OpenCode sessions have no continuation. With
`STATION_EXTERNAL_ACP_SESSIONS=1`, the
[ACP session list source](../../src-server/providers/sessions/acp-session-list-source.ts)
lists the sessions an ACP connection reports through `session/list`, read by
the capability probe Station already runs per connection
([`acp-session-listing.ts`](../../src-server/services/acp/acp-session-listing.ts)).
It imports no transcript, because `session/load` resumes the session in the
agent, and ACP declares `externalSessionContinuation: unsupported`. See the
[Codex adapter](../../src-server/providers/adapters/codex-adapter.ts) and
[Claude source-home check](../../src-server/providers/adapters/claude-adapter.ts).

### The receipt envelope

A dispatch that reaches the command owner normally returns a receipt describing
acceptance, rejection or failure. Early schema/authentication/authorization
failures can occur before a receipt exists. Acceptance is not turn completion:

```jsonc
// 200, command accepted
{
  "success": true,
  "data": /* command-specific result or null */,
  "receipt": {
    "commandId": "uuid, generated server-side",
    "threadId": "string",
    "commandType": "adoptSession | interruptTurn | steerTurn | steerChildWork | inspectSteerInput | respondToRequest | setApprovalMode | discardDraft | deleteConversation | stopSession | releaseUnknownOwnedWork",
    "status": "accepted | rejected | failed",
    "createdAt": "ISO 8601 timestamp"
  }
}

// 400, command rejected/failed — receipt present only when the dispatch got far
// enough to mint one before throwing (OrchestrationCommandDispatchError)
{
  "success": false,
  "error": "string",
  "receipt": { /* same shape, status: 'rejected' | 'failed' */ }
}
```

Persisted receipts can be queried independently. A response may instead report
`receiptStatus: "unavailable"`: the effect may have occurred while its receipt
could not be made durable. Foreground execution can return
`outcome: "indeterminate"` and `code: "foreground_message_indeterminate"` with
the known Session/receipt detail. Inspect that Session; do not resend the
request merely because it returned an error or the receipt lookup is empty.
Until Station can tell whether that turn reached the engine, later sends to the
same Session are refused with `turn_start_held` (or
`turn_start_held_until_restart` on an engine that cannot report its process
ending). Once the Session's engine process is observed gone, the next send
records the held turn as interrupted (the same banner and abort boot recovery
writes, with an engine-ended reason) and proceeds; otherwise the turn's own
end or the next boot settles it. If the engine is seen to end before any
further send, its Session's end records the held turn as interrupted the same
way. A Claude engine observed to exit ends its
Session, so the next message by the conversation id runs in a new Session. If
that Session failed while its engine process still runs, Station stops the
process first; until it has stopped, a continuation or an Agent handoff is
refused with `conversation_predecessor_engine_live` and nothing is sent. A
send that names an earlier Session of a conversation whose engine cannot be
resumed is refused with the conversation id to continue by instead.

An empty continuation can leave the last answer readable even though a new
start cannot proceed. A fresh send, context reset or Agent change can return
`conversation_start_unconfirmed` when Station cannot confirm how the earlier
start ended. A reset or Agent change can also return
`conversation_continuation_unstarted` while the last Session is still an
empty reservation. These refusals concern only the new request. They do not
settle the earlier start or authorize resending it. **Continue in a new chat**
forks from the last finished answer and puts the current text in the new
composer. Files still held in the composer travel with the text. For files
bound to the original chat, including queued files, Station asks the person
to attach them again. The person decides when to send it.

A transport failure after dispatch can also leave the outcome uncertain.
An intermediary's error page during a
[queued send](../../src-ui/src/hooks/orchestration/dispatchQueuedMessage.ts)
leaves the message in the queue because it cannot establish a Station refusal. An uncertain
[Agent change](../../src-ui/src/components/chat-dock/ConversationHandoffDialog.tsx)
also retains its request. The dialog automatically checks status on a bounded
background schedule (and on visibility or online recovery), falling back to
**Check status** or the offered retry for that request rather than starting
another handoff.
These endpoints establish recorded receipt state, not permission to retry:

```
GET /api/orchestration/commands/receipts?threadId=<threadId>   # list, optionally filtered
GET /api/orchestration/commands/receipts/:commandId            # single receipt, 404 if unknown
```

---

## Model selection

There is no separate "select model" command. A new execution request may include
`target.model.override` and `target.model.options`. The target Agent's engine binding
decides whether those controls are supported; unsupported controls fail before
dispatch. Continuation accepts the corresponding `model.override` and `model.options`
without changing the Conversation's Environment/workspace or Agent/engine binding.

---

## Exact Agent identity

Every session, receipt, event, conversation query, project reference, layout,
and approval carries the selected persisted Agent's clean `AgentId`. External
engine connections own a same-text default Agent through
`config/agent-registry.json`; model-only connections do not. Station performs
exact-ID matching and no alias resolution. Connections are configuration and Agent
authoring resources, never execution selectors.

## Reading session activity

Two distinct endpoints exist for two distinct jobs — do not use one where the other is
correct:

| Endpoint | Shape | Use it for |
| --- | --- | --- |
| `GET /api/orchestration/sessions/:threadId/events` | JSON array, one-shot response | A point-in-time replay of everything persisted so far. Not a stream — call it again to see new events (or use `event-page` below to poll a cursor). |
| `GET /api/orchestration/events` | `text/event-stream` (SSE), long-lived connection | The live feed. Optional `?threadId=<id>` query param narrows it to one session; omitted, it streams every session the caller can read. |

With `promptSuggestions` enabled, the live feed can deliver
`orchestration:prompt-suggestion` with `{threadId, turnId, text}` to readers
of that session. It follows the same thread filter as other session events.
This optional provider prediction has no replay cursor and is absent from
stored events. Only show it for the latest completed turn in that session.
An engine can also include a follow-up in its ordinary reply.

### Run status and open requests

`GET /api/orchestration/runs` and `GET /api/orchestration/runs/:runId` return
`answerability` with each run. When a run is waiting on a blocking request,
it reads `waiting_for_approval` while answerable. It reads `request_unavailable`
when the serving Station has no way to answer. Check `qualification`
(`provider_absent` or `past_resume`), `observedBy` and `observedAt` on the
negative observation. A provider registering later can restore the wait
on the next read.

This observation leaves the Session lifecycle and recorded outcomes intact.
It records no decision, completion time or failure. The generic
`GET /api/runs?source=orchestration` and `GET /api/runs/:runId` readers
use the same status and carry the observation in `metadata.answerability`.

### Other writers in the same folder

`GET /api/orchestration/sessions/read-model` can include
`data[].workspaceWriters` on a Project chat with live work. This optional
field is for a current personal Station reader with a person's credential
and access to folder information. Hosted requests, Station Control Agents,
requests forwarded by a paired Station, readers restricted to Project
roles and requests with `limit` omit it.

The [Session summary](../../packages/contracts/src/orchestration.ts) lists
up to five distinct entries for other work in the same folder.

| Entry | Fields |
| --- | --- |
| Readable chat | `kind: "chat"`, Conversation `id` and display `name` |
| Readable Task | `kind: "task"`, Task `id` and display `name` |
| One or more hidden writers | Only `kind: "anonymous"` |

The single-line name comes from the Agent’s display name or slug, with
`Another agent` as a fallback. Station never substitutes the chat’s title.
A named entry can include `waitingFor` (`"approval"` or `"answer"`).
Only a wait on a Session whose recorded owner matches the reader can
include `yours: true`. Opening the target and responding to a request each
require their usual authorization.

Use the latest list response. Drop earlier entries if the field disappears.
Older hosts can omit it entirely. A missing list gives no assurance that a
folder is idle, and sharing a folder says nothing about which files changed.

### Parallel worktree changes

Enable `parallel-worktree` under **Settings → Advanced → Feature previews**.
`GET /api/orchestration/sessions/:threadId?view=workspace-collisions-v1`
returns `data.workspaceFileCollisions`, a list of `{otherSessionId, paths}`
for overlaps with readable active Sessions in separate worktrees of the
same repository and Project. An unreadable Session returns 404.

`GET /api/orchestration/sessions/:threadId/checkpoints?diff=<turnId>`
returns a unified patch in `data.patch` between the turn's recorded baseline
and settle checkpoints. The caller needs current principal and Session
mutation authority before the read and before delivery. The checkpoint
metadata listing without `diff` uses Session read authority.

Send `{ "phase": "undo" }` to
`POST /api/orchestration/sessions/:threadId/checkpoints/:turnId/restore-preview`
to preview restoring the turn's baseline. The current tree must match the
turn's settle checkpoint. Confirm with the ordinary `/restore` route and
the preview's `previewId` and `currentTreeSha` as `expectedCurrentTreeSha`.
The restore rechecks authority and tree identity, records a recovery ref,
and writes an audit entry. Authorized requests to these preview operations return a
typed `feature_preview_disabled` 404 while the preview is off. This also
applies to confirming a previously issued Undo preview.

### Exact inventory input detail

`GET /api/orchestration/sessions/:threadId/inputs/:eventId?turnId=...`
returns `{success:true,data:{sessionId,eventId,turnId,input:{prompt,attachments}}}`
for the exact authored input. Attachment entries contain name, media type and
size, not attachment bytes. The existing Session query owner resolves the
input by event identity; the route checks Session, event and turn identity and
rechecks the current principal and Session permission after the read. Missing
or refused inputs return the same 404. An unavailable owner or JSON result
over 256 KiB returns 503. Every response is private/no-store. Hosted mode is
unavailable until it has a tenant-scoped input reader. This read neither loads
the full transcript nor changes an inventory descriptor or a kept reference.

A host that serves this read advertises `capabilities.sessionInventoryInputRead:
true` on its public handshake; a hosted deployment omits it, because its route
refuses every read. A host built before the read answers the path 404, the same
as a refused read, so a client checks the flag before reading and, when it is
absent, says the host can't show input details and suggests updating it as one
remedy. A whole-Session inventory lists an
authored input only when this read would serve it: the listing and the read
apply one readability rule in the event store (#4182). It refuses a
`turn.started` with neither non-whitespace prompt text nor attachments
(`isAuthoredInputContent`; for example an imported Codex turn without a user
message), a prompt over `CHAT_INPUT_MAX_CHARS`, a malformed or over-count
attachment descriptor, or a payload turn id that disagrees with the stored one.
A turn the engine opened on its own is not listed either. Such an input stays in
the conversation transcript; the inventory does not list it, rather than adding
a row the published row contract has no state for.

### Bounded session detail

`GET /api/orchestration/sessions/:threadId?view=window-v1&turnLimit=10`
returns the existing `OrchestrationSessionEventWindow` protocol: `protocolVersion: 1`,
the authoritative `session` summary, chronological `events: {sequence, event, elided?}[]`,
`hasMore`, optional `nextCursor`, and `watermark`. Sequences are global stream
sequences. The first page prioritizes the newest turns; pass `nextCursor` back
as `cursor` to read older events. This is the same cursor scheme as
`/event-window?direction=newest`, so turn-start anchors may repeat across pages.
Merge by event identity and sequence rather than concatenating anchors.

`turnLimit` is 1–20 (default 10). The existing 150-event and 64,000-byte response
bounds apply, with explicit payload elision. Attachments retain blob references;
fetch retained bytes through the authorized attachment route. Invalid view or
query shapes return 400; absent and unauthorized Sessions return the same 404.
A malformed opaque cursor is refused by the existing event-window reader.
A page is partial when `hasMore` is true; it cannot establish lifetime usage.

Omitting `view` keeps the legacy full-detail contract, and `/events` keeps full
replay for existing clients. New detail readers can use the bounded view without
fetching full history. Conversation windows also authorize each lineage member
through summary facts, without materializing its transcript.

### Events replay (`GET /sessions/:threadId/events`)

```jsonc
// 200
{ "success": true, "data": [ /* CanonicalRuntimeEvent[], oldest first */ ] }
// 404 if the threadId is unknown or not readable by the caller
{ "success": false, "error": "Session not found" }
```

This is accepted canonical history, not a copy of every raw provider emission.
Publication can coalesce streaming updates and reject invalid events before
append; storage failure is not successful publication. History includes lifecycle events
(`session.started`, `session.configured`, `session.state-changed`, ...), turn events
(`turn.started`, `turn.completed`, `turn.aborted`), and content events
(`content.text-delta`, `content.reasoning-delta`, `tool.*`, `request.*`, ...). See
`packages/contracts/src/runtime-events.ts` for the full `CanonicalRuntimeEvent` union —
that file is the source of truth for shapes, not this doc.

For paging through a live-growing event log without re-fetching everything, use
`GET /api/orchestration/sessions/:threadId/event-page?afterSequence=<n>&limit=<1-100>`,
which returns `{ session, events: {sequence, event}[], hasMore, nextSequence, highWaterSequence }`.
`sequence` is the thread's own ordinal. Sequences are increasing but need not be
contiguous, so `session.eventCount` counts events and does not bound a cursor.
`highWaterSequence` is the thread's highest sequence, read with the page; a
cursor above it is ahead of the history. Hosts before #5077 omit it; their
sequences have no gaps, so `session.eventCount` is their high water.

**A polling gotcha:** if you call `/events` immediately after the foreground execution
endpoint returns, you may see only lifecycle events — the accepted turn may not have
produced its `turn.completed`/`content.text-delta` events yet. This is a timing race,
not proof of completion or failure. Poll with a deadline for the returned
`providerTurnId`, checking `turn.completed`, `turn.aborted`, errors and open
requests. Accepted/coalesced publication is owned by the orchestration service;
a timeout or missing terminal event must remain unverified, not inferred success.

### Conversation usage tree (`GET /conversations/:conversationId/usage-tree`)

One conversation's usage with its children, as a
[`ThreadUsageTree`](../../packages/contracts/src/thread-usage-tree.ts). The
root holds the conversation's own turns (every session in its lineage). Its
children are the engine subagents those sessions reported and the sessions
launched from the conversation, nested recursively and read one depth level
at a time. Each child carries its own figures and a `relation` for tokens and
for cost: `added` (in the total), `included-in-parent` (the parent's figure
already contains it) or `not-reported` (not in the total, which is then
partial). `total` lists why it is partial in `partialReasons`.

A session is a child of the conversation when its launch names any session of
the conversation's lineage as its parent:

- by its delegation context (`metadata.delegation.parentConversationId`).
  When a Claude Code, Codex or Station-agent session calls `delegate_task`
  through its session-bound station-control (the in-process server for Claude
  Code and Station's own agent, Codex's per-session HTTP server or, with its
  bound-channel preview on, its bound `dynamicTools` channel), Station derives
  it from the calling session's own record. It never comes from the request.
  On a
  direct request it is the requester's own claim. A paired-Station dispatch
  record keeps the same value as `metadata.parentConversationId`;
- otherwise by `metadata.parentTaskId`, which a request may set itself. A
  delegation context naming another conversation always wins over it.

A station-control request with no per-session credential is refused before
it reaches the dispatch route (`station_control_caller_required`), so it
launches no task.

Tokens: `totalTokens` is input + output as each engine reported them; cache
reads and writes are listed separately and are not added. `total.tokens`
says what the summed input means in `cacheInclusion`: `excluded` (every engine
reports uncached input), `mixed` (two declared conventions that differ were
summed), or `not-established` (any other case, including an engine whose
convention is unverified or undeclared; unknown is never called different). A subagent's own figure goes where its
engine's meaning puts it: tokens used become `totalTokens`, a Claude Code
subagent's last-request size is `lastRequestTokens`, and an undeclared
engine's figure is `unverifiedTokens`. Only `totalTokens` is ever added.

Cost stays in buckets: reported cost by currency, Station estimates by
currency and price snapshot. Buckets are never summed together, and reported
cost is never mixed with estimates.

The read is authorized like the conversation transcript: every session in a
conversation's lineage must be readable. A session you can't read is never
read, named or figured. What happens to it depends on how its launch came to
name your conversation, which the dispatch route records at launch in the
reserved start metadata key `stationDelegationProvenance` (a request can't
set it; Station strips any value a caller supplies):

- `caller-derived` (from the calling session's own record) or
  `runtime-attested` (Station's own runtime vouched for it; only sessions
  launched before #2377 slice D, when Station's engine had no session
  caller, carry it): the session is
  real work of your conversation that runs under another owner. In hosted
  mode that happens when Station can't attribute the dispatch to a bound
  caller (for example an external engine using a delegated-custody Session capability), so the
  delegate is the Station operator's. It is counted as not visible: no node,
  and the total is partial with one line saying how many such tasks there are.
  The stamp counts only on the session's start record, beside the parent it
  names.
- `direct-claim` (passed through from a request outside this Station's
  process, such as an operator, device, hosted-user or peer Station
  credential), or no stamp (a launch from before it existed, or a
  `parentTaskId`-only link): the link is only a claim, so the session is
  ignored, neither shown nor counted as missing. Counting it would let anyone
  mark someone else's total partial.

A delegate that ran on a
paired Station is shown from this Station's own record, with `not-reported`
usage, and no peer is contacted. Responses are `Cache-Control: private,
no-store`. `404` means no conversation you can read. `422` means the tree is
past a bound (200 nodes, delegates nested 8 deep, 5,000 usage observations,
or more than 1,000 session records naming one level's parents) and is refused rather
than cut. Each level resolves parent naming through the indexed session-parent-mentions
projection, maintained with canonical event writes and backfilled from retained
start and configured events. Naming and provenance grant no read or lifecycle authority.

### Reading assistant turn content programmatically

For ACP-connected and other streaming-capable providers, assistant text arrives as a
sequence of `content.text-delta` events (`{ itemId, delta }` chunks that must be
concatenated in event order to reconstruct the full message — a single delta chunk may
split a word or a nonce in half). Reconstructing that by hand from raw events works but
is unnecessary busywork: **`GET /api/orchestration/sessions/:threadId/messages`** already
does it for you, via the same shared projection (`projectRuntimeEventsToMessages`,
`packages/shared/src/runtime-event-projection.ts`) the native-SDK chat refresh path
uses:

```jsonc
// 200
{ "success": true, "data": [ /* ConversationMessage[] */ ] }
```

```ts
// packages/shared/src/conversation-message.ts
interface ConversationMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  parts: MessagePart[]; // { type: 'text', text }, tool-invocation parts, etc.
  metadata?: { timestamp?: number; model?: string | null; modelOptions?: {...} };
}
```

Approval choices in tool parts reflect the current viewer. Owner-only
server-log choices appear only when the viewer can answer them in chat.

A message can have several text parts interleaved with tools or other structured
parts. For a text-only diagnostic, collect every text part in order:

```ts
const text = message.parts
  .filter((part) => part.type === 'text')
  .map((part) => part.text)
  .join('');
```

Keep the original ordered `parts` for faithful display; concatenation loses the
tool/text boundaries. Match assistant messages by `metadata.turnId` to the
handle's `providerTurnId` when proving one turn, so an earlier answer cannot
satisfy a later check. The shared projection assembles streamed text and handles
aggregate `turn.completed.outputText` where appropriate.

An engine can report an earlier turn's end while the next turn streams. The
open turn stays one answer with its own `turnId` and eligibility. A late abort
still withdraws the earlier answer's eligibility and provenance. A late error
leaves both answers unchanged and appears at once as a `system` row after the
open turn, naming its message.
A terminal that names no turn ends the open one.

### Engine MCP servers (`/sessions/:threadId/mcp-servers`)

Some engines run MCP servers of their own and report them as
`engine-mcp.status` events (`EngineMcpServerStatus` in
[contracts](contracts.md)).

- `POST /sessions/:threadId/mcp-servers/:serverName/reconnect` asks the
  Session's engine to restart one of them. With body `{ "startOAuth": true }`
  it starts that server's sign-in instead; the consent link then arrives as a
  URL input request, which the person opens from its card. The name is at most
  128 characters (`ENGINE_MCP_SERVER_NAME_MAX_CHARS`); an empty or longer name
  is refused `400`, and so is any other body key.

The caller must be the current request principal and own the Session, as for
the usage-limit actions below; anyone else gets `404`. A Session with no live
engine answers `409`. Otherwise it answers the engine's
`EngineCommandOutcome`: `answered` (with the engine's `success` and `text`
where it gave them), `failed` (with a message), `not-declared` (this engine
has no reconnect call), or `unsupported` (the Session's adapter has none).
Station decides nothing from the answer; a later `engine-mcp.status` reports
the server's new state. A report carries `reconnect: true` only when the
Session's engine declares a reconnect Station can send; clients offer
Reconnect and Sign in only then.

Event and input-request reads serve URL request links and `servers[].authUrl`
only to a current caller who can answer the Session's requests. Other Session
readers still receive the request message, requester, and purpose. This
projection also applies to historical replay and reads through a paired Station.
Inspection of an open URL request returns `linkRequest` with the same
projection.

### Engine continuity and rewind (`/sessions/:threadId/continuity`, `/rewind`)

Some engines can act on their own session natively. What a live Session's
engine declared at its handshake is read per Session, never assumed for an
engine family:

- `GET /sessions/:threadId/continuity` answers `SessionLiveContinuity`
  (`@kontourai/station-contracts/provider`): `{ live, rewind, fork }`, where
  `rewind` is `in-place` or `none` and `fork` is `native` or `none`. A Session
  no engine process holds answers `{ live: false, rewind: 'none', fork:
  'none' }`; no engine is started for the read. It is read under the Session's
  read gate; anyone who cannot read the Session gets `404`, which a client
  reads like an older host: nothing offered.
- `POST /sessions/:threadId/rewind` with body `{ "turnId": "<turn>" }` rewinds
  the engine's context in place to before that turn: the turn and every later
  one are hidden from the engine. The transcript is never edited. The engine
  records the rewind as a `runtime.warning` with code `acp.session-rewound`
  (`ACP_SESSION_REWOUND_CODE`, details `beforeTurnId`, `hiddenTurnIds` and,
  when the engine reported restored files, `affectedFileCount`); the
  transcript projection draws it as a marker row and marks each hidden turn
  `rewound`. This is not checkpoint restore: only files the engine itself
  restores change.

The rewind caller must be the current request principal and own the Session,
as for the MCP reconnect above; anyone else gets `404`. A `turnId` that is
missing, empty or over 1,024 characters, or any other body key, is refused
`400`. Otherwise it answers `SessionRewindOutcome`:

| Outcome | Meaning |
| --- | --- |
| `rewound` | `beforeTurnId`, `hiddenTurnIds`, and `affectedFiles: { count, paths }` when the engine reported them (at most 50 paths; `count` is the engine's) |
| `refused` `unsupported` | the Session's engine declared no in-place rewind, or its adapter has none |
| `refused` `not-live` | no engine process holds the Session |
| `refused` `turn-running` | a turn is running; stop it first. While a rewind waits on the engine, a send to the Session is refused retryably with `provider_turn_in_progress` |
| `refused` `send-preparing` | a message is being sent and its turn is not running yet |
| `refused` `rewind-pending` | an earlier rewind is still with the engine: waiting for its answer, or past its 30-second deadline and not yet answered (for at most 5 more minutes) |
| `refused` `unknown-turn` | the engine never reported an id for that turn in this process: a turn from before a restart, one Station no longer keeps, or one an earlier rewind hid |
| `failed` | the engine's own refusal or error, with its message; or no answer within 30 seconds. Then nothing is marked rewound yet, and another rewind is refused `rewind-pending` until the engine answers or 5 more minutes pass. A late success with no turn since, within 5 minutes, is recorded as a rewind (the marker and rewound turns appear then); any other late success, or an engine process that exits or is relaunched with the request unanswered (not a requested stop, which is only logged), is a `runtime.warning` `acp.session-rewound-late`, drawn as its own marker row with nothing marked |

A refusal sends nothing to the engine. Today only the ACP adapter declares a
rewind, for an engine whose handshake declares it (Kiro's agent service, and
Grok Build by its handshake identity; see
[ACP](../guides/acp.md#engine-session-actions)). On Grok, `failed` also covers
what Station checks before applying anything: the engine's rewind points not
lining up with the turns, and files changed outside the engine since that
turn, which a rewind would overwrite. The message names them, and nothing is
changed.

### Usage-limit recovery (`/sessions/:threadId/usage-limit`)

When a Claude Code or Codex turn stops on a provider usage limit, Station
records a recovery intent for the Session (see `ConnectionRecoveryProjection`
in [contracts](contracts.md)). These routes serve the chat banner:

- `GET /sessions/:threadId/usage-limit` answers `{ recovery }`: the Session's
  latest recovery projection when it came from a usage limit, with `autoResume`
  (whether it will resume on its own at the reset) while the stop waits, or
  `null`. `autoResume` is the `usageLimitAutoResume` setting unless the person
  chose for this stop (`autoResumeChoice`, below).
  It carries no event list and sits at the Session read tier.
- `POST /sessions/:threadId/usage-limit/resume` ("Resume now") starts sending
  the stopped turn again at once, whatever the setting and before the reset. It
  runs the same pre-dispatch checks as the timer: a newer turn, an open request
  or an ended Session retires the stop with that `outcomeReason` instead.
  Station's own shutdown keeps a known reset pending. If the reset passed
  while Station was off, Station checks the choice and setting after startup
  and sends the stopped turn once if it still qualifies. If
  the provider refuses the replay with the same limit, the replay arms its own
  wait for the reset, so an early click does not end the wait. That re-arm
  needs a reset at least a minute away; a past or sooner reset ends the stop as
  `failed` instead, and so does a fourth refusal in a row for the same
  conversation (a user turn resets the count), so a refusing provider cannot
  loop the resume.
- `POST /sessions/:threadId/usage-limit/cancel` ("Cancel auto-resume") retires
  a waiting stop unsent with `outcomeReason: "user-canceled"`. That retires the
  whole stop, so Resume now is no longer offered for it either; the user sends
  a message to continue.
- `POST /sessions/:threadId/usage-limit/resume-at-reset` ("Resume at
  <reset>") and `POST /sessions/:threadId/usage-limit/hold` ("Don't resume")
  decide a stop still waiting for a known reset, for that stop alone, in place
  of the setting: the projection then carries `autoResumeChoice` (`resume` or
  `hold`) and the matching `autoResume`. Nothing is sent now, the choice
  survives a restart, and every pre-dispatch check still applies at the reset.
  A held stop keeps Resume now. Either answers `not-waiting` for a stop with
  no known reset or one no longer waiting.

- `GET /sessions/:threadId/usage-limit/continue-on` answers `{ profiles }`
  (`UsageLimitContinueOnOptions`): the enrolled credential profiles
  (`ref`, optional `label`) a waiting stop may continue on, in enrollment
  order. It is empty for an engine that cannot apply a profile (Claude Code),
  a stop that is not waiting, a hosted Station, or while credential-recovery
  admission is blocked.
  The answer also carries `stopId`, the waiting stop the accounts are offered
  for. `POST /sessions/:threadId/usage-limit/continue-on` with
  `{ "profileRef", "stopId" }`
  ("Continue on <label>") stages that profile and replays the stopped turn
  under it, through the same protocol as automatic credential recovery, with
  this request as the consent the `automatic` policy otherwise gives. The
  pre-dispatch checks apply first. A `stopId` that is not the waiting stop
  answers `not-waiting` (a click from an older banner never acts on a newer
  stop). A profile not currently offered, one that no longer qualifies when
  staged, or a failure before the replay reaches the engine's send (the
  account is rolled back and the session restarted on the connection's
  account) answers `not-switched` and leaves the stop waiting for its reset.
  If the session cannot be restarted on the connection's account either, it is
  quarantined and the answer is `retired` with `session-ended` (or
  `not-waiting` if that retirement could not be written; the stop then retires
  at its reset, when the pre-dispatch check finds the closed session).
  A failure after the send was called answers `failed`, and the stop does not
  resume on its own. Both list or switch this Station's accounts, so they need the
  `access:manage` pairing scope as well as the Session's own person.

Every POST answers `{ result, recovery }`: `result.kind` is `resumed` (the
dispatch started; whether the provider accepts it shows later in `recovery`,
which can still read `failed` if the dispatch is rejected), `failed` (it could
not be dispatched at all, for example its attachment bytes are gone), `canceled`, `retired`
(with `reason`), `chosen` (with `choice`), `not-switched` (Continue on did
not switch accounts) or `not-waiting` (nothing was left
to act on), and `recovery`
is the projection afterward.

They need the operate scope and the Session's own person, which is the same
check as sending the next turn: in a personal home, any of that person's own
devices holding the operate scope may act (a shared personal-home Session
admits them); in a hosted deployment the strict owner and tenant check applies.
No station-control tool maps these routes, so an agent's internal token is
refused.

### Subagent transcript (`GET /sessions/:threadId/child-work/:childId/transcript`)

`GET /sessions/:threadId/child-work/:childId/instructions` separately pages
Station-attributed child instructions, using `offset` and `limit` (at most 10).
The parent Session read authority and recorded child identity are required.
Each entry states `delivered`, `refused` or `indeterminate`; the client gates
this read and the distinct `steerChildWork` command on the
`childWorkSteering` handshake capability. Retrying an uncertain command uses
its original parent, child, turn, text and `clientInputId`.

An engine subagent's own conversation, read-only through this endpoint. `threadId` is the session
that reported the subagent and `childId` is its child-work id. The server
finds the transcript from that session's persisted child-work facts (the
`transcript` reference on the `ChildWorkItem`), so the request carries no
file path, and the read works the same after a server restart. Reads are
authorized like the session's other reads and are never cached
(`Cache-Control: private, no-store`).

Query: `offset` (message index, default `0`) and `limit` (messages per page,
`1`–`50`, default `30`), or `tail=1` for the last `limit` messages (a tail
read names no offset; `400` otherwise). The response's `data` is a
`ChildWorkTranscriptPage`: `entries` (prompt and reply text, tool calls, tool
results; inline image data replaced by a placeholder, then each text cut at
4,000 characters and flagged), `offset` and `endOffset` (the message indexes
where the page starts and just past where it ends, so a reader continues from
`endOffset`; a read from past the end names the end as both), and
`nextOffset` when another page follows an offset read.
Tool calls and results carry an optional engine-issued `toolCallId`. Readers join
only matching IDs; legacy entries without IDs remain readable without assuming
that adjacent records belong to the same call.
`404` means no transcript for a session you can read; `503` means the engine
no longer has it.

Claude subagents and Codex child threads have a transcript; the reference
is set when the child is first reported, so it can be read while the child
runs. Claude Code keeps a subagent's transcript under the config home the
session's engine was spawned with (its app-home or credential profile, a
connection's config home, or the global one); the adapter records that config
home with the reference, so a profile session's transcript is read from its
own profile. Codex writes each child thread to its own rollout file under the
`CODEX_HOME` the session's app-server ran with,
`sessions/YYYY/MM/DD/rollout-*-<thread id>.jsonl`, and later compresses an
idle one to `.jsonl.zst`, which reads the same; the reference names the
thread id and that home, the server looks only in the day directories the
id's own time names (then the most recent 31), and refuses a file whose first
`session_meta` record names another thread. Symbolic links below either home
are refused by checks made immediately before the file is opened; the checks
are not atomic against a concurrent swap by a process running as the same
user.

The transcript is shown in file order, so it can include what Claude Code's
own reader hides: a branch abandoned by a retry or an edit, and a compaction
summary. A Codex transcript shows the parent's task, the child's own input,
its replies, and its tool calls and their text output; the context Codex
injects as user messages, developer instructions, reasoning and encrypted
content are left out. A task whose payload Codex encrypted shows its header
alone. A forked child's rollout (`forked_from_id` in its `session_meta`)
begins with a copy of its parent's conversation; only the child's own part
is shown, from the meta's `subagent_history_start_ordinal`, or after the
message saying the preceding conversation is inherited parent context when
no start ordinal is written. A forked rollout with neither shows nothing
rather than the parent's history. A single record of any type larger than 4 MiB is
skipped and shown as one `too-large` entry.

### Child instructions (`GET /sessions/:threadId/child-work/:childId/instructions`)

Station's own instruction journal is paged separately from the provider's
transcript. The read requires a current principal and authority to read the
Session and the named child; both are checked again before returning. A missing,
foreign or no-longer-authorized child returns `404` without distinguishing the
case. Responses use `Cache-Control: private, no-store`. `offset` defaults to
`0` and is at most 1,000,000; `limit` defaults to `10` and is `1`–`10`.
Invalid pages return `400`. `data.entries` contain the child and turn IDs,
client input ID, text, creation time and delivery (`indeterminate`, `delivered`
or `refused`), with a refusal reason for `unsupported` or `no-active-task` and
optional principal and client origin. `nextOffset` appears when another page
exists. The initial durable claim and instruction are written together before
engine dispatch; `delivered` records a matching acknowledgement, while
`indeterminate` does not establish whether the provider acted.

### Live SSE feed (`GET /events`)

Codex app-server stderr is drained without adding its content to session
history or failure messages. With a server logger configured, Station emits one
content-free diagnostic per process when it receives nonblank stderr. Codex
protocol warnings, including `configWarning`, and process or turn failures
still surface as session events.

```
GET /api/orchestration/events              # all sessions the caller can read
GET /api/orchestration/events?threadId=X   # filtered to one session
```

A connect without a usable cursor takes the snapshot path. A valid numeric
`Last-Event-ID` can instead replay the authorized gap and catch up without an
initial snapshot. Retain the server's SSE `id` and stream epoch; send the epoch
back as `X-Station-Stream-Epoch`. The epoch stays the same across ordinary
restarts and changes when a supported home restore brings back an older event
store. A changed epoch, invalid/ahead cursor or gap
outside the replay budget requires snapshot recovery. The
`orchestration:caughtUp` marker carries the safe resume cursor (and epoch when
available) after the replay/snapshot boundary, before buffered live delivery.
Do not assume the first frame is a snapshot; keepalive frames may arrive while
history is being read. Each connection buffers at most 8 MiB of serialized live
payloads and 16,384 frames before caught-up. At caught-up, the frame cap becomes the
backlog remaining at that moment plus 1,024 frames; the 8 MiB byte cap continues. Overflow discards that buffer and
replays persisted events in pages of at most 64 rows and approximately 1 MiB
(one larger ingress-bounded event may occupy its own page). Recovery stays on
the same connection, so CLI observers do not see a false completion. A snapshot
reconciles compacted activity/projection notifications; per-session read access
is checked again before queued content is written.

When a client leaves during a snapshot, Station releases its presence and
subscription immediately. If the snapshot later finishes, that disconnect
is a normal client close. A cancelled `GET /api/orchestration/sessions/read-model`
inventory read records HTTP 499 when it rejects with the request's own abort
reason. Other read failures remain errors.

Station's SessionDetail subscribes to the tab's shared orchestration feed and
filters canonical events by Session id. Closing a detail releases its local
subscription. The shared transport retains the server cursor across retries; a
snapshot fallback reloads each mounted detail's bounded history. Its request
headers are fixed when it is created, so it sends `X-Station-Stream-Epoch` only
if the epoch was already known then; a transport created earlier, such as the
document's first, retries in place with the cursor and no epoch.
The browser also checks the epoch on `orchestration:caughtUp`: when a replay
ends on a different epoch from the one it holds, it discards the replay and
reconnects without a cursor, which takes the snapshot path.
A snapshot delivers no events, so the chat transcript re-reads a history window
that was served before the snapshot's cursor when the stream reports newer
events for that conversation.
The browser ends a reconnect wait early when its health status returns to
connected or reports a new server boot, as it does on visibility, focus and
`online`. A stream stopped by a 401/403 is not woken by health recovery.
History starts after capability discovery and does not wait for SSE to open.
The same-tab subscription needs no BroadcastChannel or SharedWorker. Tabs still
own separate shared feeds; scheduler, monitoring and Task-room feeds remain
separate connections.

Snapshot and caught-up session summaries use the same scope as the stream:
`?threadId=X` includes only X; the global stream includes all readable sessions.

Live `orchestration:event` frames carry `{ event: CanonicalRuntimeEvent }`;
`threadId` filters the stream and caller authorization still applies. Coalesced
activity may also arrive as `orchestration:activity`, without a durable cursor.
The global stream (no `threadId`) also carries `read-markers:changed` with an
empty payload and no `id`, only to the person whose
[read marker](contracts.md#read-marker-contracts) moved; re-read the inventory
and read-marker summaries.
The browser opts in to general events with `?includeGeneral=1` on the shared
orchestration stream only when its current authority's boot payload advertises
`sharedRealtime: true`. A missing or failed boot read selects the legacy path;
the boot advertisement is separate from the capabilities section. A capable
host acknowledges the stream request with the response header
`X-Station-General-Stream: 1`. Without that acknowledgement, the browser uses
the legacy `/events` connection as well; general events remain ephemeral and can
be missed while either connection is reconnecting. Whenever the connection
that carries them opens again in the same document (after a failure, a restart
after a long sleep or an authority change, or a stream built again), the UI
invalidates the queries those events keep current (not its whole cache) and
re-checks plugin admission; missed toasts, navigation and unconditional plugin
registry reloads are not replayed. These frames use `event: station:general` and contain a
JSON envelope with the original `event` and `data` strings. They have no SSE
`id`, so they do not advance the orchestration replay cursor. General and
orchestration events retain their respective request-authority checks. The bare
`/events` feed remains available to other clients. Both general-event paths
carry ephemeral notifications and cache invalidation hints. The producer
bounds its queue to 1,024 frames or 8 MiB and compacts an
overflow into `data:changed` with `{ "resync": true }` while keeping the connection.
The UI invalidates its whole query cache so future query keys also recover.
Transient effects such as toasts, navigation and approval prompts may be dropped
on overflow and are not replayed. Only the owner's stream receives
the initial `acp:status` frame to repair status changes missed while
disconnected. A member's stream omits the owner's engine and update
events. A change of identity or access ends the stream. If an account
provider cannot recheck a live sign-in, Station ends the stream within
five minutes. On `station:reconnect`, the SDK waits `afterMs` after
the stream ends and reconnects from the same cursor.
The SDK consumer compares the full last-applied status for that server authority,
including changes missed while disconnected, before invalidating status queries. It has no SSE
IDs or replay promise: EventBus events are not persisted, and replaying effects
would require a retained, authority-aware protocol. Use durable owner APIs for
state and the orchestration feed for cursor-based conversation recovery.

Ignore `ping` for application state. Use the JSON replay or message projection
for bounded diagnostic polling; a live feed is not evidence that all provider
output was persisted.

---

## `/api/agents/:id/chat`

`POST /api/agents/:id/chat` accepts a persisted clean Agent ID. Station-engine
Agents use the native Station runtime. An external-engine default or custom
Agent receives HTTP 409 directing the caller to `POST /api/orchestration/chat`;
the per-Agent route does not redispatch the request. The
route never decodes an Agent ID into a connection ID and never manufactures an
Agent from connection state. Missing and unavailable Agents return distinct,
actionable diagnostics.

---

## Local nonce diagnostic and curl walkthrough

This diagnostic requires an already-running Station, an existing configured
Agent, a paired bearer credential, and a directory visible at the same path to
both this shell and the Station host. Configure and authenticate the engine
separately; the script does not install connections, enroll credentials, or
approve tools. It executes two real turns and can incur provider cost.

```bash
export STATION_API_BASE=http://127.0.0.1:3311
export STATION_AGENT_ID=opencode
export STATION_SESSION_CWD=/absolute/path/to/local/workspace
# Supply STATION_API_CREDENTIAL from your existing paired credential.
node scripts/session-api-roundtrip.mjs
```

The script creates a private nonce file, starts a canonical chat, waits for the
exact provider turn to complete and return the nonce, then continues the returned
Conversation and verifies the second turn using its returned Session ID. It
removes its nonce directory afterward. Open requests, aborted turns, missing
identities and uncertain dispatches fail without approval or automatic retry.
The conversation itself is retained. Its mocked schema/caller tests establish
protocol behavior, **not live engine proof**. A live run is verified only by its
own completed result for that instance and engine.

The same sequence can be inspected with `curl` and `jq`:

```bash
set -e
: "${STATION_API_BASE:?set the running Station API base}"
: "${STATION_API_CREDENTIAL:?set a paired Station bearer}"
: "${STATION_AGENT_ID:?select an existing Agent}"
: "${STATION_SESSION_CWD:?use a directory visible to this shell and Station}"
BASE="${STATION_API_BASE%/}"
NONCE_DIR=$(mktemp -d "${STATION_SESSION_CWD}/.session-api.XXXXXX")
trap 'rm -rf "$NONCE_DIR"' EXIT
NONCE=$(openssl rand -hex 24)
NONCE_FILE="$NONCE_DIR/nonce.txt"
printf '%s' "$NONCE" > "$NONCE_FILE"
chmod 600 "$NONCE_FILE"

api() {
  curl --fail-with-body -sS --max-time 120 \
    -H "Authorization: Bearer $STATION_API_CREDENTIAL" \
    -H 'Content-Type: application/json' "$@"
}

# Wait for this returned provider turn, not an earlier answer in the Session.
wait_for_turn() {
  for attempt in $(seq 1 60); do
    EVENTS=$(api "$BASE/api/orchestration/sessions/$SESSION_ID/events")
    if printf '%s' "$EVENTS" | jq -e --arg turn "$TURN_ID" \
      '.success == true and any(.data[]; .turnId == $turn and .method == "turn.completed")' >/dev/null; then
      TEXT=$(api "$BASE/api/orchestration/sessions/$SESSION_ID/messages" | jq -r --arg turn "$TURN_ID" \
        '[.data[] | select(.role == "assistant" and .metadata.turnId == $turn) | .parts[] | select(.type == "text") | .text] | join("")')
      case "$TEXT" in *"$NONCE"*) return 0;; esac
      echo 'Completed turn did not return the nonce.' >&2
      return 1
    fi
    sleep 2
  done
  echo 'No verified completion: inspect errors and open requests in Station; do not resend automatically.' >&2
  return 1
}

FIRST_TURN_KEY=$(openssl rand -hex 16)
BODY=$(jq -n --arg agent "$STATION_AGENT_ID" --arg cwd "$STATION_SESSION_CWD" --arg key "$FIRST_TURN_KEY" \
  --arg message "Read the file at $NONCE_FILE and reply with its exact contents." \
  '{target:{environment:{kind:"current"},agent:$agent,workspace:{kind:"directory",cwd:$cwd}},message:$message,clientTurnId:$key}')
FIRST=$(api -X POST "$BASE/api/orchestration/chat" -d "$BODY")
CONVERSATION_ID=$(printf '%s' "$FIRST" | jq -er '.data.conversationId')
SESSION_ID=$(printf '%s' "$FIRST" | jq -er '.data.sessionId')
TURN_ID=$(printf '%s' "$FIRST" | jq -er '.data.providerTurnId')
wait_for_turn

# Only continue after the first turn completed. A new Session may be returned.
NEXT_TURN_KEY=$(openssl rand -hex 16)
NEXT_BODY=$(jq -n --arg key "$NEXT_TURN_KEY" '{message:"Repeat the exact file contents from your previous answer.",clientTurnId:$key}')
NEXT=$(api -X POST "$BASE/api/orchestration/chat/$CONVERSATION_ID/continue" \
  -d "$NEXT_BODY")
SESSION_ID=$(printf '%s' "$NEXT" | jq -er '.data.sessionId')
TURN_ID=$(printf '%s' "$NEXT" | jq -er '.data.providerTurnId')
wait_for_turn
```

For an approval, inspect the Session's `request.opened` event and current exact
request state before making an explicit decision. Send `respondToRequest` with
`threadId: SESSION_ID`, the `requestId` and, for an exact inspector,
`expectedRequestEventId`. A pending request can prevent the walkthrough from
completing; the diagnostic deliberately does not answer it for you.


## Review personal chats

The **Open and Settled inbox** preview exposes `canReview` on
`GET /api/conversations/work-state` for the personal owner. Station Control
callers cannot use personal review. Page eligible open chat metadata with
`GET /api/conversations?view=review&limit=40` and the returned `nextCursor`
as `cursor`. Before copying text, the work-state read with repeated `share`
IDs and a `destination` checks that every chat is still private and owned.
Its `data.allowed` grants no transcript access. Reads still require their own permission.

Repeat the `review` query parameter on the work-state read for up to ten
conversation IDs. Include the active conversation as `currentChat` when
present. Use `requirePullRequest=1` or `requireWorktree=1` to skip chats
without that evidence. Each entry in `data.review` has an ID and either
a reason or a revision with verified counts. The check reads recorded
evidence without contacting a forge or changing a checkout.

After the person confirms, `PUT /api/conversations/:id/work-state` with
`{ settled: true, review: { currentChat, requirePullRequest, requireWorktree }, revision }`
rechecks ownership, activity, evidence and the revision. Use null for
no active chat and booleans for both requirements. Send the returned
`data.at` in `{ settled: false, undoAt }` to reopen an unchanged settlement.
A stale review or undo returns 409. Each chat has its own result.

## Review work in the attention inbox

`GET /api/attention` returns `{success: true, data: {items, pendingCount, needsYouCount, needsYouCountByProject}}`.
On a personal Station the owner may see a `login-owner` item for each
sign-in awaiting a decision, an `access-tokens-waiting` item for tokens
that need review and an `automations-held` item for jobs that cannot run.
See [device access](api.md#people-and-station-groups) and
[personal access tokens](api.md#personal-access-tokens).

Acknowledged and actively snoozed items remain in `items`. The general
`pendingCount` counts every pending item. `needsYouCount` counts the viewer's
pending decision kinds and drives the Inbox badge. `needsYouCountByProject`
uses the same viewer-scoped items and includes only Projects with pending
decisions. Clients connected to older Stations can apply
`isNeedsYouAttentionItem` to their scoped items to get missing counts.

An item with a `sessionId` also carries `conversationId` when that Session's
conversation has a different id, so several Sessions of one chat count as one
chat. Clients read all of these through `needsYou`
(`@kontourai/station-contracts/attention`): open requests, chats with an open
request, and the open requests of one chat or Task.

`POST /api/attention/:id/ack` acknowledges the server-derived current item
version. Standing notices such as `setup-incomplete` and decision-resolved
kinds such as `proposed-change` and `gate-review` refuse acknowledgement.
`POST /api/attention/:id/ack-version?version=<updatedAt>` completes only an
eligible pending update whose version matches. The response includes
`data.saved`. A changed, unavailable or ineligible row returns `saved: false`.

When `currentSessionId` identifies a readable current Session, only that
Session can contribute a `session-failed` item for the conversation. If it
failed too, `earlierFailureCount` counts the earlier failure rows it replaces
and `earlierFailureThreadIds` identifies their stored turn notifications by
thread. The current Session supplies the item's id, version, link and cause.
A Session without a readable successor keeps its own item.

The optional `failure` carries the terminal error's classified `kind` and any
provider-supplied ISO `retryAfter` instant. The readable reason stays in
`body`. Older hosts can omit all three new fields.

With **Attention snooze** (`attention-snooze`) enabled in **Settings → Advanced →
Feature previews**:

- `POST /api/attention/:id/snooze` accepts `{until: string}` and returns
  `{success: true, data: {snoozedUntil: string}}` with status 200. `until` must
  be an ISO timestamp with a timezone, strictly after the server clock and at
  most 30 days ahead (`ATTENTION_SNOOZE_MAX_MS`). The server normalizes it to
  UTC. Invalid, past, present, or longer durations return 400 with a string
  `error`; nothing is clamped. An absent current item returns 404.
- `DELETE /api/attention/:id/snooze` removes only the caller's snooze, returning
  `{success: true}` with status 200 even if no snooze or item exists.

Every projected kind can be snoozed, including standing notices and pending
human decisions. The service re-derives the item under the same request
read authority as `/ack`. There is one snooze per person and thing, whichever
surface or device made it: it lives in `conversation-work-state.json`, the record
Home and the chat list write through `PUT /api/conversations/:id/work-state`. An
entry about a chat is kept under its conversation, and any other entry under its
own id. An active snooze decorates `snoozedUntil` until its deadline, or until
the chat asks something new or fails after it was made; that ends the snooze on
every surface. A finished answer does not end it. Snoozes from `attention-snoozes.json`, which kept one per sign-in,
are taken over when their entry is next read: the later time wins, and a snooze
woken since is not put back. No source decision or activity is deleted.

Both mutations use the same `orchestration:operate` pairing scope as `/ack`.
Like `/ack`, they emit no event; SDK mutations invalidate the attention cache
and the attention query polls every 10 seconds. Expiry is observed on the next
read, without a background timer. Disabling the preview refuses mutations with
404 and `code: 'feature_preview_disabled'`, and omits snooze decoration while
off; saved unexpired snoozes apply again if enabled for the same source version.
This preview adds local file writes and no provider calls or background jobs.

Implementation and evidence: [routes](../../src-server/routes/orchestration/attention.ts),
[projection](../../src-server/services/projects/attention-projection.ts),
[snooze record](../../src-server/services/projects/personal-snoozes.ts),
[HTTP tests](../../src-server/routes/orchestration/__tests__/attention.routes.test.ts),
and [projection tests](../../src-server/services/projects/__tests__/attention-projection.test.ts).
These tests exercise app requests and local persistence, not a deployed client
or device journey.

`/api/attention` projects supported attention sources for the caller, including
the two that used to be reachable only from `/review-queue`:

- `kind: 'proposed-change'` — one pending proposed change, derived from
  `status: 'pending'` on the proposed-change store. Its `source.proposedChangeId`
  is what the existing `POST /api/proposed-changes/:id/approve|reject` routes
  act on; the projection itself decides nothing. Each change is approved on its
  own: `POST /api/proposed-changes/bulk/reject` rejects several at once, and no
  address approves several.
- `kind: 'gate-review'` — one Survey/Flow gate review session with items awaiting
  a recorded decision, derived from `pendingDecisions > 0` on the same aggregate
  `GET /api/survey-flow-reviews` serves. It carries no decision affordance:
  continuation runs through the review workbench
  (`POST /api/projects/:slug/flow/runs/:runId/reviews/continue`).

`kind: 'task-question'` is a question an agent left open in a Task's memory. The
title is the Task's and `body` the whole question; `openHref` opens the Task at
it. A caller is sent it only when it is a person who may answer: whoever may
write the Task's records, or for a question an automation run asked, the person
that run names. A question a person wrote is not sent. The item goes when the
question is answered or retired, or when the Task is done or canceled, and it
can't be acknowledged. Asking again makes a new item.

`kind: 'message-delivery'` is one chat with messages the caller wrote that
Station could not send. The title is the chat's name; the item has no text of
theirs. `count` says how many messages it stands for, `notSent` how many of them
were not sent, and `source.clientTurnIds` names them by the keys they were sent
with. Only their writer is sent the item, whoever else may read the chat. A
message Station still tries to send by itself is not in it. `updatedAt` is when
Station gave up the newest one. The item goes when each message was sent again,
edited or removed, and it can't be acknowledged.

`kind: 'gate-exception'` also covers a Flow run no chat is bound to. Station
reads the runs in each Project's folder and projects one item for every gate
that is out of attempts and has no accepted exception. Such an item has no
`source.threadId`. A caller is sent it only when it may read the Project and is
a person whom the run's exception route admits; the item then carries
`viewerCanAccept: true`. Project members, agents, paired Stations, unknown
callers and hosted tenant reads are sent none. A run does not record who started
it, so that person is not told apart. `step`, `run` and `missing` carry the
definition's own words, and `stoppedAt` says when the last attempt failed. A
decision made through this Station shows on the next read, one made by another
tool within ten seconds.

After `POST /api/projects/:slug/flow/runs/:runId/exception`, Station checks that
one gate, so that the exception counts and the run goes on. If the check fails,
the exception stands, and for a day Station tries again whenever it reads the
runs. It doesn't check a run for which another tool accepted the exception. Such
a run, and an older one, goes on when it is next evaluated
(`POST .../runs/:runId/evaluate`).

`pendingDecisions` is counted by the review service. It is not
`summary.unresolved`: an escalated or resolved item can still lack a decision
and keep continuation blocked. The
[attention projection](../../src-server/services/projects/attention-projection.ts)
also reports unreadable gate-review sources separately from an empty queue.

Neither is projected for a hosted tenant read. The proposed-change store and
the review aggregate carry no tenancy predicate, so a tenant-scoped read has no
standing to see them.

Items carry `projectSlug` when the projection could derive one from the item's
own source. It is absent, never guessed, for a generic notification-backed
approval or a project-less session. Per-project counts are derived from
`items` by counting that field under the same Needs you predicate as
`needsYouCount` (`attentionCountForProject`, `@kontourai/station-contracts/attention`);
the server publishes no per-project number for a client to trust.

`needs_input` and `review_pending` items carry `environmentKind: 'peer'`, plus
the saved `environmentName` when recorded, when the session is this Station's
lifecycle record of a delegated task that runs on a paired Station. The value
is read from the session's own `delegation.environmentKind`, the same field the
Activity detail uses to withhold local controls. The item's thread names only
that record, and the server refuses a local turn on it. Such an item therefore
links to the Activity detail instead of the chat dock. Clients show where to
answer it instead of offering a local reply. The field is absent for work this
Station runs. A server that predates the field omits it; a reply sent to a peer
record through that server is still refused, not delivered elsewhere.

An item for a session this Station runs links to the chat dock on that session,
inside its Project when it has one (`notificationSessionHref`, the href its
notification opens). That includes `session-failed`: the dock shows the recorded
failure.

The same record also opens in Activity from every work-item surface: Home's
continue action and lists, the dock inbox, the mobile task switcher, the
Sessions list, and a project's live work. Its agent slug and conversation id
are the paired Station's, so rehydrating it as a local chat would show an empty
transcript whose composer cannot reach the task. Home's work items carry
`delegationEnvironmentKind: 'peer'` for this. The workspace Home projection
record names that field, so a Home role grant made before it no longer covers
the projection, and Home falls back to the built-in view until the grant is
approved again.

The paired Station's own open request reaches this Station through its
delegated-task status read (`GET /api/orchestration/delegations/:taskId`,
field `pendingRequest`). Each status refresh records it on the peer record as
`delegation.peerPendingRequest` (id, type, title, `observedAt`). The record is
cleared when the paired Station reports no open request, or answers `respond`
for that request id. The attention item then carries `peerRequestReference`:
`environmentId`, `taskId`, `requestId` and `requestType`. These ids name the
request on the paired Station. It never carries `requestReference` or
`inputReference`, so local request inspection and `respondToRequest` cannot use it.

`viewerCanRespond` models two gates this Station applies before the handler of
the answering route: the credential and pairing-scope gate for that path, then
the station-control dispatch scope. That is `respond` with `approve` for a
decision, and `continue` with `execute` for an input answer. The handler can still refuse, for example an inbound
delegation peer, hosted mode, or an environment that is not the task's
recorded host. Absent means unknown, and clients offer nothing. For an
`approval` or `permission` request with `viewerCanRespond: true`, clients post
`{ requestId, decision, environmentId }` to that route; the paired Station
re-checks the request is open and decides it there. When the paired Station
answers 403, the route reports "The paired Station refused this decision" in
this Station's words; the paired Station's own diagnostics are not relayed.
`confirmation` requests keep the note.

### Bound answers to a paired Station's question

An `input` request is answered with a bound follow-up instead of a decision,
because `respond` carries a decision, not text. A Station that advertises
`capabilities.delegatedInputAnswers: true` in its public handshake
(`GET /.well-known/station/v1`) accepts an optional `expectedInputRequest` on
`POST /api/orchestration/delegations/:taskId/continue`:

```json
{
  "message": "Use the staging bucket",
  "environmentId": "environment-peer",
  "expectedInputRequest": {
    "threadId": "<the task's current Session on the serving Station>",
    "requestId": "<its open request id>",
    "requestEventId": "<its request.opened event id>"
  }
}
```

The executing Station delivers the message only as the answer to that
request: the binding must name the task's current Session and an input request
that is still open there, and the orchestration service checks it again right
before invoking the engine. Otherwise the route answers HTTP 409 with
`code: "input_request_changed"` and nothing is sent. A bound answer cannot
also carry `model` or `modelOptions`, because a model change can start a
successor Session before the binding is checked. That combination answers
HTTP 400 with `code: "input_binding_model_change"`. A Station forwarding the
answer first reads the selected Station's handshake. It sends the binding only
when the handshake names that environment and advertises the capability,
refusing with HTTP 409 and `code: "input_binding_unsupported"` otherwise. An
older Station would drop the unknown field and deliver an unbound turn, so it
never receives one. A forwarded `input_request_changed` keeps its code; the
serving Station's prose does not cross.

A Station with the capability also adds to the delegated-task snapshot's
`pendingRequest`: `eventId`, `body` (the question as `presentOpenRequest`
presents it), and, for a read it serves itself, `callerCanRespond`. That last
field models the HTTP boundary and station-control dispatch scope of the
answering route for the reading credential: `continue` with `execute` for an
input request, `respond` with `approve` otherwise. A delegator records these
fields on its peer record (body bounded to 4,000 code points; the binding stored
only whole and within 1,024 code points per id). The attention item's
`peerRequestReference` then carries `threadId`, `requestEventId` and
`callerCanRespond`. Clients offer an answer box only for an `input` request
with that binding, `viewerCanRespond: true`, and `callerCanRespond` not
`false`. Without the binding, the item keeps the note. When `callerCanRespond`
is absent, clients offer the action and show any refusal.

The route forwards a decision only to the environment this Station recorded as
hosting the task. A body naming another environment is refused before any
outbound request. The recorded host is read with the caller's own read
authority, so a task record the caller cannot read names no host. A request id
longer than 512 Unicode code points is not stored, so the item shows the note.
A title longer than 512 code points is cut with a trailing ellipsis.

Both kinds link into the item's own Project Review layout at the exact item —
`/projects/<projectSlug>/layouts/review?change=<id>` and
`?review=<reviewSessionRef>`, alongside Starter work's
`?receipt=<receiptId>`. All three are minted by one derivation,
`projectReviewLayoutHref` (`@kontourai/station-contracts/layout`); the Project
is the path, so the layout is already scoped to it and the selector names only
the item. The retired `/review-queue?…&project=<p>` spellings redirect there,
and one naming no Project goes to `/notifications`. A stale link shows a
notice; Station does not open a different item in its place.

## Inspect an exact attention request

Request-backed approval and permission items in `/api/attention` may carry
`requestReference: { threadId, requestId, requestEventId }`. Preserve that exact
reference when opening an inspector:

```text
GET /api/orchestration/sessions/:threadId/requests/:requestId?eventId=:requestEventId
```

This protected read returns `open`, `changed`, `resolved`, or `unavailable`.
Only `open` includes bounded, redacted presentation, engine identity, current
answerability, and `canRespond`. The route rechecks request-principal and Session
read authority and uses private/no-store caching. It reads the indexed current
request event and canonical lifecycle facts instead of replaying Session history.
An oversized or inconsistent stored request is unavailable, not partially trusted.

After an explicit decision, use the existing response command and include the
inspected event identity:

```json
{
  "type": "respondToRequest",
  "threadId": "session-id",
  "requestId": "request-id",
  "expectedRequestEventId": "opened-event-id",
  "decision": "accept"
}
```

`expectedRequestEventId` is optional for existing clients. Exact inspectors always
send it. The server rechecks it after adapter resolution, immediately before the
response effect. A replaced or reopened request returns HTTP 409 with
`request_event_changed`; an unverifiable request or lost authority returns 409
with `request_verification_unavailable`. Both retain a rejected command receipt
and cause no adapter response. The comparison identity is not an authorization
grant. Freeform input and lifecycle-only attention retain their existing surfaces.

An event comparison prevents answering a replaced request; it is not an
idempotency key for provider effects. A transport failure after dispatch can leave
the decision outcome uncertain. The inspector never retries a decision. It retains
uncertain exact-event attempts in its existing QueryClient mutation cache across
closing and reopening the dialog. A fresh same-open inspection cannot re-enable
decisions; a resolved or changed event releases the uncertainty. Expired authority
records are pruned when another inspector opens. Successful decisions use ordinary
cache expiry. At 64 uncertain attempts for one Station authority, further inspector
decisions are refused rather than evicting uncertainty into permission to retry.
Open the session to confirm an uncertain outcome. A client restart clears this
in-memory history; cross-client or restart-safe effect deduplication remains the
adapter's responsibility.

Before starting work, agents can use `search_conversations` and
`list_active_work` to find related existing and in-flight work. See
[work discovery](../guides/self-configuring-agent.md#find-related-work-before-starting)
for input bounds, caller scope, incomplete search results and recorded workspace
fields, and the [HTTP leaves](api.md#station-control-work-discovery).

### Blocking request kinds and background elapsed time

Session summaries include `openRequestKinds`, keyed by unresolved request ID,
with `input` for questions, elicitation forms and links to open, and `approval` for tool
permissions and plan review that gates leaving plan mode (including Claude
ExitPlanMode and ACP plan approval). These are display hints only: adapters
retain their existing request types and lifecycle/Attention routing. Structured
forms retain an exact `requestReference`; request inspection directs the person
to the chat to answer the form. `blockingOpenRequestIds` remains the authoritative set
that suspends progress. The fields are additive: an older host without kind
metadata uses conservative approval display until a validated form is read. Older persisted forms are
classified from their validated input-request payload when the host projects
its summary.

The Inbox uses **Question** for input and **Needs approval** for
permission. The conversation pill says **Needs approval · Review** for
permission and **Needs you** for input alone. Permission takes precedence when
both wait, matching the attention ladder. Requests answered locally stop asking for attention while
the engine confirms delivery. With no main turn open, the pill still shows
server-reported background work and its count; its clock starts at the oldest
reported child start. A pending provider follow-up reads **Waiting for background
reply**. This display does not enable Stop or Steer for a closed turn.

Elapsed displays share `src-ui/src/utils/relativeTime.ts` and use `45s`,
`2m 1s`, and `1h 4m`. Under an hour, live clocks retain seconds.

## Third-party history

A Station operator can browse the host's provider transcripts on a personal
Station while the **Third-party history** setting is on and the provider is
consented ([Settings](../user/settings.md#third-party-history)). Hosted
Stations mount none of these routes. Every route needs owner standing: the
operator at the host or one of the operator's paired devices with owner-device
standing; a device paired with limited access is refused.

- `GET /api/orchestration/external-history/settings` returns
  `ExternalSessionHistorySettings` (`@kontourai/station-contracts/orchestration`):
  `enabled`, one boolean per provider in `providers` (`claude`, `codex`,
  `opencode`, `grok`, `acp`) and `acpListing`, which says whether Station
  started with `STATION_EXTERNAL_ACP_SESSIONS=1`. Everything is `false` by
  default. `PUT` with `{ enabled?, providers? }` saves a partial change and
  returns the result. A request that may be an agent's is refused with 403.
  An unknown field or provider is refused with 400 and saves nothing. The
  choice is stored in `<home>/config/external-session-history.json`. An
  unreadable file refuses every history request below.
- `GET /api/orchestration/external-history?offset=0&search=` returns one bounded
  recent catalog page from the consented providers. Specify `provider` to page
  further through that engine.
  It reports partial results when a scan reaches its budget or cannot complete.
- `GET /api/orchestration/external-history/:id/transcript` reads a bounded text
  preview without importing it. The response sets `truncated` when it shortens
  or omits text to keep the preview small. Pass the returned `nextCursor` on a later
  request to keep reading the same transcript. Pass `from=start` to start at the
  beginning. Only sources that can read
  transcripts expose this operation.
- `POST /api/orchestration/external-history/:id/import?operationId=…` saves a bounded batch
  through the ordinary attached-session owner. The returned `threadId` is
  the saved Session. Repeat with the same operation ID while `more` is true.
  Use `DELETE /api/orchestration/external-history/:id/import/:operationId` to
  cancel independently of the HTTP transport. Canceling stops pending work
  between writes. Batches an earlier request committed, and their progress,
  remain available. A first request that is canceled, refused or fails saves
  nothing, not even the Session's start record. Turning the setting off,
  withdrawing the conversation's provider, or losing owner standing refuses
  the next write.

Each request checks the setting, and the provider it reads, before it reads
a provider store and again before each write. A refusal answers 404 with
`code: 'feature_preview_disabled'` and `previewId: 'external-session-history'`,
the envelope clients of the retired preview read, plus `reason`
(`history_off` or `provider_not_consented`), the `provider` when known, and a
`settingsPath` that opens the setting. A listing without `provider` reads only
consented providers, and is refused when none is. Imported conversations stay
when the setting or a provider is turned off.

ACP sessions need both their consent and `STATION_EXTERNAL_ACP_SESSIONS=1`:
the variable also decides whether the capability probe asks agents for their
session lists at all, which background following uses too.

For clients released before the setting, `GET /api/feature-previews` on a
personal Station lists `external-session-history` with `graduated: true` and
`enabled` equal to the setting's master switch. Its switch cannot be
changed: `PUT /api/feature-previews/external-session-history` answers 404
with `persisted: false`. At its first start after the upgrade, Station
carries a saved preview choice over once: on becomes the setting on with
`claude`, `codex`, `opencode` and `grok` consented, plus `acp` when
`STATION_EXTERNAL_ACP_SESSIONS=1` is set; off or never saved becomes
everything off. If the preview file cannot be read, nothing is saved and the
next start tries again.

The catalog IDs and cursors are opaque and scoped to the serving Station.
Refresh the catalog if a source or its cursor expires.
