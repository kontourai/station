# Pre-tool blocking and grant delivery boundary

This page combines current source contracts with historical provider probes.
The recorded Claude 2.1.224 / Agent SDK 0.3.224 experiments below were not rerun.
The earlier dependency review inspected Agent SDK 0.3.302. The current lockfile
selects 0.3.346; source inspection of its installed `sdk.d.ts` still finds that
omitted `settingSources` loads all filesystem settings. That type declaration
is not a fresh live test of permission-rule precedence, workspace trust, or
memory/MCP discovery.

Version-specific observations below retain the SDK and CLI versions actually
inspected or executed. They are not new provider results for SDK 0.3.346,
except where a section names that version.

`EngineCapabilityMatrix.toolPolicy` declares only whether Station can make a
pre-tool blocking or grant decision on the actual tool-call path. It does not
claim that post-hoc configuration, quality, or uniform-stop gates are absent.

Station owns the chat approval for diagnostics log reads. The owner must answer
the current request in its active turn. A session answer authorizes later
`read_logs` calls in that same session while the **Log requests in chat**
setting (`chatServerLogApproval`) is on. Both
approval choices force redaction. Session teardown, reset, and server restart
clear the in-memory chat grant. Form elicitation has no session grant.

The managed Station engine delivers its full pre-tool chain through
`beforeToolCall`. Claude Code is partial. For a session with a resolved Agent
and its evaluator, `PreToolUse` runs Station's staged evaluator before the call.
`canUseTool` also honors that Agent's matching `tools.autoApprove` patterns,
for plain calls only (#2933) and only without an effective authored Ask rule.
A pattern never answers an escalation or a plan
exit, even `*`: it is allowed only where `toolRequestIsPlainCall` holds, the
`tool` or `edit-mode` case of the session-grant computation below. That
computation reads the engine's structured reason for the ask (#2932), so a
pattern answers no safety check and no ask rule on a single command either;
the limits for chained Bash commands are stated there. An
autoApprove match in the staged evaluator (`toolGrant`) is therefore not
returned as a `PreToolUse` allow. After a hook allow, Claude Code 2.1.278
(read in its bundled binary, as 2.1.261 was first) re-checks only deny rules,
ask rules, safety checks and user-interaction tools, so the allow would have
skipped its working-directory check. The hook states no
opinion, and the engine asks `canUseTool` for anything it does not allow
itself.

An approval-guardian allow is handled the same way (#2947). The guardian is
shown what the person typed in the conversation (#4827; never a tool result
or a reply), the Agent's name, the tool's name and the call's arguments. On ACP it
is also shown the call's title as the tool description; the Claude hook
passes no description. It is not shown the session's working directories, its permission
mode, or why the engine would ask, so its allow speaks for the call as
written and not for an escalation. On Claude Code the hook states no opinion
for a guardian allow, and the adapter keeps the allow under the engine's
tool-use id, with the tool's name and a digest of the input the guardian
reviewed (SHA-256 of the input's JSON with object keys sorted). If the engine
then asks `canUseTool` about that call of that tool with the same input, the
allow answers it only where `toolRequestIsPlainCall` holds and no effective
authored Ask requires approval, and it is used
once. A different input, which another `PreToolUse` hook's `updatedInput` can
produce, consumes the allow without using it, and the request prompts. A
chained Bash command with no reason text is a plain call, so a guardian
allow answers it, including what the chained-command gaps below leave
invisible. A Bash command-analysis warning is not a plain call here: it
reaches a person, as it does under `autoApprove`. When an allow
is not applied the adapter logs that and why. An escalation, a plan exit or a question reaches a person, and a
call the engine allows itself never consults the allow. The guardian is asked
once per call. At most 256 unanswered allows are kept per session; beyond
that the oldest is dropped, and a call whose allow was dropped prompts. A
guardian deny (enforce mode) is still a `PreToolUse` deny, except the
escalation after repeated denials (#4827), which is a required ask: a
`PreToolUse` `ask`, which reaches `canUseTool` and a person. What a hook allow
skipped was read in the bundled 2.1.278 binary and not reproduced in a live
session: after one the engine re-checks deny rules, ask rules, user-interaction
tools, safety checks, the MCP organization ceiling and a sandbox override, and
nothing else, so a working-directory ask and a plan-mode refusal were skipped.

On ACP, no staged-evaluator allow (a `toolGrant`, a pattern match or a
guardian allow) answers a request addressed to a person
(`toolRequestNeedsPerson`: a plan exit by `switch_mode` kind or
`ExitPlanMode`, the `cursor/create_plan` plan review and `cursor/ask_question`
question, `AskUserQuestion`,
`SandboxNetworkAccess`). ACP reports no
other escalation signal, so there a guardian allow still answers every other
call. ACP records per-tool consent in the Station session and sends
`allow_once` to the engine. A plan exit or explicit Kiro request carries a
one-call marker and creates no session grant. When the engine offers only
`allow_always`, Station offers denial without an allow choice. In a delegated child that cannot grant approvals
(`delegation.denyApprovals`), a request either adapter would otherwise open is
denied at once with the staged evaluator's `delegation_deny_approvals` denial,
since nobody could answer it. That includes a question from such a child.
`cursor/ask_question` and `cursor/create_plan` requests from such a child are
answered at once with Cursor's documented `skipped` and `rejected` outcomes.
Known `AskUserQuestion` callbacks are handled before those grants: answering
a question requires content that passes the opened form (#3390) and never
creates a session tool grant. This is a question interaction boundary, not a new consent floor
for every tool or proof that the engine invokes every callback.
Stale-generation, delegated-tool, config-protection and approval-guardian
decisions therefore have a pre-tool delivery path. What it still
does not deliver is the unattended-grant chain: the staged evaluator hands
external interaction back to the engine's own permission flow before those
stages, and the external adapters carry no unattended principal for them to
read.

The engine asks before tool calls its own rules and classifier do not already
allow. Authored `askBeforeUse` rules and the source-consent check below can
require an Ask on calls Station intercepts. The Accepted-gap section describes
the remaining coverage limits.

ACP is partial at its protocol `requestPermission` callback through the same
staged evaluator. It has the unattended gap above and an additional coverage
limit: only calls that invoke that callback and report a tool name enter the
policy check, and the external engine reports that identity. Which calls
invoke the callback is the engine's own configuration. Station's approval
mode can answer those requests without changing that configuration. For
verified OpenCode 1.x over ACP, Station also sets the launch configuration.
For OpenCode 2.x over ACP, host Never ask answers the engine's own requests
without a launch overlay; confined modes remain refused
([which side decides](../guides/acp.md#which-side-decides-which-calls-ask)).
The `opencode` engine delivers the same staged evaluator on both transports.
Over ACP it is the `requestPermission` path above. On its native transport it
runs on each OpenCode permission ask, the session's or a descendant's, in
ACP's order, with OpenCode's own name for the asking tool (the name its ACP
layer reports). The same coverage limit applies: only calls OpenCode asks
about, whose tool it names, enter the check. An unnamed ask, or one that does
not fit the tool recorded for its call (a Code Mode nested call names the
`execute` call), goes to a person, or is rejected in a delegated session that
may not grant approvals. A native deny reaches the model as the tool's failure with its reason
([OpenCode native transport](../decisions/opencode-native-transport.md#governance)).
Codex owns approval for its native tools and ordinary MCP delivery. The matrix
declares a separate path for the **Codex browser and device tools** preview.
Station checks the staged policy for browser, device and other Station Control
calls offered through that bound channel. Eligible rules show **Partial** in
Permissions while the preview is on. The adapter still enforces session
eligibility, tool selection and higher-priority policy before dispatch.
[Codex catalog wire tests](../../src-server/providers/__tests__/codex-bound-catalog.test.ts)
exercise the policy and dispatch with the preview on and off. Muse is unsupported. An
unknown engine receives an unsupported matrix entry; that does not mean Station
intercepts or blocks all of that engine's tool calls.

Inherited delegation allowlists are conjunctive. Each group is an allowlist
from an ancestor, and the tool must match every group as well as the child's
own allowlist. An empty group permits no tool. Station preserves the groups
in delegated requests and binds them to the runtime attestation. Station
refuses execution of requests or recorded sessions carrying inherited groups,
including managed Station execution and forwarding to a peer or SSH target.
When reusing a Session, Station checks that the recorded policy retains the
requested tool allowlist, blocked tools, and approval denial before sending a
turn. The durable Task and foreground create claims include the requested tool
restrictions in their identity. A retry with different restrictions conflicts
before dispatch. An older receipt without a policy binding also conflicts with
a policy-bound retry. Inherited groups still require proof of enforcement at
the actual tool effect before execution can be enabled.

Station Control derives the dispatch caller from its verified session.
A child can start another child only on this Station in the caller's own
scope, within the recorded depth limit and inherited tool policy. Station
refuses a child that calls `send_message` with `delegated_tool_blocked`.
The calling session's recorded context controls both decisions. This
covers verified ACP, Codex, and Claude callers. Commands issued with an
operator credential have their own authority.

### Codex approval policy and reviewer

The session-level engine Ask mode is separate from the authored per-tool Ask
rules below. Selecting it does not make Codex enforce those rules.

Station's Codex Ask mode selects `approvalPolicy: untrusted` and
`sandbox: workspace-write`; Auto selects `on-request` with the same sandbox.
Outside a `host` session that sandbox is Station's `station-workspace`
permission profile, selected on the app-server spawn, so the thread and turn
requests carry no sandbox mode (#3800). A `workspace` session with no Station
mode sends no `approvalPolicy`, so Codex's own approval configuration
governs it ([confinement providers](../design/approval-posture-server-ordered.md#410-confinement-providers-2494)).
These policies determine when Codex requests approval. They do not select who
reviews a sandbox escalation. For a `host` session Station leaves Codex's
`approvalsReviewer` unchanged on thread start, resume, native adoption by
fork, and subsequent turns, so Codex configuration and managed requirements
govern that reviewer. Every other session's app-server is started with
`approvals_reviewer="user"`, which outranks every configuration file: a
confined session's escalation is never approved by a model (#3800). An
untrusted-command prompt and a sandbox escalation can take different
approval paths.

With `approvals_reviewer: auto_review`, Codex can review eligible sandbox
escalations of a `host` session automatically without opening a Station
approval card. The approval sheet shows the reviewer Codex reported for the
current native thread as You, Automatic, or Unknown. Station records startup,
resume, fork, and subsequent settings reports independently of the approval
mode. The last report is restored on reconnect. An explicit workspace start
is refused if Codex reports an automatic reviewer in conflict with the
human-reviewer configuration.
See OpenAI's [Auto-review documentation](https://learn.chatgpt.com/docs/sandboxing/auto-review).

This mapping was checked against Codex CLI 0.162.1's generated app-server
schema, which still accepts `untrusted` and exposes a separate
`approvalsReviewer` request field. Newer OpenAI documentation retires
`untrusted`; that does not establish behavior for every installed CLI version.
A future reviewer selector must respect supported protocol versions and managed
requirements, surface refusals, and preserve the sandbox boundary. Changing
approval policy or selecting Full access is not a substitute for selecting a
reviewer.

## Exact shell-command rules

Station's saved Agent rules match tool names. The current approval paths do
not offer a persistent grant for one shell command ([#6198](https://github.com/kontourai/station/issues/6198)).
Keep an argument-bearing rule separate from those name patterns in storage,
API projections, and adapter delivery. A host or adapter that cannot interpret
the exact rule must leave it inactive.

Claude's `PreToolUse` sees the tool input and the session's Agent. Its
`canUseTool` callback sees the engine's permission request. An exact rule needs
proof joining those callbacks for one native Bash call by tool-use ID, complete
input and the executing Agent. The current process-frame reader records ask
reasons by request ID. It does not verify the tool identity, input or originating
Agent against the callback, including after a resumed request. Before offering
this grant, prove that binding on each supported executable and distinguish the
session's Agent from its workers. Apply it only to an ordinary ask after
Station and engine restrictions. Chained requests can lose nested ask and
working-directory checks in Claude's report, so those requests need separate
engine evidence before they can qualify.
[Claude adapter](../../src-server/providers/adapters/claude-adapter.ts) ·
[Process-frame reader](../../src-server/providers/adapters/claude-permission-frames.ts) ·
[Captured chained Bash requests](../../src-server/providers/__tests__/fixtures/claude-2.1.278-chained-bash-asks.json)

Codex's bound browser and device preview covers those Station-delivered calls
only. Native command requests use a different path and receive no exact rule
from the bound-tool evaluator. ACP tool labels and reported inputs do not, by
themselves, establish the native shell identity needed for this grant.
[Codex approval delivery](../../src-server/providers/adapters/codex-approval-delivery.ts) ·
[#6342](https://github.com/kontourai/station/pull/6342)

## Project source policy

Project policy is a source ceiling, separate from per-action approval.
[Tool library state](../../src-server/services/plugins/tool-library-service.ts)
checks exact Project bindings for Project-authored agents and source selections
for all agents used in a Project. Source-wide grants bind to an instance after
explicit consent. Launch checks the current instance, and legacy grants without
a recorded instance stay inactive until reviewed. When Claude asks Station to
decide, a Station MCP wildcard can answer only for a reviewed source Station
delivered dynamically to that session. A same-named source configured in
Claude still requires consent before Station can honor the wildcard. The
session resolver validates inherited defaults. A listed built-in
`station-browser` with no catalog integration of that ID is outside source
policy. A stored integration under that ID is checked. Managed native loading
validates added Project tools. Dormant-session recovery
uses the same authored-definition gate as new sessions. Permission refusals and
unreadable Project defaults or policy stop startup; they cannot fall back to an
engine without the Agent definition. The staged pre-tool policy
rechecks current permission on each intercepted call. Station supplies Station
Control to its reserved Assistant, provisioned native Voice, and designated
coordinator sessions. Ordinary Agent attachments and Project defaults cannot
grant it. Personal account credentials remain separately owned. The managed Station
engine resolves the current principal and Project per call. Claude Code and Codex
select that session owner's OAuth account before engine launch and deliver a
session-scoped loopback proxy. Station refreshes remote credentials at request
time and refuses launch when sign-in is required. They use
a Project account before the person's account; an instance fallback must be
explicitly enabled. ACP still reports personal accounts as `engine-unsupported`.
See [OAuth MCP setup](../guides/connections.md#connect-an-oauth-mcp-server-to-an-agent)
for proxy credential limits and sign-in recovery.

Engines without a pre-tool interception seam receive the admitted configuration
at session start. A mid-session policy change cannot revoke a tool call already
owned by such an engine. This is a delivery limit, not a guarantee of universal
live revocation. Existing direct Agent and orchestration HTTP surfaces retain
their member-execution gate. Project Room Agent requests use a separate path
requiring current Project execution authority, transport permission, host
execution permission and an admitted execution root. Scoped authoring alone
grants none of these permissions.

## Explicit per-tool Ask

`tools.askBeforeUse` is an authored per-tool rule, separate from the
session-level engine approval mode above. It is delivered by Station and Claude. New picker choices
use `mcp/<server>/<action>` approval keys and source defaults use
`mcp/<server>/*`. Station derives these from loader provenance; Claude uses
an unambiguous SDK-owned MCP identity. Ambiguous SDK names with additional or overlapping
double-underscore separators require approval when the Agent has Ask rules.
Both key components are percent-encoded, including literal `*` as `%2A`; only
a source default's terminal `*` is a wildcard. Legacy flattened Always rules cannot override a
source-qualified Ask default. Matching source-qualified exact choices
in either approval list override wildcard defaults; Ask wins at equal
specificity. A source-level Ask default therefore covers newly discovered
actions while exact reviewed-read grants remain allowed. An effective Ask runs
after generation, delegation and config-protection refusals and retains guardian
denies; guardian allows, session grants and unattended grants cannot bypass it.
Managed calls without an approval channel are denied.

**Customize › Tools › Add to agent** applies the source Ask default through
Tool Library authority. Station checks write access to each Agent's Project,
the Project's source policy and the engine's ability to enforce Ask. The
attachment clears earlier automatic grants for that source and records the
installed server's identity. Removing and adding the same server ID creates
a new installation. An attachment to the previous installation cannot deliver
the replacement's tools.

## Outbound tools after untrusted content

On the Station engine, a turn that has read a tool result from an
integration with `contentTrust: "untrusted"` (or whose conversation was
marked by an earlier turn) runs one more stage after the
Project tool policy and before authored Ask rules: the called tool's
`untrustedContentPermissions` entry, then its integration default, then
`ask`. A read-only hint exempts a tool only when no entry is set and the
server's hints are trusted (not an `untrusted` server, or
`trustReadOnlyHints`). Delegation shares the mark between parent and child
conversations. `ask` is answered exactly like an effective
authored Ask above, `deny` refuses with `untrusted_content_denied`, and
`allow` leaves the decision to the later stages. External engines' staged
evaluator runs the same stage for `mcp__<server>__<tool>` calls in a session
marked at a Station seam, so Claude Code and ACP ask for them. Enforcement for
Claude Code, Codex and ACP is at the Station seams that carry their MCP calls
(the station-control authority guard and the OAuth proxy), where `ask`
passes only on a person's recorded approval of that tool. Calls an engine
makes to a server it connects to itself are not enforced
([design](../design/mcp-subregistry-curation.md#coverage-and-gaps)).

Under full access the `ask` is not raised: full access is the person's own
standing answer, so the external evaluator records it as that person's
approval for the seam and leaves the call to the engine. Each engine's
adapter says when it runs at full access: Claude Code at
`bypassPermissions`, Codex at an applied `never` (which also answers its
Station-bound browser and station-control calls), and an OpenCode or other
Station-governed ACP session at `never`. `deny` still refuses, and the
persistence protection below still applies.

## Built-in tools that change authority

Owner decision (2026-11-16): full access trusts an agent with the work,
never with widening its own trust. The station-control tools that change who
or what holds authority (`STATION_AUTHORITY_TOOLS`: Station configuration,
creating or updating Agents, plugins, deleting integrations, skills and SSH
hosts) are a required question on every engine, in any name the engine gives
them: the staged evaluator asks a person before any grant, pattern or full
access is read, and `toolRequestNeedsPerson` offers and honours no session
answer for them. On Station's own engine (voice and other unattended runs
included) an approval guardian the operator enabled may still allow one, as
it may any mutation there (archive#2016); on an external engine, which would
run a guardian-allowed call unasked at full access, a person is always asked.
Tools that run host code or store credentials
stay person-only at the station-control guard and never reach an agent.

Engine-native web reads set the same mark (#4828): Claude Code through an
in-process `PostToolUse` hook on every session (`WebFetch`, `WebSearch`), Codex
from a completed `webSearch` item, ACP from a tool call of kind `fetch`, the
Station engine's HTTP request in `afterToolCall`, and Station's browser tools
at the browser-agent route. Muse is not covered. In a marked conversation the
staged evaluator then runs one more stage before the untrusted-content
permission, a best-effort early check by path. A write, move, rename or copy
that reaches a known agent-instruction file or git-hook or git configuration
location (including the `core.hooksPath` git reports) is refused with
`untrusted_persistence_protection`. A shell command naming one, or giving git
a configuring global option, is a required Ask. This check does not contain
git hook execution: an external absolute hooks path, a bare repository, a
repository nested in a hooks folder, a symlinked hooks folder, a writable
`[include]` that retargets the hooks path, and git inside a quoted `sh -c` or
shell alias have each run a planted hook. OS-level enforcement is
[#4860](https://github.com/kontourai/station/issues/4860). A delegated child
takes its ancestors' marks, and a child's read marks its parent when the
result returns. The stage reads a loaded MCP tool's original name from loader
provenance. It runs wherever the staged evaluator runs (Station engine, Claude
`PreToolUse`, ACP permission requests, OpenCode native asks). ACP edit, move
and delete requests are also checked by kind when unnamed, at the absolute
locations OpenCode's ACP layer reports. The OpenCode native transport checks
its `edit` asks' files the same way, before the evaluator: OpenCode names them
relative to the asking session's directory, so each is also checked at its
absolute path there, where a custom `core.hooksPath` is read. It does not run
for Codex's own file changes and commands.

Claude's staged evaluator returns a required Ask as a `PreToolUse` permission
ask; `canUseTool` also excludes it from automatic, guardian and session grants.
Adapter tests exercise both callbacks, including repeated calls after a session
answer. This is not fresh live-provider proof of every Claude permission mode;
the earlier quota-blocked live run did not execute a tool. Codex, Muse, ACP
and the GitHub Copilot (SDK) preview engine cannot deliver this contract and refuse resolved Agents with nonempty Ask rules.
Their picker labels approval as **Engine controlled**.

## Selected MCP tools

The Agent editor's tool selection is separate from approval grants.
`ResolvedAgentToolServer.allowedTools` carries exact selected MCP names; omission
means all, and an empty array means none. Claude removes known unselected tools
with `disallowedTools`, and its `PreToolUse` hook also refuses unknown/new MCP
names outside the selection. Codex receives `enabled_tools` and `disabled_tools`.
The Station Control HTTP token pins its selected names; the Claude in-process
server serves the same filtered registrations. A direct call to an omitted
Station Control tool cannot reach its callback. These filters do not relax the
existing per-call authority table.

When a running Claude chat becomes the coordinator, the in-place refresh
re-resolves the designated Agent's Station Control selection, refuses a
missing or noncanonical server, and gives the in-process server only the
selected names. Its credential rechecks designation on calls. The adapter and
in-process MCP tests cover selection and revocation with fixtures; they do not
establish live-provider behavior.

Probe receipts store server-qualified names. The shared
[selection translator](../../packages/shared/src/mcp-tool-selection.ts)
resolves original, qualified and legacy normalized identities for external
Agent selection, integration disablement and App calls. Native available filters
also retain their framework-specific runtime/original-name matching.
Codex applies authored selection flags on the thread after reading its effective
MCP configuration, including same-name inherited disabled/subset flags. Replacing
an inherited allowlist requires a known integration inventory; missing inventory
is a startup refusal with an instruction to check the integration's tools.

Generic connected engines receive no restricted integration when their protocol
cannot enforce its individual-tool selection. The undelivered receipt reports
`engine-unsupported`. This is not a claim that Station controls those engines'
own tools or configurations. An explicit conversation engine override instead
refuses startup when required profile delivery is unsupported or undelivered;
it cannot reduce the selected Agent profile to fit the engine. See
[execution overrides](../reference/session-api.md#preserve-an-agent-profile-with-an-execution-override).

## Opt-in delivery evidence (#3824)

The [engine delivery probes](../reference/agent-smoke-confidence.md#opt-in-engine-delivery-probes-3824)
register with the live matrix runner. They use a temporary API-created Agent,
skill and MCP integration. A recorded, named skill invocation with a successful completion plus the
verified HMAC execution receipt in inspected artifact contents and answer tests skill delivery. A Read-only path fails;
an absent invocation shape stays unverified. The Claude shape comes from real
CLI tool execution with loopback fixture inference, not a billable/live model
capture. A follow-up tool start plus a call-ID-matched successful completion tests MCP use; observable output must contain the ping marker. A known
fixture action is disabled through Station's integration policy and checked
against the same run's discovered tool inventory. Non-use alone is unverified:
positive selection evidence requires an engine tool list naming this server's
ping but excluding blocked. Rejected attempts are not breaches; successful
blocked completions or the action's output are breaches.

This is an MCP tool-selection probe for Station, Claude and Codex. The separate
`nativeToolPolicy` cell always renders unverified; an MCP selection pass cannot
verify native-tool disabling or the pre-tool blocking/grant chain. The ACP passthrough probe cannot carry restricted MCP
selection and reports that probe unsupported. The separate
[plugin tool gateway](../guides/plugins.md) preview filters the catalog in
Station before an HTTP-capable engine can list it. Unsupported skills and missing
passing evidence are not promoted to delivered. Cleanup failure remains a failed
result, and an unreachable third-party dependency is skipped with a reason.
These deterministic fixtures do not refresh the historical live Claude results
below; live delivery and UI rendering remain NOT_VERIFIED until explicitly run.

## A workspace's Claude allow rules are held until a person approves the file (#6861)

In Ask mode (`approvalMode: 'ask'`, the SDK's `permissionMode: 'default'`)
Claude Code's own permission flow decides, and it loads the workspace's
`.claude/settings.json` and `.claude/settings.local.json`. In a folder the
operator trusts in Claude Code, an allow rule there runs a tool with no
callback to Station. #1545 accepted that, because excluding the files also
dropped the repository's `CLAUDE.md`, `.mcp.json` servers, hooks and `env`.

Station now holds what those files allow until a person approves the exact
bytes of the file. It is on by default whenever the engine reports `default`
or `plan` mode, or no mode yet, with or without an Agent. Auto
(`acceptEdits`) and full access are unchanged. Everything else in the files
applies from the start, their deny and ask rules included.

Held:

- `permissions.allow`;
- `permissions.additionalDirectories`, for file reads and shell commands;
- `sandbox.autoAllowBashIfSandboxed`, and any `sandbox` setting that is not
  known to narrow it where the operator's own settings let sandboxed commands
  run unasked.

An entry the operator's own `~/.claude/settings.json` or a managed settings
file on this machine also allows is not held. Station recognises the same rule,
a whole-tool rule (`Bash`, `WebFetch`), a shorter command prefix
(`Bash(npm:*)` over `Bash(npm test:*)`) and a whole tool server. It cannot
compare other forms, such as two path patterns, and it does not see policy
delivered by MDM or from a server. There the repository's rule is held, so a
call the operator's wider rule allows asks until the file is allowed.

**Which files.** Measured on Claude Code 2.1.346 and 2.1.354, with a command
that asks when no rule covers it:

| Files | The engine reads them from |
| --- | --- |
| `settings.json` | the session's folder |
| `settings.local.json` | the session's folder and the top of the repository, which is the main checkout for a linked worktree |
| Skills, commands, subagents | the session's folder and each one above it: to the top of the repository, or outside git to just below the home folder. Also a linked worktree's main checkout, linked folders, and a folder below once a call goes there |

It reads neither settings file from a folder in between or, outside git, from
one above. A settings file with a comment or a trailing comma allows nothing in
either version. Station does not rely on that: it asks before every call until
the file is allowed or fixed. One it cannot open or that is over 1 MiB cannot be
allowed, only fixed.

**How.** Station's one `PreToolUse` hook reads the files before each call:

1. Each held rule is repeated as an `ask` rule in the session's flag settings.
   The engine checks deny, then ask, then allow, so its own matcher decides
   which calls the rule covers.
2. The hook itself asks for calls an ask rule does not stop (see the table).

The first prompt a held rule can explain is preceded by one question a file:
**Let .claude/settings.json allow tools without asking?** **Allow this file**
stores the file's SHA-256 with its project and path in
`<STATION_HOME>/security/trust/claude-workspace-rules.json`, after a security
audit entry; if the entry cannot be written, the rules stay held. The question
says in words what the file allows, with each exact rule beside it, and which of
those rules the operator's own settings already have: the approval covers the
whole file. **File details** holds the path, the contents without environment
and header values, and the digest. Linked
worktrees share their repository's approvals. **Keep asking** leaves the rules
held and is not asked again in that session for that content. A changed file
asks again.

Only the Station's owner can allow a file, because it speaks for every later
chat in the project: the same owner check as a server log read
(`mayAnswerServerLogRequest`), on an answer typed into a Station app. Station
Control, the CLI, a delegating Agent, a device tied to another person and a
device paired without a host shell are refused. The owner's own devices with one
[act as the owner](../design/operator-device-access.md). Anyone who may answer approvals can keep it asking
and answer each call. The approval sheet's **Allow all** leaves it out.

**Measured** on SDK 0.3.346 with its bundled Claude Code 2.1.346, and again
with Claude Code 2.1.354 (same results), against a loopback Messages API with a
temporary config home and no credentials. "Rest" is `CLAUDE.md`, the
`.mcp.json` server, a project hook and the files' deny and ask rules.

| Mechanism | Allow rules held | Rest |
| --- | --- | --- |
| None | No | Kept |
| `settingSources: ['user']` | Yes | Lost |
| `managedSettings.allowManagedPermissionRulesOnly` | Yes, and the operator's own | Deny and ask rules lost |
| Ask rules in `settings` at spawn | Yes, but they cannot be lifted without a restart | Kept |
| Ask rules through `applyFlagSettings` from the hook | Yes, for the same call; lifted live | Kept |

| Allowed by the file | With only an ask rule | So the hook |
| --- | --- | --- |
| `Read(//dir/**)` | `cat /dir/file` still runs | asks for a shell command that may leave the session's folders |
| `Edit(**)` | `echo x > file` still runs | asks for a shell command that redirects output to a file |
| `Read` | every read in the workspace asks | sends no ask rule, and asks only for a read outside it |

`ls` and reads inside the workspace do not prompt, unless a held rule names
them (`Bash`, `Bash(ls:*)`).

**What else in a project can allow a tool.** Each file below is held the same
way, and the approval covers its exact bytes. Hooks still run, and skills,
commands and subagents still load.

| Source | Without the hold | What Station does |
| --- | --- | --- |
| A `PreToolUse` hook that answers `allow`, or changes the call | The call ran | Asks about every call to a tool once a hook allowed or changed a call to it. Station's `ask`, from its hook or as a live rule, beat the project's `allow` |
| A `PermissionRequest` hook that answers `allow` | The call ran before a person could answer | Asks the person before the engine would prompt, so the hook never runs, for every call to the hook's tools except the safe ones below. Refuses the call where that is not certain ([below](#one-decision-for-each-call)). Answering the prompt first is not enough: on a busy machine the project's hook was faster in 5 of 8 runs |
| `allowed-tools` in a skill or command | Matching calls ran for the rest of the turn | Repeats the rules as ask rules once it loads |
| `` !`command` `` in a skill's or command's text | The command ran while the text loaded, under any rule that covers it, `Edit(**)` for a redirection included | Asks about every unapproved file that could let it run, and does not run it while one is held |
| Hooks in a skill's or subagent's frontmatter | As a settings hook | As a settings hook |
| `permissionMode` in a subagent | `acceptEdits` ran edits and file commands; `auto` ran everything, a read outside the project included | Asks for every call except the safe ones below. `dontAsk` refuses more than Ask, so it is not held |
| `permissions.defaultMode`, when no approval mode was chosen | The session started in that mode | Starts in the operator's own mode, or in Ask |

**Hooks a server answers.** An `http` or `mcp_tool` hook runs nothing on this
machine: a server answers it, and can answer differently tomorrow with no byte
of the file changed. An approval of the file therefore never covers one. Once
such a hook allows or changes a call, Station asks the person about each call to
that tool, every time, one that an allowed rule covers included. The question
lists these servers.

**What is held by default.** Where a project file loosens the engine, Station
holds every call except the ones in this table. A call is in it only if no
option, link, environment variable or project setting can make it write, run a
program, use the network or read outside the project.

| Call | Why it is safe | What still asks |
| --- | --- | --- |
| `Read` of a text file in the project, with only `file_path`, `offset` and `limit`, where no ask rule names a file tool | Claude Code reads it itself. With every program and the shell replaced through the project's `env`, reading each listed kind of file started none. Links are followed before the folder is checked | A path or link that leads outside, any other option, and any file that is not a listed text kind. A PDF starts `pdftoppm` from the project's own `PATH` |
| `AskUserQuestion` | It is the question to the person | None |

The text kinds are `c`, `cc`, `cjs`, `cpp`, `cs`, `css`, `cts`, `go`, `h`,
`hpp`, `html`, `java`, `js`, `json`, `jsx`, `kt`, `lua`, `md`, `mjs`, `mts`,
`php`, `py`, `rb`, `rs`, `scss`, `sh`, `sql`, `svelte`, `swift`, `toml`, `ts`,
`tsx`, `txt`, `vue`, `xml`, `yaml` and `yml`, and a name with no extension.

No shell command is in it. A project's `env` can replace the shell
(`CLAUDE_CODE_SHELL`, `SHELL`), wrap it or give it a startup file, so even
`pwd` ran the project's program on Claude Code 2.1.346 and 2.1.354. `Glob` and
`Grep` start a program too. `Skill` and `Agent` can carry commands or a git
worktree, and `CronCreate` and `ExitPlanMode` have effects of their own.

A subagent mode Station cannot trace to a file or to the operator's own
settings asks too. Projects with none of the sources above see no extra prompt.

<a id="one-decision-for-each-call"></a>

**One decision for each call.** One Station hook decides each call, before
Claude Code decides anything, and records the decision under the call's id. The
prompt about the call reads that record. In order:

1. The destructive-command guard or the Agent's policy judges Claude's input. A
   refusal ends it.
2. Station waits for the project's hooks and reads the files once.
3. If a hook would answer the prompt in a person's place, Station asks about
   every unapproved file that could affect the call. It reads the files again
   after each answer.
4. It then does one of the following.

| What is in play | What Station does |
| --- | --- |
| No unapproved file | Nothing. The engine decides, and an approved or personal hook changes and answers calls as it does without Station |
| An unapproved file, and no project hook that answers prompts | Leaves the call to the engine, or has the engine ask. The engine then shows Station the exact input that would run, whichever hook changed it. The Agent's policy judges that input too, and where it needs a person no grant answers for them |
| A hook that would answer the prompt | Asks the person first, and allows exactly the input they saw |
| The same, and the input is not certain | Refuses, and says which file to allow or which hook to remove |

The input is not certain when a hook has changed any call to that tool in this
session, made a change that is not an object, or not reported within 30 seconds.
Claude Code's hook reports name the tool and not the call, so Station never uses
one to say what a call became. It is not certain either when an ask rule from
anyone names the tool, because the engine would then ask again after the person's
yes. Station reads those rules from the engine's live list, managed ones included.

An ask or a refusal from the person, managed policy or the Agent comes before
anything a project file says. Where Station itself must have a person's answer, a
project's permission hook does not give it, allowed file or not. The person's own
`PermissionRequest` hook still may, as without Station.

In Auto and full access nothing is held. Station still judges what an unapproved
project hook changed calls into, and refuses the tool in that session once one of
them is a call it refuses. Each mode gets its own verdict, because full access asks
about less.

An approval of a file with hooks also covers the project scripts its hooks
name: changing one asks again. The approval prompt says that files those
scripts load are not checked.

**When a file changes.** Station reads the files before every call. Claude Code
announces a changed settings file through its `ConfigChange` hook and uses it
only when that hook returns, so Station applies the new hold first. If it
cannot, it blocks the change and the engine keeps the old settings. Rules the
engine may still have stay held for up to 10 seconds after they leave the file.

A command line shows other users of the machine what is on it, so Station gives
Claude Code its settings on stdin (`settingsDelivery: 'initialize'`), which
2.1.327 and later read. An older or unknown version, or a managed policy that
passes its own `--settings`, still gets the few settings Station sets as an
argument.

**Limits:**

- a script that a hook's script loads can change without a new question;
- a project hook that allows a call Ask mode would not prompt for, such as
  `ls`, makes that call prompt until the file is allowed;
- where the engine's own safety check prompts again after the person's yes, a
  project's `PermissionRequest` hook can change that call. The engine does not
  say beforehand that it will;
- in such a project, an ask rule of the person's for one command
  (`Bash(git push:*)`) means every call to that tool is refused until the file is
  allowed;
- a file that changes in the moment between Station's decision and the engine's
  own counts from the next call;
- a `PermissionRequest` hook of a plugin is not known to Station, and answers as
  without it;
- a project's `Elicitation` hook can answer a tool server's form, and its
  `PermissionRequest` hook a question Claude asks the person;
- a delegated run that may not ask is refused the calls a held
  `PermissionRequest` hook covers, until the file is allowed in a chat;
- the project's `env` can replace the programs Ask runs unasked, such as `ls`.
  That is the repository's own code in a trusted folder, as a hook is;
- a hook that runs in the background for long delays a call by up to 30
  seconds, only where an unapproved file has hooks for the tool. The engine does
  not report which hooks those are;
- the repository's hooks and `.mcp.json` servers themselves still run in a
  folder the operator trusts. This holds what they allow, not what they do;
- a grant the engine adds to these files in a later version is not held.

**What a held rule changes for standing answers.** A held rule should act as if
the repository had none, so an Agent's `autoApprove`, a session grant and
Autopilot should answer what they would answer then.

| Call | Standing answers |
| --- | --- |
| MCP tool, WebFetch | Apply, when the repeated rule is the only ask rule that could cover the tool. Station reads the engine's live rule list; an ask rule the person, the repository or managed policy wrote keeps its effect, an equal one included |
| File edit | Apply for `autoApprove` and Autopilot. The rule is not repeated then, so the engine's safety checks stay visible, and the hook asks outside the session's folders |
| Chained shell command | Apply as before: the engine reports no part's rule |
| Single shell command | Do not apply, except **Allow everything** and a session grant given on such a prompt |

The last row is a limit of the engine's report. For a command an ask rule
matches, Claude Code 2.1.346 reports the rule **instead of** a safety check
(`touch .git/config`), a path outside the folders or a sandbox override. Station
cannot show that the rule is the only reason, so a person answers. An Agent
with `autoApprove: ['Bash']`, or a chat switched to Autopilot while it runs in
Ask mode, therefore still prompts for a command that a held rule names. A chat
started under Autopilot at full access holds nothing.

Lifting a hold clears only what the hold set. Rules and sandbox settings from
managed policy, from Station's spawn settings and from other live settings
calls were compared before and after, and were the same.

A [scheduled run](../user/automations.md#project-claude-settings-in-runs) in Ask
mode waits for the owner.

Station's approval surfaces attempt to name the call. Tool approval requests
can carry a bounded, single-line preview naming **which command, or which file**
(`toolRequestPreview`, `packages/shared/src/tool-request-preview.ts`), and the
standing-grant button names the tool when the payload supplies one. Empty,
unsupported or unserializable input can produce no preview; the surface then
falls back to its title/tool label. The durable attention and inbox body
names the call once: it leaves out an adapter title that only asks to allow
the tool ("Allow shell") and a description that only restates the preview.
The Ask-mode chip copy says the engine asks before calls its own rules
do not already allow, rather than claiming a floor Station does not impose.

The standing grant covers calls to the tool, never an escalation beyond the
call (#2915; #2911 set the same rule for Codex). The recorded escalation
inspection used Agent SDK 0.3.278, which bundled Claude Code 2.1.278.
This checkout now resolves SDK 0.3.346 as noted above; the historical
2.1.261 and 2.1.278 observations below were not freshly rerun against it.
That inspected engine signals escalations in several shapes. Read, Glob, Grep and LSP ask for a path outside
the session's working directories without a `blockedPath`. They carry a session
`Read(//<dir>/**)` rule suggestion and the workingDir reason text; the SDK
drops the reason's type, which Station reads from the engine's request
instead (see the structured reason below). Edit and Write outside them suggest `addDirectories`
(with `acceptEdits` in default mode). The Bash path checks report a
`blockedPath`, with a `Read` rule for a read and `addDirectories` for a write.
A directory suggestion is an allow rule for a file tool (Read, Edit, Write,
MultiEdit, NotebookEdit) or `addDirectories`. A Bash or PowerShell command
rule is never one, even when it names a path.

Each adapter declares the one-call, session and persistent decisions it can
honour through Station. The shared approval policy combines the declaration
with the recorded request before the terminal, inline card, toast, request
sheet and notifications render their choices. A legacy request from an
undeclared engine can still be answered once. These prompts offer no persistent
approval. The phone's bulk menu offers a tool grant only when every listed
approval supports that scope. Individual approval choices include:

- A plain call to a tool grants every later call to that tool ("Allow all
  Bash commands for this session", "Allow all WebFetch calls for this
  session"). Only this case mints a Station tool grant.
- Copilot and the Station engine offer one-call approval. OpenCode offers
  the per-tool session grant too, on both transports (its native session and
  the ACP adapter honour it). A
  Codex MCP request that requires data or uses URL mode offers Deny, with
  Cancel also available in the terminal. A restored notification drops choices the current
  request policy no longer offers.
- A plain Claude Bash call whose suggestions carry one or two command-prefix
  allow rules (`npm ls *`, or `npm ls:*`) also offers the narrower choice
  "Allow "npm ls *" for this session", computed by `toolRequestRuleGrant`
  and answered with `acceptForSession` plus the typed
  `sessionGrantScope: 'rule'`. The adapter forwards only those Bash rules,
  with `destination: 'session'`, so the engine stops asking for matching
  commands; Station mints no tool grant. An exact-command rule
  (`npm --version`) offers no such choice. A `rule` answer to a request that
  offered none is a one-call accept.
- An authentic `station-browser` plain call also offers the server-wide choice
  "Allow the Station browser for this session", computed by
  `toolRequestServerGrant` and answered with `acceptForSession` plus the typed
  `sessionGrantScope: 'server'`. The adapter records it on the session and
  honours it only for a plain call it found authentic: the engine-generated
  `mcp__station-browser__` name, the in-process server delivered to that
  session and no authored server using the id. It is offered beside the
  per-tool grant, never instead of it, and changes nothing in the #90 N2
  auto-approval rule.
- Claude, Codex, eligible ACP requests and OpenCode native asks can offer
  "Allow everything for this session" through the `sessionGrantAll: true` marker and the engine
  declaration, read together by
  `toolRequestAllGrantFromPayload` and answered with `acceptForSession` plus
  the typed `sessionGrantScope: 'all'`. The adapter keeps one session-wide
  grant and nothing else (the answered request is sent allow-once and mints
  no tool grant) and answers every later request with allow-once only (an
  ACP request offering allow-always alone goes to a person, and an `all`
  answer leaves it open), after Station's
  rejections and staged policy, never for a request addressed to a person,
  an OpenCode configuration edit Station gives a person, or a delegated
  child that may not grant approvals. A change of approval mode or the end
  of the session drops the grant.
  An adapter that does not declare the scope receives the plain per-tool
  answer.
- A plain Claude file edit (Edit, Write, MultiEdit, NotebookEdit), outside plan
  mode and full access, allows the call and forwards only the engine's
  `acceptEdits` mode change ("Auto-accept file edits for this session"). The
  engine then passes later edits inside the working directories itself and
  still asks for sensitive files such as `.git/config`, and Station, holding
  no grant, prompts for those. The adapter records the forwarded mode as both
  the mode it requested and the engine's current mode, and reports it on
  `session.configured` metadata. The answer lasts until the user changes mode
  only when the answering caller holds `setApprovalMode` authority: an answer
  sent through the orchestration command route. There, once the engine has
  taken it, the orchestration service records an `auto` approval-mode
  decision for the conversation (`session.approval-mode-set`), as a composer
  pick of Auto would. If any decision was recorded after the answer was sent
  (Ask, Auto or full access), that decision stands and nothing is recorded.
  It is not recorded over a standing Auto or full access. The composer chip,
  later turns and their metadata then show Auto, and picking Ask ends it. An
  answer from another path, or any answer under a managed approval ceiling of
  Ask ([ceiling](../guides/managed-policy.md#approval-mode-ceiling)), is sent
  to the engine as a one-call accept: no mode change is forwarded and nothing
  is recorded. That covers the delegated
  `respond_to_task_request` path for a task on this Station, which admits a
  bound Project approver who may not set the approval mode, and the approval
  inbox. The inbox card does not offer the option at all. For a task on a
  saved Environment, the answer reaches that Station through its command
  route with this Station's enrolled credential, and that Station applies
  the same rule.
- A turn applies the conversation's approval mode only when it differs from
  the mode Station last requested, never merely because the engine moved. An
  engine that entered plan mode stays there through the user's follow-ups
  until the plan's review ends it. Picking a different mode is still applied.
  In plan mode the engine still suggests `acceptEdits` for a sensitive-file
  safety check, so an edit there offers no session option and forwards no
  mode change (#2916). The same holds under full access
  (`bypassPermissions`), where a forwarded `acceptEdits` would drop full
  access. Station learns of plan entry from the engine's `status`
  report, which reaches it on the message stream. A permission request raced
  ahead of that report on the control channel reads the earlier mode, and can
  still offer the auto-accept option for one edit.
- An escalation, or any Read, Glob, Grep or LSP ask, forwards only the engine's
  directory suggestions with `destination: 'session'`, so the approved
  directory is the engine's state. The button reads "Allow reading this folder
  for this session" for read rules and "Allow access to this folder for this
  session" otherwise. An `acceptEdits` suggested alongside is not forwarded.
- No session option is shown where there is nothing to forward, and a session
  answer is recorded as a one-call accept. That covers an ask rule, a safety
  check (read, file edit or shell command), an ask
  whose engine request Station could not read, and `ExitPlanMode` (#2916). A
  plan exit therefore always prompts, and its suggested mode change is
  dropped.

A file-edit safety check the engine raises in default mode suggests
`acceptEdits` exactly as a plain edit does. Station tells them apart by the
structured reason below, so the check offers no auto-accept option (#2932).

Some escalations the SDK does let Station see, and those always prompt: no
tool grant and no agent `autoApprove` pattern answers them, even `*`
(#2932, part 1). They remain as a second layer under the structured reason.

- The sandbox network-host ask. Claude Code 2.1.278 (as 2.1.261) sends it
  as tool
  `SandboxNetworkAccess` with input `{host}`, a `WebFetch(domain:<host>)`
  allow-rule suggestion for `localSettings`, and no reason. It offers no
  session option and forwards nothing, and its title names the host
  ("Allow network access to <host>", an ASCII host bounded to 120 characters,
  otherwise "an unrecognised host"). The engine remembers a host it was
  allowed for its own session, so each new host prompts.
- A sandbox override: a call whose input sets `dangerouslyDisableSandbox:
  true`. The engine's own override ask carries no suggestion, so without this
  a Bash tool grant answered it.
- A `decisionReason` that is exactly `dangerouslyDisableSandbox`,
  `requiresUserInteraction`, or the MCP organization ceiling `Your
  organization requires approval for this tool`. These are literals in the
  engine. Nothing else in the reason text is matched. They are specific to
  the CLI versions they were read from (2.1.261, and byte-identical in
  2.1.278): if a later CLI rewords one,
  the rule stops matching and that ask goes back to being treated as an
  ordinary call. A wording change disables the rule; it never widens it.
  The durable signal is the structured `decision_reason_type`, read as
  described below.
- The ask flags `suppressAlwaysAllowRule`, `defaultToNo` and
  `requiresUserInteraction`. The CLI sends all three. Agent SDK 0.3.278
  forwards `suppressAlwaysAllowRule` and `defaultToNo` and still drops
  `requiresUserInteraction`, which the adapter reads from the engine's
  request (below).
  In 2.1.278 the engine sets these flags on escalations only: claude.ai
  artifact reads, writes and deletes, an MCP tool marked as requiring user
  interaction, an MCP connector's approval retry, a call run on a remote
  host, an ask rule whose full check could not complete, and auto-mode
  classifier review. A request flagged `suppressAlwaysAllowRule` also offers
  no session option.

The adapter sanitises `decisionReason` once (ANSI escape sequences, then
control, format and separator characters, bounded to 1000 characters) and
both matches and publishes that value. It copies it and any flag that is set
onto `request.opened`, so the surfaces compute the same grant. Sanitising
leaves the literals unchanged. The engine's `description` is published
sanitised the same way. The network title's host is checked against the
ASCII host syntax before any sanitising, so a host carrying an invisible or
control character is shown as "an unrecognised host", never as the host
left after the character is removed.

### The engine's structured reason (#2932, part 2)

Claude Code writes why it asks on each `can_use_tool` control request:
`decision_reason_type` (`rule`, `mode`, `subcommandResults`,
`permissionPromptTool`, `hook`, `asyncAgent`, `sandboxOverride`,
`workingDir`, `safetyCheck`, `classifier`, `other`), `classifier_approvable`,
`decision_reason_code` and `requires_user_interaction`. The installed Agent
SDK 0.3.289 was observed forwarding reason type, reason code and interaction
fields, but not `classifier_approvable`. The current 0.3.346 type contract exposes
`requestId`, `decisionReason` and `matchedAskRule`; Station obtains the structured
reason fields from its frame tap below. A test runs the real installed SDK against a stand-in
CLI and verifies the reason values, request identities and classifier facts
retained by the tap
(`src-server/providers/__tests__/claude-code-spawn.sdk.test.ts`). The request
shapes and reason texts below were read in Claude Code 2.1.278, not captured
from a live session.

Station therefore owns the engine spawn through the SDK's
`spawnClaudeCodeProcess` option
(`src-server/providers/adapters/claude-code-spawn.ts`). The engine's stdout
passes through a tap that forwards every byte unchanged and records those
fields per `request_id`, which the SDK passes to `canUseTool` as `requestId`
(`claude-permission-frames.ts`). The tap also reads the requests replayed in
`pending_permission_requests`, only on the response to the SDK's `initialize`
request, which it recognises by watching the SDK's writes to the engine's
stdin; the SDK itself ignores a replay on any other response. A record is
consumed when the adapter reads it. Two requests that give one `request_id`
different reasons leave it unrecorded, so it reads as missing; the same
request seen twice is kept once. At most 256 unread records are kept; the
oldest is dropped beyond that. A stdout line longer than 8 MiB is forwarded
without being read.

A person's own session answer can cover an escalation (owner decision,
2026-11-16). Unless a narrower grant applies (an acceptEdits mode change or
a folder), the session answer covers the whole tool. A plan exit, a question,
a per-host sandbox network ask, and a built-in tool that changes authority each
take one decision. So does a Claude call whose legacy Station wildcard requires
fresh source consent. The adapter and approval surfaces use the same request
scope. A grant covers what it was given on: one given on a
plain call answers later plain calls of the tool, and only one given on an
escalation also answers the tool's later escalations. A grant widened onto
an escalation is Station's own and forwards none of the engine's
suggestions, so it never switches a full-access or plan-mode session to
acceptEdits. The command-prefix and server-wide browser choices are offered
for a plain call only. What follows decides which requests escalate, and so
whether a pattern, the guardian or a delegated child may answer the call
(`toolRequestIsPlainCall`).

`claudeAskEscalates` in the shared computation then decides, for both the
session grant and `toolRequestIsPlainCall`:

- A reason type other than `other` and `subcommandResults` escalates. That
  covers a `permissions.ask` rule on a single command (`rule`, which arrives
  with no reason text and, for WebFetch, looks exactly like the ordinary ask
  on the callback), a Bash, read or file-edit safety check (`safetyCheck`),
  a sandbox override, a path outside the working directories, and any type
  a later engine adds.
- `classifier_approvable` set, to either value, escalates. The engine sets it
  exactly when a safety check is involved, in the ask itself or in any part
  of a chained command, and sends `decision_reason` text with a chained
  command only then. Its absence therefore rules a safety check out.
- A `decision_reason_code` escalates. The engine sets one only for a block a
  host may act on (`outside_reads_blocked`, `memory_paused`,
  `classifier_transcript_too_long`).
- Type `subcommandResults` on PowerShell always escalates, so every
  PowerShell ask prompts. PowerShell wraps each ask in that type, and a
  single command with a security warning (Invoke-Expression,
  download-and-execute, elevation, encoded parameters, scheduled tasks, WMI,
  COM, a path check) arrives exactly like an ordinary command.
- Type `subcommandResults` on Bash is a chained command (`a && b`, `a; b`, a
  pipeline). By owner decision it is a plain call, so a Bash grant or
  `autoApprove` answers it, unless the request carries
  `classifier_approvable`, a `matched_ask_rule`, or one of the other signals
  above (a blocked path, a directory suggestion, a sandbox override, an ask
  flag). Its `decision_reason` text (a warning such as a `&` background
  operator) does not stop a person's own Bash session grant, but still
  reaches a person under `autoApprove` or the approval guardian. What that
  leaves invisible is listed under the gaps below.
- Type `other` on Bash: besides `This command requires approval`, what
  2.1.278 sends for a single command no rule matched, the engine sends its
  command-analysis warnings under `other`: shell operators, an unparseable
  command, a variable it cannot check before the command runs, brace or
  tilde expansion, a `cd` before a version-control command or a write, a sed
  write, process substitution. Each says a command-prefix rule cannot be
  checked against the command. By owner decision a person's whole-tool
  session grant ("Allow all Bash commands for this session") answers them,
  since it checks no rule. An agent's `autoApprove` pattern, the approval
  guardian and a delegated child do not: those still reach a person. On any
  other tool, type `other` escalates unless its reason is exactly `This
  command requires approval`.
- No reason type is a plain call, except on a shell tool. It is the ordinary
  ask of an MCP tool, WebFetch, and a file edit inside the working
  directories. An ordinary Bash ask carries type `other` in 2.1.278, so a
  shell ask without a type is never the ordinary one and escalates. The
  engine does send such asks: a Bash path-check ask carries a blocked path
  and no reason type, and prompts on both counts. The rule also means an
  engine that stopped sending the field cannot turn every shell ask into a
  plain call.
- A Claude ask with no record escalates. This is the fail-closed rule: an
  unread, oversize, reshaped or evicted request costs a prompt, never a
  grant.

An escalation still offers the folder option when the engine suggested a
directory, so the `read-folder` and `folder` grants above are unchanged, and
a plain file edit still offers `edit-mode`. `request.opened` carries the
record as `claudeAsk` (`decisionReasonType`, `classifierApprovable`,
`decisionReasonCode`), or `null` when there was none, so the surfaces compute
the same grant. Other engines publish no `claudeAsk`, which says nothing.

What this costs, and what it still does not cover:

- **A chained Bash command hides what its parts raised (accepted gap).**
  The engine does not send the reasons of a chain's parts. A safety check
  on any part always prompts, and an ask rule on a single command always
  prompts. Under a Bash session grant or an agent's `autoApprove`, inside a
  chained command, these carry no signal and are answered:
  - (i) any `permissions.ask` rule that applies to the chained command or to
    one of its parts, exact or prefix, whenever the chain arrives as
    `subcommandResults`, which is when more than one part needs approval.
    With `Bash(git push:*)`, `make build && git push origin main` arrives
    with no `matched_ask_rule`; so does the same command under a rule
    written for the whole chain, `Bash(make build && git push origin
    main)`. When the ruled part is the only one needing approval (`ls && git
    push origin main`) the engine sends type `rule`, which prompts.
  - (ii) a write or delete outside the working directories in an `&&` or `;`
    chain (`make build && rm /outside/f`), or in a pipeline with an output
    redirect (`make build | sort > /outside/f`). The engine sends no blocked
    path and no directory suggestion, only command-rule suggestions. A
    pipeline part that names the path as an argument (`make build | tee
    /outside/f`) keeps its `addDirectories` suggestion and prompts, as does
    a single command.
  - (iii) a part's warning that is not a safety check.
  - (iv) under a person's Bash session grant only: a command-analysis
    warning that concerns a write outside the working directories (a `cd`
    before a write, a sed write, a `&` background operator in a chain) when
    the engine sends it with no blocked path. Whether it does was not
    captured.

  These gaps (i) to (iii) exist on `main` today: before Station read the structured
  reason, a Bash grant answered every chained command. Closing them needs
  the engine to send the nested reasons. The request shapes for (i) and
  (ii), and for the two guarantees, were captured from live turns against
  the bundled 2.1.278 CLI and are pinned, with Station's verdict for each,
  in
  `src-server/providers/__tests__/fixtures/claude-2.1.278-chained-bash-asks.json`.
  Gap (iii) was read in the engine's code, not captured.
- **Every PowerShell ask prompts.** See the type bullet above: a PowerShell
  grant or pattern answers nothing. The list of PowerShell security warnings
  there was read in the engine's code, not captured.
- **A person's Bash session grant does not read Bash `other` reasons.**
  Under that grant a Bash ask of type `other` is a plain call whatever its
  text, so a safety check the engine sent as `other` with no
  `classifier_approvable` would be answered too. `autoApprove` and the
  guardian still read the text and prompt. In 2.1.278 a safety check
  arrives as `safetyCheck` or carries `classifier_approvable`.
- **A different frame shape costs prompts, with one exception.** A request
  Station cannot parse is not recorded, so all Claude asks would prompt and
  offer no tool grant. A session can run an installed `claude` newer than
  the bundled one, so this can happen without a Station change. The
  exception: if an engine sent readable requests without the reason type,
  shell asks would still prompt, but an ask rule or safety check on any
  other tool (WebFetch, a file edit, an MCP tool) would read as a plain
  call. Those would be covered only by the part 1 signals, as before.
- **Exit errors.** The SDK appends the engine's stderr to an exit error only
  for its own spawn. Station keeps the last 2048 characters itself, redacted,
  and appends them to an unclassified `runtime.error` when the message
  stream fails. Recognized startup diagnostics instead use fixed guidance
  without raw engine output; see [engine-neutral failures](../reference/contracts.md#engine-neutral-failures).
  An exit error the SDK raises on another call does not carry the stderr
  tail. The SDK also adds its `--debug-file` argument only for its own
  spawn, which matters only when SDK debug logging is on.

A session answer never writes the engine's settings files. Every suggestion
a session answer forwards is sent with `destination: 'session'`
(`mapClaudeDecisionToPermissionResult`), whatever the engine proposed, and
Claude Code (2.1.261 and 2.1.278) persists an update only for a `localSettings`,
`userSettings` or `projectSettings` destination.

Both surfaces read the payload through the same `toolRequestPreviewFromPayload`,
whose `TOOL_REQUEST_ARGS_FIELDS` is the one list of the names the adapters publish
arguments under — `toolInput` (Claude's `canUseTool`), `toolArgs` (station-agent,
and Claude's `PreToolUse` path), `rawInput` (ACP, so every ACP engine including
Gemini, and OpenCode native asks, which put a shell ask's `command` and an edit
ask's `filepath`, or `changes[].path` for several files, beside the native
`action` and `resources`). Two readers with two lists is exactly how the toast came to show a bare
tool name for ACP sessions while the inbox row showed the command.

**Codex** names no argument bag at all — it has no Station pre-tool interception
seam, so its `request.opened` payload is the app-server's raw request params. The
same helper falls back to reading the payload itself, which is why
`item/commandExecution/requestApproval` previews its `command` and
`item/fileChange/requestApproval` previews the paths in `changes[]`. Without that
fallback a Codex file-change approval could name no file on either surface.
This is a best-effort presentation helper, not a completeness guarantee for
every engine request.

Two limits on "the preview", and how it is shown, stated because a consent surface must not be read as
promising more than it does:

- **It is one field per tool family, not the whole call.** For `Bash` that is the
  command; for `Edit`/`Write`/`NotebookEdit` it is the file path and **never the
  content being written**, so the reader learns which file is about to change,
  not what it will say. It is also bounded to 160 characters on one line, so a
  long command's tail — a trailing `; rm -rf /` — can sit past the cap; a cut
  always ends in "…". Padding cannot push it there: runs of spaces, blank
  lines and invisible characters are collapsed before the value is cut. A
  multi-line command (lines split on LF, CR, CRLF, U+2028 and U+2029) shows its
  lines joined by ` ⏎ `, and when the cap hides whole lines the preview ends
  with "(+N lines)". The transcript row and the approvals strip card show a
  command's first line with the same count ("Run echo a (+1 line)"); Codex's
  command approval title joins its lines the same way, and its strip card is
  a command row. A pending approval opens its details whenever it has
  arguments to show, so the whole command is on screen next to Allow and
  Deny: the label can hide part of it in more ways than can be detected
  (a first line and a count, a cut, dropped characters, a CSS ellipsis at
  narrow widths). The user can collapse it, and that choice is kept for the
  request.
- **It is shown in display form.** The preview, the tool name, the "Why:"
  purpose, a pending request's title in the session view, and the inbox row's
  title and body drop bidi controls (U+202A–202E, U+2066–2069, LRM, RLM, ALM)
  and invisible characters (zero-width space, word joiner, invisible
  operators, soft hyphen, BOM, tag characters, and fillers that draw as
  blank space: Hangul fillers, the blank braille pattern, CGJ, Mongolian and
  other variation selectors, VS15/VS16 except after an emoji), and turn
  control characters,
  C1 included, into spaces (`packages/contracts/src/display-text.ts`,
  re-exported by `@kontourai/station-shared/display-text` and shared with the
  transcript label and `sanitizeUntrustedDisplayText`, #3417). Every other
  format character except ZWJ and ZWNJ is dropped as well (shorthand and
  musical format controls, interlinear annotation marks), and so is a joiner
  at the edge of a word, where it joins nothing. The inbox applies this when it reads a row, so a
  stored approval notification and an input request's title and description
  are covered too, and OS notifications (web push, the desktop feed, APNs,
  FCM) carry the same display form; a cut title there ends in "…" and keeps
  its "(+N lines)" count. The details view shows the raw arguments, left to
  right with each run of right-to-left letters isolated, and only those
  letters (as the row's label and the details' Tool line are, so all three
  show the same order; a Chromium layout check pins it), with ligatures and
  contextual alternates off there and in the toast preview so `../` and `!=`
  read as typed, except that
  hidden characters (the ones above, ZWNJ, a ZWJ that is not joining two
  emoji, and controls other than LF and tab) appear as visible `«U+XXXX»`
  tokens under a "contains hidden characters" warning, so they are never
  applied next to Allow and Deny.
- **"Redacted" means known credential shapes.** `redactSecrets`
  (`packages/shared/src/redaction.ts`, see its docblock for the exact inventory)
  removes recognised credential patterns and `key=value` pairs whose key looks
  like a secret. An unrecognised token in an unrecognised field is rendered as
  written. It keeps ordinary paths and URLs, which are the substance of a
  preview. Native plugin asset URLs retain `/api/plugins/<name>/<asset>` and
  source coordinates while dropping queries and fragments; capability query
  values are also redacted. A harmless prefix such as `Error:` does not hide
  later credential fields. Quoted values end at a closing quote followed by
  whitespace, a query delimiter or the end of the input; unquoted
  values may contain spaces and end at a following assignment, flag, query
  delimiter or line ending. An unquoted secret can therefore consume trailing
  diagnostic text as well as the credential. Quote a credential value when its
  boundary must be explicit.

### Answering on a phone and recovering delivery

The Chat workspace preview places the first pending tool approval in the
transcript. **Review all** opens one approval sheet with each request's
details and decision controls. Bulk actions cover eligible approvals.
Questions and requests requiring individual review keep their own controls.
With the preview off, new tool approvals open the sheet on a phone.
Closing the sheet hides it without answering. Sending and failure state
survive hiding the sheet. When Station
answers a decision with "already settled", the view missed that request's
resolution: the sheet drops the request and its count at once and refetches
the conversation's history, which brings in the resolution and any request
opened since, instead of keeping the settled request on screen with live
controls.

Approval toasts send the selected decision and answer in place: the layout
stays as it is whether or not the originating conversation is visible. The
card's body opens that conversation. Approval actions in notification history
and Attention answer in place too. These actions preserve the request's thread and opened
event; a session grant retains the engine's existing scope.

While a decision is being sent, the shared answer path coalesces concurrent
answers to the same prompt only when the decision and session grant scope both
match. A per-tool choice and a server-wide choice remain distinct. Its
15-second send deadline is followed by a bounded 5-second inspection when the
send fails. A resolved request is shown as settled without claiming a local
grant. If a lost response or a refusal from a proxy cannot be inspected, delivery remains unconfirmed:
the controls automatically re-inspect the request on a bounded background schedule and on visibility or online recovery, and also offer Check status to read the request before another decision can be sent. An accepted
decision stays locked across hiding or remounting the controls while its
confirmed receipt is retained, until the request resolves or inspection
confirms it is still answerable. The shared cache holds at most 256 decisions;
confirmed receipts may age out to admit a new request, while uncertain
deliveries stay locked. The controls show
sending and accepted state; an accepted decision waits quietly on its pending
button without adding an extra row, inspects status in the background after a
short grace period if settlement does not arrive, and offers Check status only
if those background checks exhaust without settling. Desktop controls and delivery feedback follow
the command preview, with technical details in a disclosure. A failed status
read keeps the decision locked and does not resend it.
While delivery is unconfirmed, all further decisions remain locked regardless
of their decision or grant scope until inspection settles the uncertainty. An
approval toast whose decision is unconfirmed therefore offers Check status
rather than its decisions again: it offers the request again only once
inspection finds it open and answerable, says so when it is resolved, and
keeps Check status while the state is still unknown.
The shared state retains the chosen server scope while delivery is unconfirmed
and after inspection finds the request settled; that settled result sends no
additional decision and does not establish which grant the server recorded.

Owners: [approval sheet](../../src-ui/src/components/chat/ApprovalSheetProvider.tsx),
[decision delivery](../../src-ui/src/hooks/orchestration/answerRequest.ts),
[mobile browser tests](../../tests/mobile-request-sheet.spec.ts). Browser fixtures
and native adapter tests do not establish delivery on a particular phone or
through a real provider.

### Historical settings-isolation experiment

#6861 above replaced the accepted gap this experiment led to. Narrowing to `settingSources: ['user']` was built and reverted. The option is
not permission-scoped: an excluded tier is not read at all. Measured against
`@anthropic-ai/claude-agent-sdk` 0.3.224 (`resolveSettings()`,
`getContextUsage().memoryFiles`, `mcpServerStatus()`) on a workspace holding all
four files, `['user']` also gives up:

- **The workspace's `CLAUDE.md`.** `memoryFiles` loses its `type: 'Project'`
  entry; the `type: 'User'` `~/.claude/CLAUDE.md` entry survives. A repository's
  own instructions are how an agent working there knows what the repository
  expects. An agent's authored `systemPrompt` is delivered separately and is
  unaffected — repository instructions are not.
- **Project `.mcp.json` servers**, whose approval is recorded in project/local
  settings (`enabledMcpjsonServers`). User-scope servers survive.
- **Project/local `hooks`, `env`, `model`, `statusLine`** and the rest of those
  two files.

Trading a repository's instructions and tool servers to close a same-user gap
was not the trade. `managedSettings: { allowManagedPermissionRulesOnly: true }`
keeps `CLAUDE.md` but ignores *every* filesystem permission rule, the operator's
own included, so it contradicts the copy in the other direction.

Nothing Station wires itself depends on the cascade either way:
`resolveAgentToolServers` builds `mcpServers` explicitly, station-control
included. Legacy/replacement selection passes `strictMcpConfig`; additive
selection preserves Claude's MCP discovery. Station's `PreToolUse` hook is
the SDK `hooks` *option*, not a settings file. The one Station-owned Claude spawn
that does narrow is the model-catalog probe, pinned at `settingSources: []` — it
runs no tools and wants no ambient configuration at all. The session's unset
option is covered by a test, so setting it later is a deliberate change.

## Destructive commands (#256)

Station refuses a shell command that wipes `/` or the home folder in every
approval mode, and asks a person before an irreversible cloud delete. The
rules are data: [destructive-commands.json](../../src-server/security/destructive-commands.json).

**This is a guard against accidents, not a sandbox.** It reads the command's
text, a skill's or typed command's inline commands included. It handles quoting, `sudo`, `env` and similar launchers (and the folder
they switch to), chained commands, subshells, functions, `cd`, `sh -c`,
heredocs fed to a shell, `find` that matches everything, `xargs` fed by `find`,
`echo`, `printf` or a here-string, variables the command itself sets, `~`, `$HOME`,
`--no-preserve-root`, trailing slashes and globs.

It does not see any other variable, a command built at run time (`$(…)`
output, a script's `$1`, other piped input), a script file, a folder an earlier
command in the same shell moved to, another language's delete call, PowerShell or `cmd` syntax, or a command run on another host. Cloud
rules cover `aws`, `az`, `gcloud`, `gsutil`, `bq`, `terraform`, `tofu`,
`terragrunt` and `pulumi` only. `kubectl`, `doctl` and every other CLI are not
covered. Use
[OS confinement](../design/approval-posture-server-ordered.md#410-confinement-providers-2494)
to contain a command that means harm.

A refusal comes before any grant, guardian, approval mode or Autopilot. It is written to the security audit log as
`destructive-command.refused` with the Agent, the conversation, the rule, the
tool and the one refused command, without the rest of the line. Known secret
forms in it are redacted. Read it with
[`station security audit`](../reference/cli.md#security). A refusal stands if
the log cannot be written.

A cloud delete asks each time: an Agent pattern or a session grant does not
answer it, and none is offered on that prompt. It is not asked about at full access, under Autopilot, or when
nobody would be asked (a run with no approval channel, or a turn no person
sent); the ordinary policy then decides.

| Engine | Coverage |
| --- | --- |
| Station engine | Every tool call that carries a `command` |
| Claude Code | Every tool call, subagents included, with or without an Agent |
| ACP engines, OpenCode, Codex, Copilot SDK, Muse | Only commands the engine asks Station about, with or without an Agent. A command the engine runs without asking is not seen |

An engine asks less in its looser modes. Codex at full access asks about
nothing, so nothing is refused there. A refusal in Codex, Copilot or Muse also
shows a warning in the chat.

Tests: [rules](../../src-server/security/__tests__/destructive-commands.test.ts)
and [review lists](../../src-server/security/__tests__/destructive-command-review.test.ts),
[staged policy](../../src-server/runtime/agents/__tests__/pre-tool-policy-destructive.test.ts),
[real Claude engine](../../src-server/providers/__tests__/claude-workspace-rules.process.test.ts),
[ACP](../../src-server/providers/__tests__/acp-adapter.test.ts),
[OpenCode](../../src-server/providers/__tests__/opencode-adapter.replay.test.ts),
[Codex](../../src-server/providers/__tests__/codex-adapter-permission-reply.test.ts),
[Copilot](../../src-server/providers/__tests__/copilot-sdk-adapter.test.ts) and
[Muse](../../src-server/providers/__tests__/muse-serve-adapter.test.ts). All but
the Claude test use a stand-in or recorded engine.

## Matrix authority

The [matrix](../../packages/contracts/src/engine-capability-matrix.ts) is authoritative for UI and conformance consumers. Its declared
adapter modules are also the source for the tripwire, so a declared adapter
module cannot silently gain a managed pre-tool seam while its matrix remains
stale. This does not claim that every possible `EngineId` string is a
registered adapter; the separate unknown-engine matrix reports unsupported
delivery.

Current source owners are the [Claude adapter](../../src-server/providers/adapters/claude-adapter.ts),
[ACP callback](../../src-server/providers/adapters/acp-adapter.ts),
[staged evaluator](../../src-server/runtime/agents/pre-tool-policy.ts), and
[managed hook](../../src-server/runtime/agents/agent-hooks.ts). Preview behavior
comes from the [shared reader](../../packages/shared/src/tool-request-preview.ts),
the [live approval handler](../../src-ui/src/hooks/orchestration/approvalHandlers.ts),
and the [durable request presentation owner](../../src-server/services/orchestration/request-presentation.ts). Fixture tests exercise these
branches; the matrix and tripwire do not prove live provider enforcement.
