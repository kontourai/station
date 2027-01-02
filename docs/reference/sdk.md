# @kontourai/station-sdk

Primary reference for plugin developers. General runtime imports come from
`'@kontourai/station-sdk'`; opt-in voice-session runtime and test helpers use
documented SDK subpaths.

The SDK wraps core app contexts and exposes them through stable React hooks, UI components, typed API functions, and extension registries. Plugins never import from internal app packages directly.

The [package export map](../../packages/sdk/package.json) owns importable
subpaths; a source file or Station's internal bundler alias is not a public
entry point. Exports select TypeScript/TSX source and host components may also
need CSS, React and a Query Client. See the [package README](../../packages/sdk/README.md)
for source distribution and a checked authoring example.

Use the root for documented host hooks and `/workspace-pane` for opt-in Pane
composition. The `/coding-file-mentions-query` and `/developer-runtime`
subpaths retain first-party app compatibility. Plugin authors can import
`useCodingFileMentionCandidatesQuery` from the root. See the
[export audit](../design/extensibility-audit.md#sdk-export-audit) for the full
inventory and the [plugin guide](../guides/plugins.md#directory-structure) for
package structure.

The React-free client exports `mutateBinary(url, method, options, blob)` for
binary requests. Pass a captured `requestScope` to bind dispatch and response
reads to that Station authority; the helper sends `application/octet-stream`.

For one Project, `readCopiedProjectChats(apiBase, projectSlug, options)` from
`@kontourai/station-sdk/client` returns `CopiedChats` with eligible and retained
counts and the current or last deletion. After confirmation,
`deleteCopiedProjectChats` takes the same arguments and starts or joins the job.
Both calls require the Station operator in the app. Pass the same
`requestScope` to both. With copying on, deletion returns `copying_is_on`
(409). Read progress until the job is done or stopped.

Credential and raw-egress resolvers receive an optional request selector with
the destination URL and a snapshotted `requestScope`. Scoped consumers retain
the captured scope rather than select credentials by URL: profiles can share
an origin. A replaced authority raises `StationRequestAuthorityError` before
dispatch or publication. This also fences whole-body readers, clones, stream
readers, iterators, branches and pipes; cancellation remains available after
retirement. Unscoped calls retain the selected host contract.

Automatic credential recovery requires a successful JSON response with
Station's `X-Station-Envelope: 1` marker from the configured origin. Redirected
responses, proxy fallbacks, and unmarked successes leave the existing credential
state in place. The response remains available for the caller's content validation.


`dispatchOrchestrationCommandWithReceipt(command, apiBase?, timeoutMs?, options?)`
accepts `{ requestScope }` as its fourth argument. Pass a captured
`requestScope` when a command follows a delayed confirmation or Undo window;
authority checks apply through credential resolution, dispatch and reading the
receipt. This does not make a server command reversible.

## Agent skill assignment

Use `fetchAgentCatalog` or `getAgent` from the React-free client to read
`skills` and `skillBindings` together. Match each name to the `sourceId` returned
by `fetchSystemSkills`. The contracts helper `matchesSkillSource` checks that
identity. A missing or mismatched source is unavailable.

Send `skills: []` to clear. New API agents default to that list. Omitting
`skills` from an update preserves the assignment. When assigning names, the
server records current sources for new names and keeps existing bindings
for retained names. Send the reviewed `skillBindings` with
the names to preserve source identities across a copy or edit. Its `mode` is
`selected` for individual choices or `inherit` for a snapshot of the current
catalog. Its `sources` maps names to opaque IDs. Both modes use only the saved
names. See [Skill assignment](../guides/agent-configuration.md#skill-assignment)
for the prelaunch change to older omitted values and external engines.

## Work lanes and Standing Agents

`useWorkLanes(projectSlug?)` reads threads from the mounted plugin host. The
host shares one reader across subscribed panes and stops its reads and polling
when the last subscriber unmounts. Pass a Project slug to narrow the selected
Station's inventory. The host uses the
same `workStatus` and lane partition as Home, including device-local snoozes
and the caller's synced chat snoozes and settlement records. A chat snooze is
separate from an Inbox (attention) snooze and does not lower the bell's count.
The inventory includes local sessions, durable Tasks, and sessions reached
through the selected Station's remote execution environments.
`WORK_LANE_LABELS` provides the ordered Needs you, Running, Idle, Snoozed and
Settled headings. Idle contains unfinished work. Settled includes finished
work even when personal settlement is off. `settlementAvailable` describes
whether the caller's personal settlement records were available for this
Station. Drafts and third-party sessions have their own Home and Chats shelves.
Chats open against another Station belong to that Station's inventory.

The result is `loading`, `unavailable`, `current` or `last-known`. Loss of
Station authority or a refusal of the core inventory makes the projection
unavailable. The Task and remote inventories can fail independently. A refused
source contributes no rows, while a transient failure can retain its previous
rows. A failed or paused read can leave a partial result marked `last-known`,
with the oldest contributing successful read as its timestamp. Keep that
label visible.
Thread metadata is optional. `repository` comes from the authorized Project's
observed remote, `station` and `engine` from their host projections, and
`diffStat` includes its own `observedAt` stamp.
`projectWorkLanes(observation)` groups host-classified threads and preserves
the observation state.

### Work review selection

For a personal Work map review, call `getWorkReviewSelection(scope, signal?)`
from `@kontourai/station-sdk/client` on demand. It returns a
[profile suggestion](../guides/distribution-profiles.md#offer-a-review-order)
or `null`. Honor explicit choices first. Otherwise pass an available selection
to `compareWorkReview(facts, selection)` from
`@kontourai/station-contracts/work-review`. Without a selection, show the
facts or ask for an order. Discard prior suggestions on scope changes,
denial, a disabled preview or an incompatible response. Older hosts can
return a Work map snapshot, which the reader rejects.

### Project work facts

For a Task inventory, call
[`getProjectWorkFacts(scope, { audience, projectId, projectSlug }, { limit, cursor, signal })`](../../packages/sdk/src/client/project-work-facts.ts)
from `@kontourai/station-sdk/client`. Choose `private` for the personal Work
map or `room` for Tasks explicitly shared with the Project that the reader
can open. See [page costs and scope](api.md#read-project-work-facts).
Keep pages in memory only for the same Station, reader, Project, audience
and revision. Drop them on revocation, scope change, conflict or failed
refresh. Call `openProjectWorkTask(scope, page, row)` on drill-in to check
current access, Task creation time and, in a room, the share ID.

Project activity and digests (#3413) cover readable Session activity.
Work lanes can combine last-known thread observations. The Task board
can refresh PR facts from providers. These sources have different coverage.
A Project coordinator (#3414), Houston review (#3628) or an operational
view (#6047) can consume the same scoped observations without dispatch.
Keep recommendations separate from evidence and Project instructions.

`useStationReadScope()` supplies the mounted host's captured request scope.
Treat an absent capture as unavailable and request a new one after a Station
switch. `useStandingAgentInventory()` uses that scope for the read-only
`GET /api/orchestration/standing-agents` route. A successful read supplies
ids, names, host references, and whether each home chat has started. The home
chat flag records setup progress. The inventory also reports `loading`,
`preview-off`, `unauthorized`, `unavailable` or `last-known`. After a
failed refresh, `last-known` includes the previous authorized inventory and
its timestamp. A warm inventory stays visible during a refresh. The
**Orbit** preview pauses the inventory while off and enables it
when switched on. A server preview refusal or `unauthorized` also pauses
inventory polling. For an explicit scoped read, use
`fetchStandingAgentInventory(scope, signal)` and handle transport errors.

The [Ops Cockpit reference](../../examples/ops-cockpit/README.md) shows these
general read-only hooks in a granted Chat layout. Installing it is the opt-in.
The Orbit route uses its own **Orbit** preview and Station access checks.

## Terminal sessions

`TerminalSessionStore` (from `@kontourai/station-sdk` and
`@kontourai/station-sdk/client`) operates every terminal on one Station over a
single multiplexed socket on the API listener, so a proxy path prefix, a tailnet
name and a native shell all work. Create one per Station with `{apiBase}`;
optional `requestScope` pins the host authority, `resolveCredential` captures a
credential owner (otherwise the installed SDK resolver is used, including a
native shell's host-owned transport), and `requestTicket`, `createSocket` and
`scheduleFrame` replace the transport for tests.

- `open(target, {cols, rows, launch?, legacyTerminalId?})` asks the server for a
  new session in `target` (`{projectId, bindingKey}`). `launch` names a
  server-resolved program (`{kind: 'shell'}`, `{kind: 'agent', connectionId,
  mode}`, or `{kind: 'repository-sign-in', provider}`). The repository sign-in
  profile runs a fixed GitLab browser login in an interactive terminal
  when the Station operator has command authority. The client supplies no executable
  or arguments. `legacyTerminalId`
  imports a pre-socket Coding terminal's owned history once.
- `attach(target, terminalId)` views an existing session; repeated calls share
  one view until it is detached.
- `list(target)` returns the binding's session records, oldest first.
- `failure`/`restart()` expose and clear a refusal that stopped every session;
  `dispose()` ends the store.

Station has no `port + 1` terminal listener; the SDK no longer exports
`fetchTerminalPort`, and `GET /api/system/terminal-port` is not served.

Both return a `TerminalSession`, the narrow interface a renderer consumes:
`terminalId`, `state` (`connecting`, `replaying`, `ready`, `reconnecting`,
`failed`, `detached`), `status`, `readOnly`, `error`; `subscribe({output,
resize, reset, change})`, `write(data)`, `resize(cols, rows)`, `cwd()`,
`restart({subdirectory?})`, `close()` and `detach()`. `restart` runs the
session's program again under the same id (a shell, an agent tab, or a package
script resolved again by name) and resolves with `{restartedAfterSeq}`; the new
run's output follows on the same session, with no reattach. It needs operate
authority and rejects with `refused` for an agent's command or a server-owned
launch. A new subscriber first receives the retained output (256 KiB per
session by default), then live output; `reset` means earlier output is gone.
An `output` listener that consumes output later (a renderer's worker) returns
a promise that settles once it has; the host is credited for that output only
after every such listener settled it, oldest first, so a fast program waits
for its slowest view instead of queueing unbounded output in front of it.
Unsubscribing releases what a listener still owed; a reconnect starts its
credit afresh. `resize(cols, rows, sequence)` reports, in order with output,
the size the terminal had from that point on, as its host recorded it; it is
retained for later subscribers like output. A host older than resize records
sends none.
Each session notifies only its own subscribers, so output on one terminal
never wakes a view of another. Input is coalesced per animation frame and held until replay is acknowledged;
resize is latest-wins. After a dropped socket the store reconnects with backoff
(sooner on `online` or when the page becomes visible), fetches a new ticket and
resumes each session from its last applied sequence. Input already sent is
never resent, and an `open` whose acknowledgement was lost fails instead of
starting a second shell. Errors are `TerminalSessionError` with a `code`:
`unsupported-host` (the host lacks the ticket route; update it), `refused`,
`credential-unavailable`, `raw-egress-unavailable` (a browser broker route),
`pty-unavailable` (the host's PTY backend is missing, or the host has no
shell; its `message` is the server's reason), `connection-lost` and `protocol`. A refused ticket
(`refused`, `credential-unavailable`) keeps the host's response as `cause`, a
`StationHttpError` with its status, code and details. The terminal uses the
host's message and adds a suggestion to ask the owner to connect the device
for the general `station_owner_only` refusal. Specific sign-out advice stays
unchanged, as does advice for a device awaiting ownership confirmation.
See the [socket protocol](api.md#terminal-socket-operator-transport).

`list` records carry `ordinal`, a shell's stable "Shell N" within its binding,
and `restoredAt` when the shell was reopened after its host restarted.
`openOrAdoptProjectShell(apiBase, projectSlug, {cols, rows, bindingKey?})` answers
with the running shell of a binding (the Project's by default) or opens one; concurrent callers share one
shell, and it returns null on a host that predates it. Terminal history usage
and clearing (#3994) are `fetchTerminalHistory`, `clearTerminalHistory(projectId?)`,
`useTerminalHistoryQuery` and `useClearTerminalHistoryMutation`; an older or
hosted Station throws `TerminalHistoryUnsupportedError`.

A `list` record's `launch` also names a command session's program:
`{kind: 'script', name}` for a package script or `{kind: 'run', command}` for an
agent's approved command; such records carry `kind: 'command'` and, once
ended, `exitCode`. The script runner (#3994) is
`listProjectTerminalScripts(apiBase, projectSlug, opts?, bindingKey?)` (`{packageManager,
scripts: [{name, command}]}`, or null on a host without it) and
`runProjectTerminalScript(apiBase, projectSlug, name, opts?, bindingKey?)` (`{terminalId}`);
a script restarts through its session's `restart()`.
`closeProjectTerminalSession(apiBase, projectSlug, terminalId, bindingKey)`
ends a session in any binding the caller may operate.

An agent's `terminal_run` requests are read and answered with
`listConversationTerminalRuns(apiBase, conversationId)` (the runs that wait,
start or run, and approved runs that ended in the last minute; empty on a host
without them), `approveTerminalRun(apiBase,
runId)` and `declineTerminalRun(apiBase, runId)`, typed `TerminalRun` and
`TerminalRunState`. Each approval runs that one command once; see
[agent terminal runs](api.md#agent-terminal-runs).

## Terminal output sessions

`TerminalOutputSession` from `@kontourai/station-sdk/client` observes an existing
terminal through the Station API listener. Pass its `apiBase`, `projectId`,
`bindingKey`, UUID `terminalId`, a `resolveCredential` callback returning a
`ClientCredential`, and `onOutput`/`onReset` callbacks. Call `connect()` and
`dispose()` to own the connection lifetime. An optional `requestScope` pins the
selected host authority; broker routes are refused. A native shell's host
transport mints the socket ticket, so the renderer never holds its bearer. The
ticket mint requires `terminal:observe` or `terminal:operate`.

The authenticated ticket mint (`POST /api/terminal/tickets`) distinguishes an
older host's 404 and reports `unsupported-host`, suggesting a host update before
any socket is attempted. Its single-use ticket admits the socket before the
upgrade; no credential frame is sent.
After attachment, the SDK also requires the server's advertised, enforced
128-frame outstanding output bound. Hosts without it return `unsupported-host`
and need an update; older clients can ignore the additive field.
Authentication is mandatory on loopback too. Output credit advances only after
`onOutput` resolves; `appliedThrough` is the last applied journal sequence. A
retention reset awaits `onReset` before replay. Three bounded reconnect attempts
resume that same terminal from the applied sequence after each disconnect;
probe network failures share that bounded retry budget. Replay can take longer
than five seconds while output advances, but a stalled replay renderer is
bounded. Once ready, slow rendering applies backpressure without a rendering
deadline; credit is acknowledged only after output is applied.
Callbacks receive an abort
signal for disposal or failure. Rejected credentials, expired authority and
protocol errors settle `connect()` and are reported through `onError`.

This read-only client sends no shell input or terminal lifecycle commands; use
`TerminalSessionStore` to operate a terminal.

## Terminal view

`TerminalView` from `@kontourai/station-sdk/terminal-view` renders a terminal
session with Station's own surface over Ghostty's `libghostty-vt` emulator
([design](../design/terminal.md#emulator)). Import only this entry; the engine,
renderer and input modules behind it are internal and may change.

Pass a `session` implementing `TerminalViewSession`: `state`, `readOnly`,
`subscribe(listener)`, `write(bytes)` and `resize(cols, rows)`. The listener's
`output(bytes, kind)` receives PTY output in order; `kind: 'replay'` marks output
from before this attachment. Optional `resize(cols, rows, kind)` gives a
recorded size and `replayed()` says earlier output has all arrived: the view
parses replayed output at the size it was written for, so a screen the
program repainted after a resize does not land on lines that had scrolled,
then returns to its own size. An incremental reconnect uses the last recorded
size received before disconnect, even when the program exited or failed while
offline. A reset, replacement session or full rebuild from retained history
discards that cache and reconstructs it from the retained size records. Output
before the first available size record uses the view's size.
The output listener returns a promise that settles once the view's
emulator parsed that output; a session should not hand the view more until it
does (the SDK store's sessions wait). A view holds at most 4 MiB it has not
parsed: past that it resets its screen and subscribes again, replaying what the
session retains, rather than rendering a stream with a gap. The view renders replayed output but answers none
of its device queries and rings none of its bells. Terminal replies (device
attributes, status reports) for live output are written back through
`session.write` only while the session is `ready`. A `readOnly` session never
receives input, pastes or resizes. Several views may subscribe to one session:
the view copies output before handing it to its worker, so a session may give
every listener, and later subscribers, the same array. A view with no box (a
hidden tab, a dock region put away) keeps its last grid and never resizes the
session. A view refits whenever its box changes (a window resize, a pane
splitter, moving between dock regions, a phone keyboard or rotation, a
devicePixelRatio change): the grid and renderer follow at once, and the
latest size reaches the session at most every 100 ms. The scrollbar sits in
the inset, so scrollback appearing never takes columns from the grid. The view
scrolls back at least 5,000 rows. A long line that wraps uses one row for each
screen line it fills. Handing
a mounted view a different session object (including a fresh attachment of the
same terminal) first resets its emulator to a fresh terminal,
because the new attachment replays its terminal from the oldest retained
output; the history is drawn once. A session `reset` does the same, and the
view briefly says "Some earlier output is no longer kept."

`toTerminalViewSession(session)` adapts a `TerminalSession` from the
[terminal session store](#terminal-sessions). Output the store hands a
new subscriber from its retained buffer, and output that arrives while the
session replays, both count as replay. A program that has exited reads as
`exited` whatever the connection state. The Coding terminal pane renders
through this entry and adapter, the same surface a plugin gets.

Optional props:

| Prop | Purpose |
| --- | --- |
| `label` | Accessible name (default `Terminal`) |
| `fontSize`, `fontFamily` | Font in CSS pixels (default 12, or 14 on a phone); the default stack ends in a bundled Nerd Font symbols face |
| `screenReaderMode` | Keeps a navigable text mirror and polite announcements; off means no mirror is kept |
| `detectScreenReader` | Host signal used when `screenReaderMode` is unset; browsers expose none themselves |
| `touchKeys` | Shows the Ctrl+C (`^C`), Esc, Tab, arrow and sticky Ctrl key row: 44px targets that fit a 390px phone; narrower, the row scrolls and fades at the edge with more keys |
| `onOpenLink(target)` | Receives `{ kind: 'url', url }` (http and https only) or `{ kind: 'path', path, line, column? }` |
| `onAddToChat(text)` | Adds an Add to chat item to the context menu |
| `onTitleChange`, `onBell`, `onReconnect` | Program title (untrusted text), bell, and retry of an exited or failed session |
| `notices` | Connection and exit notices over the terminal (default on); off for a host that reports them itself |

The emulator runs in a Web Worker. The WebAssembly module and the symbols font
load with the first terminal on a page. Rendering uses WebGL2 and falls back to
canvas 2D; a hidden terminal releases its GPU context and draws nothing.
Escape then Tab moves focus out of the terminal (Shift+Tab backwards);
Shift+F10 opens the context menu (Copy, Paste, Select all, Add to chat, Find,
Jump to latest, Clear) at the caret, and a right-click at the pointer; the
menu flips above or left of that point when it would leave the viewport.
Copy and paste outcomes, and output the host no longer keeps, show briefly on
the terminal and are announced.

A focused view keeps Copy, Paste, Find and Select all: ⌘C, ⌘V, ⌘F and ⌘A on a
Mac, Ctrl+Shift+C, V, F and A elsewhere, where plain Ctrl+C copies only while
there is a selection and otherwise reaches the program. Other Command chords
on a Mac, and other Ctrl+Shift letter chords elsewhere, are left to the page,
so the host's shortcuts still work from a focused terminal; every other key
goes to the program. `terminalViewShortcuts(mac?)` returns these keys as
`TerminalViewShortcut` records (`id`, `description`, `chords` of
`{key, modifiers}` in Station's shortcut vocabulary, where `cmd` is Control
off a Mac) for a host's shortcut list.

## Desktop input activity preview

An installed bundle can export `activate(context: PluginActivationContext)` and
return a synchronous disposer. Keep the context local to that activation. Both
`audioActivity` and `deviceNotifications` are optional. On a supported local
Station Desktop connection, call `watch` from an explicit user action. For
example, a dictation tool can offer to pause when another app uses the input.

```ts
import type { PluginActivationContext } from '@kontourai/station-sdk';

export function watchInput(context: PluginActivationContext, signal: AbortSignal) {
  return context.audioActivity?.watch(signal, ({ browser, communication }) => {
    showPauseSuggestion(browser || communication);
  });
}
```

`showPauseSuggestion` represents your own UI. The promise resolves to `denied`,
`unavailable` or `stopped`. Abort the signal to stop. Station closes the watch on
unload or connection change. Treat a failure as unknown activity. Each sample
contains two booleans. Voice search may look like a call, and muted calls may
have no signal. Do not infer consent to record or a participant's identity.

For a separate notification switch, await `deviceNotifications.requestPermission()`
and check its result before calling `send({ title, body })`. Use at most 100
characters for the title and 240 for the body. Delivery is best effort while
Station runs. Keep an in-app action available even if the OS accepts a banner.
See the [native boundary](../design/native-capabilities.md#desktop-input-activity).

## Local speech and media tools

The React-free `@kontourai/station-sdk/client` exports
`getMediaToolsStatus(apiBase, options?)`,
`downloadMediaTools(apiBase, { consent: true, components? }, options?)` and
`transcribeAudio(apiBase, blob, options?)`. The first two accept ordinary
`ClientRequestOptions`. The upload uses the host credential resolver and
accepts `signal`, `headers`, `timeoutMs` and `requestScope`, which refuses
the upload once that Station authority is replaced. It defaults to 16 minutes and
refuses empty or over-32-MiB Blobs. Results use `MediaToolsStatus` and
`LocalTranscriptionResult`. A caller must distinguish `unavailable`, `failed`
and `transcribed` before reading segments. Queue overflow throws `StationHttpError`
with status 503, code `busy` and `retryAfterMs: 5000`; direct transcription
results also include `busy` in the failed reason union. These exports require a build
containing this change. See [local speech](../guides/local-speech.md).

<a id="managed-policy-status"></a>

## Managed policy

The root exports `fetchManagedPolicyStatus(apiBase?, { requestScope?, signal? })` and
`useManagedPolicyStatusQuery(apiBase?, config?)`, which read
`GET /api/settings/managed-policy`: the [managed policy](../guides/managed-policy.md)
the server loaded at startup. After a successful response, the reader lazily
loads `parseManagedPolicyStatus` from
`@kontourai/station-contracts/managed-policy-status` to validate the body as a
`ManagedPolicyStatus`, without loading the policy registry. A host older than
the route answers 404, which reads as `{ state: 'none' }`; any other failure,
or a body the decoder refuses, throws. The status is fixed for the server's
lifetime, so the query uses `staleTime: Infinity`. The query accepts `config.readTarget`
to bind reads and cache identity to the owning Station, authority and route generation.
The server enforces the policy
whatever a client shows; use it to explain a managed control, such as the
[approval-mode ceiling](../guides/managed-policy.md#approval-mode-ceiling).
This surface requires a published SDK version containing it.

## Telemetry delivery

The root exports `fetchTelemetryDeliveryStatus`, `checkTelemetryConnection`,
`useTelemetryDeliveryStatusQuery` and `useCheckTelemetryConnectionMutation`.
These read current-process product and OTel delivery status and request explicit
content-free connection checks. They receive an API base and request authority;
query caches partition by API base and authority key. Unsupported or malformed
responses throw instead of supplying healthy defaults. Product commit receipts
and collector HTTP acceptance remain distinct from downstream delivery. See
[Monitoring](../guides/monitoring.md#environment-variables) for the operator
journey and limits. This surface requires a published SDK version containing it.

`fetchTelemetryCompanionPrerequisites(apiBase, options?)` and
`useTelemetryCompanionPrerequisitesQuery(apiBase, config?)` read the operator's
companion host capabilities. Pass the render-captured `requestScope`; the hook
partitions by Station and authority, does not retain previous data or retry
automatically, and refreshes when mounted or explicitly requested. A server
refusal, unsupported response or malformed capability result is an error,
not a passed prerequisite. The bounded response contains versions and container
architecture, never credentials or raw host output. A passed host check is not
artifact qualification or installation readiness. The Developer → Monitoring →
Companion tab consumes this read alongside conditional lifecycle controls. See the [host prerequisite API](../../deployment/telemetry/README.md#station-host-prerequisite-api).

The SDK opts in with `artifactEvidence=1`. A capable server may include
`artifact` on an available host result; older servers may omit it. Requests
without that opt-in retain the original prerequisite response. Evidence can be
unavailable for a missing/invalid retained envelope or companion payload, or
`parent-envelope-verified` with the release version, source and signed parent
artifact digest. That state verifies the retained signature/channel/identity
and local build inventory, not the original archive bytes or runtime
qualification. Its `qualification` remains `build-only` and
`installationAuthority` must be `false`; promoted or malformed values are
refused by the SDK.

Archive preparation uses `fetchTelemetryCompanionPreparationState`,
`fetchTelemetryCompanionArchivePreparation` and
`prepareTelemetryCompanionArchive`; the corresponding hooks are
`useTelemetryCompanionPreparationStateQuery`,
`useTelemetryCompanionArchivePreparationQuery` and
`usePrepareTelemetryCompanionArchiveMutation`. Pass the captured `requestScope`
to each. Queries partition by Station and authority, discard unused cached data,
do not retain previous data and do not retry automatically. The mutation accepts
a UUIDv4 operation ID, submits it once, and invalidates scoped preparation reads
when settled. A lost reply requires reading that same operation's receipt,
not replaying the mutation. State includes the durable latest-operation ID and
observed lock presence; neither a lock nor a `pending` receipt proves liveness.
Strict receipt decoding requires `installationAuthority:false`; authenticated
archive bytes do not authorize installation or start services.
New servers include optional `payloadPrepared:true` only after materializing and
verifying the fixed companion file inventory and matching release source.
Older receipts may omit it; archive authentication alone does not establish that
companion files were prepared. The SDK refuses this field on a non-authenticated
receipt. Optional `qualifiedArchitectures` lists the profile declarations found
in authenticated prepared files; it is a hint for admission, not execution proof
or an installation permit.

Managed lifecycle reads use `fetchTelemetryCompanionManagedState`,
`fetchTelemetryCompanionInstallation` and `fetchTelemetryCompanionAction`, with
corresponding `useTelemetryCompanionManagedStateQuery`,
`useTelemetryCompanionInstallationQuery` and `useTelemetryCompanionActionQuery`
hooks. `installTelemetryCompanion` and `controlTelemetryCompanion` have matching
`useInstallTelemetryCompanionMutation` and `useControlTelemetryCompanionMutation`
hooks. All ten are SDK root exports. Pass the captured `requestScope`; reads and
mutation invalidation partition by Station and authority. Queries discard unused
cache data, refresh on mount and do not retry or retain previous data. Mutations
submit once without automatic retries and invalidate scoped reads when settled.
Recover a lost response by reading its operation ID.

The strict bounded decoders reject inconsistent installation/action identities
and runtime/storage relations. Completed receipts are historical; only current
managed state reports runtime and storage observations. The default read deadline
is 30 seconds, installation 650 seconds and control 200 seconds. Installation
retains `configuresSending:false`; neither lifecycle mutation grants personal
source access. No complete official profile has been issued; these source APIs
are not a qualified public release journey.

`fetchTelemetryCompanionProductTrends(apiBase, window, options?)` and
`useTelemetryCompanionProductTrendsQuery(apiBase, window, config?)` are separate
operator product-query root exports. The UTC `window` uses canonical ISO `from`
and exclusive `to`, at most 365 days apart. Pass captured `requestScope`; cache
keys include Station, authority and both bounds. The client bounds responses to
512 KiB, checks the exact returned window and rejects unknown fields or invalid
receiver aggregates with the contracts decoder. Queries do not automatically
retry or retain previous data. The result retains producer wall-clock time,
retention days and unknown delivery coverage. It grants no personal source access.

`fetchTelemetryCompanionProductIncidents(apiBase, window, options?)` and
`useTelemetryCompanionProductIncidentsQuery(apiBase, window, config?)` use the
same captured operator scope and canonical UTC bounds. Responses are limited to
1 MiB and 1,000 groups. `isProductTelemetryIncidents` in the product-telemetry
contract rejects extra fields, unsafe provenance, duplicate groups and
inconsistent observed/population counts. Reports contain public product
aggregates; they do not grant private analytics authority.

`createProductTelemetryIncidentDraft(report, groupId)` in that contract returns
local review text and a versioned group/window evidence reference, or `null` for
an invalid report or missing group. It performs no network request, publishing
or attachment authorization. Callers exporting a draft must first refresh its
evidence under current authority; a stored group ID is not an access grant.

`fetchTelemetryCompanionIncidentLinks(apiBase, groupId, window, options?)` and
`useTelemetryCompanionIncidentLinksQuery(apiBase, groupId, window, config?)`
read at most eight current references for a product group. Pass a captured
operator scope; the key includes group and UTC bounds. The strict decoder checks
canonical GitHub references, returned group identity and duplicate link IDs.

`mutateTelemetryCompanionIncidentLink` and
`useTelemetryCompanionIncidentLinkMutation` accept `TelemetryIncidentLinkMutation`:
`{ kind: 'link', operationId, groupId, window, issueUrl }` or
`{ kind: 'unlink', linkId, groupId, window }`. They submit once without automatic
retries, check the returned operation identity, and invalidate only the scoped
link queries. Keep the create operation ID and input unchanged after an uncertain
reply. A receipt with `state:'deleted'` is historical and must not recreate the
reference. Recovery/tombstone retention is 30 days; this API does not publish to
GitHub or authorize diagnostic attachments.

`@kontourai/station-sdk/secret-bindings` also exports
`listTelemetrySecretBindings(apiBase, options?)` and
`updateTelemetrySecretBindingGrant(apiBase, id, operation, input, options?)`.
The latter accepts `bind` or `unbind`, the exact destination grant and an
`expectedRevision`; it returns confirmed metadata, never key material. The
`/secret-bindings-query` subpath provides the corresponding
`useTelemetrySecretBindingsQuery` and `useTelemetrySecretBindingGrantMutation`
hooks. Pass the render-captured request scope: caches partition by API base and
authority key, and old responses cannot update a replacement authority. Existing
MCP consumer inputs and results retain their own separate client functions.
`bindOAuthClientSecret(apiBase, id, {integrationId, expectedRevision})` and
`unbindOAuthClientSecret` bind a shared binding as one remote integration's
OAuth client secret, with `useBindOAuthClientSecretMutation` and
`useUnbindOAuthClientSecretMutation` hooks. `getIntegrationSecretBindings`
returns the bound id as `oauthClientSecretBindingId`.

## Integration discovery

`useIntegrationQuery(id)` returns the saved tool server’s `revision`.
Pass that value as `expectedRevision` to `useSaveIntegrationMutation` when
editing a server. Send only the fields that changed. If another edit reached
Station first, the request fails with `tool-server-changed` (HTTP 409).
Read the latest settings before deciding which changes to keep.

`useReconnectIntegrationMutation` returns the redacted `IntegrationViewModel`
from the connection check and invalidates the integrations query. Inspect
`result.probe.ok`: a completed HTTP request can still report a failed discovery.
Successful `probe.tools` entries contain bounded raw action names, descriptions,
and category labels. The returned discovery is useful even when plugin-owned or
personal-account state is not persisted in the ordinary integration listing.
Metadata is for browsing; it grants no execution or credential authority.

Integration metadata also carries `origin` (`station`, `registry`, `plugin`,
`manual`, or `unavailable`), with source/version/location where recorded. This
identifies installation provenance, not a trust or approval verdict. Local
registry origin is bound to the saved execution definition; changed definitions
withhold stale provenance.

Call `useDiscoverIntegrationEventsMutation().mutateAsync({id, requestScope})`
to check a saved Streamable HTTP tool server’s event catalog as the Station
operator. The result carries `supported` and, when supported, bounded event
descriptors with names, optional titles and descriptions, delivery modes,
and schemas supplied by the server. The captured scope binds the
request to the current Station and authority. Older hosts return HTTP 404.

`usePollIntegrationEventsMutation().mutateAsync({id, input, requestScope})`
reads one page of a named event type through that same integration. Start
with `cursor: null` and pass the returned cursor to continue. Keep the name
and optional event arguments consistent when continuing. The response
reports whether more events remain and whether earlier events are unavailable.

`useStreamIntegrationEventsMutation().mutateAsync({id, input, requestScope, signal, receive})`
opens a bounded operator event stream and delivers typed frames to `receive`.
Use the caller's abort signal to stop it and the latest cursor to resume.

Programs can import `discoverIntegrationEvents`, `pollIntegrationEvents` and
`streamIntegrationEvents` from `@kontourai/station-sdk/client` to use the same
operator-scoped API outside React.

`useIntegrationAccountQuery(id, projectSlug?, requestScope?)` reads the account
summary. Pass the captured `ApiRequestScope` to partition account state by
Station and principal authority and refuse a request after that authority changes.
`useStartIntegrationOAuthMutation()` accepts `{id, projectSlug?, scopes?}` and
returns an `authorizationUrl`; `scopes` is the person's choice for that sign-in,
and an empty list requests the server's advertised scopes instead of the
integration default. `useFinishIntegrationOAuthMutation()` accepts
`{id, projectSlug?, callbackUrl}` for remote sign-in completion, evicts settled
mutation variables and refreshes account/integration queries. Existing endpoint
ownership checks still apply; a successful catalog install does not sign in.
Both mutations also accept `requestScope` in their input.
`useDisconnectIntegrationAccountMutation()` accepts `{id, projectSlug?, requestScope?}`,
disconnects the authenticated caller's selected account and refreshes account and
integration queries. It does not delete the integration or disconnect other people.


### Connected app data

`createConnectedAppResource({id, displayName, endpoint, uri})` from
`@kontourai/station-sdk/client` captures the current Station selection.
Construct it on pane mount. Discard it and its data when `isCurrent()`
becomes false. It requires a host with a current transport policy. Feature
detect this export for older hosts. See the [plugin example](../guides/plugins.md#read-a-personal-account-from-an-app).

- `status(signal?)` checks local configuration without reading the remote
  report. `read(signal?)` returns `{state: 'ready', text}` for valid JSON.
  Both can report `unsupported`, `forbidden`, `unconfigured`, `disabled`,
  `mismatch` or `sign-in`, and `preview-off` from a host released before
  Connected app data stopped being a Feature Preview (2026-12-21). A connected status is `connected`.
  A rejected operation does not establish a zero count.
- `connect()` provisions a missing source with operator authority only.
  It never replaces or re-enables an existing source. It can return a
  status or `{state: 'authorize', authorizationUrl}`. After approval,
  `finish(callbackUrl)` completes the existing personal sign-in and
  returns status. `disconnect()` clears this person's Station credentials.
  Revoke the upstream grant at the provider when necessary.
- Use one source per resource. Reads never accept request headers, arbitrary
  fetch paths or a caller-selected person. In-process apps share the host
  session. Use this only on a Station whose installed code you trust.

### Integration engine coverage

`IntegrationViewModel.engineCoverage` says, per external engine, whether
Station applies the untrusted-content permission to its calls to that server
(`station-gated`), the engine reaches the server itself (`engine-direct`), or
Station does not deliver it (`not-delivered`); older hosts omit it.
`trustReview` lists legacy trust settings waiting for a person; offer
`useDecideIntegrationTrustReviewMutation({ id, decision: "keep" | "reset" })`
only for an integration whose `trustReview` this host returned. It
invalidates the integrations queries.

## Session-group preview

`createCliSessionGroup`, `getCliSessionGroup`, `listCliSessionGroups`,
`runCliSessionGroup` and `cancelCliSessionGroup` are exported from
`@kontourai/station-sdk/client`. To continue listing the groups owned by the
current credential, pass the returned `nextGroupId` as `afterGroupId` when
`hasMore` is true.
The client checks the Station's `cliSessionGroups` capability before sending
a group request. The personal Station must also have the preview enabled.
`parseCliSessionGroupInput` validates a local plan before creation.
Use [the group projection](api.md#personal-session-group-preview) to inspect
the original member identities, dispatch limit, and observed completion.
When `completionIssue` is present, use its `seatIds` to identify completed
members whose results still need recording. A call to `getCliSessionGroup`
can repair the record without starting a session. Call `runCliSessionGroup`
to continue dispatch.
`syncCliSessionGroup` submits folded context to completed retained members
and checks the returned operation and run IDs. Request
`includeContextSync: true` to inspect the latest receipt with
`getCliSessionGroup` or `listCliSessionGroups`. A matching sync operation may
be replayed to observe its own receipt without another send.
Use `parseCliSessionGroupSyncInput` to validate a local sync plan before
sending it.

## Task remote delegations

`useTaskRemoteDelegationsQuery(taskId, taskCreatedAt, scope)` reads the
coordinator's retained attempts for the Task's lead. Pass the captured
Station request scope. The query refreshes every 15 seconds while mounted
and keys data by Station, authority and Task incarnation. A 404 returns
`null`. An available Task with no records returns an empty attempts list.
An accepted attempt can include `evidence.workspaceRevision` when the runner
verified the requested Git commit. The field identifies the resource, commit
and check time. `lookupDelegationAttempt` on the executing receiver can also
return `workspaceRevision` directly on an accepted prepared claim.
See [the recovery preview](../guides/delegation-attempt-claims.md#see-remote-work-on-the-task)
for the fields and limits.

## Integration capability status and Task write-back

The SDK root exports `fetchIntegrationStatus(apiBase, options?)` and
`useIntegrationStatusQuery(apiBase, config?)`, plus
`fetchTaskWriteBack(apiBase, taskId, options?)` and
`useTaskWriteBackQuery(apiBase, taskId, config?)`. Pass the captured
`requestScope`; queries partition by Station and authority, discard unused
cache data, refresh on mount, do not retain previous results, and do not retry
automatically. The Task query also partitions by Task ID and may be disabled
until the history is opened.

Set `includeGithubAuthentication: true` on either integration reader to request
`?include=github-authentication`; the query key separates this opt-in from the
legacy status read. The GitHub connection may carry bounded `authentication`
with `state`, Unix-millisecond `observedAt`, optional `account` and `scopes`.
Missing metadata on an older host stays missing. A preview-disabled 404 from a
Station released before the preview graduated preserves its typed
`StationHttpError.code`, `previewId`, `settingsPath` and enablement message; it
is not converted to a host-update instruction. Metadata needs the owning
Station’s operator. These
facts describe the machine CLI, not Project credentials or repository permissions.


Both readers validate the bounded response and reject malformed data. The
status reader throws `IntegrationStatusUnsupportedError` on an ordinary 404; the Task
reader's 404 can mean a refused or absent Task, or an older host. Neither
reader substitutes an empty or working result for a failure. These exports
require an SDK version and Station host containing them. See the
[API](api.md#integration-capability-status-and-task-write-back) for authority,
probe limits and outbound update requirements.

`reviewTrackerWrite(scope, taskId, input)` reviews one GitHub update on the
captured Station. Pass `{taskCreatedAt, action, comment}` with an empty
comment for actions that derive their own text. Show the destination, actor,
action, content and any blocked reason. Only after confirmation, submit the
same input with the returned `revision`. A blocked confirmation records a
skip. Refresh the history after an attempt, including a lost response.
Never retry a send automatically.

## Outside-client inventory and review

`useOutsideClientsQuery(requestScope)` reads the bound Station's pending
requests, grants and MCP URL. It distinguishes a guarded or older host from a
Station that requires operator sign-in. `useOutsideClientReviewMutation(requestScope)`
prepares a consent review with an exact request fingerprint or grant version
and digest. Project selections include the stable Project ID. The returned
review URL opens the passkey ceremony. `useOutsideClientReviewStatusQuery(requestScope, id)`
reads the decision through the same operator's session. See the
[outside-agent reference](outside-agent-oauth.md) for enablement and scope.

## Project tool library

`@kontourai/station-sdk/tool-library` exposes `ToolLibraryClient` with explicit
`apiBase`, optional principal pin, and request authority options. It provides
`useOwnToolAccess`, `useToolLibrary`, `useToolRequests`,
`useProjectAuthoredAgents`, and `useToolLibraryChange`.
`useAgentStewardshipSupport` says whether the Station keeps maintainers and
teams. Then use `useProjectAgentStewardship`, `useProjectAgentTeams` and
`changeAgentStewardship`, whose shapes are in
`@kontourai/station-contracts/agent-stewardship`.
`useAgentStationTools(client, slug, draft?)` reads what a new chat on an Agent
gets from its Station tools server (`AgentStationToolsView`), with an editor's
unsaved choices as `draft`; `null` means the Station cannot answer (it
predates the read or has no such Agent), so a caller hides the row rather
than showing a failure. `readAgentStationTools` is the same read without a
hook. Hosts supply a React Query
client; account-bound hosts pin the current principal. Queries partition the
request authority and supplied principal independently. Updating the principal
pin retires the previous person's cached results and keeps a late response in
its original partition. These readers disable inherited previous-data
placeholders, including a host's global `keepPreviousData` default. Hosts must
update the pin when the account changes; unpinned readers remain
authority-scoped. Queries refetch while mounted.
Callers must include `expectedActor` and, for
Project changes, the exact `projectId`; server authority remains decisive.

The owning shapes are `@kontourai/station-contracts/tool-library`. Catalog
responses contain descriptions, recorded provenance and recorded action metadata, never
commands, environment variables or credential material. Personal tool accounts work with the managed Station engine. Claude Code and
Codex support remote HTTP/SSE sources through Station’s session-scoped OAuth
proxy; other external engines report these sources as unsupported. Installation, Project
policy and personal account connection remain distinct operations. See the
[Agent guide](../guides/agent-configuration.md#shared-projects) and
[API reference](api.md#project-tool-library).

## Agent development entry

**Template API change.** The SDK removed `useAgentTemplatesQuery` and
`AgentTemplate` along with the Coding Assistant, Research Agent and Chat
presets. For saved templates, use `useTemplatesQuery('agent')`. The
[template route](../../src-server/routes/agents/templates.ts) matches
`GET /api/templates?type=agent` against the stored type exactly. It returns
an empty list when nothing matches. Omit `type` to list all stored templates.
Read `name` and `config` from the [saved record](../../packages/contracts/src/layout.ts)
instead of the former preset fields `label` and `form`. Existing Agents and
conversations need no migration.

`@kontourai/station-sdk/agent` is the React-free Agent authoring and execution
entry. The SDK root and owning UI subpaths remain the plug-in UI surface;
`/client` remains the broader React-free Station API entry. See
[Agent development](../guides/agent-development.md) for the complete journey and
[ADR 0021](../adr/0021-separate-plugin-and-agent-sdk-surfaces.md) for the boundary.
This source addition requires a published version that exports `/agent`.

| Group | Exports |
| --- | --- |
| Authoring and addressing | `AgentSpec`, `AgentId`, `agentId`, `STATION_AGENT_ID`, `ExecutionTarget`, `ExecutionAgentRef`, `executionProfileAgentId`, `executionBindingAgentId`, `environmentId`, `ClientRequestOptions` |
| Catalog and definitions | `fetchAgentCatalog`, `getAgent`, `createAgentDetailed`, `updateAgentRaw`, `deleteAgentRaw` |
| Foreground execution | `sendExecutionMessage`, `continueExecutionMessage`, `handoffExecutionMessage`, `getConversationHandoffStatus` |
| Durable delegation | `discoverDelegationOptions`, `delegateTask`, `observeDelegatedTask`, `observeDelegatedTaskEvents`, `continueDelegatedTask`, `listDelegatedTasks`, `lookupDelegationAttempt` |
| Decisions and interruption | `respondToDelegatedTaskRequest`, `interruptDelegatedTask`, `respondToRequest`, `interruptTurn` |
| Session observation | `getOrchestrationSession`, `getOrchestrationSessionDetailWindow`, `getOrchestrationSessionEventPage`, `getOrchestrationSessionEventWindow`, `getOrchestrationConversationEventWindow`, `getConversationUsageTree` |
| Outputs | `listSessionOutputs`, `inspectSessionOutput` and their contract types. An inspection has the content the agent delivered; `folderFile` says whether the chat's folder still has that file, and `keptRef` names the chat's copy. A `SessionOutputsRequestError` with status 503 means that Station has no copy and could not read the file; its `code` is `session-output-changed` when the file was changed, moved or deleted since the agent delivered it, and `session-output-folder-gone` when the chat's folder is gone |
| Failure handling | Canonical HTTP/authority errors, `ChatHttpError`, `ForegroundMessageIndeterminateError`, `DelegationApiError`, `SessionOutputsRequestError` |

When the receiver reports the initial provider turn, `delegateTask` exposes
its ID as `DelegatedTaskHandle.turnId`. Match it to the `turn.completed`
event for that Task and Session in `observeDelegatedTaskEvents`. A later
turn can change the latest answer. The caller's `clientTurnId` identifies
the request and cannot substitute for a missing provider turn ID.
For prepared peer work, see [the revision check and its limits](../design/remote-execution-preparation.md#review-a-published-commit-on-a-paired-station).

When `observeDelegatedTask` reports `pendingRequest.singleCallApproval: true`,
offer approval for the current call only.

These are explicit re-exports of the existing clients, with unchanged arguments,
return values, and errors. Every operation receives an explicit `apiBase` and
per-call authority options. The [entry source](../../packages/sdk/src/agent/index.ts)
owns the exact export list; operation documentation below and the
[Session API](session-api.md) own behavior details. There is no automatic create
retry, credential singleton, engine loop, or new Agent definition schema.

---

Pass `stagedHandoff` to `handoffExecutionMessage` to submit the first message
of a staged Agent change. Include the source Session ID, the approved
`continue-from-history` policy and the target's `expectedEngine`. The SDK sends
this to a separate route. A receiver without that route returns 404, and the
SDK makes no second request. The [Session API](session-api.md#send-a-staged-agent-change)
describes admission, context and retry behavior.

## Setup

The React-free `/client` entry exports
`listConversationDiscovery(apiBase, query?, options?)` for an owner-scoped
page of chat summaries. `query` accepts `agent`, `source` (`runtime` or
`store`), `inboxState` (`open` or `settled`), `limit` (1–50, default
10) and `cursor`. Pass the returned `nextCursor` with the same filters.
`ConversationDiscoveryPage` includes `items`, `sources`, `coverage`,
`hasMore` and `currentChat` (null outside a calling chat). The `canRead`
and `canSettle` fields describe separate permissions at listing time.
Older hosts that ignore `view=discovery` return an incompatible inventory,
which the client rejects. See [chat discovery](../guides/self-configuring-agent.md#reading-a-referenced-conversation)
for transcript access.

For the personal Inbox, `listConversationReviewPage(apiBase, { cursor, limit }, options?)`
returns open private chats across Projects. Its `ConversationReviewItem`
contains only `id`, `title`, `updatedAt` and optional `projectSlug`.
Only request it when `canReview` is true. A Station Control credential cannot
use this view. Each page rechecks the person.

The React-free `/client` entry supports chat discovery with
`listConversationInventory(apiBase, {source: 'runtime', limit, cursor})`.
Follow `nextCursor` for that source. If `fileHistoryAvailable` is true,
start a separate `{source: 'store', excludeRuntime: true}` traversal. Keep
paging through empty pages that carry a cursor. Older hosts can ignore the
selector and omit the flag. Keep the default mixed view for recent history.

For a single cursor across both sources, use `listChatInventory(apiBase,
{cursor, limit})` or `useConversationInventoryQuery({source: 'history'})`.
Use `source: 'runtime'` for recorded chats only. The hook deduplicates by
conversation ID, keeps each Station and access scope separate, and reports
`partial` when the host cannot establish coverage. `hasMore` means there is
a page to request with `loadMore()`. The default query keeps the recent mix.

Use `resolveChatOpen(apiBase, conversationId, options?)` to resolve the current
execution and caller access through the same response parser as the UI. A
Station lookup miss returns null. Check the resolution status before using
the current Session. `renameChat(apiBase, agentSlug, conversationId, title, options?)`
uses the paired person's title route and returns only the resulting title.
An empty title clears a manual name.

Use `readConversation(apiBase, conversationId, query?, options?)` for compact,
paginated conversation history. `query` accepts `cursor`, `aroundMessageId`,
`from` (`'start'` or `'end'`, the newest page first) and `limit`. Its `ConversationReadPage` contract preserves message Session/model
attribution and optional versioned continuity provenance. Provider handoffs
remain one Conversation with linked execution Sessions; explicit fork ancestry
is separate. Missing or unavailable provenance means unknown. Parent references
do not grant read access. See the [Session API](session-api.md) for continuity
and authorization limits. This export requires a published version containing it.

`forkConversation(sourceAgent, sourceConversationId, targetAgent, options?)`, as
the package root exports it (it resolves the Station itself; the React-free
`/client` entry's version takes a leading `apiBase`), accepts
`options.relation: 'side-chat'` to record the fork as a side chat of
its source, and its result then carries `relation`. A host accepts the marker
only on a person's own request. A host from before side chats graduated on
2026-12-21 also refuses it while its `side-chats` Feature Preview is off (its
catalog lists that preview as off), and an older host refuses the unknown
field. A side chat of a side chat and a 51st on
one conversation are refused with
`CONVERSATION_FORK_REFUSAL_CODES.sideChatOfSideChat` and `.sideChatLimit`, and
a side chat into another Project than its source's with `.sideChatOtherProject`.
`fetchConversationById(conversationId, apiBase?)` returns the conversation's
`forkProvenance`, so a client can ask what a conversation is and which chat it
came from. The marker comes back as `relation` on a conversation list row and in
the conversation point read. `read_conversation` and every other read never
carry the marker (its provenance still names a side chat's parent). A side chat's
fact, in a list or a point read, carries the turn it branched from
(`branchPointTurnId`) but not the answering Session (`sourceSessionId`); no
reader of a side chat's fact uses it, and an inventory read never loads a fork's
saved snapshot.

`listWorkClaims(apiBase, options?)` reads the active work claims of the
Sessions the requester may read (`GET /api/orchestration/work-claims`, a
person's read; agents read claims through Station Control). Each entry is a
`WorkClaimView` from `@kontourai/station-contracts/work-claims`; an entry the
contract cannot parse fails the read rather than being dropped. A Station
older than the route answers 404. This export requires a published version
containing it.

`fetchSSE` accepts `initialLastEventId` for a replacement stream. It sends that
cursor as `Last-Event-ID` on the first request and continues updating the cursor
from accepted SSE frames during transport retries. Callers should provide the
last event they applied for the same server authority.
A `station:reconnect` frame (`SSE_PLANNED_RECONNECT_EVENT` in
`@kontourai/station-contracts/http`) announces that the server is ending the
stream on purpose. It is not passed to `onMessage`; when the stream then ends,
`fetchSSE` calls neither `onError` nor `onRetry`, waits the frame's `afterMs`
(at most 10 seconds) and reconnects from the same cursor, with its backoff
untouched.
Browser visibility, focus and online signals can shorten a transient backoff
once its minimum wait has elapsed. Those signals are coalesced per wait and
spread reconnects by 100–999 ms, within the existing retry deadline. Explicit
`retry()` and cancellation remain immediate; cursor and authorization handling
are unchanged. Leaving the page aborts the stream unless the browser is
preserving it in the back-forward cache. When a stream or retry wait settles,
the SDK removes its listeners from the host targets where it registered them.
A browser stream needs a window that supports page lifecycle events. The SDK
stops before reconnecting if that window has retired.
A stream opening has a 30-second deadline until response headers arrive,
including credential resolution. `timeoutMs` changes that opening deadline;
`null` or `0` explicitly disables it. The deadline stops at headers, so it never
limits the lifetime of a healthy response body. An abandoned opening settles
without waiting for a transport that ignores cancellation; a late response is
cancelled and cannot deliver frames. `restart()` also cancels the current reader
and retains the accepted replay cursor.
Streams reconnect after 75 seconds without body bytes by default. Station's
common event streams use a 30-second keepalive; Task rooms and direct-chat streams
use 15 seconds, and Shared Project rooms use a 20-second heartbeat. Other stream
contracts may differ. These are configured cadences, not delivery guarantees.
`stallTimeoutMs` overrides the deadline;
`null` explicitly disables it for a server without heartbeats. Any bytes count,
including comments. Hidden pages defer the check until visible, focus or online
signals; this is transport recovery, not physical-device qualification.

A host can free the browser's connections while its page is not in use:
`setSseRelease('all')` closes every open `fetchSSE` stream,
`setSseRelease('secondary')` keeps the ones opened with `primary: true`, and
`setSseRelease('none')` reconnects each at once from its last accepted event.
A released stream reports a `StationStreamReleasedError` to `onError`, then
calls `onRetry` when it resumes. All of these come from
`@kontourai/station-sdk/client`. Station's web app uses them for
[hidden tabs](../adr/0018-sse-is-the-realtime-transport-because-resume-rides-last-event-id.md).

A credential resolver (`setClientCredentialResolver`) can return callbacks that
say what a refusal means. The SDK calls at most one per response, and none for a
public request (`authentication: 'omit'`).

| Callback | Called for | What it tells the host |
| --- | --- | --- |
| `onUnauthorized` | 401 | The Station rejected this credential |
| `onAccountUnauthorized` | a 401 or `authentication_rate_limited` the Station marks as the account's (its `account_authentication_*` code, or the `X-Station-Authentication-Failure: account` header a session that ended mid-request carries) | Only the account session ended; the credential still stands |
| `onAccessUnsettled` | 429 `authentication_rate_limited`, or 409 `written_for_somebody_else` | It is open whether this person still has access. Ask again before removing anything |

The resolver can also return `writtenFor`, the person this Station last confirmed
to the host. Every write to that Station then names them, and the Station refuses
it once somebody else is signed in.

An ordinary rate limit, an outage and a 503 call none of them. `isAccountRefusal(error)`
answers the same question for an error already thrown. A `fetchSSE` stream stops
at a 401 or 403 until `retry()` or `notifyCredentialChanged(url)`; when only the
account session ended it keeps retrying, and `notifyCredentialChanged` makes it
try at once.

`isProjectRoomAccessError(error)` is `true` for a 401 or 403 that refuses a
Project room read — except one the Station marks as the account session's alone.
An ended account session therefore keeps the room on screen (the person signs in
again), while a revoked browser or a lost membership replaces it.

`applyACPStatusEvent(queryClient, payload, scope)` compares an ACP snapshot with
the last applied status for `scope.apiBase` and `scope.authorityKey`. An unchanged
reconnect does not refresh readiness queries. A changed snapshot invalidates
Agents, the model-picker catalog and system status, even when the change was
missed offline. It also refreshes cached connection lists, details and the
engines catalog, plus ACP connections, unregistered connections and the registry,
using `refetchType: 'all'`. Credential-usage queries are excluded.
The first snapshot uses cached server status as its baseline when available;
an absent or evicted baseline conservatively refreshes those queries. Invalid payloads and expired
authority have no effect. All status fields are compared.

ACP connection and probe status can report `slow` after one deadline miss
while the engine was still running. `deadlineMissStreak` counts consecutive
misses. `lastProbeDurationMs` measures the latest check before process cleanup
and is absent until a check has run.

`updateACPConnection(id, updates)` keeps saved launch arguments if `args` is
absent or empty. A nonempty array replaces them, and
`argsClearRequested: true` clears them.

An ACP connection can report `stationApprovalRequests: true` when the host
supports applying chat approval modes to the engine's ACP permission requests.
This covers Antigravity and other ACP engines using the standard permission
callback. Older hosts omit the field.

`useOrchestrationSessionsQuery(config?, requestScope?)` shares one list cache
per API base and authority. SSE invalidates it promptly, while a 60-second
safety poll remains active even after the stream catches up. Peer delegation
reconciliation is still started by the list GET without blocking its response;
a quiet peer change can take two ticks (about 120 seconds, plus request and
reconciliation time) to appear while foreground polling runs. The first GET
starts reconciliation and may return the old snapshot; the next reads its result.
Passing `null`
for `requestScope` refuses ambient host authority and uses an unavailable cache
partition. `useBoardRecentWorkQuery(undefined)` uses this refusal: it shows no
host rows, and manual `refetch()` returns `StationRequestAuthorityError`.

The session collections observed by `useOrchestrationSessionsQuery` and personal
boards retain row identity by thread ID when only `answerability.observedAt` and
`childWork.children.observedAt` change. A reused row keeps an earlier genuine
observation time for the same verdict and observer. Changes to the verdict,
observer or any work facts replace the row and expose the new observation.
This client cache policy leaves server read-time observations unchanged and does
not replace dispatch authorization. Fetching session summaries directly still
returns the latest server timestamps.

`config.select` narrows one observer to a value derived from the shared rows,
such as a count or a lookup. The selection is deep-shared, so the observer
re-renders only when the selection changes, not on every list read while a
session runs. It does not change the read, its freshness or its cache entry.
Return plain objects and arrays (a `Map` is never shared) and keep `select`
stable across renders.

`useOrchestrationSessionActivityQuery(threadId, apiBase?, config?)` reads only
one newest turn through the bounded session event-window endpoint. It has a
separate cache by API base and Session, does not paginate older history, and
forwards cancellation when the final active observer leaves. Running child
rows poll this window for their own latest reported tool; full-history usage
accounting is loaded only on expansion. A new turn clears the previous tool
name. The window's server-reported `latestTool` remains available when transcript
caps omit its start event. An explicit `null` clears activity; only older
responses without the field fall back to their loaded events. A missing tool
report remains absent.

`useSessionLiveContinuityQuery(threadId, apiBase?, config?)` reads what a
live Session's engine declared it can do natively (`SessionLiveContinuity`:
`live`, `rewind`, `fork`); a host without the read answers nothing offered.
`useRewindSessionToTurnMutation(apiBase?, requestScope?)` and
`rewindOrchestrationSessionToTurn({ threadId, turnId })` rewind that engine's
context in place to before a turn and answer the typed
`SessionRewindOutcome`; a host without the route answers `refused`
`unsupported`. See the
[session API](session-api.md#engine-continuity-and-rewind-sessionsthreadidcontinuity-rewind).

Trusted plugin Workspace Panes are wrapped in the canonical `SDKProvider` graph
by the host, on both direct routes and placed Pane hosts. No plugin-side mock
provider is required. Project identity comes from the server-issued Pane
occurrence, not ambient navigation or a parsed URL.

The host binds plugin header attribution to each provider boundary. It never
installs whichever plugin rendered last as global request identity. Header
attribution is not an authorization grant. `useSDK()` exposes that bound
identity; the pure `getPluginHeaders` utility is available on the existing
`@kontourai/station-sdk/client` entry. Legacy imperative calls without a bound
identity remain unqualified.

`LayoutProvider` is a compatibility wrapper over the supplied SDK context. It
does not infer Agent prefixes or select a default Agent. Layout-global actions
and default-Agent migration remain separately tracked by #1372.

```tsx
// Core app wraps your plugin automatically:
<SDKProvider value={sdkContextValue}>
  <YourPlugin />
</SDKProvider>
```

```tsx
// Compatibility wrapper for an explicitly supplied legacy context:
<LayoutProvider sdk={sdkContextValue} layout={layoutConfig}>
  <YourWorkspacePlugin />
</LayoutProvider>
```

---

## Account-recovery allowance preference

`useSetCredentialRecoveryAutomaticPolicyMutation` forwards optional
`allowancePreference: { windowId, minimumRemainingPercent }` to the existing
credential-recovery policy endpoint. Omit the field to preserve the saved
preference, or pass `null` to clear it. The mutation does not enroll accounts,
probe quota by itself, apply credentials, or prove a recovery succeeded. See
[the policy and evidence boundaries](../guides/connections.md#prefer-allowance-that-expires-sooner-during-account-recovery).

Session recovery projections may include `admission: { state: "blocked", reason, retryAt? }` while automatic recovery is paused. This runtime status does not change the durable intent outcome. The bounded reasons distinguish an unavailable scan from indeterminate reconciliation; `retryAt`, when present, is the next admission check rather than a provider reset.

## Out-of-line event content

The `@kontourai/station-sdk/runtime-event-content` subpath reads the value
behind a runtime event's out-of-line content reference
([design](../design/event-content-spill.md)). `fetchRuntimeEventContent`
calls `GET /api/orchestration/sessions/:threadId/content/:ref` and returns the
raw body with its kind and size (`maxChars` returns a prefix marked
incomplete). `loadRuntimeEventContent` loads every reference in a stored
event, rejects if any body is incomplete, and returns the resolved event with
its `viewedContentDigest`; `computeViewedContentDigest` computes that digest
with WebCrypto. `loadApprovalContent` fetches a request's content binding
(the request and the tool calls it gates, as the server defines them), loads
every reference in it, checks the server's digest against its own, and
returns the digest to send. Allowing a request with `spilledContent`
requires the digest on `respondToRequest`. `useApprovalContentQuery` and
`useRuntimeEventContentQuery` are the React Query hooks; a host Query Client
is required. The client functions are also exported from
`@kontourai/station-sdk/client`.

## Credential-profile device-code login

The `@kontourai/station-sdk/device-code-login` subpath exports
`useEngineLoginProfilesQuery(connectionId, requestScope)`,
`useDeviceCodeLoginQuery(target, enabled)`, `useStartDeviceCodeLoginMutation()`
and `useCancelDeviceCodeLoginMutation()`. A target contains `connectionId`,
`profileRef` and an explicit `requestScope` (`apiBase`, `authorityKey`). Hooks
use the authenticated transport and partition status by that authority and
profile. A host Query Client and a matching current SDK transport authority
are required.

`useEngineLoginProfilesQuery` returns `EngineLoginProfiles`: profile references,
optional display labels, authentication states and observed device-code support.
It uses the dedicated sign-in read, never the credential-management or manual
enrolment endpoints. Its cache is partitioned by current request authority;
failed reads stay visible and are not retried automatically. `EngineLoginProfiles`
is exported from the same subpath.
The profile-index hook and DTO are available in repository source and
scheduled for the next minor package release.

The status query treats an absent login as `null` and polls every two seconds
only while starting, awaiting approval or verifying. Mutations are never
retried automatically; after settlement they re-read status so an indeterminate
request does not imply that nothing started. `DeviceCodeLoginRefusal` preserves
the server's message, named outcome when present and HTTP status. Verification
links must use HTTPS without embedded credentials. The device's `engine:login`
grant is required by the server; hosts should observe current authority before
offering the action. See [profile sign-in](../guides/connections.md#sign-an-engine-profile-in-from-a-device).

## Hooks

### Session Goal controls

`@kontourai/station-sdk/session-goals` exposes `useSessionGoalQuery` and
`useSessionGoalMutation` for one exact Session and captured `ApiRequestScope`.
`@kontourai/station-sdk/client/session-goals` provides the React-free
`readSessionGoal(apiBase, sessionId, options)` and
`controlSessionGoal(apiBase, sessionId, command, options)` clients.

The hooks partition reads by Station origin, authority and Session, reauthorize
on mount and withhold prior payload during refresh. Mutation retries are off.
Read capability operations before offering a control; do not choose behavior by
engine name. An older host's 404 is unsupported rather than an empty Goal.
An `indeterminate` command may have applied: refresh and inspect before another
explicit operation. Reads do not start or resume an engine.

Session goals currently support Codex inspection,
paused-objective saves, pause and clear, and Muse (`muse serve`) inspection,
pause and clear. Resume and Station-managed objective execution remain
unavailable. Goal accounting fields are optional: render only the figures
present, and hide the budget input when the capability's `tokenBudget` is
`unsupported`. Goal usage is engine-reported and is not a billing
statement or proof that the requested outcome was achieved.

Use hooks inside the host's React provider tree. Query hooks return a React
Query result, with values in `data` and separate loading/error state; they do
not return the data array itself. A hook being exported also does not prove
that the default Station host supplies its optional context.

### Task mutations

Successful Task creation refreshes all Task lists, including project and
connection-scoped lists. Status and dispatch mutations also refresh the changed
Task's record, graph and claim. Reference mutations refresh those surfaces and
the Task's answer and user-input references. Other Tasks' detail caches and
unrelated domains remain unchanged; a failed mutation does not invalidate them.


`@kontourai/station-sdk/task-relationships` exports
`useTaskChildrenQuery`, `useTaskWorkChatsQuery`,
`useTaskHistoryQuery`, `useCreateTaskChildMutation`, `useSetTaskParentMutation`,
`useSetTaskWorkChatMutation` and `useRemoveTaskHistoryTextsMutation`. The React-free client subpath
`@kontourai/station-sdk/client/task-relationships` exports
`fetchTaskChildren`, `fetchTaskWorkChats`, `fetchTaskWorkChat`, `fetchTaskHistory`,
`createTaskChild`, `setTaskParent`, `setTaskWorkChat` and `removeTaskHistoryTexts`. Clients require explicit `requestScope`; hooks additionally
require a current-authority predicate. Query keys include host, authority, Task
ID and creation timestamp. Late responses after authority retirement reject the
waiting caller and do not update relationship caches.

Relationship clients cap the response body at 2 MiB before parsing and reject malformed
or oversized relationship DTOs.

Preserve operation ID, Task incarnation, expected revision and full payload
when retrying an uncertain mutation. Detach uses `parent: null`; unlink uses
`linked: false`. A work-chat listing returns `chats` containing canonical
`conversationId` and `revision` for the next explicit unlink.
For an authorized known Conversation candidate, `fetchTaskWorkChat` returns its
current revision, including a previous unlink tombstone, for an explicit relink. Open that canonical
Conversation through the chat inbox's existing open resolver; linking does not
start an Agent or create a subtask. Reparent invalidates the child and both old
and new parent relationship queries, plus affected Task detail/graph and Task
lists. Work-chat changes invalidate that Task's scoped work-chat list and Task
lists; independent room-request mutations also invalidate Task lists. Runtime
must mount the dedicated relationship factory with current authority adapters
before these APIs are available.


### Resuming an ended Task

`@kontourai/station-sdk/task-resume` exports `taskResumeHostSupport(apiBase)`,
`readTaskResumeView(taskId, options)` and `resumeTask(taskId, request,
options)` for `GET` and `POST /api/tasks/:taskId/resume` (#4554). Both calls ask
the host's handshake first: a host without the `taskResume` flag (older, or a
hosted deployment) throws `TaskResumeError` with `code: 'unsupported'` and a
message that names updating Station as one remedy, and no resume request is
sent. A host refusal throws `TaskResumeError` with its `task_resume_*` code.
Only the Station operator in person can resume; the host decides who is asking.
If the capability handshake cannot be read, the client refuses with
`task_resume_unavailable` before sending a resume request.
Retry an uncertain resume with the same `resumeId` and inputs: the host answers
the stored record with `replayed: true` and the Task as it is now. Resuming
starts nothing; dispatch the Task separately.
The root `dispatchTask({ taskId, dispatch?, apiBase?, requestScope? })` and
`useDispatchTaskMutation` accept the captured request scope. A dispatch following
resume confirmation passes the same scope as resume: a changed account or
connection refuses dispatch rather than adopting the new ambient credential.

## Review a paired chat checkpoint

Check `readConversationStationHandoffCapability(apiBase, 'checkpoint')`
before calling `reviewConversationStationCheckpoint`. Use the same
idempotency key and target selection for review and handoff. Show the patch
locally. Only after approval pass its digest as `checkpointDigest` to
`handoffConversationToStation`. Preserve that key and digest across an
uncertain response. The [picker](../design/chat-composer.md#continuing-a-chat-on-a-paired-station)
keeps raw patch text out of its retry record.

## Shared Project room

`@kontourai/station-sdk/project-rooms` provides `useProjectRoom` and the
React-free clients in `packages/sdk/src/client/project-rooms.ts`. Every call
requires an explicit `ApiRequestScope`; discovery also requires the local
Project ID. These calls use the SDK's authenticated HTTP and fetch-SSE
transport. They never select an ambient operator connection.

For [personal standby setup](../guides/home-transfer-controller.md#start-from-the-project-room),
`readRoomStandbySetup(scope, slug, projectId, signal)` returns the local phase
or `null` when unavailable or refused. `changeRoomStandbySetup(scope, slug, projectId, action)`
accepts `allow` or `cancel` on the standby and `check` or `start` on the source.
Show the reviewed destination and obtain confirmation before using its ticket.
Background copying leaves the current server writable while disconnected.
Only an explicit `move` with a fresh `moveTicket` can transfer writes. A
`manualMove: true` discovery hint identifies this mode.
After an uncertain response read status again before offering another action.

Pass `true` as the last argument to
`discoverProjectRoom(scope, slug, projectId, signal, channelId, true)` to ask
for optional `continuity` metadata. An older server or a room without a
personal mirror omits it. A source reports its intended destination. An active
target reports its own identity. Verify both ends using separate, current
device authorities before switching. A response supplies neither a URL nor
a credential. See [Follow a room](../guides/home-transfer-controller.md#follow-a-room-on-this-device).

Discovery reads an existing shared room, authenticated actor, capabilities,
note, and presence. It does not create a room. `room.unprovisioned` identifies
only the specific room-not-found response, and `room.projectMissing` a Project
this Station does not have (`project_room_project_not_found`, also read by
`useProjectRoomChannels`, which keeps `unsupported` for a bare 404); `room.initialize.mutate()` explicitly
opens the room using the expected local Project ID. Access denial remains a
separate state. Message and note writes pin the discovered room, Project, and
actor with server guards. History is ordered by sequence in 25-message windows.
The newest live window rolls within the 500-message span. Ordinary refetch
reads that range in bounded 25-message spans and pages earlier from its
actual start. The Room keeps recently departed rows through its retained
history reader. A contiguous live rollover does not start a history request.
The hook follows forward continuations when the server's byte limit splits a
window, then loads older windows; it retains up to 20 windows.
`useProjectRoomRetainedHistory` re-reads the rows a caller still shows from
windows the room has moved past, each time the room is invalidated, so an edit,
delete or reaction reaches them too. It reads at most
`PROJECT_ROOM_RETAINED_REREAD_MESSAGES` (500) below the live windows; a caller
retires kept rows older than that instead of showing them stale.
`useProjectRoomHistorySpan` reads one span right away: give it the rows that
just left the live windows, so a history read cancelled as the tail moved
does not leave them stale until the next event. Every history result (each
live window page, the retained re-read and the span read) carries `readSeq`,
one order taken when its read started across all three; keep, per message,
the `readSeq` that last set it, and never let a lower one replace it, so a
slow earlier response cannot bring back text a later read replaced. Named `changed` events
invalidate queries, `presence` updates participants, and `revoked` or terminal
401/403 stops the stream and clears retained query content. Cache identities
include the API authority, local Project ID, and room ID for history.

`room.react`, `room.edit` and `room.remove` set the caller's reaction and edit
or delete the caller's own message (`reactToProjectRoomMessage`,
`editProjectRoomMessage`, `deleteProjectRoomMessage`). Each takes a `target` of
the room guards plus `messageId` and re-reads the room when it settles, since
none of them moves `lastSeq`. `uploadProjectRoomAttachments` stores files for the
next message and `fetchProjectRoomAttachment` reads one back.
`readProjectRoomMessageActionsCapability(apiBase)` reports the
`projectRoomMessageActions` handshake flag; offer these actions only when it is
true, because an older host answers 404.

On a host with the `projectRoomLive` flag (#4798), every room hook of a
Project on one Station and authority shares one live connection
(`GET /api/projects/:slug/rooms/live`), reopened once when the set of rooms
changes. A dropped connection keeps the room and its content, and reconnects.
A refused one (401/403) makes each room read itself again: a room that is
refused too stops, and one that can still be read tries the connection once
more. When that read gets no answer, the room asks again, after a second at
first and at most every minute. A room refused for another reason (an ended
account session, a Project that is gone) keeps that error through an outage
until a read succeeds. Instead of re-reading history on each change, `useProjectRoom` merges
an `append` into the newest window and an `update` into every window or kept
row that holds the message, each merge taking the next `readSeq`. A message
past the next sequence is first backfilled from history (`after` the last
sequence the stream delivered); an `update` whose activity range does not start
where the cache is, a `resync`, or any (re)connection re-reads the room once.
The hook takes the stream's position only after that read succeeds; while it
has failed, the next frame re-reads the room instead of trusting the frames
in between. A history read that started before a merge keeps the merged rows
in the cache and in the result its caller awaits. The hook remembers its last
500 merged rows; a read that outlives a forgotten one is read again, up to
three times, and otherwise fails with the cache left as it was.
The newest window always reads as far as its cached rows reach, so a window
that merges or a re-read widened stays that wide on every later read.
A hook that joins a connection already open starts from where the room stands
on it, so a gap after that is still backfilled.
Acknowledged sends, reactions, edits and deletes merge their returned message
while the stream is connected. The hook also returns `lastSeq` (the live
sequence), `typing` (other people), `agents` (the room's newest Agent request
records, see `workingProjectRoomAgents`) and `notifyTyping(active)`, which
sends at most one typing signal every three seconds and stops after four idle
seconds, on send, and on unmount. Presence joins once and lasts while the
stream is open. `useProjectRoomLiveIndex(scope, slug, channelIds, enabled,
onActivity?)` reads typing and Agent activity for many channels over the same
connection, for a sidebar, and calls `onActivity(channelId)` on each change
and each time the connection announces the channel.
`useProjectRoomMembers` lists the people a message may mention, with current
names. Without the flag the hook keeps the per-room `/events` stream.

On a host with that flag, the embeddable `ProjectRoom` UI shows reaction pills
under each message (a tap toggles yours; who reacted is a tooltip, or a long
press or **Who reacted** on touch), a quick picker of recent emoji with search,
**Edit** and **Delete** on your own messages (↑ in an empty composer edits your
last one; Delete asks first), and files dropped, pasted or attached in the
composer.

The embeddable `ProjectRoom` UI retains an immutable message intent in browser
session storage before sending, per channel. Until it is confirmed, the message waits in the
conversation; a lost acknowledgement or reload offers an explicit retry of that
exact payload and UUID and never resends automatically. A retry of a message
since edited or deleted is acknowledged with its current revision (its
tombstone once deleted), which the client accepts. The retained intent
settles once room history shows a message with its intent ID. The unsent draft
(text, reply target and Agent recipient) is kept per channel, and an open
thread keeps its own, in the same tab's
session storage, keyed by the confirmed person and by the shell's reload
partition rather than its per-reload authority epoch. Until the Station confirms
who is there, a draft stays in the page's memory and is saved once it does. The
channel on screen is remembered per reload partition, so a reload returns to it.
A host can own the channel through the route instead
(`routeChannel` and `onRouteChannel`), and the open thread (`thread`): replies
whose `replyTo` chain reaches a loaded message then sit in that message's
thread, and every send or Agent ask from the open thread replies to its root. A
thread whose root is older than the loaded history pages back to it, up to
`PROJECT_ROOM_HISTORY_MAX_PAGES` windows of 25 messages. `screen` gives a
phone's full-screen bar. The full channel marks itself read through the newest
message of a history read that succeeded, while it is on screen; a held or
failed read, or an open thread, marks nothing. Messages, `@agent` asks and
retained Agent requests are addressed to the channel on screen; a restored recipient must still be an available
Agent, shown under its current catalog name. While an Agent request is
unsettled, Ask is disabled and shows which Agent it is waiting for; ordinary
messages still send. A new `@agent` ask never reuses a retained Agent intent,
which only an explicit retry sends, and its acknowledgement clears the draft
only if the draft is unchanged since that ask. A retained request that never got
a handle can be abandoned after a confirmation; the current draft is kept and
the original may already have run. Changing Project, discovered actor or reload partition
retires the prior drafts and channel selection; changing authority retires every
channel's retained send.
Shared notes use revision compare-and-swap and preserve a conflicting draft for
comparison. With both discussion and execution capabilities, Bring an Agent
selects from the current scoped catalog's available Agents. `useProjectRoomAgent`
and the React-free `projectRoomAgentRequest` client use the same explicit request
scope. The UI retains the exact guarded Agent intent before requesting execution;
a lost acknowledgement offers only an explicit exact retry. Once a handle is known,
Inspect request reads its state and Check answer explicitly reconciles and publishes a
completed answer; Cancel Agent request fences later publication. After an explicit Agent
request, the runtime registers a bounded in-memory completion observer for the original
requester. It probes once at registration and responds to terminal orchestration events,
refreshing current authority before reconciling the exact captured Session and turn. The
observer retains at most 128 requests for ten minutes each; expiry, authority loss,
failure or restart ends observation. Check answer remains explicit recovery and can
rearm observation with fresh execution authority. Neither observation nor reconciliation
launches the Agent again. Inspect request is read-only; the UI refreshes it when the
Room checkpoint changes. There is no browser answer-polling loop or implicit
cancellation on unmount. Handles exclude private Session and execution correlation IDs.
Authority or capability loss retires the retained browser request. Direct Agent
conversations remain in the dock; Room requests do not create a Task hierarchy.

**Recap Project** prepares an editable prompt for the current Project. Review it,
choose an Agent, then select **Ask in room** to execute. Preparation sends nothing
and preserves an existing draft. The prompt asks for permitted evidence, citations,
freshness, coverage and gaps; it does not grant access or promote memory.

Explicit Room Agent requests capture only Task summaries already shared to the
Project, even for an operator. The immutable snapshot includes Task/share
identities, title, status and observation time, with shared-subset coverage;
it includes no private Task counts, descriptions or inferred goals. At most
16 summaries and 4 KiB of Task evidence fit within the existing context budget.
Unavailable or omitted evidence is labeled rather than treated as an empty
Project. Exact share and Task incarnations are checked before dispatch and
publication. Short owner fences coordinate TaskGraph, sharing and Room writes;
no such lock spans provider execution. Unsharing can withhold a pending answer,
but does not retroactively redact text already published in the Room.

The client tests exercise fetch responses and rejection bounds; the mounted UI
tests exercise two independent query contexts, SSE invalidation and revocation,
reload retry, authority retirement, note conflicts, and unsaved navigation.
These fixtures do not qualify the integrated server, real browser layout, or
Agent execution. The parent integration owns those checks and mounts.

### Headless Task room access

In `@kontourai/station-sdk/client`, Task room discovery, history, document
reads, edit planning and batch submission honor the same per-call
`credential`, `credentialOrigin` and `requireCredential` options as message
append. Set `requireCredential: true` to refuse a mismatched Station origin
before sending. Live presence and event streams have separate transports.

For presence in a mounted Task, pass the original `requestScope` alongside
each command to `useCommandProjectTaskRoomLiveMutation(taskId)`. The hook
checks the scope at dispatch and sends only the command to that Station.
This keeps a delayed departure from acting on a replacement session.
Callers that omit the scope continue to use the configured Station.

The [headless review example](../../examples/headless-agent/README.md#invite-a-different-station-to-review-one-task-plan)
uses these operations behind Task review on each Station. Each operator
keeps their own credential. A signed invitation authorizes the example to
release one Plan revision. It gives the recipient no Task room access.
Importing a reply posts a human message with attribution and a digest.
The source operator can then use the example's separate `decide` call to
accept or reject that exact import. The example reserves the choice in the
source journal and posts a human message referencing both digests. Task
completion, output approval and Git permissions remain separate.

### Immutable output review

`@kontourai/station-sdk/project-task-rooms` exports
`appendProjectTaskRoomOutputFeedback(apiBase, input, options?)` and
`useAppendProjectTaskRoomOutputFeedbackMutation(taskId, taskCreatedAt, scope)`.
The client input contains `taskId`, `proposalId`, `occurredAt` and a
`ProjectTaskRoomOutputFeedback` body. Preserve all fields for an uncertain
retry; mutation retries are disabled. The hook requires captured connection
authority and matching Task incarnation before sending, refuses stale late
settlement, and invalidates room history only under current authority.

`useProjectTaskRoomDiscoveryQuery(taskId, {requestScope, taskCreatedAt})` and
`useTaskOutputsQuery(taskId, {requestScope, taskCreatedAt})` partition reads by
connection authority and Task incarnation and refuse stale settlement.
The optional scoped configuration is used by Station's output review surface;
legacy unscoped callers keep their existing behavior. See the
[review HTTP contract](api.md#review-an-immutable-task-output) for authority,
idempotency, compatibility and the meaning of reviewer acceptance.

Discovery opens a new Task's room; a history read sent first is refused with a
404. Pass `useProjectTaskRoomHistoryQuery(taskId, {enabled})` the current
discovery result's `historyRead` grant. `enabled` defaults to `true`. As in
React Query, `refetch` and `fetchNextPage` ignore it, so hold them to the same
grant. A 401, 403 or 404 from discovery replaces an earlier result with
`{kind: 'denied'}` and still reports the error; other failures keep the last
result.

On a Station offering **Visual reply actions**, the React-free client accepts
`createTaskOutputClient(apiBase, taskId, {htmlReply}, options?)` to keep the
published page as a Task output with an `html-reply` source. `pinBoardWidget(apiBase, {reference, htmlReply},
options?)` pins a reference to the same page. Both calls use the captured
request scope and the Station checks current access to the page and destination.

The Board client also accepts `pinBoardWidget(apiBase, {reference, mcpAppPreview},
options?)` for a recorded MCP App. `getRecordedMcpAppPreview(apiBase, mcpAppPreview,
options?)` reads the bounded result under the source Session's authority. Both
use the `{version: 1, sessionId, eventId}` reference from transcript history.
Older Stations may respond with 404 on the read. The server also uses 404 when
the caller lacks access or the recorded App is unavailable.

### Task room attachments

Account-bound Devices admitted to a shared Task room can use the existing room
reads, messages and presence calls subject to their Device scope and current
membership. The account-bound allowlist does not admit the attachment routes,
document batch settlement or personal agent requests. Discovery reports document
writing unavailable. [Shared agent requests](#shared-task-agent-request-negotiation)
have separate preview and execution checks. See the [Task room API](api.md#account-bound-task-room-access)
for the exact leaves and action mapping.

`@kontourai/station-sdk/project-task-rooms` exports
`uploadTaskRoomAttachments(apiBase, taskId, taskCreatedAt, attachments, options?)`
and `fetchTaskRoomAttachment(apiBase, taskId, taskCreatedAt, id, options?)`.
Upload accepts `ChatAttachmentInput[]` and returns `TaskRoomAttachment[]`; fetch
returns an authenticated binary `Response`. Pass captured request scope through
`options` as for other room operations. The server checks current Task incarnation
and message-write authority for uploads, history-read authority for reads.
Upload returns HTTP 409 with `code` `attachment_disk_low` if the computer Station
runs on is almost full, or `attachment_limit_reached` if the batch would exceed
the size limit somebody set for this Station.

Pass returned descriptors as optional `attachments` on human-message append input,
agent request input, or `taskRoomReply`. Keep these references unchanged alongside
the original operation/proposal ID for uncertain retries. Image-only callers must
still supply nonempty message/prompt text. Existing bindings protect their bytes
from age and size reclamation. See [Task room images and files](../design/task-room-agent-requests.md#images-and-files)
for limits, persistence and mixed-version behavior.

### Guest presence in a shared Task

Use `@kontourai/station-sdk/project-shared-tasks` on the guest's own Station
origin with the direct signed-in browser session. Keep the exact shared listing
entry in `shared` and recheck the current account before and after reads.

1. Pass `{ authentication: 'omit', presence: { principalId, onEvent } }` to
   `watchProjectSharedTaskHistory` alongside the existing Brief and Chat
   callbacks. This leaves authentication to the browser session. With no
   `available` event, keep presence hidden.
2. On `available` or `changed`, call
   `readProjectSharedTaskPresence(apiBase, shared, { principalId, signal })`.
   Render `people` as other visible participants. Show typing only for
   entries with `typing: true`. Offer the `selfLabel` for review only if
   `canPublish` is true.
3. After explicit confirmation, call
   `changeProjectSharedTaskPresence(apiBase, shared, action, { principalId, signal })`.
   Use [show, renew and hide](api.md#shared-task-presence) for one visit.
   Discard the lease on departure, loss of access or a changed generation.
4. Offer a separate unchecked typing choice each visit only with
   `canType: true`. The SDK requests typing support automatically. Older
   hosts omit the field. After opt-in and a successful `show`, pass
   `{ command: 'typing', generation, visitId, leaseId, sequence, typing }`
   to the same change method. Increase `sequence` for every signal,
   including stops. Never attach a draft. Stop on blur or opt-out and keep
   renewing the visible visit independently.
5. Clear the roster on `unavailable`, disconnect or failed validation.
   A reconnect can refresh the list. Only a new confirmation may show the guest.

The [client](../../packages/sdk/src/client/shared-task-presence.ts) rejects a
different publication, duplicate people or labels, and mismatched leases. It
limits responses to 8 KiB. Keep visit identifiers and rosters out of durable
storage. A guest can keep reading the Task if presence is unsupported.

### Shared Task agent request negotiation

The [shared client](../../packages/sdk/src/client/task-room-work.ts) uses the
[preview routes](api.md#shared-task-agent-requests). Pass the publication
UUID as `shareId` and supply `isCurrent` in `SharedWorkRequestOptions`.
The guest browser uses `authentication: 'omit'` on its own Station origin
with the signed-in browser session. It rejects explicit credentials, headers,
redirects and a separate request scope. Other callers must supply a matching
`requestScope`. Neither path falls back to personal delegation.

1. Call `fetchSharedTaskRoomCapabilities` for this Task. Stop if the host
   cannot offer the requested Agent, model and context. Older hosts without
   `definitionBinding: required` appear unavailable.
2. Copy the selected Agent’s `definitionFingerprint` into
   `expectedDefinitionFingerprint`. Call `submitSharedTaskRoomAgentRequest`
   with that selection, the Brief and answer references. Keep the original intent for `fetchSharedTaskRoomRequests`
   or `withdrawSharedTaskRoomRequest`. A withdrawal must match the original
   operation, actor, Task, Project and input digest. It can only stop waiting work.
3. Use `fetchSharedTaskRoomResults` to discover published references and
   `fetchSharedTaskRoomResult` to verify the exact answer, including the
   sequence, proposal digest and SHA-256 digest of the Markdown bytes.
4. Call `fetchSharedAnswerDecisions` with the same Task and share. A null
   result means this host or grant does not offer decisions. When
   `canApprove` is true and the reviewer explicitly accepts, pass the API
   base, reviewed reference, current principal ID and shared request options
   to `acceptSharedAnswer`. On an uncertain response read decisions again.
   Open the exact accepted reference with `fetchSharedTaskRoomResult`.

After reopening a Task, call `fetchPendingSharedTaskRoomRequests` with the
Task identity, current actor ID and publication options. Preserve the exact
`taskCreatedAt` from the shared Task. The client rejects an invalid publication
UUID or noncanonical creation time before reading any requests. Each
`PendingSharedTaskRoomRequest` carries the withdrawal preconditions, publication,
Agent, model, status and `target`. It omits prompts, Brief text and answer
text. A new question has target `'new-thread'`. A follow-up has a
`SharedResultRef` when its single verified source belongs to the destination
thread, otherwise `'thread'`. Match the entire reference against the current
publication list before displaying an answer number. Pass the original
status back unchanged for withdrawal.

| Status | Available action |
| --- | --- |
| `waiting` | Pass the selected status to `withdrawPendingSharedTaskRoomRequest`. |
| `placing` | Refresh to follow placement. |
| `unconfirmed` | Check for a published answer before sending another request. |

Withdrawal reads the current account’s requests again before sending. A
changed or missing selection returns `not-sent`. If the read fails, recheck
access. Only a matching `withdrawn` acknowledgement confirms cancellation.
On `unconfirmed`, refresh the list. Recovery never resends the original request.
Pass an `AbortSignal` as `signal` and invalidate `isCurrent` on account or role
changes to discard stale reads.

A matching acknowledgement binds the operation to the SHA-256 digest of
its recursively key-sorted JSON. A missing acknowledgement is unconfirmed.
Check the same operation before retrying. A local `unavailable` result after
an Agent edit prevents a new POST but cannot settle an earlier lost reply.
A closed, matching refusal under current authority can report `not-sent`. A refused withdrawal leaves the
original request outstanding. A durable `refused` record was accepted into
the journal. Only a published result proves that an answer is available.

### Shared answer comments

Use `@kontourai/station-sdk/shared-answer-review` in a signed-in browser
on the publishing Station's origin. Take `scope` (`SharedTaskIdentity`) and
`reference` (`SharedResultRef`) from the [shared Task flow](#shared-task-agent-request-negotiation).
Before anchoring a quote, verify the answer with `fetchSharedTaskRoomResult`
from `@kontourai/station-sdk/client`.

```ts
import { fetchSharedAnswerReview } from '@kontourai/station-sdk/shared-answer-review'

const options = { authentication: 'omit', shareId, isCurrent, signal } as const
const args = [apiBase, scope, reference, principalId] as const
const threads = await fetchSharedAnswerReview(...args, options)
```

Use the current account's `principalId`. The client sets the
[actor header](api.md#shared-answer-comments) and rejects caller headers,
explicit credentials and separate request scopes. Invalidate `isCurrent`
when authority changes. The abort signal is optional.

To cache these threads, key the query with
`sharedAnswerReviewQueryKey(principalId, reference)` from the SDK root or query
barrel. Add a per-visit value if each visit needs its own cache entry.

| Call | Result |
| --- | --- |
| `fetchSharedAnswerReview(...args, options)` | Read-only list of `SharedAnswerReviewThread` |
| `createSharedAnswerReview(...args, input, options)` | Thread opened with the requested anchor, author and body |
| `appendSharedAnswerReview(...args, threadId, input, options)` | Selected thread ending with the requested action, author and text or reason |

Use the [shared commands](contracts.md#shared-answer-comments) for `input`.
The client caps responses at 8 MiB and checks the answer reference, thread
history and unique thread IDs. A failed read leaves the comments unknown.
If a write lacks a matching acknowledgement, read again before acting.
Never replay it automatically.

For explicit feedback, build [`review`](contracts.md#shared-answer-comments)
from the chosen events in open threads. Preserve each `threadId`, the event's
index in the full history plus one, and its exact `body`. Preview
`sharedReviewSelectionText(review)` from `@kontourai/station-contracts/task-room-work`.
Stop if it returns `undefined`.

Pass `review` to `submitSharedTaskRoomAgentRequest` as part of the request
with the original Agent and model, an existing thread target and
`context.results: [reference]`. Keep the whole request for reconciliation.
Read the source review again to discover `agentReplies`. The client rejects
repeated or earlier turns, links outside the conversation and ordinals
that do not identify comments or replies. Verify the linked Markdown with
`fetchSharedTaskRoomResult`.

### Project Room coordinator

`@kontourai/station-sdk/project-room-coordinator` reaches the `#general`
coordinator's [routes](api.md#the-coordinator-in-general):
`getProjectRoomCoordinator`, `startProjectRoomCoordinatorTasks` (some rows,
or every proposed row when none are named), `runProjectRoomStatusSweep` and
`setProjectRoomCoordinatorSettings`. Room calls take the room's
`ApiRequestScope` and guards, like the other room clients. Its React hooks are
`useProjectRoomCoordinatorCapability` (the `projectRoomCoordinator` flag,
asked only when enabled), `useProjectRoomCoordinator` (one query per
Project's `#general`, rechecked every five seconds while a Task waits, starts
or works), `useStartProjectRoomCoordinatorTasks`, `useProjectRoomStatusSweep`
and `useSetProjectRoomCoordinatorSettingsMutation`. Gate on the capability
and on the `project-room-coordinator` catalog entry, which current hosts list
as graduated; an older host with that preview off answers every route with
`feature_preview_disabled`. See the
[client](../../packages/sdk/src/client/project-room-coordinator.ts) and
[hooks](../../packages/sdk/src/query-domains/projectRoomCoordinator.ts).

When the view has `answerProposals: true`, use
`proposeProjectRoomAnswer(scope, slug, guard, input)` or
`useProposeProjectRoomAnswer(scope, slug, guard)`. Pass the published
`requestId`, its `messageId` and the reviewed `title` and `prompt`. The SDK
sends that same `requestId` as the HTTP `requestKey` on every attempt.
It checks that the returned card matches the message and text before updating
the Project's coordinator query. Saving never sends a Start request.

### Task room agent requests

`@kontourai/station-sdk/client` exports `fetchTaskRoomAgentRequests`,
`submitTaskRoomAgentRequest`, `TaskRoomWorkProtocolError` and
`TaskRoomWorkNotSentError`. Submission takes `(apiBase, taskId, projectSlug,
taskCreatedAt, input, options?)`; input contains `operationId`, `agentId` and
`prompt`, with optional `context: { version: 'station.task-room-context/v1', digest }`.
The request-list result includes `contextVersion` and an authorized brief snapshot
(or `null`) on supporting servers. Submission negotiates that version, forwards
only the reference, and verifies that the acknowledgement retains its digest and
Task incarnation. It does not substitute a newer brief on a retry.
Optional `executionAgentId`, `expectedDefinitionFingerprint`, `modelId` and
`providerOptions` carry explicit execution intent. Acknowledgements must retain
the selected binding/model/fingerprint and the canonical options digest. A
changed engine, model or options cannot replay a prior operation as success.
Raw provider options are not persisted in the request journal.
A fresh versioned request-list read precedes the additive delegation
create field, so an older Station never silently receives an ordinary
delegation instead. The response must match the Task and submitted intent.
The server also checks the expected Task incarnation.

`@kontourai/station-sdk/project-task-rooms` exports
`useTaskRoomAgentOptionsQuery(projectSlug, scope, enabled?)`,
`useTaskRoomAgentRequestsQuery(taskId, taskCreatedAt, scope, enabled?)` and
`useSubmitTaskRoomAgentRequestMutation(taskId, taskCreatedAt, projectSlug, scope, signalOf?)`.
`signalOf(input)` returns the signal that ends that one sending. Offline, the
mutation fails at once instead of going out when the connection returns.
The captured scope requires `apiBase`, `authorityKey` and `isCurrent()`; absent
or stale scope never falls back to the ambient connection. Request caches
include connection authority, Task identity and incarnation. Request cards
refresh before fresh submission and after request acknowledgement. Live presence
and history use room SSE rather than polling request cards. Mutation retries
are disabled. The composer uses the latest saved brief by default; uncertain
retries retain their original context. Briefs over 16,000 characters include an
explicit shortening notice in the snapshot markdown.
Send refreshes Project-scoped delegation options and requires the selected
agent to be ready before the version negotiation and create.

`TaskRoomWorkNotSentError` identifies a failed preflight with no create sent,
or an explicit pre-invocation context refusal from a supporting server. Refresh
the brief before starting a new intent; preserve a prior unknown request when
a retry itself was not sent.
After the create starts, an error can mean the execution already exists.
Retain the exact operation and intent for an explicit retry or inspection;
never generate a replacement operation automatically. A retry preflight failure
proves only that retry was not sent; it does not resolve a prior unknown create.
A `409` that proves the agent was never reached returns `kind: 'refused'` with
`folder-busy` (and the busy `task`, when readable), `own-copy`, `not-started`,
`capacity` or `input`. That request can be sent again under a new operation.
Other server non-success envelopes throw HTTP errors.
`dispatched` records acknowledgement, not result quality, Task completion or
customer acceptance.

The existing `useAppendProjectTaskRoomHumanMessageMutation(taskId, config?)`
accepts an explicit `{ requestScope, taskCreatedAt }` config for the mounted
Task composer. When provided, it sends through the checked JSON transport,
includes `expectedTaskCreatedAt` in the message body, refuses missing/stale
scope and rejects late success after authority loss. The server checks the
expected incarnation at the history grant's commit admission. Legacy callers
omitting config still use the ambient API base; other room read/edit hooks
retain their existing contracts. An old receiver that rejects the additive
message field cannot silently accept it for a different Task.

`watchProjectSharedTaskHistory` watches one publication while the recipient
reads its Brief or Chat. Pass a history callback and, optionally,
`options.onDocumentChanged` for saved Brief edits. The host sends an initial
notification for each on connection and reconnection, then coalesces changes
to each independently. Each notification carries only `{}`. Read the relevant
projection again with the same `expectedShareId`. Close the watch on exit or
publication change. A stream error or unexpected end calls the history
callback. Recheck access using the original publication before showing
more content. An ended stream alone cannot tell a disconnect from a
withdrawal. Older hosts may require manual refresh for the Brief.
See [shared Task updates](api.md#shared-task-updates).

For a human reply from account entry, `appendProjectTaskRoomHumanMessage`
accepts `expectedMember: { principalId, shareId }` alongside
`expectedTaskCreatedAt`. Capture these from the signed-in account and selected
publication. The receiver requires matching current member and publication
authority. Retry an unconfirmed reply with the same proposal ID, time and text.

These personal-Station agent clients do not establish invited,
remote or anonymous-public participation. See [request ownership and limits](../design/task-room-agent-requests.md).


### Default host bindings and custom hosts

The [default SDK adapter](../../src-ui/src/core/SDKAdapter.tsx) is delivered
through [the plugin Pane boundary](../../src-ui/src/workspace-panes/PluginWorkspacePaneSDKBoundary.tsx).
`SDKProvider` forwards the supplied value without filling missing slots.
It also does not initialize the module-global API base used by legacy helpers;
Station's adapter does that. A custom host must configure that base separately
or use client functions that take an explicit API base and request options.

| Surface | Current default Station binding |
| --- | --- |
| Agents, navigation, toast, auth | Bound host contexts |
| `useHost`, `useHostFacts`, `useShortcut`, `useShortcutScope` | Bound; see [Host service hooks](#host-service-hooks) and [Keyboard Hooks](#keyboard-hooks) |
| Layout list/detail | Bound list and selected-layout projection |
| `useApiBase` | Returns `{ apiBase }`, not a string |
| Create/send/open chat | Bound host callbacks; see their UI identity/async distinctions below |
| `useActiveChatActions(id)` | Forwards the host's unbound store-actions object; the supplied id is not bound to those actions |
| `useConversations(agentSlug?)` | Uses the core conversation-list hook for that Agent; defaults to the selected Agent, never the layout slug |
| `useConfig()` | Core configuration snapshot (`Partial<AppConfig>` or `null`); use `useConfigQuery` for read status/errors |
| `useModels()`, `useAvailableModels()` | Core text-model catalog with picker labels; catalog presence does not establish live inference readiness |
| `useActiveChatState(id)` | Reactive core Dock-entry state, or `null` when absent; `id` is a local Dock ID |
| `useSlashCommandHandler()` | Core chat command dispatcher; requires a local Dock entry and its command context |
| `useToolApproval()` | Core approval handler; preserves server refusal and settled-request outcomes |
| `useConversation`, `useConversationMessages` | Corresponding methods are not supplied; calling them through this adapter fails |
| Stats and workflow contexts; deprecated keyboard slots; slash-command-list hook slot | Not supplied by this adapter |

The unbound hooks remain exported custom-host contracts, not deprecated or
removed APIs. A custom `SDKProvider` may implement their slots. Default plugin
examples should use an available query or bound host action instead; do not
interpret an unavailable hook as empty data. Query alternatives still require
the host Query Client and the server's normal access policy.

Bindings to configuration, models, conversation lists and Dock-entry state run
when the plugin calls their hook. They use the core query cache and stores;
mounting a plugin does not eagerly subscribe it to every service. Host bindings
supply behavior, not additional authorization. Plugin identity remains owned by
the individual Pane boundary and server access checks still apply.

Remaining default-host gaps and their caller-level acceptance criteria are
tracked in [#2780](https://github.com/kontourai/station/issues/2780). This does
not require every custom host to provide every optional slot. These bindings
are available to trusted in-process plugin components; isolated frames use
[the frame host protocol](../guides/plugins.md), not React contexts.

### Scoped coding file mention queries

`@kontourai/station-sdk/coding-file-mentions-query` exports
`useCodingFileMentionCandidatesQuery`, `fetchCodingFileMentionCandidates`,
`CodingLocation`, `CodingFileEntry`, and `CodingFileMentionCandidates`. This
subpath is the metadata lookup used by Station's chat composer; it returns file
metadata rather than file contents.

The hook accepts `{ projectSlug, workingDir }`, a search string, and an `ApiRequestScope`
extended with `isCurrent()`. Its cache identity includes the exact API origin
and opaque authority key. The request is cancelled or its result withheld when
that captured authority is no longer current, so a reconnect cannot rebind an
old result to a new account. Results are bounded to 200 entries and ranked best
first: exact basename, prefix, word boundary, substring, then subsequence
matches. The host lists the working directory once into a short-lived index
(`git ls-files` for tracked and untracked files that ignore rules do not exclude,
or a walk that reads `.gitignore` outside a repository), refreshes it after about
10 seconds, and checks each returned path on disk before answering.
`partial: true` means more paths matched than were returned, or the index reached
its size cap, and the caller should ask the user to refine the path. The hook
reuses an answer to the same query for 15 seconds. While the next query's lookup
runs it keeps the previous answer with `isPlaceholderData: true`; mark that
render as updating. See the
[mention index](../../src-server/services/projects/file-mention-index.ts).

```tsx
import { useCodingFileMentionCandidatesQuery } from
  '@kontourai/station-sdk/coding-file-mentions-query';

const candidates = useCodingFileMentionCandidatesQuery(
  { projectSlug: 'example', workingDir: '/workspace/project' },
  'src/chat',
  requestScope,
);
```

The returned `CodingFileEntry` contains `name`, a `path` relative to the selected
working directory, and
`type: 'file' | 'directory'`, with optional size, modification time, and bounded
children. A selected path is still subject to the server's workspace
containment and authorization checks; query metadata does not grant file
access.

### Coding tree and text preview bounds

`GET /api/coding/files` accepts integer `depth` from 0 to 10 and
`maxEntries` from 1 to 50000; defaults are 3 and 500. Invalid values receive
400 rather than being clamped. Listings exclude symlinks and preserve workspace
containment while traversing asynchronously.

A listing goes level by level. The folder asked for comes first and whole, up to
5000 entries or `maxEntries`. `total` counts all of its entries, and
`truncated: true` says when it holds more than the answer. Folders in it are
then listed whole or not at all, until the answer holds `maxEntries`. One that
was not listed has no children and says why in `contents`: `not-loaded`, or
`unreadable` when Station may not read it. Asking for an unreadable folder itself
returns 409 with code `folder-unreadable`.

`useCodingFolderQuery(location, folder)` reads one folder, `''` for the
workspace. `useCodingFileSearchQuery(location, query)` searches the whole
workspace for names that hold the query, or paths once it has a `/`: best
matches first, up to 200, without files that Git ignores. Both resolve to `CodingFolder` (`{ entries, truncated, total? }`) with
paths relative to `workingDir`. Pass `limit` in the folder query's config, up to
`CODING_FOLDER_MAX`, to read more of a folder with over 5000 entries. An older
Station gives no `total`; there, `truncated` means the folder may hold more.
Creating, renaming or deleting a file refreshes them. `useCodingFilesQuery`
returns the workspace listing alone, so check `contents` before calling a folder
empty.

`createCodingFile` and `renameCodingFile` reject a name already in use by a
file or folder with a `StationHttpError` carrying status 409 and code
`file-exists`. Choose another name before trying again. Older hosts may
return a generic 400 without a code.

`fetchCodingFileContent` and `useCodingFileContentQuery` use
`GET /api/coding/files/content`. Text previews are limited to 2 MiB; larger
files receive 413 with code `file-too-large` and an instruction to open the file
in an editor. Binary detection samples the first 8 KiB before reading the rest.
The SDK throws the server's error message for a refused preview. Missing files
retain status 500 with code `not-found` and a workspace-relative message.
Non-regular files are refused before opening and checked again on the opened
handle. Platforms that provide nonblocking and no-follow open flags also refuse
FIFO or symlink replacements at that boundary. Buffers grow with observed file
contents; a file that grows beyond the limit is rejected rather than truncated.
These legacy coding endpoints are separate from the built-in Workspace File Preview API.
See the [reader](../../src-server/services/projects/file-tree-service.ts) and
[route](../../src-server/routes/projects/coding.ts).

### Conversation input-origin support

`OrchestrationSessionSummary.inputOrigin` is a closed, optional server-issued
union. The current supported arm is `delegation`. The orchestration read model
derives it from the same persisted `session.started` / `session.configured`
metadata that produces `OrchestrationSessionSummary.delegation` in
`src-server/services/orchestration/orchestration-session-state.ts`. Missing or
unrecognized origin evidence leaves the member absent; clients must not infer
it from a local tab's source label or a reported device surface.

Schedule and voice attribution are not currently projected onto conversation
summaries. Scheduled occurrences are projected as independent run IDs by
`src-server/services/orchestration/run-projection.ts` and read through
`run-service.ts`; that projection carries no durable conversation identity.
Voice effects are retained in `voice_turn_runs` by
`src-server/services/orchestration/event-store.ts`; `voice-session.ts` records
the provider session/prompt/turn tuple and uses the Agent slug as `sourceId`,
not a Station conversation ID. Until those ledgers publish an authorized,
durable conversation join, their `inputOrigin` remains absent. Browser
microphone dictation follows the ordinary foreground-message path and does not
prove a voice-session origin.

### Agent Hooks

#### `useAgents(): AgentSummary[]`

Returns all available agents.

```tsx
const agents = useAgents();
const myAgent = agents.find(a => a.slug === 'my-agent');
```

#### `useAgent(slug: string): AgentSummary | undefined`

Returns a single agent by slug.

```tsx
const agent = useAgent('my-agent');
```

Agent operations take explicit canonical Agent IDs. A Layout or Pane slug does
not supply an Agent prefix or a default execution binding; the former
`useResolveAgent` description is not a supported current hook contract.

---

### Layout Hooks

#### `useLayouts()`

Returns the host's layout list. Station's default adapter supplies the current
bound/selected Project's layout query data, not every layout in the installation.

---

### Project Hooks

#### `useProjects()`

Returns the same query result as `useProjectsQuery()`, including its authorized
personal/member view union in `data`.

#### `useProject(slug: string)`

Returns the `useProjectQuery(slug)` result, not a Project directly. This legacy
full-configuration query does not accept member-only views; use the explicit
Project view API described below for guests.

---

### Conversation Hooks

#### `useConversations(agentSlug?: string): Conversation[]`

Calls the core conversation-list hook for the requested Agent. When omitted,
Station uses the selected Agent; with neither, the list is empty and no Agent
query runs. A layout slug is not an Agent identity. Use
`useConversationsQuery(agentSlug)` when read status or errors are needed.

#### `useConversation(conversationId: string): Conversation | undefined`

Custom-host slot for one conversation. It is not bound by the current Station
adapter; export presence is not a working default read path.

#### `useConversationMessages(conversationId: string): Message[]`

Custom-host message slot, currently unbound in Station's default adapter.

---

### Chat Hooks

#### `useCreateChatSession(): (agentSlug: string, name: string) => string`

Returns a host function that creates a local Dock entry and its UI ID. It does
not itself start provider execution or establish a durable server Session.

```tsx
const createSession = useCreateChatSession();
const sessionId = createSession('my-agent', 'My Agent');
```

#### `useOpenConversation()`

The default callback requires `conversationId`, `agentSlug` and `agentName`;
it also accepts optional Project/execution/hydration context and returns
`Promise<string | null>`. A null result means message hydration failed or its
command was superseded. Opening
a Dock entry is not proof that continuation is authorized; use canonical
conversation resolution and current server execution evidence, not mutable
Agent defaults, when a host supplies that context.

#### `useSendMessage()`

Returns the host's asynchronous callback. Its first four arguments are the
local Dock entry ID, canonical Agent ID, optional conversation ID and content;
the host also accepts attachments and other current send context. A send can
queue or refuse work; awaiting it is not a receipt of provider completion.

#### `useActiveChatActions(sessionId: string)`

Calls the host action slot. The default adapter currently forwards unbound
store actions rather than binding the supplied ID; do not assume a stable
per-session stop/clear interface from this compatibility wrapper.

#### `useActiveChatState(sessionId: string)`

Returns the core Dock-entry state for this local UI ID, or `null` when it
does not exist. Subscribes to the same store as the built-in chat UI and
updates as the entry changes or is removed. A durable server Session ID is
not interchangeable with a local Dock-entry ID.

#### `useSendToChat(agent: QualifiedPluginAgentId | AgentId): (message: string) => void`

Convenience hook. Returns a function that creates a session, shows Chat, and sends a message — all in one call. Showing Chat opens the dock, except in a layout whose centre is Chat (one declaring `primary: 'chat'`, such as built-in Coding, including on phones), where it shows that Chat page and leaves the dock alone.

Name an Agent your plugin contributes as `'<plugin>:<agent>'`. The hook derives
the Agent's identity from it and sends only when the named plugin contributed
that Agent; a reference naming another plugin is refused. Use `agentId()`
from `@kontourai/station-sdk/agent` for a clean Agent ID. This entry also
exports `STATION_AGENT_ID`, the reserved ID for Station's Agent. A plugin
using this export should account for older hosts whose shared SDK lacks it.
When no Agent matches, the function warns and sends nothing. On an installed
app's own screen in the sidebar, the chat it opens is labelled "Sent from" the
app in its header.

```tsx
const sendToChat = useSendToChat('my-plugin:assistant');
sendToChat('Summarize this account');
```

---

### Navigation Hooks

#### `useNavigation(): SDKNavigation`

Returns the navigation a plugin may read and drive: `pathname`,
`selectedProject`, `selectedProjectLayout`, `selectedAgent`,
`activeConversation`, `activeChat`, `activeTab`, `isDockOpen` and
`isDockMaximized`, plus `navigate`, `setProject`, `setLayout`, `setLayoutTab`,
`setConversation`, `setActiveChat` and `setDockState`.

For a personal layout, `navigate('/boards/my-board', { tab: 'review' })`
selects the matching declared tab, even if that Board is already open. A missing
or unrecognized tab opens the first tab. Project layouts use `setLayoutTab`.

#### `useDockState(): { isOpen: boolean; setOpen: (v: boolean) => void; toggle: () => void }`

Convenience wrapper around `useNavigation()` for controlling the chat dock.

```tsx
const { isOpen, toggle } = useDockState();
```

---

### Auth & Config Hooks

#### `useAuth(): SDKAuthState`

Returns the sign-in an installed app shows. It is for showing only: Station's own
access decides who may see what, whatever this says. While the app has not
answered, `status` is `checking` or `no-answer`, `provider` is the app's name and
`user` is `null`; `checkAgain`, when present, asks it again.

```ts
type AuthStateExcerpt = {
  status: 'valid' | 'expiring' | 'expired' | 'missing' | 'not-configured' | 'loading' | 'checking' | 'no-answer';
  user: { alias: string; name?: string; title?: string; email?: string; profileUrl?: string } | null;
  expiresAt: Date | null;
  provider: string;
  renew: () => Promise<void>;
  isRenewing: boolean;
  checkAgain?: () => void;
}
```

#### `useConfig()`

Returns the core configuration snapshot as `Partial<AppConfig> | null`, sharing the
core query cache. `null` means no successful snapshot is available; it does
not distinguish a pending read from an error. Use `useConfigQuery()` for
loading, errors and retry controls.

#### `useApiBase(): { apiBase: string }`

Returns the current host's API-base object. `useSDK().apiBase` is the string
projection; do not interpolate the whole object into a URL.

---

### Connection Hooks

#### SSH computers

`useSshEnvironmentsQuery()` and `useOpenSshHostsQuery()` read the Station
server's inventory and SSH aliases. These reads and the probe, create,
connect, disconnect and remove mutations preserve the HTTP status in
`StationHttpError` when the server refuses a request. A failed SSH probe can
also return a successful response with `reachable: false`. Check that field
before offering to save a computer. See [SSH computers](../guides/machine-relationships.md).

#### `usePairedDevicesQuery(apiBase?: string)`

Returns a query whose data is the current inbound paired-device registry from
`GET /api/pairing/devices`. Device names are current read-time values; do not
copy them into session or event records. An authorization or response failure
is a query error, not an empty device list.

#### `usePairedDeviceInventoryQuery(requestScope)`

Reads the same registry under the captured Station and authority. Its data
contains `devices` and, when the Station allows this reader to answer,
`loginAnswers`. The optional `stationLogin` names the Tailscale sign-in on
Station’s computer. It is `null` while Station needs that sign-in and Tailscale
hasn’t answered, and absent when there is nothing to check. Each Tailscale sign-in has a decision
(`open`, `mine` or `keep`), an `ownLogin` flag and the IDs of active devices
that a device on that sign-in approved or widened. Older Stations omit
the two sign-in fields. The operator can call
`answerLoginOwner(login, isMine, apiBase?)` to answer for the whole
Tailscale sign-in. The React hook is `useAnswerLoginOwnerMutation`.

#### `useAllowedAddressesQuery(apiBase?)`

Returns the web addresses a Station accepts requests from, from
`GET /api/pairing/allowed-addresses`: its own addresses and those set at
start-up (`own`, `startup`), and the ones its operator added (`added`, with
`addedAt`). An added address that is also one of the Station's own is listed
once, as `own` or `startup`. `viewerCanChange` says whether the reader may add
or remove one.
A Station without the list, or one that refuses this reader, is a query
error, not an empty list.

`confirmDevicePairingRequest` throws `StationStepUpRequiredError` when the
operator must complete a passkey review. Its transaction has an ID, review URL
and expiry; a 202 response means approval is pending, not completed. The
caller must review the result before presenting the request as approved.

#### `useStationPeopleQuery(apiBase?)` and personal access tokens

`useStationPeopleQuery` reads `GET /api/pairing/people` (#3557).
For device management, pass `{ requestScope }` as the second argument to bind
the read and cache to the selected Station and account. The scoped hook
discards the previous list on a switch. The underlying
`fetchStationPeople(apiBase, requestScope)` accepts the same scope.

`useSetStationPersonGroupMutation`, `useMintStationPersonTokenMutation` and
`useRevokeStationPersonTokenMutation` make the operator's changes. A person's
own tokens use `useOwnAccessTokensQuery`, `useMintOwnAccessTokenMutation` and
`useRevokeOwnAccessTokenMutation` on `/api/access/tokens`. Refusals throw
`StationAccessError` with the HTTP `status` and the server's `code`.
`isOperatorCredentialRequired` recognizes `403 operator_credential_required`.
This refusal preserves the Device credential. Group changes and management of
other people’s tokens require the host operator credential or an operator
passkey session with step-up. HTTP 401 still signals authentication failure.
`isStationAccessUnavailable` is a read refused as not for this caller (401, 403 or
404), which a surface hides rather than shows. A mint
answers the secret once. The mint mutation holds that answer while observed, so
call its `reset()` once the secret is captured; the settled mutation is then
evicted at once. `setStationPersonGroup` resolves `{ person, revocations }`,
where `revocations` is keyed by each device whose full access was reset.

For a token marked `waiting`, the owner can use
`useKeepStationPersonTokenMutation` with `{ principalId, tokenId }`, one token
at a time; nothing keeps several with one answer. This decision is also
available to the Station app on the host with its original local grant.

The group, mint and revoke writes explicitly reject HTTP 202 `step_up_required` with
`StationStepUpRequiredError` (a `StationAccessError` with `status: 202` and
`code: 'step_up_required'`). Its `transaction` contains `id`, `reviewUrl` and
`expiresAt` for the UI's consent review and status handoff. The pending request
has applied nothing; callers must wait for confirmed approval before reporting
success. A non-JSON or malformed 202 throws `Invalid step-up response`. A token
secret is returned only by the initiating consent commit. The current app's
People read is unavailable to operator-session authority; these API write
contracts do not imply reachable passkey-session People controls.
See [operator passkeys](../guides/operator-passkeys.md#change-device-access-from-the-browser).

#### `useConnectionsQuery()`

Returns the merged connections list that Customize's connection items read. The result includes both model and runtime rows from `GET /api/connections`.

#### `useModelConnectionsQuery()`

Returns model/provider-backed connections from `GET /api/connections/models`.

Use this when you need provider readiness, editable provider config, or provider-scoped `config.modelOptions`.

<a id="useruntimeconnectionsquery"></a>

#### `useEngineConnectionsQuery()`

The returned `config.envConfigured` lists saved environment variable names.
The optional `config.binaryPath` reports the engine's selected program on the
Station host. See [Connections](api.md#connections) for whole-config writes,
credential retention and the command permission.
Send the desired list on an update to keep those saved values and use `config.env`
for replacements.

Returns engine connection rows from `GET /api/connections/agents`, under
`['connections', 'engines']`. The previously documented `useRuntimeConnectionsQuery` name is
not a current export.

A row has `readiness` (`checking` or `no-answer`) until its engine has answered.
Its `status` says nothing before that. The rows of `useModelConnectionsQuery()`
have it too.

Rows can expose model-catalog metadata on `runtimeCatalog`. It is absent while
Station is still asking the engine for its models. It includes:

- `source` — `live`, `cached`, `built-in`, or `none`
- `models` — live or cached catalog entries
- `builtInModels` — Station's bounded built-in entries when live enumeration is unavailable
- `reason`, `fetchedAt`, and `truncated` — catalog status and completeness metadata

Current callers include `AgentConnectionView`, `EnginePicker`
and `AgentEditorForm`. Built-in candidates are not proof that an engine currently
offers a model; preserve the catalog source and availability when presenting them.

```tsx
const { data: engineConnections = [] } = useEngineConnectionsQuery();

const codexConnection = engineConnections.find((c) => c.config.engineId === 'codex');
const catalog = codexConnection?.runtimeCatalog;
const observedModels = catalog?.models ?? [];
const catalogSource = catalog?.source ?? 'none';
```

#### `useContributedModelManifestQuery()`

Reads the contributed model subset (`station.fleet-contribution/v1`) from
`GET /api/connections/model-inventory`. It is not the complete launchable model
inventory. The non-React `fetchContributedModelManifest()` returns the same body.
The route requires `inference:invoke`; the `read-only`, `standard` and
`delegation` pairing presets do not grant it. Use an explicitly approved
`inference` grant. Connection save, delete, health-test and smoke mutations
invalidate the query.

#### `useAgentConnectionQuery(id: EngineConnectionId)`

Returns a single connection from `GET /api/connections/:id`. A read that fails
throws a `StationHttpError` that keeps the status it came back with, so a caller
treats an engine as absent only on a 404 and shows any other failure (a timeout,
a server error, a page that is not JSON) as a read that failed.

Agent detail views use the branded engine namespace. Model detail views can use
`useConnectionQuery(id)` for a generic connection read. A parsed refusal envelope rejects with a `StationHttpError` that keeps the observed `status`, so a caller reading one provider to settle a delete can tell a 404 (the Station holds no such id) from any other failure, which says nothing about the row. Its message is the one this hook always threw (the envelope's own sentence); only the class is new. A fetch failure or an invalid JSON body can still surface the underlying error instead, and `refetch()` resolves with the result's `error` rather than throwing. Pass `{ enabled: false, retry: false }` and call `refetch()` for a single read on demand.

#### Agent connection mutations

`useSaveAgentConnectionMutation()` (always a PUT of the existing registration: an engine connection is adapter-owned and `POST /api/connections` is create-only, so its input no longer offers `isNew: true`), `useDeleteAgentConnectionMutation()`, `useTestAgentConnectionMutation()`, and `useSmokeAgentConnectionMutation()` accept `AgentConnectionView` or `EngineConnectionId`, never an unbranded string. A refused save throws `StationHttpError` with its status and machine `code`, so a caller can branch on `use_engine_route` (a command-backed connection saved through the wrong route) instead of reading its sentence.

The writable payload stays on the existing editable fields (`name`, `enabled`, `config`). The read-only `runtimeCatalog` projection should not be treated as user-editable input.

#### Provider mutations

`useSaveModelConnectionMutation()`, `useDeleteModelConnectionMutation()`, `useTestModelConnectionMutation()`, and `useSmokeModelConnectionMutation()` own the provider surface. Keeping these operations separate prevents an engine identity from being accidentally routed through a Model edit path.

`useCheckModelConnectionMutation()` checks a provider before it is kept (`POST /api/connections/check`). Call `mutateAsync({ connection, signal })`: nothing is saved or recorded, and only the key in `connection` is used. A saved provider's stored key is never read, so re-check a saved provider with `useTestModelConnectionMutation()`. The answer is a `ConnectionPreSaveCheck` (`status`, a `reason` that is one of Station's fixed sentences for the kind of failure and never the failure's own text, a bounded `models` list with `modelCount`, `testMessage`, and, when the connection's `config.apiFormat` is `"detect"` and it passed, `formats`: whether the address answers each of `openai-chat`, `openai-responses` and `anthropic-messages`). Pass an `AbortSignal` to abandon a check, for example when the person leaves the page; the request is aborted and the host stops the check with it. The route is the Station operator's alone, so another caller's refusal arrives as an `Error` carrying the host's words. A host that does not have the route answers 404 or a page that is not JSON, and the hook rejects with `ConnectionCheckUnsupportedError`, so a client can say the Station needs updating rather than save the provider unchecked. The check and save mutations carry the key in their variables, so both are evicted from the mutation cache as soon as they settle and lose their observer; call `reset()` once the answer is read. `ModelConnectionCheckInput` is the type of that `{ connection, signal }` argument. `useCheckProviderFormatsMutation()` asks a saved OpenAI-compatible provider, by its id, which request formats its address answers (`POST /api/connections/:id/formats`), resolves with `{ formats, checkedAt }`, and refetches the lists whose `readinessEvidence.check` then carries `formats`; `ENGINE_PROXY_FORMAT` in the contracts names the format Claude Code and Codex each need. It reads the answer through the bounded envelope reader and validates it, so nothing but three enumerated answers and a time reaches the caller. A host with no such route (a 404 that is not the route's own "provider not found") rejects with `ProviderFormatsUnsupportedError`, so a client can say the Station needs updating instead of showing a failed check; an authorization refusal (`operator_only`, from a device that is not the operator) rejects with the host's own sentence.

A refused save rejects with a `StationHttpError` that keeps the observed `status` and the envelope's `code`, and it is still an `Error` with the same message. Only the error's `persisted` field tells a caller that nothing was written: it is `false` when the route said, in its own answer, that it refused the save before storing anything, and absent otherwise. A status does not say so: a 4xx without the marker, a 5xx (the Station's `connection_save_outcome_unknown` after a write that began), a gateway timeout, a reply that is not JSON and a failed request all leave the outcome unknown, so read the saved list again before saying anything about it. Never decide from the words of the message. A check that would have passed on a catalogue Station hid because it repeated the key answers `catalog-unavailable` with `modelListHidden: true`.

A failed `useDeleteModelConnectionMutation()` rejects the same way, with a `StationHttpError` that keeps the status, `code` and `persisted` marker. `persisted: false` says the Station deleted nothing, and the provider lists stay as they are. Any other failure, including a 500 `connection_delete_outcome_unknown`, may have followed the delete, so the mutation refreshes the provider lists and the caller reads the provider by its id (`useConnectionQuery`) before it says anything: a 404 means it was deleted, a 200 means it is still there, and anything else is unknown. Absence from the model list proves nothing, as a partial read leaves out the rows it could not read.

---

### Model Hooks

#### `useModels()`

Returns the core text-model catalog as `SDKModel[]`, with `id`, `name`,
`originalId`, and optional inference-profile metadata. The core filters out
models without text output and sorts by name. Duplicate names gain an ID suffix
only when the final colon-separated segment is nonempty and nonnumeric; labels
can still be duplicated.
Use `useModelsQuery()` for the raw catalog and loading/error state.

#### `useAvailableModels()`

Returns the same text-model catalog as `useModels()`. Availability here means
listed in that catalog, not a successful inference or readiness of a particular
engine connection. Both hooks share the core query cache.

---

### Knowledge Hooks

`useGlobalKnowledgeStatusQuery` can return `automaticSearch` on a personal
Station. Its `enabled` field reports whether past chats are searchable.
Only offer the outside search choice when `canChange` is true and a
`destination` is present. That opaque value identifies the current provider
and address. Show the model’s `destinationLabel` before saving it. If
`automaticSearch` is absent, the host has no such choice to offer.

### Scoped knowledge source management

`createKnowledgeRoot` and its mutation hook require `expectedProjectId` for a
Project registration on current Stations. Read the Project first and retain its
ID with the user's selection. A replacement under the same slug returns409;
never silently retry with the replacement ID. Personal registration is unchanged.


`useKnowledgeRootsQuery`, `useKnowledgeAdaptersQuery`, `useKnowledgeGraphQuery`
and `useKnowledgeRecordQuery` accept `requestScope`
and `requireRequestScope` in their query configuration. Scoped reads partition
caches by endpoint and authority and refuse missing required authority, including
manual refetch. `useProjectResolutionQuery` supports the same options.

`useCreateKnowledgeRootMutation`, `useValidateKnowledgeRootMutation`, and
`useDeleteKnowledgeRootMutation` accept an optional captured `ApiRequestScope`.
`useBindProjectResourceMutation` accepts it as its third argument. A captured
mutation refuses dispatch after the active authority changes.

For an exact disconnect, call the delete mutation with
`{ rootId, expectedRoot }`, using the observed `KnowledgeStoreRoot`. The client
posts `{ expectedRoot }` to `/api/knowledge/roots/:id/disconnect`; a changed root
returns 409. The old string argument retains the original DELETE protocol.
Both protocols deregister the store without deleting its files.

`useImportKnowledgeDocumentsMutation(scope)` sends one explicit document import
intent. `useKnowledgeDocumentImportQuery(scope, rootId, requestId)` observes its
saved receipt, with an endpoint/account-scoped cache; omitted identities disable
automatic reads. `useResumeKnowledgeDocumentImportMutation(scope)` continues the
same UUID from retained originals and requires an explicit `retryUncertain`
choice. All three require a captured `ApiRequestScope`; mutation retries are
disabled. Client fetchers are `importKnowledgeDocuments`,
`getKnowledgeDocumentImport` and `resumeKnowledgeDocumentImport` from the client
entry point. The caller retains recovery identity before dispatch and must not
turn a lost response into a new import UUID. See [the import API](api.md#project-document-imports).

Experimental S3 source hooks require a captured `ApiRequestScope`:
`useProjectS3CapabilitiesQuery`, `useProjectS3ProfilesQuery`,
`useProjectS3SourcesQuery`, `useProjectS3ObjectsQuery`,
`useProjectS3ObjectQuery`, `useAttachProjectS3SourceMutation` and
`useDisconnectProjectS3SourceMutation`. Source/object caches include endpoint
and active authority; attachment invalidates only the selected Project's S3
queries. Mutations do not retry automatically. Object reads require the exact
selected key/ETag. The client entry point exposes matching capability/profile,
list/attach/disconnect and object-list/read functions in `client/knowledge`.
Feature availability comes from the server capability read; the server retains
the default-off enforcement independently of the UI. See [the S3 API](api.md#experimental-project-s3-sources).

#### `useKnowledgeDocs(projectSlug: string, namespace?: string)`

Returns a query whose `data` is the project's `KnowledgeDocumentMeta[]`,
optionally filtered by namespace.

#### `useKnowledgeNamespaces(projectSlug: string)`

Returns a query whose `data` is the project's `KnowledgeNamespaceConfig[]`.

#### `useKnowledgeSearch(projectSlug: string, query: string, namespace?: string)`

Returns a query result whose `data` contains semantic search results from the
selected Project/namespace.

---

### Private memory client

`createPrivateMemoryClient({ apiBase, requestScope })` reviews, recalls and
briefs from the signed-in person's private memory (`queue`, `open`, `decide`,
`recall`, `brief`, `measurement`). Check `privateMemoryHostSupport(apiBase)`
first: `unsupported` means the host predates the routes or never serves them
(hosted), `unknown` means the handshake could not be read. A refusal throws
`PrivateMemoryRequestError` with `failure` of `not-available` (the `privateMemory` setting is off,
there is no memory, or you may not read it), `invalid` or `unavailable`. A decision
request carries no reviewer: the host decides who is reviewing from the request.

Use `propose({requestKey, draft: {topic, value}})` for an owner-written
memory or `draft: {replaces, value}` to correct a current reviewed claim.
Both return the proposal ID in `id` and require a separate review decision.
To delete a memory, show `deletion(proposalId)` to the person, then pass its
`revision` to `remove(proposalId, revision)`. A confirmed removal returns
`{ cleaned }`. A value of `false` means file cleanup is pending.
A `PrivateMemoryRequestError` with `status` 409 and `code` equal to
`memory_changed` means Station refused the request without deleting anything.
Ask `deletion` again. If confirmation is missing or incomplete, retry
`remove` with the same revision.
Call `chatModes()` when opening a new chat’s memory picker. An incomplete
response refuses the choice. Pass `initialChatMemoryMode` on the first
`sendExecutionMessage` only. The `InitialChatMemoryMode` contract accepts
`read-only` and `temporary`. Omit the field for Normal. Preserve the key and
mode when retrying a confirmed undelivered message.
When `sendExecutionMessage` returns `privateMemory: 'pending-review'`,
refresh the owner's queue and offer **Review**. This receipt only confirms
a pending proposal. Replayed sends omit it.
For a recorded chat, `chatMode(conversationId)` and
`setChatMode(conversationId, mode)` return the server-confirmed `{mode}`.
See [private memory](api.md#private-memory-preview) for availability and
the first-message route.

### Project memory client

`listProjectMemory`, `getProjectMemoryNote`, `createProjectMemoryNote`,
`updateProjectMemoryNote` and `deleteProjectMemoryNote` (from
`@kontourai/station-sdk/client`) read and edit a Project's memory notes at
`/api/projects/:slug/memory`, with an explicit `apiBase` and captured request
options. The host serves them only to the Station operator, the Project's
owner. An older host answers a typed 404 while its `project-coordination`
preview is off. Note shapes and limits are in
`@kontourai/station-contracts/project-session-context`.

### Notification Hooks

#### `useToast(): SDKToast`

Returns `{ showToast, dismissToast }`. `showToast` takes either spelling and
returns the toast id:

```tsx
const { showToast } = useToast();
showToast('Saved', 'success');
showToast({
  message: 'Saved',
  type: 'success',
  duration: 8000,
  actions: [{ label: 'View', onClick: openNotes }],
});
```

Types: `'info' | 'success' | 'warning' | 'error'`. The object form takes one
`action`, several `actions`, or both.

#### `useNotifications()`

Returns immediate-toast `notify` plus server-backed `schedule` and `dismiss`
methods. The example uses only `notify`; it does not create an inbox, push or
scheduled notification. Server methods still require the host's transport and
request authorization. `schedule` and `dismiss` both reject when the server
answers with an error status.

```ts
type Notifications = ReturnType<typeof useNotifications>;
```

```tsx
const { notify } = useNotifications();
notify('Saved!', { type: 'success' });
```

#### `useNotificationPreferencesQuery(apiBase?: string)`

Reads `GET /api/notifications/preferences`: how far notifications may
interrupt beyond the inbox (agent notification level, quiet hours,
per-surface minimum urgency and hidden content, escalation delay). Operate
tier; Station's own agent tools and delegated Stations are refused. A saved
document the server cannot read is a query error, not the defaults.

#### `usePatchNotificationPreferencesMutation(apiBase?: string)`

`PATCH`es a `NotificationPreferencesPatch`: only the named fields change,
server-side in one step, so a mute and a settings edit never lose each other.
Send only the device field that changed, such as
`{ perSurface: { 'device:phone': { minUrgency: 'failed' } } }`. This keeps
any newer `hideContent` choice. A new device entry starts with `info` and
visible content. A map entry of `null` removes it.

For an existing quiet window, send just `start`, `end` or `allowAttention`.
A complete window replaces the previous one, including its time zone.
`quietHours: null` turns quiet hours off. A single-field edit cannot turn
them back on. Older Stations may reject incomplete entries with HTTP 400.
Refresh the settings before retrying. Avoid resending a stale full entry.

#### `useUpdateNotificationPreferencesMutation(apiBase?: string)`

`PUT`s a complete `NotificationPreferencesV1`; the server refuses a partial or
unknown-key document. `GET` returns an `ETag`; a raw `PUT` with `If-Match`
is refused `412` if the document changed since. Shapes and defaults come
from `@kontourai/station-contracts/notification-preferences`.

---

### Slash Command Hooks

The default Station adapter supplies the command handler. The command-list
slot remains a custom-host contract; `useSlashCommands()` still throws in the
default host. The built-in list additionally requires Agent, binding and model
context that this no-argument compatibility hook does not express.

#### `useSlashCommands(): SlashCommand[]`

Returns all registered slash commands.

#### `useSlashCommandHandler()`

Returns the core handler `(dockId, command, context) => Promise<boolean | string>`.
It resolves `false` for a missing Dock entry and delegates known commands to the
core dispatcher. That includes a person's own commands on an ACP connection:
the dispatcher fills them in and their text is sent. Any other ACP command goes
to the engine as typed, and `/engine:<name>` always does. The context
is the core composer's command context, not just command text; see
[the dispatcher](../../src-ui/src/slashCommands/dispatch.ts).

---

### Tool Approval Hook

The default Station adapter supplies the same handler used by the core approval
UI. Binding the handler adds no approval permission. The server remains the
authority for accepting the exact request and decision.

#### `useToolApproval()`

Returns an `SDKToolApprovalHandler`:

```ts
(sessionId, agentSlug, approvalId, toolName, action,
 approvalThreadId?, approvalEventId?) => Promise<'answered' | 'already-settled'>
```

`action` is `once`, `trust`, or `deny`. Pass the request's own thread and event
identity for orchestration approvals. Refused or failed decisions reject;
local bookkeeping changes only after the server accepts the outcome. This
hook returns a decision function, not pending-request state.

---

### Stats Hooks

These require an optional stats context absent from the default Station
adapter. Use the query APIs when appropriate for that host.

#### `useStats()`

Returns aggregate usage statistics.

#### `useConversationStats(conversationId?: string)`

Returns stats for a specific conversation.

---

### Keyboard Hooks

#### `useShortcut(shortcut: SDKShortcut): SDKShortcutRegistration`

Registers a shortcut in Station's shortcut registry while the component is
mounted. It appears in the shortcut list and Settings, the user can rebind it,
and an open modal suppresses it like Station's own shortcuts.

```tsx
const result = useShortcut({
  id: 'open-picker',
  keys: { key: 'p', modifiers: ['cmd', 'shift'] }, // cmd: ⌘ on a Mac, Ctrl elsewhere
  description: 'Open the picker',
  when: { not: 'composerFocused' },
  run: () => setOpen(true), // return false to leave the key alone
});
```

`id` is 1-64 letters, digits, `-` or `_`, starting with a letter or digit; Station lists it as
`plugin.<plugin>.<id>`, with the installed plugin's name percent-encoded. The
result is `{ ok: true, registryId }` or `{ ok: false, reason, message }`, with
`reason` one of `'unbound'`, `'reserved'`, `'invalid-id'`, `'invalid-keys'` or
`'invalid-when'`. A refused shortcut is not registered.

- `'unbound'`: the pane has no installed-plugin identity Station verified.
  Only an installed plugin's Workspace Pane has one; a project layout's own
  `plugin` field does not count.
- `'reserved'`: the command palette (⌘K), Settings (⌘,) and the shortcut list
  (⌘/), and the text-editing chords ⌘C, ⌘V, ⌘X, ⌘Z, ⇧⌘Z and ⌘A (Ctrl off a
  Mac), and Ctrl+Y. Station never lets a plugin shortcut fire on them.

Plugin shortcuts use priority -1, below Station shortcuts at the normal
priority 0, regardless of registration order. Deliberately yielding route
fallbacks, such as Escape-up at priority -100, run after plugins. Reserved
kernel and editing chords remain unavailable to plugins. See
[plugin shortcuts](../guides/keyboard-shortcuts.md#plugin-shortcuts).

A `when` string is a host context key (`'composerFocused'`,
`'terminalFocused'`, `'dialogOpen'`, `'dockFocused'`) or one of your own scope
names; combine them with `{ not }`, `{ and: [] }` and `{ or: [] }`.

#### `useShortcutScope(name: string, active = true): void`

Turns on one of your plugin's scopes while mounted and `active`. A scope is
visible only to your plugin's shortcuts. Its name follows the same 1-64
character rule as a shortcut ID, starting with a letter or digit. A host
context key, an invalid name or a pane without a verified plugin identity throws.

```tsx
const [editing, setEditing] = useState(false);
useShortcutScope('editor', editing);
useShortcut({ id: 'save', keys: { key: 's', modifiers: ['cmd', 'alt'] },
  description: 'Save', when: 'editor', run: save });
```

#### `useKeyboardShortcut(key: string, callback: () => void, deps?: any[]): void`

Deprecated: use `useShortcut`. This signature has no id or description, so the
registry could not list it or check it against reserved chords. Station's
adapter does not supply it, and calling it there throws. A custom host may
still supply the slot.

#### `useKeyboardShortcuts()`

Deprecated: use `useShortcut`. It would hand a plugin the raw registry, which
can replace and rebind Station's shortcuts. Station's adapter does not supply
it.

---

### Host service hooks

#### `useHost(): SDKHost`

Requests Station carries out with its own chrome and platform plumbing.
Ordinary refusals use the results described below. Native-adapter loading or
initialization can still reject, so callers must handle rejected promises.

```tsx
const host = useHost();
const copied = await host.clipboard.writeText(command); // false: no clipboard or refused
const opened = await host.openExternal(pullRequest.url); // http(s) only
const name = await host.prompt({ title: 'Rename', label: 'New name', initial: file });
const decision = await host.confirm({ title: 'Delete?', message: 'This cannot be undone.' });
```

- `clipboard.writeText` resolves `true` only for a write the platform
  accepted. A missing Clipboard API, an insecure context or a refused write
  resolves `false`. Loopback HTTP can still be a secure context.
- `openExternal` opens `http:` and `https:` URLs in the desktop app's system
  opener or a new browser tab, so the Station app is never replaced. It hands
  on the parsed, normalised URL. Any other scheme, or a URL with a user name or
  password, resolves `false`, and Station tells the user. The desktop app's own
  link policy may also refuse a link.
- `prompt` shows Station's prompt dialog and resolves the trimmed text, or
  `null` when cancelled. A newer prompt cancels an open one. A prompt the pane
  outlives resolves `null`, and so does a call after the pane has gone. Empty
  text cannot be submitted.
- `confirm` shows Station's confirm dialog and resolves `'confirmed'` or
  `'cancelled'`, with the [pane-host contract](../design/pane-host-contract.md)'s
  semantics; a call after the pane has gone resolves `'cancelled'`.

The host uses Station's standard modal and close button for both dialogs.
The subtitle reads `From <plugin>` or `From an unverified layout` below
the title. These dialogs are not trust or approval prompts, and an
in-process plugin can draw lookalike dialogs.

#### `useHostFacts(): PaneHostFacts`

The pane host's environment facts, `{ device: { isMobile } }`. It re-renders
when they change. `isMobile` is Station's single phone and coarse-pointer
derivation, the same value a Workspace Pane receives as `host.facts`.

These hooks serve in-process plugins. A sandboxed frame plugin uses the
pane-host messages instead, which do not yet include prompt, clipboard,
external links or shortcuts. `station dev` supplies all four hooks with
browser stand-ins (`window.prompt`, `window.confirm`, a window key listener)
that apply the same refusals.

---

### Workflow Hooks

`useWorkflows` requires the optional workflows context, which the default
Station adapter does not supply. `useAgentWorkflowsQuery` is a separate query
API rather than that context hook.

#### `useWorkflows(agentSlug?: string): Workflow[]`

Returns workflows, optionally filtered by agent.

#### `useAgentWorkflowsQuery(agentSlug, config?)`

Returns a query whose `data` is the agent's `WorkflowMetadata[]`.

---

### Utility Hooks

#### `useSDK()`

Returns `{ apiBase, pluginName, telemetryCapability, getPluginHeaders }`, not
the entire provider context. `telemetryCapability` is the owning host's optional
capability supplier, used by `useTelemetry()`; absence is not permission to
count. `pluginName` may be empty, and header attribution is not an authorization
grant. Prefer scoped client operations for protected data.

#### `useUserLookup(alias: string | null): { data: any; loading: boolean; error: string | null }`

Looks up a user by alias via the user directory. Returns `null` data when alias
is `null`. This legacy hook decodes JSON without checking HTTP status, so an
error response can appear in `data` rather than `error`. It uses the ambient
API base and direct `fetch`; its effect discards a late result after cleanup
but does not cancel the request or capture `ApiRequestScope`.

```tsx
const { data, loading } = useUserLookup('jsmith');
```

#### `useServerFetch(): (url: string, options?) => Promise<{ status, contentType, body }>`

This exported helper is not a working proxy through the current Station server.
Its legacy plugin-name getter is empty, so it calls `/api/plugins/fetch`, which
returns 403. The named `/:name/fetch` route also refuses after checking grants
because plugin execution identity is not yet verifiable. Declaring
`network.fetch` alone does not enable either route.

```tsx
const serverFetch = useServerFetch();
// This rejects against the current Station server.
await serverFetch('https://api.example.com/data');
```

The CLI preview server has a separate development proxy; that does not establish
production support. See the [hook](../../packages/sdk/src/hooks/operations.ts),
[legacy identity getter](../../packages/sdk/src/api-core.ts), and
[server refusal](../../src-server/routes/plugins/plugin-public-routes.ts).

---

## Query Hooks


### Linked conversation history

On personal Stations, which list `linked-conversation-history` as a
graduated catalog entry,
`@kontourai/station-sdk/linked-conversation-history-query` exports
`useConversationHistoryLinkQuery(scope, open)` and
`useChangeConversationHistoryLink(scope)`. Present the Station, device,
verified account and effect before submitting the exact returned decision.
A missing endpoint reports `unavailable`.

Mount `useLinkedConversationPage(scope, revision, cursor?)` and
`useLinkedConversationText(scope, revision, conversation, session?)` only for
a current linked decision and drop them when the decision changes. They use
the selected Station's request scope and retain no unobserved history.
The view reads one Session at a time, up to 500 text messages or 96,000
characters. A truncated view points back to the original chat.

### Third-party history

The `@kontourai/station-sdk/external-session-history-query` subpath exports
`useExternalSessionHistoryQuery(scope, offset, search, provider?)` and
`useExternalSessionTranscriptQuery(scope, id, cursor, fromStart)`. Both use the
selected Station's request authority and stop when their last observer closes.
The catalog and transcript load on demand.

`useImportExternalSessionHistory(scope)` accepts a catalog ID and an
`AbortSignal` and a client operation ID. It saves bounded batches and returns the saved thread ID.
Canceling keeps the batches an earlier request committed, and a later request
can resume from the saved cursor. A canceled or failed first batch saves nothing.

The `@kontourai/station-sdk/external-session-history-settings-query` subpath
exports `useExternalSessionHistorySettingsQuery(scope, { enabled? })`, which
reads the owner-only setting and its per-provider consents, and
`useUpdateExternalSessionHistorySettings(scope)` saves a partial
`ExternalSessionHistorySettingsUpdate`; it refreshes the setting, the feature
preview catalog and the history listings. The plain client functions are
`fetchExternalSessionHistorySettings` and
`updateExternalSessionHistorySettings`. The setting has its own subpath so
the history browser and Settings load no shared module.

Gate on the `external-session-history` entry of `useFeaturePreviewsQuery`:
mount the history queries while it is `enabled`, and read or change the
setting only when it is also `graduated: true`. An older host lists it
without `graduated` and has no settings route. A refused request rejects
with a `StationHttpError` whose `code` is `feature_preview_disabled`.

### Unified search (backend and SDK slice)

`searchStation(apiBase, request, { requestScope, signal? })` queries `POST /api/search` with the
closed `station.unified-search/v1` request from
`@kontourai/station-contracts/unified-search`. The response retains each source's
owner, availability, restriction and partial-result state; unavailable does not
mean empty. `resolveSearchOpen(apiBase, locator, { requestScope, signal? })` performs a fresh
read-only `POST /api/search/resolve-open`, returning `resolved`, `not-found`
(also authorization denial), or `unavailable`. It does not navigate or execute
work. Message locators require the exact `matchedEventId`; never substitute a
legacy navigation anchor or follow a Session's current child. Both helpers are
available from the React-free `/client` export and declare POST transport as
read-only. Both require a host-captured scope matching `apiBase`, rejecting absent
or mismatched scopes before transport. Older servers return `UnifiedSearchRequestError.kind: 'unsupported'`
on 404/405, never fabricated empty results.

`filters.projectId` accepts the id or slug of a Project the caller can read.
Tasks match either stored form. Messages use the Project's slug and retain
their conversation read scope. A missing or unreadable Project answers
`400 project_not_found`, exposed as
`UnifiedSearchRequestError.kind: 'project-not-found'`. A 400 without this code,
including on older Stations, still reads as `'unavailable'`. Unfiltered Task
search and Task open also respect the caller's readable Projects. Project
members see only Tasks shared with them in those Projects.

A chat result from the linked pull request search carries `provider`, the
forge of the pull request it matched (`github` or `gitlab`), so Find can head
the rows "Linked pull requests", "Linked merge requests" or "Linked pull and
merge requests". Other results carry no `provider`. `searchStation` accepts
it only as text.

Import `searchStation`, `resolveSearchOpen`, and `UnifiedSearchRequestError`
from `@kontourai/station-sdk/client`. The root `@kontourai/station-sdk` entry
exports `useUnifiedSearchQuery` and `unifiedSearchQueries`; its hook loads the
existing client entry on demand, preserving captured request scope and abort
signal across that asynchronous boundary.

`readSearchMessage(apiBase, { sessionId, matchedEventId, continuation? },
{ requestScope, signal? })`, from `@kontourai/station-sdk/client`, reads a page
of the exact canonical prompt or completed reply. For ACP completions that carry
no final output field, the reader uses the text deltas recorded before that
completion in the same Session and turn. Every page is reauthorized; text is never read from the search index. Pages contain at most
4,096 Unicode code points, with an existing 128 KiB source allowance and the
same isolated reader deadline. The opaque continuation binds Session/event,
content and recorded metadata; changed content refuses continuation instead of
splicing revisions. Missing Agent identity is optional, never a default Agent.
The read-only inspector does not adopt, resume, fork, or send to a Session.

**Global find**: the header, command shortcut and Project Search use the same
palette. Shell matches appear immediately.
Task and message matches use the scoped query below. Selecting a message
revalidates its locator and opens the exact inspector. **Messages → Search
connected Stations** switches to the existing connected message search.
Message search from the chat picker opens the local work search.

`useUnifiedSearchQuery(request, { requestScope, enabled? })` is the protected
React wrapper. A host-captured `ApiRequestScope` is required: no scope means no
request and no data. Query keys include exact API base and authority epoch;
authority changes fence delayed responses through the existing credential
resolver. Cached snippets are hidden until a fresh successful read, and while
refetching or after failure; they never authorize opening. `unifiedSearchQueries`
exposes the same scoped key for explicit invalidation. The default sources are
personal Tasks and authorized indexed messages. Hosted Task reads are restricted
until a tenant-owned Task store is composed.

`station.messages` finds what a person asked and everything the agent wrote in
its answer. After an update, Station adds the missing parts of older answers in the
background. Until then this source answers `partial` with the reason
`source-partial`, beside its results.

Include `session` in `filters.kinds` to search for chats by linked pull request.
The `station.linked-pull-requests` source requires the **Pull request agent
feedback** setting on a personal Station. It checks up to 500 recent history rows and returns up
to eight chats. A partial source means the search or result window was limited.
For these results the `station-resource` intent's `resourceId` is the conversation
ID. Use `resolveConversationOpen` from `@kontourai/station-sdk/conversation-open`
with the captured request scope to resolve the current Session before opening.
Older hosts can omit this source. Files, receipts, external projections and
arbitrary plugin sources remain outside this search.

The [SDK parser](../../packages/sdk/src/client/unified-search.ts),
[HTTP routes](../../src-server/routes/search.ts),
[runtime composition](../../src-server/services/search/runtime-search.ts),
[canonical message reader](../../src-server/services/orchestration/transcript-search-queries.ts),
and [palette](../../src-ui/src/components/search/WorkspaceSearchPalette.tsx)
show the request-to-inspection path.

These React Query wrappers define operation-specific keys and freshness policy.
Many legacy readers resolve an ambient API base; protected readers require an
explicit captured scope. The generic wrapper does not add authority, validate a
response, or partition an arbitrary caller-supplied key. Follow each operation's
scope contract rather than assuming every SDK query is interchangeable.

The outbound peer inventory (`usePeerCredentialsQuery`) uses the configured
Station by default. Pass `{ requestScope }` to bind the read and its cache to
the selected Station and current authority. `fetchPeerCredentials` accepts
the same scope and an optional abort signal. A refused HTTP response carries its status in `StationHttpError`.
For remote callers, this inventory requires the `access:manage` grant.

### Remote session history

`fetchRemoteSessionHistory(environmentId, threadId, { cursor?, turnLimit? },
{ apiBase?, requestScope?, signal? })` reads one read-only history page of a
session on a connected SSH environment's Station. A conversation surface
passes its owning connection's `apiBase` and `requestScope`; without them
the host's configured Station is used. `useRemoteSessionsQuery` lists these rows.
A rejected inventory read carries its HTTP status as a `StationHttpError`.
A successful inventory can have zero remote sessions and can identify individual
unavailable environments. Only a timeout or refused connection sets
`offline: true` on an `unavailable` entry. An HTTP refusal, an invalid answer,
or an older host omits the flag. A missing or rejected credential goes under
`authenticationRequired`. Discard earlier rows when access is uncertain.
This Station relays the remote's bounded `window-v1` read over the
environment's tunnel and peer bearer, and labels the page with its own
`environmentName`. `readRemoteSessionHistoryCapability(apiBase)` reports the
`remoteSessionHistory` handshake flag. Ask it before offering to open a
remote row, because an older host answers the path 404. Failures reject with
`StationHttpError` carrying the route's `code`: `environment_unavailable`,
`authentication_required`, `not_found`, `unreachable`, `too_large` or
`invalid_response`. Show fixed copy for a code, not the server's sentence. A caller who is not
the Station's bound owner gets `Forbidden`, and so does any agent request. The
page is view-only and carries no continuation.

A request made with `maxResponseBytes` whose body passes it rejects with
`StationResponseTooLargeError`, from `@kontourai/station-sdk/client`. The
orchestration readers and `searchConversationMessages` keep that error as the
`cause` of their unreadable-body error.
`getOrchestrationSessionDetailWindow` rejects with
`SessionDetailWindowUnsupportedError` (also exported from the agent entry)
when the host answers without a `window-v1` page, as an older host does.
`listOrchestrationSessions(apiBase, opts, { limit })` asks for only the
newest `limit` sessions, still oldest first; an older host ignores it and
answers every session. A `limit` that is not an integer from 1 to 1,000
rejects with `RangeError` before any request is sent.

On a full Session list, treat
[`workspaceWriters`](session-api.md#other-writers-in-the-same-folder) as
an optional snapshot for this reader. Replace it on refresh, including
when a newer row omits it. Only named entries provide a Conversation or
Task id. A limited list or an older Station can omit the entire field.

### `useAgentsQuery(config?)`

Reads the Agent catalog under `['agents']`. `data` projects its Agent array;
`catalogState` and `catalogAsOf` retain whether it is a current or older
observation. A displayed cached row is not by itself current launch admission.

The Agent catalog and `useModelPickerCatalogQuery` revalidate invalidated data
when mounted, including persisted picker data restored before an engine's
availability changes. Untouched cached data retains the cache-first mount policy;
callers can override `refetchOnMount` or disable the query.

### Agent editor writes

Pass the host’s `requestScope` in the options for
`useCreateAgentDetailedMutation`, `useDeleteAgentMutation`,
`useMaterializeEngineAgentMutation`, `useConnectAndMaterializeEngineMutation`,
the ACP create, install, update, check, reconnect and delete mutations, and
`useSaveAgentConnectionMutation`, `useDeleteAgentConnectionMutation`,
`useTestAgentConnectionMutation` and `useSmokeAgentConnectionMutation`.
`useUpdateAgentMutation` takes
`requestScope` in the mutation input. For imperative calls, pass it as the
second argument to `createAgentDetailed`, `deleteAgent` or
`connectAndMaterializeACPRegistryEngine`, or in the options
for `materializeEngineAgent`. Pass the scope last to `createACPConnection`,
`checkACPConnection`, `reconnectACPConnection` and `deleteACPConnection`.
For `updateACPConnection` and `installACPConnectionRegistryEntry` it is the
third argument. Preserve the confirmed command as the install’s second
argument when installing a public listing.

Read the built-in Agent’s engine with the same `readTarget` on
`useConfigQuery` and `useEngineConnectionsQuery` to keep the selection
and available engines together. For a direct save, pass `requestScope` to
`useUpdateConfigMutation` in the hook options or as the second argument
to `updateAppConfig`. The Settings picker stages the choice until Save.

For engine accounts, pass `readTarget` to `useCredentialRecoveryQuery` to
separate the policy and profile list by Station and account. Pass the same
`requestScope` to the profile, enrollment, import, application and automatic
policy mutation hooks. Confirm before applying a profile. The verification
turn may be billed. Read the active account again after success.
`useAppHomeProfileQuery`, `useEnrolmentQuery` and `useCredentialUsageQuery`
accept the same `readTarget`. `useImportAppHomeSnapshotMutation` and
`useClearAppHomeProfileMutation` accept `requestScope`, so an import or
clear cannot run under an account that signed in after it was requested.

A queued write with a scope rejects with `StationRequestAuthorityError` if
the Station or account changes before dispatch. Omitting the scope retains
the SDK’s default connection behavior. If a write was already sent when
access changed, read the original Station’s catalog before retrying. A
rejected response cannot undo a write the server already accepted.

### `useAgentToolsQuery(agentSlug: string | undefined, config?)`

Fetches tools for an agent. Disabled when `agentSlug` is undefined.

### `useModelsQuery(config?)`

Fetches the model catalogue from `GET /api/models` under the `model-catalog`
cache key. Do not treat this legacy catalogue as every engine's live model list;
connection-specific model catalogues have their own queries.

### `useModelCapabilitiesEnvelopeQuery(config?)`

Fetches the Bedrock model-capability catalogue with its provenance:
`{ capabilities, source: 'bedrock', complete }`. `complete: false` means the
catalogue could not be read, so `capabilities` is unknown rather than empty.

Use the envelope when the distinction between a complete empty catalogue and
unavailable enumeration matters. The list-only hook below cannot express
"not queryable"; `complete: false` is not evidence that a model is unsupported.

### `useModelCapabilitiesQuery(config?)`

List-only view over `useModelCapabilitiesEnvelopeQuery`, sharing its cache
entry. Cannot express "not queryable".

<a id="useprojectlayoutsqueryprojectslug-string-config-1"></a>

### `useProjectLayoutsQuery(projectSlug: string, config?)`

Fetches layouts for a project.

### `useProjectLayoutQuery(projectSlug: string, layoutSlug: string, config?)`

Fetches a single project layout.

### `usePersonalLayoutsQuery(config?)`

Lists the caller's own Boards — Layouts owned by a principal rather than a
project. Cache key: `['me', 'layouts']`. No parameter names the owner, because
no URL in this family does: the server resolves it from the request's own
authentication.

### `usePersonalLayoutQuery(layoutSlug: string | undefined, config?)`

Fetches one of the caller's own Boards. Cache key:
`['me', 'layouts', layoutSlug]`. Disabled when `layoutSlug` is undefined.

For a direct request, import `getPersonalLayout(apiBase, layoutSlug, opts)`
and `createPersonalLayout(apiBase, body, opts)` from
`@kontourai/station-sdk/client`. Pass the current authority in
`opts.requestScope`. To associate a private arrangement with a Project,
include `subject: { kind: 'project', projectSlug }` in the create body.
The signed-in principal owns the Layout. Use the list entry’s
`personalOnly` flag to omit promotion for a private review.

### `useCreatePersonalLayoutMutation(options?)`

Creates a Board. Invalidates `['me', 'layouts']` on success.

### `useUpdatePersonalLayoutMutation(options?)`

Patches a Board (`{ layoutSlug, update }`); omitted fields keep their stored
values. Invalidates the list and that Board's own key.

### `useDeletePersonalLayoutMutation(options?)`

Deletes a Board. Invalidates the list and REMOVES that Board's own cache entry
rather than invalidating it — refetching a record that no longer exists would
park a 404 under a key nothing should read again. Pass the slug, or
`{ layoutSlug, requestScope, keepalive }`: `requestScope` sends the write to
the Station it was decided on, and `keepalive` lets it finish while the page
closes. `usePromotePersonalLayoutMutation` takes the same two fields.

### `usePromotePersonalLayoutMutation(options?)`

Moves a Board into a project (`{ layoutSlug, projectSlug }`), where it becomes
that project's Layout under the same id. Invalidates `['me', 'layouts']`,
removes the Board's own key, AND invalidates
`['projects', projectSlug, 'layouts']` — the record crosses a scope boundary,
so a cache that refreshed only one side would tell two stories about it.

### `usePersonalAppOrderCapability()` and `useReorderPersonalLayoutsMutation(options?)`

`usePersonalAppOrderCapability()` reads whether the host advertises
`personalAppOrder`; `null` means its handshake could not be read, and an older
host answers the route 404. `useReorderPersonalLayoutsMutation()` posts every
slug in its new order to `/api/me/layouts/reorder` (client:
`reorderPersonalLayouts(apiBase, slugs)`). It reorders the `['me', 'layouts']`
cache at once, puts it back when the host refuses, and re-reads the list when
it settles.

### `usePluginPaneAppsCapability()` and `useAddPluginPaneAppMutation(options?)`

`usePluginPaneAppsCapability()` reads whether the host advertises
`pluginPaneApps`. An error means its handshake could not be read, which is not a
"no"; the hook asks again every five seconds until it has an answer. An older
host answers the route 404. `useAddPluginPaneAppMutation()` posts
`{ plugin, paneId }` to `/api/me/layouts/from-plugin-pane` and answers the
caller's Board that renders that pane, the one it already made when the pane
was added before. It invalidates `['me', 'layouts']`. The server refuses a pane
that needs a project, a plugin the caller cannot see, and every call while the
`pane-apps` Feature Preview is off. `isWorkspacePaneAppScreen` from the Pane
subpath says which panes qualify.

### `usePluginPaneAppRemovalCapability()`, `usePluginPaneAppBoardsQuery(plugin, config?)` and `useRemovePluginPaneAppsMutation(options?)`

`usePluginPaneAppRemovalCapability()` reads whether the host advertises
`pluginPaneAppRemoval`; `null` means its handshake could not be read.
`usePluginPaneAppBoardsQuery(plugin)` reads
`/api/me/layouts/from-plugin-pane/boards`: the caller's apps made from that
plugin's panes, as `remove` (unchanged) and `keep` (changed).
`useRemovePluginPaneAppsMutation()` posts `{ plugin, slugs }` to
`/api/me/layouts/from-plugin-pane/remove`, which deletes the named apps that
are still unchanged, and invalidates `['me', 'layouts']`.

### `usePluginLayoutAppsCapability(enabled?)` and `useAddPluginLayoutAppMutation(options?)`

`usePluginLayoutAppsCapability()` reads whether the host advertises
`pluginLayoutApps`, with the same errors and repeats as above.
`useAddPluginLayoutAppMutation()` posts `{ plugin, layoutSlug? }` to
`/api/me/layouts/from-plugin-layout` (client: `addPluginLayoutApp`) and
answers the caller's Board made from that plugin layout, the one it already
made when the layout was added before. It invalidates `['me', 'layouts']`. The
server refuses a layout that needs a repository, a plugin the caller cannot
see, and every call while the `pane-apps` Feature Preview is off.

### `useConversationsQuery(agentSlug: string | undefined, config?)`

Fetches conversations for an agent. Disabled when `agentSlug` is undefined.

### `useBrandingQuery(config?)`

Fetches the branding provider's answer (`appName`, `logo`, `theme`,
`welcomeMessage`). `theme` is `unknown`: the white-label overrides exactly as
the provider returned them, unvalidated, so parse them before use (see
[examples/custom-branding](../../examples/custom-branding/README.md) for the
shape and rules). An error answer rejects rather than resolving as no branding.

### `useConfigQuery(config?)`

Fetches app configuration.

### `useConfigProvenanceQuery(slug?, config?)`

Reads where each setting's value comes from, such as a stored file, the default
or a managed policy. Pass a Project slug to include that Project's overrides.
Station restores the last answer after a reload and does not reread it on mount.
Pass `{ refetchOnMount: true }` where the page must show a setting stored
elsewhere, as Settings does.

### `useNewChatDefaultCapability()` and `useRecordNewChatDefaultMutation()`

`useNewChatDefaultCapability()` reads whether the host advertises
`newChatDefault`; `null` means its handshake could not be read.
`useRecordNewChatDefaultMutation()` posts `{ agent, reason }` to
[`POST /config/new-chat-default`](api.md#default-for-new-chats) and refreshes
the config read. It resolves `{ recorded, newChatDefault }`: `recorded: false`
is the host keeping the default that already stood (its 409), not a failure.

### `useConfirmLanListenerNetworkMutation()`

Posts [`POST /config/lan-listener/network`](api.md#use-this-network-for-the-wi-fi-listener)
("Use this network" for the Wi-Fi listener) and refreshes the config read. It
resolves the listener's `LanListenerStatus`. A refusal rejects with an `Error`
whose message is the route's sentence and whose `status` is `403` (not the
local operator, or a managed policy, with its `code`), `404` (the preview is
off) or `409` (the setting is off, or no usable network).
`confirmLanListenerNetwork()` is the same call without React Query.

### `useStatsQuery(agentSlug, conversationId, config?)`

Fetches conversation stats. Disabled when either param is undefined. The
response's `engineMcp`, when present, is the engine's folded MCP status, which
a reopened conversation shows in place of the live list. Its `engines`, when
present, lists each engine's own usage; after an engine change the
conversation's own token figures are absent rather than a sum across engines.

### `useConversationUsageTreeQuery(conversationId, apiBase?, config?)`

Fetches the conversation's usage with its children (`getConversationUsageTree`,
[`GET /api/orchestration/conversations/:conversationId/usage-tree`](session-api.md#conversation-usage-tree-get-conversationsconversationidusage-tree)).
Enabled by default; disabled for an empty id or `config.enabled: false`. It
polls only when `config.refetchInterval` is set. A 404 (no conversation you
can read) and a 422 (a tree past its bound) reject with `StationHttpError`,
are not retried, and stop the poll.

### `useUsageQuery(config?)`

Fetches the retained Station-wide usage snapshot. Usage, period usage, receipt
rollup, achievement, and Insights hooks poll every 30 seconds while observed,
refetch on stale mount/focus, and accept caller configuration overrides. Active
server reads refresh the lifetime snapshot at most once a minute. A request's
success is not proof of complete provider reporting; retain source coverage and
snapshot metadata. A rescan invalidates all analytics and Insights queries.

An unsuccessful HTTP response rejects with `StationHttpError`, retaining its
status and the server's error message when supplied. Without a message, the
fallback names the HTTP status. A genuine transport rejection is preserved;
an HTTP error does not imply that Station could not be reached.

### `fetchInsights(days?, filters?)` / `useInsightsQuery(days?, filters?, config?)`

Return `UsageInsights` from `@kontourai/station-contracts/insights`, including
retained-scan coverage when the server supports it. Filters are part of the
query cache key. HTTP failures, `success: false`, and invalid rollup/coverage payloads
reject. Additive fields are preserved. Older servers may omit coverage; consumers must describe completeness
as unknown. Partial scans retain readable aggregates with a warning; unknown
scans and failed refreshes must not display cached totals as measured results.
See [Insights](api.md#insights) for retention and file-day boundaries.

### `useAchievementsQuery(config?)`

Fetches achievement data.

### `useProjectsQuery(config?)`

Fetches all projects. Hosts selecting among Station authorities should pass
`{ requestScope, requireRequestScope: true }`. The scoped cache key includes
the API base and authority key, and the HTTP reader refuses a response if that
authority changes before the body is consumed. With `requireRequestScope`, a
missing scope uses an isolated inert key and never exposes an older unscoped
cache entry.

### `useProjectChatDefaultsQuery(slug, config?)`

Fetches `GET /api/projects/:slug/chat-defaults` through
`getProjectChatDefaults`: the caller's `ProjectChatDefaultsView` for a new chat
in that Project, or `null` when the route answers 404 or 501 (an older Station,
no such Project, or a Station that does not compose it), meaning no Project
layer applies; other failures throw. Scoped like `useProjectRunLocationsQuery`
and keyed under `projectChatDefaultsQueryKey(requestScope, durableAuthorityId,
slug)`: `[PROJECT_CHAT_DEFAULTS_QUERY_KEY_PREFIX, apiBase, identity, slug]`
(`'project-chat-defaults'`), outside `'projects'`, because every chat start can
change it. A host reads or seeds that exact entry with the exported key
function; Station's first send reads it without waiting, only to tell a
Station that answered 404 (which may predate the `personalApprovalDefault`
hint) to receive the personal default as a pick. Disabled without a slug. `useUpdateProjectMutation` invalidates the
prefix. Station reads it through `ProjectsContext`'s
`useScopedProjectChatDefaultsQuery` (`staleTime: 0`, `refetchOnMount: true`)
in the start composers, a chat that has not started, and Project settings.

### `useProjectCheckoutFreshnessQuery(slug, config?)`

Fetches `GET /api/projects/:slug/checkout-freshness` through
`getProjectCheckoutFreshness`: how far the Project's checkout is behind its
upstream ([Project checkout freshness](api.md#project-checkout-freshness)), or
`null` when the route answers 404 or 501 (an older Station, including one whose
Stale checkout warning preview is off, a shared member, or no such Project); other failures
throw. Scoped like `useProjectChatDefaultsQuery`, under
`[PROJECT_CHECKOUT_FRESHNESS_QUERY_KEY_PREFIX, apiBase, identity, slug]`
(`'project-checkout-freshness'`), outside the persisted `'projects'` prefix.
Disabled without a slug. Station reads it through `ProjectsContext`'s
`useScopedProjectCheckoutFreshnessQuery` (`staleTime: 10_000`, refetching on
mount and window focus, since a pull happens outside Station) in Project
settings, enabled only while the preview is on.

### `useProjectRunLocationsQuery(config?)`

Fetches `GET /api/projects/run-locations` through `listProjectRunLocations`:
each Project's `ProjectRunsAt` by slug, or an empty map for a shared member. It
takes the same scoped configuration as `useProjectsQuery` and keys under
`[PROJECT_RUN_LOCATIONS_QUERY_KEY_PREFIX, …]` (`'project-run-locations'`),
outside `'projects'`, so a host that persists `'projects'` reads does not
replay a folder answer across reloads. The Project list does not carry run
locations, so mount this only where one is shown and fall back to the stored
folder until it answers. Station's start composer reads it through
`ProjectsContext`'s `useScopedProjectRunLocationsQuery`, with a 30-second
`staleTime` and `refetchOnMount: true` (Station's client default is `false`),
only while the composer is open.

### `useProjectQuery(slug: string, config?)`

Fetches a single project by slug. It accepts the same scoped configuration as
`useProjectsQuery`; the authority follows the slug in the key so existing
`['projects', slug]` invalidation prefixes still reach every scoped detail.
Unscoped callers retain the legacy key and ambient API-base behavior for
compatibility. Station's main-app Project list/detail consumers capture this
scope through `ProjectsContext`.
The host scope includes Connect's connection authority generation, plus a native
binding or the browser relay's account-continuation scope when applicable. A
direct browser cookie-account change that leaves the connection generation
unchanged is not independently detected by that scope. The durable cache
namespace below additionally uses the server's observed principal; that
observation still has to be refreshed after an account change.

### `useProjectIdentityQuery(slug: string, config?)`

Reads a Project's portable identity for personal-peer placement (#480). It
accepts the same scoped configuration as `useProjectQuery` — the cache key
carries the API base, authority key and slug, so a late identity response
for a previous Home or authority can never satisfy the current selection,
and `{ requireRequestScope: true }` disables a missing-scope read. Without that
flag, legacy calls retain the ambient API base. Station's
`useScopedProjectIdentityQuery` supplies the flag. Callers
that know the local Project record they selected should also pass
`expectedProjectId`: it joins the cache key and validates the response's
`association.localProjectId`, so a same-slug delete/recreate (or a stale
server answer) never delivers the previous incarnation's portable id or
resources as success — the read surfaces a typed
`ProjectIdentityIncarnationMismatchError` and recovers through the
ordinary refetch when fresh data carries the correct association. Omitted,
the hook keeps its prior slug-keyed behavior. The identity carries the
portable Project id plus its public repository
labels/ids (no checkout paths, no credentials); the declared
execution-root repository, else a sole repository, selects the executable
resource, while multiple repositories require an explicit choice. Only a
404 read carrying the not-prepared code is a verified not-prepared Project
(prepare one explicitly before placing it); a 404 without that code — an
older Station, a proxy, or a Project that no longer exists here — stays
unavailable with retry, never an absence claim or speculative setup help.
A denied, failed or malformed read refuses visibly and never reads as
absence. Offer eligibility stays unverified until an authorized
controller-side offer query exists — the receiving Station confirms on
submit. Placement itself is supported only through the portable
delegation intent (`project-portable`) dispatched by the delegation
launcher; the foreground thread-execution path has no portable admission
in this slice, so a non-portable Project workspace resolved onto a paired
Station is refused rather than run as an unrelated same-slug Project, and
the thread-default environment picker preserves — but no longer newly
offers — paired-Station selections. Paired Station chats (personal hosts)
start a fresh foreground conversation with an explicitly selected receiver
Project; it does not interpret a source workspace as portable execution authority.

Delegated task snapshots and inventory items can report `stalled` while the
serving Station's turn watchdog observes silence. The task remains active
and interruptible. A later read reports `running` after activity resumes.

### `delegateTask(apiBase, input, options?)` with files

The canonical client accepts optional `attachmentRefs` from
`prepareAttachmentStage` and `uploadAttachmentStage`. It checks that the
selected host advertises `delegationFiles: true` on its attachment-staging
capability before posting references, so an older host cannot silently strip
them. References carry metadata and digest, never upload grants or local paths.
The authenticated route binds them to server-owned task/turn identities and
writes validated bytes into a fresh directory inside the resolved workspace.
A definite pre-effect refusal releases the staged references and removes its
workspace directory, so an API caller can resend the same references. A possibly
invoked start or turn retains the binding and files; inspect the existing work
before retrying. The CLI additionally cancels its upload objects after a failed
request. `DelegationApiError.code` preserves the server's `stage_*` refusals and
`delegation_files_*` codes; see the [CLI refusal reference](cli.md#delegate).
The SDK's unsupported-capability refusal is also coded
`delegation_files_unsupported`.

This supports new current-host tasks with a shared workspace only; no
saved-Environment forwarding,
portable workspace, prepared attempt or Task room request. File limits and cleanup are described in
the [CLI delegate reference](cli.md#delegate).

### `getConversationTurnDirectory`

`getConversationTurnDirectory(apiBase, conversationId, cursor?, options?)` reads
up to 100 prompt excerpts and outcomes per page, without transcript bodies,
tools or file details. Later pages may supply `options.turnCountSnapshot` from
the first page to retain that count and skip a full-history recount. The conversation rail and turn browser share its
React Query entry, keyed by the owning Station and request authority. Selecting
an unloaded turn uses the bounded transcript loader. A `404` returns `null` for
the older-host fallback; other failures remain errors. This navigation read
uses the person's existing conversation access and does not enable the richer
CLI digest Feature Preview.

### `waitForSession`, `getSessionDigest` and `listSessionActivity`

`@kontourai/station-sdk/client` has one fetcher for each
[person Session read](api.md#person-session-reads) (#3427), the reads behind
`station sessions wait|digest` and `station activity`:

- `waitForSession(apiBase, sessionId, { until, timeoutMs?, afterEventCursor? }, options?)`
  makes one bounded wait of at most 50 seconds. Give the request a deadline
  longer than `timeoutMs` (`options.timeoutMs`). Its `SessionWaitAnswer` carries
  `waitingOnPerson` (`SessionWaitingOnPerson`) while a running Session is
  blocked on unanswered approval or input requests (#6292).
- `getSessionDigest(apiBase, sessionId, { turnLimit?, cursor? }, options?)`
- `listSessionActivity(apiBase, { projectSlug?, limit?, cursor?, activeWithinMinutes? }, options?)`

Each reads the public handshake first. A host that does not advertise
`sessionPersonReads` gets `SessionReadsUnsupportedError` and no request,
because an older host's `404` for an unknown path reads exactly like
`session_not_found`. A route refusal is a `StationHttpError` with its status
and `code`, plus `previewId` and `settingsPath` for
`feature_preview_disabled`. When no handshake can be read, the fetcher reads it
once more, uncached. A 5xx, 408 or 429 answer then throws a `StationHttpError`
with that status rather than reporting an older host. The answers that mean
"try later" (a gateway or edge status, 408 or 429) carry the code
`STATION_NOT_ANSWERING` (`station_not_answering`). The fetchers send the configured credential as a
person and never send a station-control caller.

For a compact preview, `@kontourai/station-sdk/session-digest` exports
`getLatestTurnDigest(apiBase, conversationId, options?)`. It requests one
turn directly. A 403, a 404 or an empty turn list returns `null`. Other
request failures reject the call. Pass the current request scope and
compare the returned `turnId` with the turn you intend to show. A newer
turn may have finished since a notification arrived.

### `listMilestones` and `followMilestones`

`@kontourai/station-sdk/client` reads the
[milestone feed](api.md#milestone-feed) (#5868) as the Station's operator, the
feed behind `station milestones`. It is a read you repeat: Station answers
each read at once and holds nothing between them.

- `listMilestones(apiBase, { projectSlug, after?, limit? }, options?)` returns
  one `MilestonePage` (`{ milestones, cursor, more }`). Without `after` the
  page is empty and its `cursor` is where the record stands now. `more` says
  the read stopped at its limit (1-100, default 50) or at the most events one
  read examines, so asking again at once may find more. The whole read, the
  credential resolution and the body included, ends at 30 s with
  `StationRequestTimeoutError` (or sooner when `options.signal` aborts, with
  its reason) unless `options.timeoutMs` says otherwise; `progressTimeoutMs`
  and every other option are ignored where they would lengthen it.
- `followMilestones(apiBase, { projectSlug, after?, limit? }, { intervalMs, signal?, onRetry?, readTimeoutMs? })`
  is an async iterator over `listMilestones`. When a page comes back without
  `more` it waits `intervalMs` and asks again from the cursor it was given;
  after a page with `more` it asks again at once. `intervalMs` must be an
  integer from 1000 to 3,600,000, or the call throws a `RangeError`. Every read
  has a 30 s deadline for the whole read, also with a `signal`;
  `readTimeoutMs` (an integer from 1000 to 30,000) can shorten it and cannot
  lengthen it. It yields each page that carries milestones, and returns when
  `signal` aborts. Its options are read once, when it is called.

  It waits `intervalMs` and asks again, telling `onRetry`, only on: a failure
  to reach Station or a connection reset (the platform's `TypeError` from
  `fetch`, when its cause names a socket error or, where the platform gives no
  cause, when it reads `fetch failed`, `terminated` or a browser's
  `Failed to fetch`), and
  `408`, `429` and `5xx` that are not an authority answer. A `TypeError` whose
  cause is something else (a redirect refused by `redirect: 'error'`, a
  certificate) ends it. **Everything else
  ends it** with the error thrown: any other status; a `5xx` that says who may
  read (a `503` `authentication_unavailable` ends it, other `5xx` pause and ask
  again); any answer that says who may read (`401`, `403`); a read that
  exceeds its deadline (`StationRequestTimeoutError`); a stale request scope
  (`StationRequestAuthorityError`, also when raised while a `5xx` body is
  read); a credential conflict (`StationCredentialConflictError`); a `404` with
  no code, which is a Station with no such route (it is hosted, an older one
  with the preview off, or it predates the feed: `MilestoneFeedUnsupportedError`); a
  successful answer that is not JSON or not a page; and a page with `more` that
  returns the cursor it was asked from (`MilestoneFeedProtocolError`).
  Nothing is asked again without the pause.

There is no stream. Both parse each page with `parseMilestonePage` from
`@kontourai/station-contracts/milestone-feed`: a field that contract does not
name is dropped, and a row that is not a milestone makes the page an error
rather than a gap. A row is `{ kind, sessionId, at }`. A route refusal is a
`StationHttpError` with its status and `code`.

### `useDelegateOrchestrationTaskMutation(apiBase?, options?)`

Dispatches one delegated task. The mutation variable is backwards
compatible with the original published shape — a plain `DelegateTaskInput`,
which resolves against the hook's `apiBase` default and the ambient
authority exactly as before. The recommended form is the per-invocation
envelope — `{ input, apiBase?, requestScope? }`. When the mutation function
begins, it copies the supplied address and authority before transport awaits:
a later authority rotation refuses instead of sending the old intent under new
credentials. Treat mutation variables as immutable after calling `mutate` or
`mutateAsync`; this wrapper does not snapshot the whole input at that public call.
The public request body stays exactly the input (prompt, target, optional
parent task) in both forms; the scope is transport-only and never sent.

### Durable Project query identity and startup seeding

A verified host may additionally supply `durableAuthorityId` to Project list,
detail and reorder configuration. Use the same non-empty identifier for readers
and mutations, derived from the server-observed environment, principal and public
grant. It replaces only the live authority-key segment in the data key; the API
base remains in the key and `requestScope` still guards dispatch and response
consumption. Never use an activation epoch, credential value or token hash as a
durable identity. Omitted or empty identifiers preserve prior live-key behavior.

The Station shell uses separate query clients and IndexedDB keys for verified
identities. Returning to a home requires a fresh observation for that activation;
a cached successful observation cannot activate old data during revalidation.
Failed or unsupported observations use fresh nonpersisted contexts. Other-home
copies and the old singleton blob remain on disk without being adopted into an
unverified identity. Mutations are neither saved nor hydrated from these snapshots.
This does not make connection evidence a substitute for account authentication or
qualify every legacy query, mutation, draft or queue path.

The internal [boot module](../../packages/sdk/src/boot.ts) implements
`fetchBootPayloadAt(apiBase, options?)` and
`seedBootPayloadGuarded(queryClient, payload, startedAt, isCurrent)` for Station's
host. `/boot` is not in the package export map; external consumers must not
infer an importable subpath from this source file. The host captures the
origin and request authority before fetching; its guard verifies both that
captured authority and the destination client. Seeding checks it before every
cache write and preserves newer individual reads. For the browser's own Station,
the host imports this module and resolves the local UI session while the live
authority observation is pending. An authenticated local session permits the
captured-origin payload read; its result stays outside the query cache until
the observation verifies. Persisted restoration also remains observation-gated.
A switch or credential rotation discards the old activation's result.
Native boot follows the same overlap through its captured host transport: it
passes the captured `requestScope` and enrolled-credential requirement through
the SDK's guarded `getJson` boundary instead of local-session admission. An
aggregate refusal leaves individual reads available.

The [SDK Project queries](../../packages/sdk/src/query-domains/workspaceProjects.ts),
[host Project context](../../src-ui/src/contexts/ProjectsContext.tsx),
[authority namespace](../../src-ui/src/lib/authorityNamespace.ts), and
[query-client owner](../../src-ui/src/contexts/AuthorityQueryContext.tsx)
separate live request admission from persisted data identity.

### `useProjectConversationsQuery(projectSlug: string, limit?, config?)`

Wraps the legacy `fetchProjectConversations` endpoint. The query reports HTTP
and response failures through its error state. The current Project view uses
the scoped channel and Task room queries. See `fetchProjectConversations` below.

### `useRenameConversationMutation()`

Renames a conversation and invalidates that agent's conversation list and the
conversation inventory on success. It resolves with the updated conversation,
whose `title` is the one now shown: an empty name clears the name a person gave
a chat an engine runs, and the answer carries its automatic title. Offer it only
where the item's [`canRename`](contracts.md#conversation-titles) is true.

### `useConversationDeletionPreviews(ids)` and `useDeleteChatMutation()`

The preview hook reads the consequences of deleting each chat. Each result
reports its own error and whether the chat is gone (404 or 410). Other
errors trigger another read while the preview stays open. The preview
does not delete anything.

Pass the thread ID to the mutation to send `deleteConversation`. On success
it refreshes conversation lists and inventory. Check the
[deletion outcome](session-api.md) before reporting completion. A
`finishing` result means cleanup is still running.

### `useDeleteConversationMutation()`

Deletes a conversation, invalidates that agent's conversation list, and removes its cached message query on success.

### Read markers

Unread state is kept by the server (see
[read marker contracts](contracts.md#read-marker-contracts)). Conversation
inventory items carry `readState` (`version`, `seenVersion`, `unread`); read it
rather than comparing `acknowledgedAt` or `updatedAt` yourself. `version` is
the conversation's content version: a monotonic, opaque number that moves only
when readable content arrives, never its `updatedAt`. Compare it only with
versions of the same conversation. `{ version, unavailable: true }` means the
server could not read it: show it as unknown, never as read.

- `useAcknowledgeConversationMutation()` takes `{ conversationId, updatedAt,
  readVersion? }`: `readVersion` is the content version the client rendered
  (`readState.version`) and is what the server marks read; `updatedAt` is the
  inventory version shown, kept as "last viewed". With `readVersion` the
  cached row reads as read at once; if the server refuses, the row is restored
  and the mutation rejects. Without it (older callers) the server records only
  "last viewed" and marks nothing read, so the row stays unread. An unknown
  row stays unknown until the server answers.
- `acknowledgeConversation(apiBase, conversationId, updatedAt, opts?,
  readVersion?)` is the same call without React Query.
- `useMarkReadMutation()` marks `{ target, version }` read for any kind, with
  the same immediate update for an agent conversation.
- `useReadMarkerSummaryQuery(targets, config?)` reads up to 100 agent
  conversations, Project rooms (`{ kind: 'project-room', projectSlug,
  roomId }`) and Task rooms (`{ kind: 'task-room', taskId }`) in one request.
  It is disabled for an empty list.
- `markRead(apiBase, target, version)` and
  `fetchReadMarkerSummary(apiBase, targets)` are the same calls without React
  Query. `readMarkerQueries` owns the cache keys.

Gate the summary and mark calls on the handshake's `readMarkers` flag: an
older host answers them 404. Open clients of the same person refresh on their
own: the shared orchestration event stream re-reads the inventory and
read-marker queries when that person's marker moves, coalesced with the
inventory's own refresh.

### `useCreateProjectMutation(requestScope?)`

`useCreateProjectMutation(requestScope?)` accepts an optional captured host
request scope and a `repositoryAcquisitionId` in its input. Station revalidates
the ready acquisition and derives the working directory before creating the
Project. The returned `ProjectConfig.repositorySource` is historical,
server-owned provenance. It does not authorize execution or replace the
workspace checks when an Agent starts. See [repository acquisition](api.md#repository-acquisition).

Without a `workingDirectory`, Station makes the folder. `parentDirectory` says where;
it is not stored on the Project. See [where a new Project goes](api.md#where-a-new-project-goes).

Operator callers may additionally supply `creationRequestId` and
`starterLayoutId` (or `null`) to retain one exact create/setup intent. Query
`GET /api/projects/creation-requests` for caller availability, then inspect the
UUID at `/api/projects/creation-requests/:id` after an uncertain response. A 404
there means that nothing was made, and the same UUID can be sent again.
`applyProjectLayout(apiBase, slug, layoutId, opts?)` accepts
`opts.creationRequestId` and optional `opts.retryUncertain` alongside the
captured request scope. These fields are sent as apply input; the server still
owns reserved Project/Layout IDs and refuses a changed starter or Project.
The no-UUID paths retain their existing behavior. See [durable creation](api.md#durable-project-creation).

Creates a new project. Invalidates `['projects']` on success.

### `useUpdateProjectMutation()`

Updates a Project. Pass the host-captured `requestScope` in the mutation
variables to bind the update and its cache refresh to the selected Station
and account. Calls without a scope invalidate `['projects']` on success.

### `useDeleteProjectMutation()`

Deletes a Project. A running chat can prevent deletion after Station has
put the Project on hold. The mutation invalidates `['projects']` and
`['scheduler']` on success or failure and removes the Project's cached
details only on success.

### `useProjectLifecycleMutation(slug: string)`

Pauses, resumes, archives or unarchives a Project
(`POST /api/projects/:slug/lifecycle`); takes the action and resolves to its
`ProjectLifecycleResult`. Invalidates `['projects']` and `['scheduler']`.

### `useProjectDeletionPreviewQuery(slug: string, config?)`

What deleting the Project removes, stops and keeps
(`GET /api/projects/:slug/deletion-preview`), as `ProjectDeletionPreview`.
A count that could not be read is `null`, not 0. `describeProjectDeletion`
from `@kontourai/station-contracts/project-deletion` turns the preview into
the lines the app and the command line show, and `projectDeletionRefusal` says
why the Project can't be deleted now. `deleteProject` returns `{ cleaned }`;
with `false`, Station keeps clearing the rest by itself. On a personal
Station only the Station owner with full standing may delete a Project.
The Project owner role alone is insufficient.

### `useProjectSchedulesCapability()`

`true` when the host advertises `projectSchedules`: it runs a scheduler job
with a `projectId` as a Task in that Project. An older host would create a
plain job, so offer Project schedules only on `true`.

### `useSchedulerJobDisplayNameCapability()`

`true` when the host advertises `schedulerJobDisplayName`: it stores a job's
`displayName`, renames it on update, and derives the slug when a create names
none. An older host drops the field and still answers success, so offer
renaming only on `true`; `null` means the handshake could not be read.

### Paused scheduler creation

`createJob` with `enabled: false` checks the selected provider's
`create-paused` capability before sending a create. On an older host or a
provider without support, it refuses before making a write.

### `useCreateLayoutMutation(projectSlug: string)`

Creates a new layout within a project. Invalidates project layouts on success.

### `useAddLayoutFromPluginMutation(projectSlug: string)`

Adds a layout from an installed plugin to a project. Invalidates project layouts on success.

### `useAddProjectLayoutFromPluginMutation()`

Adds a layout from an installed plugin to any project by passing `{ projectSlug, plugin }`.
Invalidates `['projects']` and the target project's layout list on success.

### `useKnowledgeDocsQuery(projectSlug, namespace?, config?)`

Fetches knowledge documents for a project, optionally filtered by namespace.

### `useKnowledgeStatusQuery(projectSlug, config?)`

Fetches the knowledge index status for a project.

### `useKnowledgeSearchQuery(projectSlug, query, namespace?, config?)`

Performs semantic search across a project's knowledge base.

### `useKnowledgeNamespacesQuery(projectSlug, config?)`

Fetches knowledge namespaces for a project.

### `useKnowledgeDocContentQuery(projectSlug, docId, namespace?, config?)`

Fetches the content of a specific knowledge document as a `string`. Disabled when `docId` is null.

### `useKnowledgeTreeQuery(projectSlug, namespace, config?)`

Fetches a namespace's directory tree as one root `KnowledgeTreeNode`; its
`children` are the top-level entries.

### `useKnowledgeFilteredQuery(projectSlug, namespace, filters, config?)`

Fetches the namespace's `KnowledgeDocumentMeta[]` matching `filters`, such as
`{ metadata: { status: 'draft' } }`.

### `useKnowledgeScanMutation(projectSlug)`

Requests the directory scan with optional extensions/include/exclude patterns
and invalidates document, status and namespace queries. The result counts
`indexed` (new files), `updated` (paths already in the namespace whose content
changed, read again), `alreadyIndexed` (paths already there and unchanged, left
as they were), `skipped` (empty, oversized or failed files), `ignored` (files
and folders left out by a leading dot, a build folder or a `.gitignore`),
`unreadableFolders` (folders left out because Station could not use their
`.gitignore`: unreadable, a link, too large or written in syntax it does not
interpret), `tooDeepFolders` (folders left unread below the depth cap) and
`limited` (the walk stopped at a file, entry or depth cap). A completed file-store scan is not
proof that every root is indexed for semantic search; indexing has separate
owners described in the [Knowledge guide](../guides/knowledge.md).

### `useKnowledgeSaveMutation(projectSlug, namespace?)`

Saves/uploads a document to the knowledge base.

### `useKnowledgeDeleteMutation(projectSlug, namespace?)`

Deletes a single knowledge document.

### `useKnowledgeBulkDeleteMutation(projectSlug, namespace?)`

Bulk-deletes knowledge documents.

### `useGitStatusQuery(location, config?)`

Accepts `{ projectSlug, workingDir }`, not a bare path. Disabled unless both
fields are nonempty. The request carries both to `/api/coding/git/status`;
the server owns Project/path admission. A folder that is not there answers
`{ isRepo: false, folderMissing: true }`. Any other response with `success: false`
becomes `null`, so that value is not proof of a clean repository.
The status endpoint accepts `compareProjectBase=1` for an optional
`projectBase` comparison to the Project repository's locally recorded
`origin` default branch. The response identifies the exact ref and reports
ahead and behind separately from the upstream counts. `unpushed` is what is
still to be pushed: the same as `ahead`, or for a branch that follows none yet,
the commits no remote has. `versionControl: 'jj'` marks a repository that uses
jj, which leaves Git on no branch: `branch` then names nothing to show. An
unresolved comparison returns `projectBase: null`. The standard hook leaves this comparison off.

### `useGitLogQuery(location, count?, config?)`

Accepts the same `{ projectSlug, workingDir }` location. Default count: 5;
disabled unless both fields are nonempty. A `success: false` envelope currently
becomes `[]`, which does not establish an empty repository history.

### `useGitBranchesQuery(location, config?)`

Accepts the same `{ projectSlug, workingDir }` location and reads
`/api/coding/git/branches`, returning `GitBranch[]` (`name`, `sha`, a relative
committer `date`, `current`, and `openIn`, another folder that has the branch
open). Disabled unless both fields are nonempty. A
`success: false` envelope currently becomes `[]`, which does not establish a
repository without branches.

### `useReposQuery(location, config?)`

Discovers the git repositories under a folder through `/api/coding/repos` and
returns `ReposResult`: `{ workspace, workspaceIsRepo, repos }`, where each
`DiscoveredRepo` carries its symlink-resolved `root`, `name`, `relativePath`
and the current `branch` reported by Git (which can be `HEAD` when detached),
or an empty string when the branch read fails or the repository is not owned by
the Project. `versionControl: 'jj'` marks one that uses jj. Discovery is bounded: the walk stops at 24 repositories and skips
heavy directories, so an over-broad folder is sampled, and identical
concurrent asks share one scan. For a Project rooted inside a repository,
the list also includes that enclosing checkout when the same confined Git
read used by Diff accepts it. It counts toward the 24-repository limit.
`location` is a `ReposLocation`, `{ projectSlug?, workingDir }`. The existing
Project read policy governs the named folder. Only the operator in person
can discover repositories in a prospective folder. The query requires a
`workingDir`. A `success: false` envelope becomes an empty result marked
`answered: false`, and `folderMissing: true` when the server said the folder
does not exist (`409 folder-missing`), so "no repositories" can be told from
"could not read". For that prospective-folder read, and only there, a folder
that is a repository root also carries `workspaceStatus`
(`{ branch, uncommittedChanges }`, from git itself); a Project read and a
folder git could not read do not. All three fields are optional.

For a folder on a specific Station, pass the current `requestScope` to
[`useFileSystemBrowseQuery(path, config)`](../../packages/sdk/src/query-domains/fileSystemBrowse.ts).
The cache key includes the Station and sign-in. Leaving the picker cancels an
unused scoped read and releases its cached listing.

Folder entries (`GET /api/fs/browse`) carry an optional
`isGitRepository`, true only for a folder whose `.git` is a real directory
holding `HEAD` or a worktree's `gitdir:` file naming an existing git directory (a symlink is never followed).
Only the operator in person, the authority New Project's own form needs, is
told; every other caller, including a read-only paired credential, gets the
listing without it. Absent means unknown, never "not a repository", and a
listing wider than 500 folders marks only its first 500.

### `useCodingFilesQuery(location, apiBase?, config?)`

Reads the file tree for a Project and its working directory. The hook requires
both `projectSlug` and `workingDir` before it runs. Its fetcher,
`fetchCodingFiles(location, apiBase?)`, returns an array of file and folder
entries. An empty array means the folder has no entries. A missing or invalid
list rejects the read. HTTP errors preserve the status and Station error code,
including `403 outside-project` for a folder outside the permitted checkout.

The file tree, `useCodingFileContentQuery` and `useCodingDiffQuery` cache each
Project and explicit API base separately, even when the folder path matches.
Folder refreshes after a write still cover all views of that folder.

### `useGitCheckoutMutation(location)`

Takes the same `{ projectSlug, workingDir }` location as the git reads.
`mutate({ branch, create? })` posts to `/api/coding/git/checkout` and resolves
to `GitCheckoutResult` (`{ branch }`, the branch HEAD now names). `create`
creates the branch from HEAD.

A branch that another folder has open returns `409 branch-open-elsewhere`, and
the message names the folder. Nothing is switched.

In a repository that uses jj, checkout, commit and push return `409 uses-jj` and
change nothing: jj and Git each keep their own record of a write.

### `useGitCommitMutation(location, config?)`

`mutate({ message, revision, paths })` commits the chosen files as the folder
holds them: staged or not, new, moved or deleted. Take `revision` and `paths`
from `useCodingChangesQuery(location)`, whose answer is `{ diff, files,
nested?, undrawn?, revision, patchError? }` compared with the last commit.
`nested` lists repositories a commit leaves out. `undrawn` lists the files the
patch does not contain: a possible secret, a link, one that is too large, or
whatever no longer fits. `undrawnReasons` says why, by path (`secret`, `link`,
`large`, `full`, `closed`, `staged`, `unclear` or `changed`). `unnamed` counts
changed files whose name is no text; nobody can choose them. `changing` means
that files changed during every attempt to read: the patch may be a moment old.
Say so beside the patch. `fetchCodingDiff` returns only a string, so it fails
instead. When Station knows the files but cannot draw the patch, `patchError`
says why, and the files can still be committed. Each file has its `path`,
`change` (`new`, `changed` or `deleted`), whether any of it is `staged`, and a
`concern` when a new file looks like a secret.

If the folder no longer matches `revision`, nothing is committed and the route
returns `409 changes-moved`. A file left out keeps its change, and stays staged
if it was. During a merge, cherry-pick or revert Git records everything or
nothing, so leaving a file out returns `409 partial-merge`. `409 detached-head`
and `409 no-author` name what to set up first. A `409 secrets` names the files
in `error.details.files`. Station skips nested repositories. If the index has
unresolved conflicts, `/api/coding/git/commit` returns `409
unresolved-conflicts` before staging anything. Resolve and stage those files in
Git before retrying. Success resolves to `GitCommitResult` (`{ sha,
changedByHook? }`); the second lists files a Git hook changed. The server
resolves the Project's own folder from `projectSlug`. `workingDir` selects a
repository inside it.

### `useGitPushMutation(location)`

`mutate({ remote?, branch?, setUpstream? })` pushes through
`/api/coding/git/push` and resolves to `GitPushResult` (`{ output, remote? }`).
`remote` is optional: Stations released before SDK 0.8.0 answer with `output`
alone.

Commit and push act in the Project's folder, a repository inside it, or one of
its own worktrees (a chat's separate copy), on that folder's branch. They are
the Station operator's act: the server answers any other caller with `403`,
and the SDK grants nothing of its own. A write whose
location lacks a Project or folder rejects without sending a request. A
server refusal rejects with a `StationHttpError` carrying the HTTP status and
the server's `code` when supplied. Its message includes validation reasons
when available, otherwise the server's `error` sentence. A successful write calls
`refreshFolderReads` for that folder. A refused commit does too, because the
folder may no longer be what was shown.

### `refreshFolderReads(client, folder, options?)`

`@kontourai/station-sdk/folder-reads` is the one place that knows which cached
reads say what a folder holds: Git status, branches and log, the changes and
their patch, repositories, the file tree and file contents. It invalidates
those reads for one folder, and for its parents and children, because they show
the same files. A separate copy beside the folder is left alone. A view on
screen reads again at once, and a closed one when it opens.
`refreshAllFolderReads(client, options?)` does the same for every folder. Pass
`{ refetchType: 'none' }` to only mark the answers as old.

Station's window calls these by itself: when an agent's step that may write
files ends, when a run ends, after missed events, and when the window is in
front again. Several steps in a row are read together, at most once every two
seconds per folder. A change made outside Station while the window stays in
front shows after the next of these.

### `useProviderCommandsQuery(provider, config?)`

Reads `/api/orchestration/providers/:provider/commands`; disabled for a missing
provider. Station's slash-command caller selects `'acp'` after checking the
Agent catalog's `engineConnectionType`. This is provider-level command data,
not an Agent-specific durable catalog. A command's optional `connectionIds`
names the engine connections that list it; without it, every connection of the
provider does. The previously documented
`useAcpCommandsQuery` is not a current SDK export.

### `useAgentInvokeMutation(agentSlug: string)`

Agent invocation mutation returning a `useMutation` result. Use its completion
and error state; `mutate` being non-awaiting does not make effects fire-and-forget
or authorize an automatic retry.

```tsx
const { mutate } = useAgentInvokeMutation('my-agent');
mutate('Summarize this document');
```

### `useInvokeAgent<T>(agentSlug, content, options?, config?)`

Invokes an agent from a query function and caches the result. Cache key:
`['invoke', agentSlug, content, options]`. This is effectful, not an inert read;
query lifecycle/refetch policy can invoke it again. Prefer an explicit mutation
for a user action rather than treating this helper as an exactly-once command.

```tsx
const { data, isLoading } = useInvokeAgent('my-agent', 'Summarize this', {
  schema: { type: 'object', properties: { summary: { type: 'string' } } },
});
```

### `conversationQueries.list(agentSlug)`

Shared query-factory entry for agent conversation lists. Use this when a feature needs `useQueries` or other query-factory composition without reintroducing inline transport logic.

### `useApiQuery<T>(queryKey, queryFn, config?)`

Station's config-change event invalidates Trust bundle/report and Task answer
support queries within the current authority's query client. Trust readers
refetch invalidated data when remounted; Task answer support retains its
existing fresh-authorization mount policy. Disabled observers remain disabled.
Trust requests carry cancellation through API-base resolution and transport.
See [Trust query owners](../../packages/sdk/src/query-domains/trustBundles.ts)
and [the config-change consumer](../../src-ui/src/hooks/useServerEvents.ts).

Generic query hook for a caller-owned async function. It passes an AbortSignal;
the function must use it and handle HTTP status, response validation and
authority. The following host-supplied reader must already implement those
checks for the captured `requestScope`:

```tsx
const { data } = useApiQuery(
  ['my-data', requestScope.apiBase, requestScope.authorityKey],
  (signal) => readCustomData(requestScope, signal),
);
```

### `useApiMutation<TData, TVariables>(mutationFn, options?)`

Mutation hook with optional cache invalidation on success.

It does not turn a raw `fetch` callback into an authenticated, validated or
exactly-once operation. Here `saveCustomData` is a host-owned writer that
captures its destination and validates the response; it is not an SDK export.

If the success callback throws after the request completes, the caller receives
that error and the configured caches are still invalidated.

```tsx
const mutation = useApiMutation(
  (vars: { name: string }) => saveCustomData(requestScope, vars),
  { invalidateKeys: [['agents']] }
);
mutation.mutate({ name: 'new-agent' });
```

<a id="useinvalidatequery-querykey--void"></a>

### `useInvalidateQuery(): (queryKey) => Promise<void>`

Returns a stable function that invalidates matching query-key prefixes. Its
promise comes from React Query's invalidation; callers can await that operation
instead of assuming the request completes when invalidation is scheduled.

### `useQueryClient`

Re-exported from `@tanstack/react-query` for direct cache access.

---

## Bridged chat requests

For a chat bridged through the current host, the target API base and captured
request authority remain distinct. `interruptOrchestrationTurn` and
`resolveOrchestrationRequest` accept `requestScope`;
`dispatchOrchestrationCommand` accepts it in its fourth options argument.
The runtime-event-content hooks accept `apiBase` and `requestScope` in their
input. Increment `useApprovalContentQuery`’s optional `refreshVersion` when
Station asks the client to reload the binding after an approval attempt.
`useChildWorkTranscriptTailQuery` reads a child transcript the way a
chat reads: the latest messages first (`tail`), older ones through
`fetchPreviousPage`, and, while `running`, only the messages past its last
`endOffset` every two seconds; `refreshLatest` reads past that cursor now and
`reload` starts again from the latest messages; a cursor the transcript has
shrunk behind also starts again there. Against a Station from before page
ranges (pages without `endOffset`), it pages forward by `nextOffset`
(`hasLaterPage`, `fetchNextPage`) and re-reads its pages while `running`.
`useChildWorkTranscriptQuery` pages forward from the first message.
`useChildWorkTranscriptQuery` also accepts `requestScope` in its input
and the target API base as its second argument. Its optional `running` input
refreshes a visible engine transcript every two seconds through React Query.
The caller supplies current child-work state and stops polling after settlement;
a changed revision can request the final read. The shell refreshes the parent
inventory when opening a child reader and derives delegate streaming state from
the current Session's child-work facts.
Chat opens engine children with a parent `session` and `child` selector;
delegates use `childSession` for their own Session thread. `childTitle` labels
the breadcrumb. These selectors identify the child transcript. Sending a child
instruction separately requires current operation access, a writable parent,
and a steer target reported for the child’s active turn. The pane consumes each child request once and retains
an already-open parent Chat, including its draft, when the bound parent matches.
A bound parent matches a child request when the request's reporting session
belongs to that Chat by the Agents pane's rule (`threadInChat`), including an
earlier session of its conversation; a cold-loaded Chat binds before a child
request is read against it. While the session list that places an earlier
session is still loading, the request waits. If that read fails, the child's own
record opens; choosing another chat first drops the request.
Explicit target reads partition
cache entries by that target and authority. These options grant no access and
expose no outbound peer credential.

The [Station connection contract](../design/station-connection.md) binds these
options to host/direct/relay leases. For relay, `targetApiBase` names S's tunnel
subtree while `requestScope` continues to name S's credential authority. For a
direct connection both belong to R's independently paired profile. Credential
and raw-egress resolvers receive the captured selector; equal origins do not imply
equal principals. Never temporarily select a profile or forward R's credential
to S. Lease retirement fences dispatch, response readers and stream chunks.

The [conversation transport](../../src-ui/src/components/conversation/conversation-transport.ts)
binds send, Stop, steering, request inspection/answers and delivery lookup.
`steerTurn(apiBase, input, opts?)`, `inspectSteerInput(apiBase, input, opts?)` and
`getConversationUsageTree(apiBase, conversationId, opts?)` accept captured
`ClientRequestOptions.requestScope`. `setOrchestrationApprovalMode` takes
`requestScope` in its input; `useConversationUsageTreeQuery` also scopes its read.
Content inspection is URL-and-authority qualified. Shared controls consume
capability decisions from that connection; reachability cannot grant full access
or folder authority.

The [attachment adapter](../../packages/sdk/src/client/attachment-staging.ts)
keeps the ephemeral receiver upload grant separate from the credential that
authenticates S's tunnel. Binary uploads/media preserve bytes. A typed
[target refusal](../../packages/contracts/src/peer-chat.ts) is definite only when
its source envelope, target and original mutation key match the current relay
lease. R's authentication failure is HTTP 424 and must not retire S's credential.
An unverified error or lost response remains uncertain; retain the key for lookup.

## API Functions

Imperative API calls — use in event handlers, slash commands, or anywhere hooks aren't available.

### Turn steering and acknowledgement retries

`steerChildWork(apiBase, { threadId, childId, turnId, input, clientInputId })`
accepts a text string, or `{ text, attachmentRefs }` for a child whose current `controls.steer.images` is true. An image-only message uses empty text. The refs come from the current person's completed image stages. Older hosts reject this structured input. The SDK uses a distinct child-only command; `getChildWorkInstructions` reads its
separately paged Station-attributed history. Both require the host's
`childWorkSteering` capability. React clients can use
`useSteerChildWorkMutation` and `useChildWorkInstructionsQuery`. Retain the
same target, text and key when checking an uncertain delivery; a confirmed
receipt does not send it again. The mutation does not retry automatically. The
host capability establishes the API surface, not permission or provider support:
read and operate authority are checked separately, and Codex v2 can refuse direct
input even when v1 accepts it. An older host rejects the distinct command rather
than steering the parent.

`steerOrchestrationTurn({ threadId, text, turnId?, clientInputId?, apiBase? })`
sends input to an open turn. It chooses a `clientInputId` when omitted and
always uses the protected `steerTurnOnce` wire command, which older servers
reject before invocation. The result returns the chosen `clientInputId`; on
failure, `sentTurnKey(error)` retrieves it without replacing the error.
Pass that ID as `clientInputId` on a deliberate retry, retaining the original
Session, turn and text. The server
journals the adapter attempt before invocation and returns a confirmed same-ID
result without sending it again. `outcome: 'indeterminate'` means delivery cannot
be confirmed; retain the input for review and do not automatically send it as a
new turn. Before retrying uncertain input, call
`inspectOrchestrationSteerInput({ threadId, text, turnId?, clientInputId, apiBase? })`.
A confirmed result retires the pending message; `indeterminate` or an unsupported
lookup keeps it held. Only `not-received` permits a protected same-ID first
attempt. A successful save of the pending identity precedes a composer mutation;
a failed save prevents engine invocation. Unsupported, busy, and no-active-turn outcomes remain
explicit. See [Session API steering](session-api.md#lifecycle-control-commands) for the public
command and engine-specific placement. The composer offers ACP's interrupting
cancel, wait, and continuation fallback separately from native steering, and
holds Station-owned steering for an observed boundary.


`sendMessage`, `streamMessage`, `invokeAgent`, `invoke`, `callTool` and
`fetchConfig` are legacy ambient-base helpers using direct `fetch`. They do not
automatically use the host's native or encrypted broker transport. For those
hosts, choose client/Session operations that cover the required workflow and
accept an explicit API base and current request options.

### `resolveConversationOpen(conversationId, apiBase?, options?): Promise<ConversationOpenResolution>`

Resolves one inventory row under the server's request-derived authority before
a caller treats it as a writable Session. The discriminated result is
`resolved`, `fork-ready`, `fresh-context-ready`, `missing-session`, or `unavailable`. Only `resolved`
can carry a current Session identity. `fork-ready` identifies an authorized saved
fork whose copied transcript is available under `transcript.owner: 'fork-context'`;
it has no provider Session or runtime execution binding until first send.
`fresh-context-ready` identifies an authorized empty-context reservation. It
exposes `predecessorSessionId` and `reservedSessionId` separately from any
execution, and its earlier messages remain readable in the runtime transcript.
Successful arms carry the server-derived `canContinue` decision. A pending first
start may return `canContinue: false` with `continuationPending: true`; clients
must wait rather than fabricate a Session identity. A current server also says on
the `resolved` arm whether the next ordinary turn starts a new Session
(`nextTurnStartsSession`, #4179). The field is optional: older servers omit it,
and so does a server that would refuse that turn (a handoff awaiting its target,
or a context delivery not yet reconciled). A value that is not a boolean is
refused as `invalid-response`.
Every arm may also carry `callerAccess` (`{ continue, startChat }`): whether
the server's HTTP boundary would let THIS caller post
`POST /api/orchestration/chat/:conversationId/continue` or
`POST /api/orchestration/chat`. Older servers, and requests with no
authenticated principal, omit it; treat absent as unknown. A present value that
is not that pair of booleans is refused as `invalid-response`.
Transport, rejection, and invalid wire failures throw a
typed `ConversationOpenResolutionFailure` rather than degrading to an empty
chat. Optional `options.signal` cancels the request and `options.timeoutMs`
sets its deadline, including JSON body consumption. Picker opens and active retries use the default request behavior without
per-call options; they add no command deadline.

Import this exceptional-path API from
`@kontourai/station-sdk/conversation-open`. Keeping it on a dedicated subpath
prevents the parser and transport from joining the initial application bundle
through the root SDK barrel.

### `sendMessage(agentSlug, content, options?): Promise<SendMessageResult>`

Posts `{ input, model? }` to Station's `POST /agents/:slug/invoke` and resolves
with the Agent's reply. The route runs one turn of an active Station-engine
Agent without a conversation or Dock entry, so the only option is `model`. To
continue a conversation or send attachments, use `streamMessage`. This is not
the canonical orchestration chat/Session API and does not dispatch an
arbitrary external-engine Agent. Use the bound chat actions or the
[Session API](./session-api.md) for that workflow. Request authorization,
available runtime Agents and provider configuration still apply.

```ts
interface SendMessageOptions {
  model?: string;
}

interface SendMessageResult {
  text: string;
  runId?: string; // the native invocation record; older servers omit it
}
```

```ts
const { text } = await sendMessage('my-agent', 'Hello');
```

A refusal, such as 404 for an unknown Agent, rejects with the route's `error`
text. A received response with no reply text rejects as an invalid response.
Like `invokeAgent`, a 409 uncertainty envelope, or a response lost after the
request was sent, rejects with `NativeInvocationIndeterminateError`. Work may
have started, so do not retry automatically.

### `streamMessage(agentSlug, content, options?): Promise<StreamMessageResult>`

Posts one user turn to Station's `POST /api/agents/:slug/chat`, the same route
and request body as `streamConversationTurn`. It reads the route's server-sent
events and resolves once Station sends `[DONE]`. `model`, `conversationId` and
`userId` travel in the request's `options`. `attachments` (`{ data, type }`,
where `data` is a URL or data URL and `type` its media type) become file parts
of the user message.

```ts
interface StreamMessageOptions {
  model?: string;
  conversationId?: string; // omit to start a new conversation
  userId?: string; // the conversation owner; defaults to the signed-in user
  attachments?: ChatAttachmentInput[];
  onChunk?: (text: string) => void;
  onComplete?: (result: StreamMessageResult) => void;
  onError?: (error: Error) => void;
}

interface StreamMessageResult {
  text: string; // every text delta, joined
  conversationId?: string;
  clientTurnId?: string; // from the X-Station-Client-Turn-Id header
  finishReason?: string;
}
```

```ts
const { text, conversationId } = await streamMessage('my-agent', 'Explain this', {
  onChunk: (delta) => output.append(delta),
});
await streamMessage('my-agent', 'And then?', { conversationId });
```

`onChunk` receives each reply text delta, in order. Other frames, such as
reasoning, tool and approval frames, are not surfaced. A turn that waits for a
tool approval waits for the person to answer it in Station. `onComplete`
receives the value the call resolves to. `onError` receives the error the call
rejects with, once. A refused request rejects with `StationHttpError` (`status`,
the route's `message`, `code`, `details`, and `outcome: 'indeterminate'` for a
turn that may already have run). An `error` frame, a malformed frame, or a body that ends
before `[DONE]` rejects with `StreamMessageError` (`code` and `statusCode` when
the frame carried them). After an `error` frame the helper reads on to
`[DONE]`, so the route can settle the turn. For Station's user-facing chat,
prefer its canonical Session stream.

### `invokeAgent(agentSlug, content, options?): Promise<any>`

Invokes an Agent without creating a Dock entry. Supply a JSON Schema object,
not a Zod instance, in `schema`. The named-Agent route adds it to the prompt and
attempts to parse JSON from the response; it does not validate the result against
that schema, and parsing failure leaves the response as text. Runtime
permissions and provider/approval behavior still apply. An
indeterminate invocation error means work may have started and is not a safe
automatic-retry signal.

```ts
const result = await invokeAgent('my-agent', 'Extract the title', {
  schema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] },
});
```

### `invoke(options: InvokeOptions): Promise<any>`

Runs an invocation without a named Agent or Dock entry, with optional tool steps.
It selects `model`, then app `invokeModel`, then app `defaultModel`. A supplied
JSON Schema triggers a separate structured-output pass; `structureModel` falls
back through the app setting to the invocation model. This can involve more than
one provider call. `invoke` returns only the response; `invokeWithRunReceipt`
also returns available `runId`/`relatedRunIds` for the native-invocation ledger.

```ts
interface InvokeOptions {
  prompt: string;
  schema?: any;
  tools?: string[];
  maxSteps?: number;
  model?: string;
  structureModel?: string;
  system?: string;
}
```

```ts
const result = await invoke({
  prompt: 'What is 2+2?',
  schema: { type: 'object', properties: { answer: { type: 'number' } }, required: ['answer'] },
});
```

The [SDK calls](../../packages/sdk/src/api-agent-runtime.ts),
[named-Agent handler](../../src-server/routes/agents/invoke-agent.ts), and
[global handler](../../src-server/routes/agents/invoke-global.ts) have different
structured-output paths. An invocation receipt is not a chat Session.

### `callTool(agentSlug, toolName, toolArgs?): Promise<any>`

Calls the Agent tool route and unwraps its operation response. Server policy,
tool routing and response handling still apply; this is not a policy bypass or
a guarantee that the provider's raw wire payload is returned unchanged.
If the tool route cannot find an active Agent, check its setup in Agents.
An installed Agent without a model can be unavailable. The SDK does not
repeat the tool call.

```ts
const data = await callTool('my-agent', 'get_account', { id: '123' });
```

### `fetchConfig(): Promise<any>`

Reads `/config/app` and returns the JSON envelope, including its `success` and
`data` fields. Unlike `useConfigQuery`, it does not unwrap `data`. This legacy
helper uses direct `fetch` with plugin headers, not the scoped client transport.

### `createChatSession(agentSlug: string, sessionId: string, title?: string): Promise<void>`

This exported compatibility function currently rejects with
`createChatSession must be implemented by core app`. The default shared runtime
does not replace it. Use the bound `useCreateChatSession` or `useLaunchChat`
host action for the Dock; do not present this export as a working imperative
Session-creation API.

### `fetchAvailableLayouts(): Promise<any[]>`

Reads and validates the layout-source catalog used when adding layouts to
Projects. Entries retain their lifecycle/availability fields; catalog presence
does not mean a layout is installed and ready to load.

### `fetchProjectConversations(projectSlug: string, limit?: number): Promise<any[]>`

Reads the legacy Project conversation endpoint on the selected Station. The
default limit is 10. A valid array response is returned unchanged. HTTP and
response failures reject with `StationHttpError`, which keeps the observed
status and any server-supplied code, details, or `Retry-After`. The current
Station refuses this legacy read with `project_conversations_unavailable`
because its file-memory records lack a trusted Project binding. Use the scoped
Project Room and Task room query surfaces for Project conversations.

### `addProjectLayoutFromPlugin(projectSlug: string, plugin: string): Promise<any>`

Adds a layout from an installed plugin to a project.

### Knowledge API Functions

`listKnowledgeRoots` and `useKnowledgeRootsQuery` return the library
registrations visible to the current caller. The Station operator also receives
`storeRoot`. Other callers receive the registration metadata with that field
omitted.

Project Knowledge reads and writes use the active Station's authenticated
transport. A saved encrypted broker route never sends Knowledge documents or
rules through a direct Station HTTP request.

#### `fetchKnowledgeDocs(projectSlug: string, namespace?: string): Promise<any[]>`

Lists knowledge documents for a project.

#### `fetchKnowledgeStatus(projectSlug: string): Promise<any>`

Gets the knowledge index status for a project.

#### `fetchKnowledgeDocContent(projectSlug: string, docId: string, namespace?: string): Promise<string>`

Gets the content of a specific knowledge document.

#### `fetchKnowledgeNamespaces(projectSlug: string): Promise<any[]>`

Lists knowledge namespaces for a project.

#### `searchKnowledge(projectSlug: string, query: string, namespace?: string): Promise<any[]>`

Performs semantic search across a project's knowledge base.

#### `uploadKnowledge(projectSlug: string, filename: string, content: string, namespace?: string, metadata?: Record<string, any>): Promise<any>`

Uploads a document to the knowledge base.

#### `scanKnowledgeDirectory(projectSlug: string, options?: { extensions?: string[]; includePatterns?: string[]; excludePatterns?: string[] }): Promise<any>`

Triggers a directory scan to ingest documents.

#### `updateKnowledgeNamespace(projectSlug: string, nsId: string, data: any): Promise<any>`

Updates a knowledge namespace configuration.

#### `deleteKnowledgeDoc(projectSlug: string, docId: string, namespace?: string): Promise<any>`

Deletes a single knowledge document.

#### `bulkDeleteKnowledgeDocs(projectSlug: string, ids: string[], namespace?: string): Promise<any>`

Bulk-deletes knowledge documents.

#### `fetchAcpCommands(agentSlug: string): Promise<AcpSlashCommandDescriptor[]>`

This previously documented API is not a current SDK export. Use
[`useProviderCommandsQuery`](#useprovidercommandsqueryprovider-config) for the
current provider-level command list; Station's caller selects the ACP provider
after checking the Agent's engine connection.

#### `fetchAcpCommandOptions(agentSlug: string, partial: string): Promise<AcpSlashCommandDescriptor[]>`

This previously documented API is not a current SDK export. The current external-engine
interface has no per-keystroke command-option channel, and Station's slash
command hook supplies only the command catalog. See
[the caller](../../src-ui/src/hooks/useSlashCommands.ts) and
[ACP command support](../guides/acp.md#slash-commands).

---

## Portable Project identity

Station Fleet adds [Project setup hooks](../../packages/sdk/src/query-domains/projectTaskConnections.ts)
on `@kontourai/station-sdk/project-task-connections`. Check
`useTaskConnectionOwner(scope)` before mounting owner controls. Use
`useProjectIdentityQuery` with the current request scope and local Project ID,
then `usePrepareTaskProject(scope, slug, localProjectId)` only on an explicit
request after verified absence. `useAttachTaskProject(scope)` takes a
`ProjectAttachRequest` for the destination. `useTaskProjectOffers(scope, key)`
returns a review query and change mutation. Submit the exact current review
with a single resource ID and the requested enabled state. An unavailable
endpoint or failed read cannot substitute for an empty offer.
`useFileSystemBrowseQuery(path, { requestScope })` keeps folder discovery on the
selected Station and partitions results by Station and credential.

The React-free `@kontourai/station-sdk/project-identity` entry point exports
`getProjectIdentity`, `prepareProjectIdentity`, `attachProject`, and
`updateProjectExecutionRoot`. Each takes
an explicit Station API base and `ClientRequestOptions`; pass the authenticated
request scope and credential options for that particular Station. Identity reads
use the Project family's read permission; preparation and attachment require its
operate permission. These operations do not grant remote access or membership.

`parseProjectPortableIdentity(value)` on
`@kontourai/station-sdk/project-identity` validates imported portable snapshots
using the same closed rules as identity response reads. The CLI's identity and
attachment commands consume it before calling the existing `attachProject` API.
Unknown fields and local binding data are refused; receiver authorization and
live checkout validation remain at the receiving Station.

`getProjectIdentity(apiBase, slug, options)` reads an existing portable identity
without writing. A legacy Project with no identity returns an error until
`prepareProjectIdentity` explicitly derives one. Where Station would have to
guess, it rejects with 409 `project_setup_unfinished` and
`details.obstacle`; `PROJECT_SETUP_OBSTACLES` from
`@kontourai/station-contracts/project-setup` has a sentence for each. The
local Project ID remains unchanged. A `ProjectPortableIdentity` snapshot contains the portable ID,
repository references and timestamps; it contains no checkout path or grant.

```ts
import {
  attachProject,
  prepareProjectIdentity,
} from '@kontourai/station-sdk/project-identity';
import type { ClientRequestOptions } from '@kontourai/station-sdk/client';

async function attachProjectOnStation(
  source: { apiBase: string; slug: string; options: ClientRequestOptions },
  destination: { apiBase: string; options: ClientRequestOptions },
) {
  const { identity } = await prepareProjectIdentity(
    source.apiBase, source.slug, source.options,
  );
  return attachProject(destination.apiBase, {
    name: 'Example',
    slug: 'example',
    workingDirectory: '/srv/projects/example',
    identity,
  }, destination.options);
}
```

When supplied, `workingDirectory` must already exist on that Station and satisfy
the primary resource. The field is optional: omitting it uses the local Project
creation default and does not verify a checkout. Attachment does not clone,
synchronize files, copy credentials
or move a room's authority. The server publishes the new local Project and its
identity together; the result distinguishes `created` from an unchanged
`existing` attachment. Its association contains the shared `portableProjectId`
and the receiver-owned `localProjectId`/`localProjectSlug`.

A same-slug Project with different identity or configuration is a conflict; a
matching Git remote never merges existing Projects or private history. Changed
configuration needs its existing explicit update/bind operation. Multiple local
names are not an automatic execution-selection policy. A timed-out write may
have committed: inspect the requested local association before deciding on a new
operation. A read cannot recreate a deleted Project.

The SDK validates the returned version, resource shape and association and
captures attachment input before asynchronous work. An incompatible or older
server produces an error, never an ordinary local-creation fallback. The full
portable target picker, shared-member authorization and cross-machine execution
admission remain separate consumers of this identity API.

`updateProjectExecutionRoot(apiBase, slug, input, options)` sets a declared
resource and repo-relative directory, or clears the selection with `null`.
`input.expectedIdentity` and `input.expectedLocalProjectId` must come from one
current identity view; a concurrent Project or identity change returns a conflict. The mutation
is idempotent and does not inspect, create, or bind a checkout. The selected
directory is verified only when execution later resolves it on that Station.

See the [client](../../packages/sdk/src/client/project-identity.ts),
[route](../../src-server/routes/projects/project-identity-routes.ts),
[identity service](../../src-server/services/projects/project-identity-service.ts),
and [execution resolver](../../src-server/services/execution-target/execution-target-resolver.ts).

## Project access administration and account entry

For a verified virtual transport, `@kontourai/station-sdk/application-session`
exports `createApplicationSessionKey`, `ApplicationSessionClient` and the low-level
proof builder. Keep the non-extractable key in dedicated credential custody, never
in a Project manifest or ordinary query cache. Pass the actual client origin, the
verified Station id and the existing scoped Device transport:

```ts
import { ApplicationSessionClient, createApplicationSessionKey } from '@kontourai/station-sdk/application-session';

const key = await createApplicationSessionKey();
const accounts = new ApplicationSessionClient(apiBase, verifiedStationId, clientOrigin, deviceRequestOptions, key);
const continuation = await accounts.establish({ username, password });
const accountHeaders = await accounts.headers(continuation, { method: 'GET', url: requestUrl });
// Send with the SAME Device request scope and authenticated encrypted transport.
// accounts.renew(continuation) preserves authorityKey; accounts.revoke signs out.
```

For a browser already signed in on the Station's same HTTPS origin, call
`accounts.adoptCookies()` with a key from `createApplicationSessionKey()`. The
browser sends its existing secure `__Host-station-device-<station-id-hash>`
(legacy `__Host-station-device` is also accepted) and provider cookies through
`credentials: 'same-origin'`; the SDK never reads or copies cookie values into
JavaScript. Adoption returns a short-lived account continuation and a bounded,
read-only alias for that same approved Device. Keep the alias with its
continuation and send both on each protected request.
`accounts.revokeAlias(alias, continuation)` revokes that alias only and leaves
the provider account session and parent Device grant intact. Cookie adoption
requires direct same-origin HTTPS; a virtual transport has no cookie authority
and cannot run this step.

Calling `establish()` without credentials uses native HTTPS cookie exchange;
virtual-only login requires its separately advertised provider capability. The
relay forwards headers/body and respects response backpressure; it does not own
account cookies, proof verification or membership logic. See the
[application-session protocol](../guides/deployment-authentication.md#application-sessions-over-virtual-transports)
for expiry, origin, replay and revocation behavior.

### Native Station account continuation (opt-in)

`@kontourai/station-sdk/application-session-native` is the opt-in native v1
account-continuation client for Station's own native installation surface. It
consumes the `station.application-session-native/v1` contract and a
**caller-supplied encrypted application-channel transport**
(`NativeApplicationSessionTransportV1`); the client itself never opens an HTTP
connection, never touches cookies, and never holds a broker bearer. The account
proof key must be independent of the native broker route proof key. The client
accepts the portable `ApplicationSessionSigner`;
`createApplicationSessionKey()` supplies a non-extractable WebCrypto P-256 key.
Signer custody is a caller responsibility, not attested by the facade. The
caller owns the trust snapshot: exact Station ID, canonical HTTPS Station
audience (or loopback HTTP for a local fixture), full approved native surface,
and the approved Device ID; the
snapshot is re-read before every operation and any mismatch (Station, audience,
surface, device, key thumbprint, expiry, replayed challenge, reused JTI) fails
closed.
Exchange proofs sign the exact JSON serialization of provider credentials that
Station forwards to the configured provider; request
proofs bind method, path, audience, surface, device, continuation nonce and
credential hash with a one-use JTI. Provider, Device, and Project authority
remain separate: the continuation is not a bearer or Device grant, and this
client implements no provider/Device/Project authority.

The constructor also accepts `NativeApplicationSessionProofProvider`, identified
by `kind: station-native-host-proof-provider/v1`. Its `prepareExchange` operation
takes only opaque challenge data and local username/password credentials and
returns the complete host-prepared exchange body plus matching proof header.
`requestHeaders` takes opaque continuation data and a canonical GET/HEAD
target from the fixed Station health and member Project read inventory. The client checks the returned signature, public key, target, nonce,
hashes, body order and headers before dispatch. The ordered host credentials
body is retained: its hash must match Node's `JSON.stringify` of the credentials
the server parses, including Unicode. Other provider credential shapes are
unsupported by this native provider path.

Prepare the account exchange body before application-channel body freezing;
the later Device proof binds that complete body, including the account proof.
Native IPC uses these structured operations, never an adapter for `sign(bytes)`.
The native account operation handle is bounded, owner/epoch-fenced and allows
one exchange. An unknown exchange outcome requires an explicit new context and
challenge; it is not retried automatically. Expiry hints cannot extend host
lifetimes. Provider sessions, replay, Device binding and Project membership are
still verified by the server. This interface alone does not enable sign-in or
qualify a packaged/native IPC journey. Station now composes it through the
[production account bridge](../../src-ui/src/platform/native/nativeAccountSessionBridge.ts),
[selected connection owner](../../src-ui/src/platform/native/nativeRelayConnectionOwner.ts),
and [ApiBaseContext](../../src-ui/src/contexts/ApiBaseContext.tsx). The ordinary
[account panel](../../src-ui/src/views/connections-hub/RelayRouteProfiles.tsx)
uses that owner for sign-in, typed invitation acceptance and remote logout.
Public scope lives only in the process and partitions the
[ephemeral member shell](../../src-ui/src/views/native-relay/NativeRelayMemberShell.tsx);
authority loss clears its cache. Those source consumers and a reachable
simulator UI entry do not establish a fresh or physical native journey.

```ts
import { NativeApplicationSessionClient } from '@kontourai/station-sdk/application-session-native';

const accounts = new NativeApplicationSessionClient(encryptedTransport, () => trustedSnapshot, key);
const continuation = await accounts.exchange({ username, password });
const headers = await accounts.headers(continuation, { method: 'GET', path: '/api/projects' });
```

The native preparation RPC returns `contextExpiresAtMs`, the host's actual
preparation deadline clipped to its captured routing grant. The production
bridge requires this closed DTO field and passes it to the proof provider.
The SDK captures that optional provider deadline once, clamps the continuation
and public account expiry to the earlier host/server deadline, and refuses
later read, invitation-acceptance or revoke preparation at that deadline. A
delayed sign-in never extends the host context. Compatibility SDK signers
without a native context deadline retain their existing behavior; production
native RPCs always supply it. Removing local account scope does not remove
Device custody.

The host proof provider may implement `prepareInvitationAcceptance({continuation, token})`.
`NativeApplicationSessionClient.prepareInvitationAcceptance(continuation, token)`
validates the exact token-only body and host account signature, rejects reused
JTIs or changed targets, and returns frozen body/headers for **only**
`POST /api/account-auth/accept-invitation`. It does not broaden the existing
GET/HEAD `requestHeaders` operation or accept generic signing bytes.
`requestHeaders` remains limited to Station health/authority, Project list/detail and
Project-scoped shared-work document/history/publication. Only well-known/status/
identity observations may omit account material; authority and member reads
require the current separate account, and invalid supplied account material
never falls back to Device-only access. Send the prepared invitation
body through the current native application transport: the separate Device
proof authenticates its exact bytes, and the server independently rechecks the
real account, Device binding and invitation/membership owner. No browser Origin
or cookie conversion is part of this request.

The optional host operation `prepareRevocation({continuation})` and client
`prepareRevocation(continuation)` return a frozen empty body and validated proof
headers for only `POST /api/account-auth/continuations/native/revoke`. The server
requires the current native Device and separate account continuation, removes
that exact continuation before awaiting actual provider revocation, and confirms
that provider session is no longer valid before returning `{revoked: true}`.
Device custody and grants remain intact. The native bridge's `logout()` clears
local account scope even when the remote outcome is uncertain; a rejected or
lost acknowledgment never means remote logout completed. Its `retire()` remains
local removal only. A new account context is required for reauthentication.

The native bridge parses invitation acceptance into
`ProjectInvitationAcceptance` from the shared `project-membership` contract:
exact Station/local/portable Project scope and `grantsDeviceAccess: false`.
An arbitrary HTTP 200 or a foreign Station response does not confirm membership.

### Fresh relay enrollment proof helpers

`@kontourai/station-sdk/relay-enrollment` exposes `createRelayEnrollmentKey`,
`restoreRelayEnrollmentKey`, `createRelayEnrollmentLoginProof`,
`createRelayEnrollmentFinalizeProof`, `digestRelayEnrollmentBundle`, and
`createRelayEnrollmentActivationProof` for the versioned fresh relay-account
ceremony. The signing key is non-extractable
P-256 custody, and the proof binds the Station, configured client Origin,
enrollment attempt, key thumbprint, nonce, method, path, purpose, and short
expiry. Keep the key in platform credential custody. The login proof authorizes
only a provider-side candidate identity; the operator must still approve the
account binding, and the server separately activates a narrow Device after a
signed delivery acknowledgment. The SDK helper does not transport cookies,
Device credentials, or continuations.

```ts
import {
  createRelayEnrollmentKey,
  createRelayEnrollmentLoginProof,
} from '@kontourai/station-sdk/relay-enrollment';

const key = await createRelayEnrollmentKey();
const proof = await createRelayEnrollmentLoginProof(key, challenge, {
  method: 'POST',
  url: `${stationOrigin}/.well-known/station/v1/relay/enrollment/login`,
  clientOrigin,
});
```

The enrollment wire shapes live in
`@kontourai/station-contracts/relay-enrollment`. This proof is distinct from
application-session proof and cannot establish an ordinary authenticated
account session. If finalize delivery is uncertain, do not retry finalize or
expect the same secret bundle to be returned: Station discards that inert
attempt and the client starts a fresh enrollment. Activation ACK may be retried
only with the same signed proof; Station returns the stored receipt only when
its digest matches the committed ACK.

### Native Device request proof (protocol foundation)

`@kontourai/station-sdk/native-device-proof` exports
`createNativeDeviceRequestProof`. It accepts a caller-supplied signer whose
private P-256 Device key remains in native host custody, a trusted approved
Device binding, and the exact method, path with query, and transmitted body
bytes. Its compact ES256 JWS binds that request to the Station audience, Device
and binding IDs, native route surface, **separate** Device-key thumbprint,
unique Pion peer nonce, one-use JTI and a 30-second expiry. The route key in
`surface.keyThumbprint` is not the Device key. The 16 KiB body limit matches
the current application-channel pilot. The helper never receives a Device
bearer, account continuation, broker secret or provider credential.
The canonical path may contain up to 2,048 characters, but the complete compact
JWS must fit 4,096 characters. A combination of long path and surface fields
can exceed that aggregate bound; the helper refuses it before invoking the signer.

The source-opt-in server pilot under #2893 stores operator-approved bindings,
verifies the JWS and exact body against private native peer provenance, consumes
replay state before dispatch, and applies independent current Device, account
and Project authorization. The source-opt-in native producer permits only
fixed account challenge/exchange/revoke, invitation acceptance, neutral Station
health observations, and member Project/shared-work document/history/publication
reads. Each write control has a separate fixed host preparation operation; the
read signer remains GET/HEAD only. Operator configuration, terminal, catalog,
and contribution writes are excluded. Source and focused runtime checks do not
establish a packaged or physical-device native journey.

`listProjectViews(apiBase, options)` and `getProjectView(apiBase, slug, options)`
from `@kontourai/station-sdk/client` return either the personal/operator Project
shape or a validated `MemberProjectView` from
`@kontourai/station-contracts/project`. The member variant has
`kind: 'member-project'`, `version: 'station.member-project/v1'`, identity/display
fields and effective `actions`; it excludes local paths, provider configuration
and other private Project settings. Unknown versions, additional fields and
malformed member data are refused. `useProjectsQuery` uses this union for the
catalogue. Legacy `listProjects`, `getProject` and the full-configuration
`useProjectQuery` refuse member views; callers that support guests must choose
the view API and narrow its variant before using full-configuration fields.
The first account-bound Device profile exposes only the `view` action; it does
not imply edit, execution or administration support.

`@kontourai/station-sdk/project-shared-tasks` exposes the first bounded shared
Task read surface. `listProjectSharedTasks(apiBase, slug, options)` returns only
Tasks an operator explicitly published for the caller's current Project scope.
`readProjectSharedTaskHistory(apiBase, slug, taskId, options?)` returns bounded
human-authored room messages. It excludes agent answers, structured tool events,
attachment metadata, private thread fragments and room write authority. Human
messages and shared documents are returned verbatim without redaction and may
contain private text. `readProjectSharedTaskDocument(...)` returns the current
text snapshot. Each response is limited to one MiB and validated without extra
fields. When history returns `hasMore: true`, pass `nextCursor` as
`options.cursor` to read the next page. Keep the pages in sequence; an empty
filtered page does not mean the room is empty. Gap, stale, invalid-cursor,
unavailable and too-large results retain their named states and never imply a
complete history or permission to infer private records.
`getProjectSharedTaskPublication(...)` gives a member
`{ kind: 'shared', publication }`, where `publication` is the same summary the
list returns for that Task. An unshared, stale, unknown or other-scope Task
refuses with the same not-found error, so a member cannot tell those cases
apart. Member pages read history and document only after that publication
matches the listed item.

These reads require the current account-bound Device, account session and active
Project membership; an account-tied personal access token (#3586) stands in
for the Device and session while its account is current. Station rechecks the exact Project, publication and Task
incarnation during admission and before response delivery, so membership,
Device or publication revocation closes an in-flight read. A Project membership
does not publish every Task. Project owner/admin publication remains pending;
the initial management surface requires current Station operator authority.

Operators can use `getProjectSharedTaskPublication`, `shareProjectTask`, and
`unshareProjectTask` from the same SDK subpath. Only an operator's publication
review also reports `unshared`; sharing and unsharing stay operator-only. Capture one `ApiRequestScope`
before review and pass it to the read and mutation. The review returns the full
Station/local/portable Project scope plus the exact Task id and creation time.
Send that identity back unchanged when publishing or revoking; revocation also
requires the current `shareId`. A same-slug Project replacement, replaced Task,
rotated share, or changed request authority refuses the command. Refresh after
any refusal instead of retrying stale review data. Older operator integrations
may still issue the original bodyless PUT; UI management uses the review-bound
form.

To review the audience before publishing, read `getProjectAccess` under the
same authority and verify its full Project scope. Show the active viewers,
pending invitation count and Task title. Pass `review: projectTaskShareReview(title, access)`
from `@kontourai/station-contracts/project-shared-task` alongside the Project
and Task identities to `shareProjectTask`. The host checks the actor, title,
active viewer IDs and revisions and pending invitation IDs before writing.
This requires member administration access as well as operator authority.
An older host can refuse this form. Never retry by dropping the review.
The share still follows future Project membership and Task updates.

`@kontourai/station-sdk/relay-management` exposes
`getRelayManagementCapabilities`, `getRelayManagement`, `approveRelaySetup`,
`revokeRelaySetup`, `createRelayInvitation`, `approveRelayDevice`, and
`denyRelayDevice`. Pass the selected Station API base and one captured
`ClientRequestOptions.requestScope` throughout review and mutation. Responses
are strictly validated and bounded to 256 KiB, with a 35-second timeout. Setup
links must match their route, approvals must match the Station/enrollment, and
pending Devices must name that Station. `createRelayInvitation` also takes the
reviewed route, recipient setup and a `RelayInvitationLifetime`; it validates
the returned installation binding and requested expiry before returning the
link. Lifetimes are `5m`, `15m`, `1h`, `24h` and `never`; the UI chooses `24h`.
Every invitation remains single-use. Reads request `viewVersion=2` and expose only Stable/Nightly setup links.
An older host may include legacy Beta rows. The SDK validates every row's Station
scope first, excludes valid legacy Beta records from actionable arrays and
reports their counts in `retiredRecords`. Malformed or foreign records still
reject the response; mutation responses never admit Beta authority.

This published SDK leaf consumes the canonical codec from
`@kontourai/station-shared/native-relay-link`, not the private Connect package.
Connect's existing codec entry remains a compatibility re-export; the move
adds no parser, trust decision or native secret-custody capability.

These clients require current operator or explicitly promoted `relay:manage`
authority. Native management POSTs use a dedicated fixed host account operation;
generic account read preparation remains GET/HEAD only. The closed Project
access leaves still require Project IAM. This scope adds no terminal, Agent,
or shared-Task publication authority. Account-bound management requires the
exact native relay leaves, current Device/account binding and session, and
separate `relay:manage`. Credential-only account-bound Devices remain refused;
capabilities are neutral false without management authority. Source availability
is not release or physical-device qualification.

`@kontourai/station-sdk/project-access-client` exports `getProjectAccess` and
`changeProjectAccess`. Both take the selected Station API base, local Project
slug and explicit `ClientRequestOptions`. Reads return the acting principal,
exact Station/local/portable Project scope, members and invitations. Commands
enable sharing, invite or revoke invitations, change a member, or transfer
ownership. With `status: 'revoked'`, set `cancelInvitations: true` to also
cancel open links addressed to nobody and pending invitations the removed
person sent. Capture the returned scope and member revision for writes. Do not
reconstruct authority from a slug or email. Enabling requires the expected local
Project ID and current Station operator authority. A Device with owner-device
standing can enable sharing directly. For a Device that needs an operator
passkey session, `changeProjectAccess` returns
`{ kind: 'step-up-required', transaction }` instead (#4306). Nothing has changed
until the passkey confirmation on the consent origin, whose HTTPS review URL must
share the API base's host name. `getProjectSharingEnablement` reports how the
caller may enable (`direct`, `operator-passkey`, `operator-sign-in` or
`unavailable`), and `getProjectSharingStepUpStatus` reads the pending review.
A host older than #4306 fails the enablement read.

When the read is refused with 403 `project_access_forbidden`,
`projectAccessRefusal(error)` returns the server's
`ProjectAccessRefusalDetails` (from
`@kontourai/station-contracts/project-membership`): `off` (sharing is not on
and this caller can enable it), `on` (shared, but this caller does not manage
people) or `undisclosed` (this caller cannot enable sharing and is not told
whether the Project is shared). It returns `undefined` for any other error,
including an older Station that sends no details.

`@kontourai/station-sdk/project-access` also exports `useProjectAccess(slug,
requestScope)` and `useProjectSharingEnablement(slug, requestScope, enabled)`.
Their query keys include the selected Station and authority, and
its mutations capture that scope before asynchronous work. Do not persist
administrative projections or invitation tokens in application caches. Project
administration grants no Station settings, device or compute authority.

Cookie-authenticated callers (the guest administration journey) additionally
pass `expectedActor` on the invite, invitation-revoke, member-change, and
transfer commands: the principal id the acting page was rendered for. The
server compares it against freshly authenticated authority before committing
and refuses with `forbidden` on mismatch, so a page whose HttpOnly cookies
were replaced in another window cannot commit its stale intent as the new
principal. The field is optional; omitting it preserves existing operator
behavior. It grants nothing — it is a comparison against authenticated
authority, never authority granted by a client claim.

`@kontourai/station-sdk/account-authentication` exports
`getAccountAuthentication(apiBase)`, `getAccountSession(apiBase, { signal? })` and
`runAccountOperation(apiBase, endpoint, body, invitation?)`. These use the fixed
account namespace with account cookies and explicitly omit ambient operator
bearers. Use the account page's own browser origin. A session read returns
`null` for an unauthenticated account; an unavailable or incompatible service
remains an error. `stationName` is there only if a name was set for the Station;
its computer's name is never sent. Choose operations from the provider descriptor; the optional
invitation argument is registration eligibility, not authentication or membership.
Abort the session read when its Station or expected account context changes;
delivery after that boundary must not repopulate guest authority or query data.
The [deployment authentication guide](../guides/deployment-authentication.md)
defines the provider interface and separate invitation-acceptance operation.

`getAccountAuthentication` on `@kontourai/station-sdk/account-authentication`
may return `externalLogins` alongside the primary password or redirect login.
Each choice supplies `id`, `displayName`, a declared Station `startPath`, and an
optional `available` flag. A false flag means the configured choice is unavailable.
To begin, call `runAccountOperation(apiBase, choice.startPath, {}, invitation)`;
the successful operation returns `{ url }` for browser navigation. Keep the
invitation in its dedicated header and validate the returned destination before
navigation. Never attach a personal/operator credential to this account operation.

Station chooses provider/callback/return parameters from operator configuration;
clients cannot supply arbitrary OAuth parameters. See the [deployment guide](../guides/deployment-authentication.md#optional-oidc-choices-with-local-accounts)
for configuration, callback verification and the independent Device continuation.

A descriptor may also declare `passkey-*` operations (see
[member passkeys](../guides/deployment-authentication.md#member-passkeys-feature-preview)).
The `passkey-sign-in`, `passkey-register`, `passkey-add` and `passkey-recover`
ceremonies use two `runAccountOperation` calls to the same endpoint:
`{ step: 'options' }` returns `{ options }` for the browser's WebAuthn call,
then `{ step: 'verify', response }` sends its result. Registration also needs
`username` in the options body and the invitation as the fourth argument on
both calls; recovery includes `token` in both bodies. Keep the cookies the
first call sets; they bind the second call to its challenge. The management
operations are single calls: `passkey-list` accepts `{}`, and `passkey-remove`
accepts `{ id }`.

The same account-authentication entry exports `getProjectInvitationPreview(apiBase,
token)`. It uses a POST body, validates the minimal Project/inviter/role projection,
and rejects incompatible role/action combinations. Keep the proof out of query
cache keys and persisted data. Preview success does not authenticate a person,
consume the invitation or grant membership.

An invitation command's `email: null` explicitly creates a single-use link for
any authenticated holder. A string restricts acceptance to that verified email;
do not silently omit or clear a requested restriction. The descriptor may select
`username-password` login so local account registration needs no email service.

`@kontourai/station-sdk/local-accounts` exports `getLocalAccounts(apiBase,
options)` and `changeLocalAccount(apiBase, accountId, action, options)` for current
Station operators. Actions disable/enable sign-in, revoke sessions or create a
one-time recovery link. Capture the selected Station request scope, require
explicit confirmation and keep recovery links out of persisted caches. External
providers return a guidance projection instead of local account controls.

The same subpath exports `getAccountSharingSetting(apiBase, options)` and
`applyAccountSharingSetting(apiBase, choice, options)` for the operator-only
[Project sharing setting](../guides/deployment-authentication.md#turn-it-on-from-settings).
The read reports who decides (the stored setting or the deployment), what is
active, any unresolved pending choice, and the sign-in origins the operator may
choose. A changed apply returns a transaction and separate review URL. The
operator confirms there; read the setting again for the restart outcome. Older
servers can return a direct `restarting` result.

`@kontourai/station-sdk/authority-observation` exports
`getAuthorityObservation(apiBase, options)` for the closed, credential-bound
answer to "what authority is this request acting as": the current public home
identity, the server-resolved effective principal (kind+id only, no contacts),
and the verified grant tier (operator, or paired Device with its public Device
id and the scopes it may use: its grant, capped by its person's Station group). The read is authorization-neutral — it describes
authority and grants nothing — and fails closed on absent, conflicting, or
revoked authority, never a guessed identity. Pass the SAME `ClientRequestOptions`
(request scope, credential, headers) as the caller's other protected requests;
validate the closed shape before caching or comparing the public identity tuple.

The account/Project boundary is implemented by the
[application-session client](../../packages/sdk/src/client/application-session.ts)
and [service](../../src-server/services/identity/application-session-service.ts),
[relay enrollment helpers](../../packages/sdk/src/client/relay-enrollment.ts)
and [service](../../src-server/services/identity/relay-enrollment-service.ts),
[Project access client](../../packages/sdk/src/client/project-access.ts)
and [membership service](../../src-server/services/projects/project-membership-service.ts),
and [shared Task routes](../../src-server/routes/projects/project-shared-tasks.ts).
The separate [account client](../../packages/sdk/src/client/account-authentication.ts)
and [authority reader](../../packages/sdk/src/client/authority-observation.ts)
keep account login and the current request's observed authority distinct.

## Plugin Query Hooks

React Query wrappers for plugin management. Use these instead of raw `useQuery`.

Direct and registry install mutations return `PluginInstallResult` from
`@kontourai/station-contracts/plugin`. The same type is returned by
`requestPluginRegistryInstallAction` and `requestRegistryCatalogAction('plugins', ...)`;
other catalog tabs retain their existing `InstallResult` contract.
`result.permissions?.dependencies` is the current installed dependency permission
status, not the preview requirement list. An absent status on an older server is
unknown; it must not be replaced with an empty list or inferred from preview.
Each present dependency row has an `id` and typed `pendingConsent` permission/tier
entries. Trusted permissions still require separate host-owned approval.

### Update discovery

`usePluginUpdateCheckQuery()` exposes the update records and a
`complete`, `partial`, or `unavailable` status. Hosts that omit the status
produce `unknown` coverage. Non-OK responses surface as query errors with the
HTTP status. The existing `usePluginUpdatesQuery()` still returns the update
array. Use the status-aware hook when presenting whether the scan completed.

### Marketplace source hooks

`useRegistrySourcesQuery()` reads `GET /api/registry/sources` through the current
SDK request scope. Source reads and actions require `access:manage` plus the
Station operator in person or a device with owner-device standing; the hooks
do not grant that authority.
`useRegistrySourceActionMutation()` accepts `{action, id?,
source?}` with `add`, `enable`, `disable`, `remove` or `refresh`; `add` supplies
`{location, ref?, displayName?}`. Mutations invalidate Registry queries.
`useRegistrySkillContentQuery(id)` inspects the unchanged opaque catalog
selection ID and is disabled without an ID. These hooks use the existing
React Query/request authority rather than a separate marketplace cache.

Published `RegistrySource`, `RegistryCatalogSelection`, `SkillRegistryProvider`
and `PluginRegistryProvider` types live in `@kontourai/station-contracts/catalog`.
A provider's catalog metadata is untrusted publisher input. Source identity,
selection/revision binding and current plugin visibility remain host-owned;
registering a provider neither installs its content nor grants permission.
Skill providers can expose `getPackageRevision` and enforce its value in
`install`'s `expectedPackageRevision`. Plugin providers resolve fresh package
source/claims through the existing installer and applied trust policy.
`getCatalogSnapshot()` can return `PluginRegistryCatalogSnapshot`: the item
rows, package source/claim pairs and revision from one fresh observation.
Station manifest providers use that observation together; metadata and claims
remain untrusted until the existing acquisition authority verifies them.

### `usePluginsQuery(config?)`

Fetches all installed plugins. Cache key: `['plugins']`.

### `usePluginUpdatesQuery(config?)`

Checks for available plugin updates. Cache key: `['plugin-updates']`.

### `usePluginLocalSourcesQuery(config?)`

Imported from `@kontourai/station-sdk/plugin-local-sources-query`, not the
root barrel. For each Project whose folder is the source of an installed local-folder
plugin, whether the folder still holds the installed code:
`PluginLocalSourceStatus` from `@kontourai/station-contracts/plugin`, with
`status` `unchanged`, `changed` or `unknown` (and a `reason` for `unknown`).
It names the plugin and the Project, never a host path. Operator-only, and on
an operator's paired device only with the scope an install needs: any other
viewer receives an empty list. Reinstalling a `changed` source is the
ordinary preview, consent and `usePluginInstallMutation` with
`dataPolicy: 'preserve'`; this query decides nothing. Cache key:
`['plugin-sources']`.

### `useRegistryPluginsQuery(config?)`

Fetches plugins available in the registry. Cache key: `['registry-plugins']`.

### `usePluginSettingsQuery(pluginName, config?)`

Fetches plugin settings schema and current values. Disabled when `pluginName` is undefined.

### `usePluginChangelogQuery(pluginName, config?)`

Fetches changelog metadata for a plugin. Disabled when `pluginName` is undefined.

### `usePluginProvidersQuery(pluginName, config?)`

Fetches provider override state for a plugin. Disabled when `pluginName` is undefined.

### `usePluginInstallMutation()`

Installs a plugin from a source URL. Invalidates plugins, layouts, and agents caches on success.
Installing, updating, removing, configuring and granting are the Station
operator's; any other caller gets `403` with `plugin-operator-required`.

### `useAskToAddPluginMutation()`

"Ask to add" for a caller who is not the operator: files an install proposal
(`POST /api/plugin-proposals` with `kind: 'install'`) from `{ source, rationale }`,
where `source` is the app's Git URL. The operator sees it in Needs attention.
A folder on the host is refused (`plugin-source-host-folder`). Invalidates the
proposal and attention caches.

Optional `agentEngines` names the engine connection each contributed Agent
runs on (`null`: Station's own engine), for Agents whose preview component
carries `engine`. Send it only when `usePluginAgentEnginesCapability()`
returns `true`: `false` is a host without the field, `null` an unreadable
handshake. See [install](api.md#install-plugin).

For verified registry acquisitions, carry the preview's optional
`registryTrustRevision` in root and dependency consent. The normal SDK/CLI/UI
paths forward it as an opaque precondition. A preview dependency's
`registryTrust` is the host's display receipt for that dependency.
Put its pin in consent and keep the display receipt out of the decision.
`listPlugins` rows carry the persisted `registryTrust` receipt and fail closed
when its shape does not match `isPluginRegistryTrust` from
`@kontourai/station-contracts/registry-trust`.
The server obtains the claim and signing policy from host owners and returns
`registry-trust-refused` with a closed reason when the review or continuity no
longer matches. A managed policy's signature requirement instead answers `403`
with `managed-policy-capability-disabled` and reason
`managed-signature-required`. A plain ID whose agent catalog owner is
ambiguous or unknown answers `agent-catalog-ambiguous` (409) or
`agent-catalog-unavailable` (503). See [registry trust policy](../design/registry-trust-policy.md).

`consent` is required (archive#4288). It records the operator's decision from
the preview they read: the permission set the preview derived, the digest of
the bytes it staged, and the dependency ids it resolved. The server re-derives
the current requirements and compares the approval with its staged copy,
refusing when they disagree.
When an open install proposal names the source, or Station previously
installed it without its git metadata, the preview reports
`gitMetadata: "excluded"`; echo it in `consent`. The server refuses with HTTP
409 (`consent.reason: "git-metadata"`) an install of such a source whose
consent omits it, and asks for a fresh preview.
Source acquisition and scratch staging can already have occurred; refusal is
not a promise that no filesystem work happened.

The consent body binds reviewed bytes and revisions, but by itself does not
prove that a person read the preview. Request authorization and trusted
host-owned approval are separate checks; an arbitrary Station credential is
not sufficient for every lifecycle operation. A recorded trusted grant also
does not prove runtime activation: inspect reconciliation and current status.

An install whose runtime activation does not complete (it outruns the
server's deadline, or fails after saving) is saved but not active, and nothing
activates it on its own. The server answers HTTP `202` with `success: false`
and `configurationActivation.status: "pending"`, whose `reason` says to recover
the plugin (or, rarely, `lifecycle.status: "pending"` when the selection is
recorded but not yet listed). The mutation resolves with that result rather
than rejecting, and refreshes the plugin queries. Read it with
`pluginLifecycleUnapplied(result)` from `@kontourai/station-contracts/plugin`,
which returns `{ kind: 'activation' }` or `{ kind: 'projection' }`, or
`undefined` for an applied install. The plugin's row then reads
`installationReadiness: { state: "pending", recovery: "review" }` until a person
completes [retained plugin recovery](#retained-plugin-recovery). Do not replay
the install. Its trusted permissions stay in `pendingConsent`, but their host
approval refuses a plugin that is not ready, so ask for them after recovery.
The activation kind also carries the receipt's `recovery`: `required` for a
plugin activation nothing resumes, `none` when Station finishes on its own (a
removal, or a legacy git update), and `unknown` for a server that predates the
field, where the plugin's `installationReadiness` decides. Branch on it, not on
the reason text. `usePluginUpdateMutation` resolves a saved update the same
way. `usePluginRemoveMutation` resolves a saved removal too;
a removal activates nothing, so Station's next reconciliation finishes
unloading it without any action. `requestPluginRegistryInstallAction(id,
'install')` reads the registry install the same way.
`readPluginLifecycleResponse(status, body)` is the HTTP-level reading these
clients share: `applied`, `saved` (with `unapplied`), or `refused`.

```tsx
const { mutate } = usePluginInstallMutation();
mutate({
  source: 'https://github.com/org/my-plugin.git',
  skip: ['agent:plugin:chat'],
  consent: {
    registryTrustRevision: preview.registryTrustRevision,
    grantRevision: preview.grantRevision,
    permissions: preview.permissions.required,
    contentDigest: preview.contentDigest,
    ...(preview.gitMetadata ? { gitMetadata: preview.gitMetadata } : {}),
    dependencies: preview.dependencies.map((entry) => entry.id),
    dependencyApprovals: preview.dependencies.flatMap((entry) =>
      entry.consent
        ? [{
            id: entry.id,
            registryTrustRevision: entry.consent.registryTrustRevision,
            grantRevision: entry.consent.grantRevision,
            permissions: entry.consent.permissions,
            contentDigest: entry.consent.contentDigest,
            dependencies: entry.consent.dependencies,
          }]
        : [],
    ),
  },
});
```

### `usePluginPreviewMutation()`

Previews a plugin before installing. Returns manifest, components, conflicts,
resolved dependencies, the derived `permissions` (`required`, `autoGranted`,
`pendingConsent`), the `contentDigest` of the copy it staged and, for a source
an open install proposal names or one Station previously installed without its
git metadata, `gitMetadata: "excluded"`. Lifecycle-bearing
dependencies additionally carry their own `consent` object, binding their
permissions and bytes before installation.
The hook returns the server's preview body; an invalid preview is a returned
`valid: false` result, not necessarily a rejected promise. Check that result
before accessing review fields or constructing consent.

```tsx
const { mutate } = usePluginPreviewMutation();
mutate('https://github.com/org/my-plugin.git');
```

### Retained plugin recovery

`usePluginRecoveryPreviewQuery(name, config?)` reads the retained selection through
`GET /api/plugins/:name/recovery-preview`. `requestPluginRecoveryPreview(name)`
provides the same read without a hook. The React-free client entry exports
`previewPluginRecovery(apiBase, name, options?)` and
`recoverPlugin(apiBase, name, input, options?)`; use the normal Station credential
and origin options. No local paths or internal runtime imports are required.

The preview carries the exact installation, retained content digest, opaque
`recoveryRevision`, current `grantRevision`, optional `registryTrustRevision`, permission review, skipped components,
and dependency installation/consent rows. A signed retained package reuses its
original journal-bound verification under the same applied policy, without
contacting its registry/source. Ready retained children carry their own trust
revision and display receipt. These are review preconditions, not permission grants. Show the review and obtain an explicit decision before calling
`usePluginRecoveryMutation()`. Its input is `{ name, recoveryRevision, consent }`;
recovery consent requires the fresh grant revision, including each dependency
approval. Never derive approval merely from a cached preview or retry an old
consent automatically.

```ts
import { previewPluginRecovery, recoverPlugin } from '@kontourai/station-sdk/client';

const preview = await previewPluginRecovery(apiBase, name, requestOptions);
// Present preview.permissions and preview.dependencies in your application's
// review UI. Continue only with the operator's explicit selected permissions.
const result = await recoverPlugin(apiBase, name, {
  recoveryRevision: preview.recoveryRevision,
  consent: {
    registryTrustRevision: preview.registryTrustRevision,
    contentDigest: preview.contentDigest,
    grantRevision: preview.grantRevision,
    permissions: operatorDecision.permissions,
    dependencies: preview.dependencies.map(({ id }) => id),
    dependencyApprovals: preview.dependencies.map(({ id, consent }) => ({
      ...consent, id,
      permissions: operatorDecision.dependencies[id],
    })),
  },
}, requestOptions);
// A 202 receipt with configurationActivation.status === 'pending' means the
// recovery was saved but did not activate the plugin; it still needs recovery.
// It is not a completed installation or an automatic retry signal.
```

Recovery continues retained bytes and their data scope; it does not fetch missing
dependencies or adopt unrelated installations. A changed selection/decision yields
HTTP 409; unavailable grant evidence can yield 503. Surface the error and require
a fresh preview and decision. `PluginRecoveryResult` is `PluginInstallResult`,
whose optional `configurationActivation` is the acceptance-time receipt.
The mutation disables retries and refreshes plugin, recovery, layout, Agent, and
Project queries after an accepted response, including pending activation. A network
failure does not prove that the server had no effect; inspect current state before
asking for another recovery decision.

Follow the [client](../../packages/sdk/src/client/plugins.ts),
[mutation hooks](../../packages/sdk/src/query-domains/plugin-mutations.ts),
[install/recovery routes](../../src-server/routes/plugins/plugin-install-routes.ts),
and [transaction owner](../../src-server/services/plugins/plugin-install-transaction.ts).

### `usePluginUpdateMutation()`

Updates an installed plugin. Invalidates plugins cache on success.

### `usePluginRemoveMutation()`

Removes an installed plugin. Invalidates plugins and layouts caches on success.
Pass `{ name, revision }` with the row's `removalRevision` to bind the removal to
what the person saw; Station refuses it once the plugin has changed.

### `usePluginSettingsMutation()`

Saves plugin settings and invalidates that plugin's settings cache on success.

### `useRevokePluginPermissionMutation()`

Durably withdraws plugin permissions and returns the effective `granted` set
plus runtime `reconciliation` truth. `completed` means the affected runtime
generation retired; `winding-down` names an owned continuation; `superseded`
means a newer grant/install generation won; and `incomplete` names stages that
need another idempotent revoke attempt. Station's Apps › Library uses that
same mutation for its **Check cleanup** and **Retry cleanup** actions; retrying
preserves the complete pending lifecycle-permission vector.

### `usePluginProviderToggleMutation()`

Toggles plugin provider overrides (enable/disable specific providers).

```tsx
const { mutate } = usePluginProviderToggleMutation();
mutate({ pluginName: 'my-plugin', disabled: ['auth'] });
```

### `usePluginRegistryInstallMutation()`

Requests installation or removal of a registry plugin. Installation of
lifecycle-bearing code requires the reviewed preview consent and any conflict
skip decisions; the mutation does not create approval on the caller's behalf.

```tsx
const { mutate } = usePluginRegistryInstallMutation();
mutate({ id: 'my-plugin', action: 'install', consent: reviewedConsent, skip: reviewedSkips });
```

Optional `agentEngines` works as on `usePluginInstallMutation()`. Send it only
when `usePluginRegistryAgentEnginesCapability()` returns `true` (`false`: a
host whose registry install drops it; `null`: an unreadable handshake). See
[registry install](api.md#install-plugin-from-registry).

### `useReloadPluginsMutation()`

Triggers `/api/plugins/reload` and invalidates plugin, layout, agent, and project caches.

### `waitForAgentHealth(slug, options?)`

Polls the Agent health read, defaulting to 15 attempts separated by 2,000ms.
Returns the first `healthy` response or `null` after exhausted attempts,
swallowing individual request errors. There is no enclosing deadline or abort
option, so the spacing alone does not establish a 30-second completion bound.
This is a runtime health observation, not proof of a provider-backed turn.

---

## Components

Host-themed UI components. Styling varies by component: inline styles, CSS
assets and host variables can all participate. Importing a component does not
install the Station theme or prove a layout/accessibility result.

### `Button`

```tsx
interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'success' | 'ghost'; // default: 'primary'
  size?: 'sm' | 'md' | 'lg';                               // default: 'md'
  loading?: boolean;
}
```

```tsx
<Button variant="secondary" size="sm" onClick={handleClick}>
  Run
</Button>
```

The SDK `Button` keeps its primary default, native submit default and `loading`
prop. Loading now keeps the action's label visible, marks it busy and refuses
activation. Shell and SDK buttons share the `@kontourai/station-sdk/action-control`
entry and its imported stylesheet. This changes SDK button presentation from
inline per-instance styles to the shared token-based recipe; caller `style`,
`className`, DOM attributes and refs remain supported.

`ActionControl` defaults to `variant="secondary"`, `size="md"` and `type="button"`.
It accepts `primary` (the one filled action in a view), `secondary`, `ghost` and
`danger` variants; `sm` and `md` sizes; a `tone="link"` that gives a ghost button
the accent as its text colour; `active`; `pending`; and an optional `pendingLabel` and `outcome`.
`danger` is the secondary shape in the danger ink; a confirmation dialog fills its
confirming button. The `danger-outline`, `success` and `link` variants and the `lg`
size are retired: they still render, as `danger`, `secondary`, `ghost` with
`tone="link"` and `md`, so existing callers keep working, but new code does not use
them (`npm run lint:component-style` refuses them in the shell). Geometry and colour
come from the `--st-*` roles when the host loads them and from the kit tokens they
derive from otherwise: the danger ink falls back to the kit's red pulled toward
the scheme's text colour, and every variant holds 4.5:1 at rest and on hover with
the kit tokens alone
([ActionControl.kitOnly.chromium.test.tsx](../../src-ui/src/components/__tests__/ActionControl.kitOnly.chromium.test.tsx)).
It owns disabled/busy rendering. A browser takes keyboard focus off a disabled
button, so a control that becomes unavailable while a person is on it stays
focused with `aria-disabled` and refuses every press. Once they leave, it is
disabled natively, and it never takes focus back. A key held through the wait
does not press it again. After a press, `pending` tells
a screen reader "Save, busy" and then "Save, no longer busy". Set the optional
`outcome` to `done` or `failed` in the update that clears `pending` to say how it
ended instead
([action-control-focus.browser.test.tsx](../../src-ui/src/__tests__/action-control-focus.browser.test.tsx)).
It does not dispatch mutations, choose authority or retry requests. Consumers need the shared `@kontourai/ui`
token stylesheet; the imported control CSS handles its own reduced-motion state.
The `@kontourai/station-sdk/action-control.css` entry exposes the same stylesheet
for shells that must style legacy class-based actions before any lazy component loads.

Import `@kontourai/station-sdk/choice-tile.css` for full-row radio targets.
Apply `choice-tile` to the label with its native radio as a direct child. The
host supplies the row layout and the `--touch-target-min` token.

### `Pill`

Inline label/tag component.

```tsx
interface PillProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: 'default' | 'primary' | 'success' | 'warning' | 'error'; // default: 'default'
  size?: 'sm' | 'md';                                                  // default: 'md'
  removable?: boolean;
  onRemove?: () => void;
}
```

```tsx
<Pill variant="success" removable onRemove={() => removeTag(tag)}>
  {tag}
</Pill>
```

### `Spinner`

```tsx
<Spinner size="sm" />   // size: 'sm' | 'md' | 'lg', default: 'md'
```

```tsx
<Spinner color="#fff" />
```

### `LoadingState`

Inline loading indicator with message.

```tsx
<LoadingState message="Fetching data..." size="sm" />
// size: 'sm' | 'md', default: 'md'
```

### `FullScreenLoader`

Full-viewport loading screen with rotating phrases.

```tsx
<FullScreenLoader
  message="Loading..."       // static message; overrides phrases if set
  phrases={['Loading...']}   // rotating phrases (default: built-in list)
  interval={2500}            // ms between phrase changes, default: 2500
  showLogo={true}            // show /favicon.png, default: true
/>
```

Additional props include `tipMessages`, `label`, `action` and optional
`progress` (a measured fraction from 0 to 1). Without `progress`, the bar is
indeterminate. `action` is host-supplied UI, such as a recovery button; the
component does not perform recovery itself.

### `ErrorState`

The one failed-read state: a warning mark, a title, an optional description and
one Retry. It wraps the kit's `Empty` in a `role="alert"` element.

```tsx
interface ErrorStateProps {
  /** "Couldn't load {thing}": one phrase for every failed read. */
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  onRetry?: () => void;
  retrying?: boolean;
  retryingLabel?: string;
  variant?: 'default' | 'prominent' | 'compact'; // the kit Empty's variants
  mark?: 'badge' | 'glyph';
  className?: string;
}
```

`onRetry` renders the Retry: a ghost link-tone button labelled **Retry**. Pass it
only when trying again can help (not for a refusal such as a denied or missing
authority). While `retrying` is true the button is disabled and shows a spinner;
it keeps the word **Retry** unless `retryingLabel` gives other words. A caller
whose recovery is not a retry passes `action` instead, and `action` wins if both
are given; pass at most one. `variant` defaults to `prominent` (a centred pane
state); use `compact` for a row inside a list. `mark="glyph"` draws the mark
bare, with no badge box, and the title in body type, for a narrow list such as a
sidebar; the host's stylesheet owns that rule. Neither variant draws a dashed
frame.

### `AutoSelectModal`

The picker keeps focus in the search field as you use the arrow keys. Enter
chooses the highlighted result. Give each item a stable, unique `id` so the
highlight follows that item when the results change order. If the item
disappears, the picker highlights the first match. Loading disables selection.

Pass an `error` element with a retry action for a failed read. Once loading
finishes, the picker shows it above any retained results or in place of the
empty message when there are no items. A search that hides every retained
result still offers **Clear search**.

```tsx
interface AutoSelectItem<T = any> {
  id: string;
  title: string;
  subtitle?: string;
  description?: string;
  metadata?: T;
  badge?: string;
  timestamp?: string;
  isActive?: boolean;
}

interface AutoSelectModalProps<T = any> {
  isOpen: boolean;
  title: string;
  placeholder?: string;
  items: AutoSelectItem<T>[];
  loading?: boolean;
  emptyMessage?: string;
  error?: ReactNode;
  onSelect: (item: AutoSelectItem<T>) => void;
  onClose: () => void;
  renderIcon?: (item: AutoSelectItem<T>) => ReactNode;
  renderMetadata?: (item: AutoSelectItem<T>) => ReactNode;
  showCancel?: boolean;
}
```

```tsx
<AutoSelectModal
  isOpen={open}
  title="Select Agent"
  items={agents.map(a => ({ id: a.slug, title: a.name }))}
  onSelect={(item) => setAgent(item.id)}
  onClose={() => setOpen(false)}
/>
```

`emptyMessage` is shown only when the source has no items. When `items` is not
empty and the search matches none of them, the modal says **Nothing matches this
search** with a **Clear search** action instead.

Keyboard: `↑`/`↓` to navigate, `Enter` to select, `Escape` to close.

### `ActionButton`

Button/link for a layout action. It reads the SDK navigation context: `external`
opens the supplied URL, `internal` calls `navigate`, and `prompt` or
`inline-prompt` calls the supplied `onLaunch`. Rendering it does not dispatch
an Agent turn without that host callback.

### `AuthStatusBadge`

Reads `useAuth()` and displays that provider's status. Activating the badge
loads the confirmation dialog. Cancel and Escape close the dialog and return
focus to the badge. **Open terminal** invokes the provider's `renew` callback.
If the dialog fails to load, the badge shows a reload instruction. While the app
has not answered it says so, with **Try again** once it stayed silent. It renders
nothing while provider status is loading or when the provider is missing or
`none`. This is the configured provider's auth status, not a Device
grant, account session or Project-membership verdict.

### `FullScreenError`

Full-viewport error display with optional `description`, diagnostic `detail`
and retry action. An explicit `actions` array replaces the `onRetry` and
`secondaryAction` pair. The host owns those effects and must supply safe display
text; the component does not redact diagnostics or retry on its own.

### `LayoutHeader`

Header for legacy layout tabs and actions. Supply `title` and `description`,
the relevant tab/action callbacks and the SDK navigation/auth contexts. Set
`canLaunchPrompts={false}` when the host cannot launch prompts; it hides prompt
actions while retaining internal/external links. Omitting that flag preserves
the older behavior and can leave prompt controls without a useful callback.
The retained `layoutPrompts` prop is a header input, not the current layout
manifest's field name (`skills`). An optional `identity: { name, icon? }` leads
the bar with an app's name and icon; Station passes it on an installed app's
own screen and hides it below 640px, where the tabs need the width. The
optional identity icon accepts a React node. Station resolves the layout
icon string before passing it here. Use `mic` or `library` for a built-in mark,
a symbol or emoji, or local artwork. Missing icons fall back to initials.

---

## Visual skill experiences

`fetchSkillExperienceInventory(apiBase, options?)` and
`fetchSkillExperienceSession(apiBase, threadId, cursor?, options?)` are available
from `@kontourai/station-sdk/client`. Both validate the returned inventory or
session projection before exposing it and preserve HTTP failure details. The
canonical reader is a static import of the client entry, so it adds the shared
validator to that bundle, and it runs only after a successful feature response;
a reader failure remains an error.
`useSkillExperienceInventoryQuery(config?)` and
`useSkillExperienceSessionQuery(threadId, config?, cursor?)` are React Query hooks from
the SDK root. The session hook remains disabled until a canonical thread exists.
The optional cursor reads older invocation snapshots; those rows do not grant
current execution authority.

An inventory entry is a preview. Starting requires `executionContract: '1.0'`
and an exact current source identity. `sendExecutionMessage` accepts the optional
`skillExperience: { identity, inputs, expectedPreviousInvocationEventId?, attachmentInputs? }`
field and refetches the installed inventory before its foreground POST.
`sendExecutionMessageWithInventory(apiBase, input, readInventory, options?)`
performs the same preflight with a caller-supplied inventory reader;
`sendExecutionMessage` passes `fetchSkillExperienceInventory`. The two live in
separate modules, so a bundle that imports only the rest of the execution
client does not also carry the validator.
`inputs` holds scalar text/choice values; attachment role arrays contain indices
into the canonical chat attachments, after supervised staging. Native role choices use
composer client IDs until the sender maps them against the actual outgoing
staged references; role membership never supplies custody or a file path. The server owns
source admission, input validation and immutable invocation snapshots. A missing
execution contract, changed source or automatic background send fails without
posting an ordinary-chat substitute.

The response history contains an immutable definition/input snapshot and current
source availability, or an explicit unavailable-snapshot row. A continuation
uses the same conversation and the exact current invocation event as
`expectedPreviousInvocationEventId`. Questions and approvals remain canonical
session requests. Definitions describe intended outputs; they do not prove
completion. See [Visual skill experiences](skill-experiences.md) for source and
authoring boundaries. These source exports require a published SDK release
before external consumers can import them.


An explicitly declared `presentation.richView` can opt into the existing
isolated plugin pane host. `createSkillExperiencePaneHost` from
`@kontourai/station-sdk/workspace-pane` supplies occurrence-bound `read`,
`answer` and `continue` methods. The shell fixes the conversation and source;
plugin code cannot choose another thread. The read's `viewJson` preserves the
public session projection and adds bounded nonsecret pending questionnaires
with their exact request/event identities. It includes neither transcript
contents, answers nor tool grants. Secret questions and tool approvals stay
with canonical conversation controls.

Rich session reads use the optional `expectedSkillExperience: { identity,
eventId }` request option; rich answers carry that same precondition through
`respondToRequest`. The server checks the current invocation and holds the
fresh `agents.invoke` grant through the operation. Ordinary user controls omit
that option. Rich continuation only prepares a declared stage and its inputs
in the existing unsent chat draft; explicit composer Send remains the execution
owner. The source-bound bundle request and current pane contribution must also
qualify before the host transfers code. The frame supplies the nonsecret
`window.__stationPaneHostOrigin` origin bootstrap; self-rendering pane code
uses it with the SDK helper. This does not establish that arbitrary React
component bundles can render in the isolated frame.

## Related panes

A plugin pane can open **its own** registered panes as related panes
(see [Pane relationships](../design/pane-relationships.md)): a report list
opening each report beside it, for example. The capability is optional,
versioned and bound to the pane occurrence that receives it. A direct (trusted
in-process) pane calls `useRelatedPanes()` from the SDK root; a pane running in
Station's sandboxed plugin frame calls `createRelatedPanesPaneHost(window.parent,
window.__stationPaneHostOrigin)` from `@kontourai/station-sdk/workspace-pane`,
whose source the frame runtime also injects as
`window.__stationCreateRelatedPanesPaneHost`. Both reach one host
implementation, so admission, budget and refusals are the same in either tier.

```tsx
import { useRelatedPanes } from '@kontourai/station-sdk';

const related = useRelatedPanes();
const outcome = await related.open({
  descriptorId: 'pane:plugin%3Areports:report', // one of THIS plugin's descriptors
  modeId: 'project',                            // a mode it declares
  key: report.id,                               // the plugin's own opaque key
  title: report.title,                          // optional
});
if (outcome.status === 'unavailable') showReportHere(outcome.reason);
else rememberHandle(outcome.handle);
```

| Member | Answers |
| --- | --- |
| `open(request)` | `{ status: 'opened' \| 'focused' \| 'replaced', handle, presentation }`, or `unavailable` |
| `reveal(handle)` | `{ status: 'focused', presentation }`, or `unavailable` |
| `close(handle)` | `{ status: 'closed' }`, or `unavailable`; asks the pane's own unsaved-changes guard first |
| `target()` | the `{ descriptorId, modeId, key }` this occurrence was opened for, or `null` |
| `supported` | `false` on a host without the capability (hook only) |

**No promise rejects.** Every outcome is a value. On a host without the
capability (`supported: false`, or a frame host that refuses the method by
name) every request answers `unavailable: unsupported`; keep showing the
content in your own pane rather than opening nothing.

What the plugin names and what the host decides:

- `descriptorId` must be one of the calling plugin's own descriptors offered in
  the caller's Project, and `modeId` a mode it declares whose context
  requirements the caller's own captured context satisfies. Another plugin's
  descriptor, a built-in pane or an MCP pane is `unknown-descriptor`.
- `key` is opaque to Station: it identifies the target for dedupe and for
  `target()`. It is not a path, URL, Session id or grant. Bounds are refused,
  never truncated: `descriptorId` and `key` 256 characters, `modeId` 128,
  `title` 160, no control characters; any other field is `invalid-request`.
- The host stamps the opener (the calling occurrence), the exact verified
  Station, the caller's captured context (at most its own Task, Session, run,
  workspace and source identity) and the plugin's installed generation. A
  related pane never gets more context than its opener had, and nothing here
  grants a read.
- Presentation is the host's choice, reported back: `beside` the opener, as a
  phone `child` screen, or with the Tools (`tool`) for a descriptor declaring
  `relationRole: 'tool'`. `sheet` is reserved for a selection-inspector role
  plugins cannot declare yet.
- One reusable preview per opening occurrence: opening another target
  `replaced` it; opening the same target, or a target the user kept,
  `focused` it. The user's **Keep open**, or unsaved work in the preview,
  keeps it as an ordinary tab.
- "The same target" is exact: the same descriptor, mode and key, in the same
  Project, with the same captured context and the same installed generation.
  A kept report opened for another Session, run or installation is never the
  one an open focuses; a new occurrence opens instead.
- A handle reveals or closes only what this occurrence opened, for its own
  Project, context, plugin and installed generation; anything else is
  `unknown-handle`.
- Before anything changes, the host asks the unsaved-changes guard of every
  pane the request would take off screen (the preview it replaces, the pane
  it covers, the pane a `close` removes). It commits only if, when the last
  guard answers, everything is still as it asked about: the same Station and
  holder, the plugin still admitted, the same pane in front, and no unsaved
  work registered meanwhile for a pane it would hide. Otherwise it answers
  `superseded` (or the admission's own reason) and leaves everything as it
  was.
- The capability belongs to the occurrence that received it, on the Station
  it was received on. When the occurrence unmounts, or another Station is
  verified, the capability is revoked: it answers `context-mismatch`,
  including for a request whose guard is still being answered, and the
  occurrence gets a new one. Call through the latest `useRelatedPanes()`
  value rather than keeping one from an earlier render. A frame's requests
  are bound to the frame document that sent them: one from a replaced
  document changes nothing.

`unavailable` reasons: `unsupported`, `invalid-request`, `unknown-descriptor`,
`mode-unsatisfiable`, `not-authorized` (the plugin was disabled, removed or
updated since the caller was mounted, or its renderer is not admitted),
`context-mismatch` (the caller's Project or Station is no longer the one on
screen), `station-unverified`, `capacity` (too many related panes; nothing is
evicted), `contended` (another window was writing at that moment),
`superseded`, `rate-limited` (four at once, then one every five seconds, per
plugin, across both tiers; a `close` spends from it only when it would ask the
pane's unsaved-changes guard), `guard-cancelled`, `unknown-handle` and
`refused`.

A related occurrence is fenced to the Station it was opened on and renders only
while its plugin is still the installed generation it was opened under; a
disabled or updated plugin's related pane stays as a tab with an unavailable
placeholder and runs no plugin code. The generation includes the catalog
contribution's server-issued `lifecycleGeneration`, which changes whenever
the installation is replaced (a same-version reinstall included) or its
enablement changes and never repeats, so enabling or reinstalling the plugin
again does not bring an earlier occurrence back. While the Station cannot
vouch for that history (`lifecycleGeneration: null`), the plugin's panes get
no related-pane capability (every request answers `unsupported`) and its
earlier related panes stay unavailable. From a server that issues no
lifecycle generation, the same installation enabled again is the same
generation. Declaring `docked` placement does not
admit a pane to a region, and related panes are opened only through this
capability; legacy navigation (`useNavigation`, the frame's `navigate`
message) is unchanged.

For a direct Project-pane opener, Station captures the catalog-issued
descriptor and instance IDs itself. The related pane's Up action returns to
that exact pane through the canonical pane route, including after Keep and
reload. It does not substitute the Project overview or accept a URL from the
plugin. Cancellation and a changed Station or relation leave the current child
in place. The phone Back caption names the captured opener; browser evidence
for these returns is separate from native-shell acceptance.
An older report gains its missing exact opener reference when that same
Reports occurrence reopens it on the same verified Station and Project, under
the same installed generation. The locked focus transaction re-admits the
caller and checks the unchanged source, target state and fence after guards;
Cancel or a changed owner writes nothing. Reopening from another occurrence
does not rewrite the original opener. No ambient route is used to infer it.
Optional return metadata does not change which unkept preview that caller
reuses. If the Project descriptor cannot fit the stored reference's bounds,
Station retains its readable legacy return rather than writing an unreadable
relation. Up already on its exact route does not add a history entry: on a
phone it leaves through the guarded layer close; on desktop it is a no-op.

### Opening a terminal

A plugin can also open a terminal through the same capability. It names the
closed built-in terminal target (`RelatedTerminalOpenRequest`, see the
[terminal design](../design/terminal.md#plugins)) instead of one of its own
descriptors. Station renders the session in its own pane, on its own socket,
as the person viewing. The plugin never receives the terminal.

```tsx
const outcome = await related.open({
  kind: 'terminal',
  binding: 'project', // or `thread:<id>`, a session of the same Project
  new: {},            // or `terminalId`: an existing session to show
});
```

- Exactly one of `terminalId` (a session's UUID) and `new` is present.
  `binding` is `project` or `thread:<id>`. The request carries no working
  directory or program, and any field the contract does not define is
  `invalid-request`. `new.profile` may name only `shell`, which the server
  resolves; any other profile is `unsupported`.
- The binding, and the session a `terminalId` names, must fall inside the
  caller's captured Project. A thread whose session belongs to another
  Project, or a session that does not run in that Project and binding, is
  `context-mismatch`.
- A plugin holds no terminal grant, so the viewer's own grant decides. A new
  shell needs `terminal:operate`; showing an existing session needs
  `terminal:observe`. Without either, the answer is `not-authorized`. A
  session shown without `terminal:operate` is read-only: no input, paste or
  resize.
- The pane opens with the Tools (`presentation: 'tool'`). Opening the same
  session again `focused` it. `reveal` and `close` take the handle as for any
  related pane. Closing the pane leaves the shell running.

[Related Terminal](../../examples/related-terminal/README.md) is the sample
plugin.

From a frame, each member is a request carrying an `id`, answered by one
`pane-host/related-result` `{ id, data }`:
`pane-host/related-open` `{ id, request }`, `pane-host/related-reveal`
`{ id, handle }`, `pane-host/related-close` `{ id, handle }` and
`pane-host/related-target` `{ id }`. Use the SDK client rather than the
messages: it pins the host window and origin, decodes only the shapes above,
holds at most 16 requests and settles an unanswered request `refused` after
30 seconds.

The [Related Reports example](../../examples/related-reports/README.md) uses
both tiers. The hook is on the SDK root only: plugin bundles receive the root
from their host at runtime, which is what binds the hook to the host's
provider. The Pane subpath carries the frame client, `UNSUPPORTED_RELATED_PANES`
and the types. Source: [contract](../../packages/contracts/src/workspace-pane-host-contract.ts),
[SDK hook](../../packages/sdk/src/related-panes-hook.ts) and
[frame client](../../packages/sdk/src/related-panes.ts),
[host](../../src-ui/src/workspace-panes/relatedPanesHost.ts). These exports
require a published SDK and contracts release before external consumers can
import them.

---

## Context Providers

### `SDKProvider`

Injects an explicitly supplied SDK context into a plugin tree. Station supplies
it through its plugin boundary; custom hosts and isolated tests can mount it
themselves. It forwards the value without populating missing optional slots.
Hosts can pass a `WorkLanesStore` as `workLanesStore` to bind `useWorkLanes()`.
The hook reports `unavailable` when it has no binding.

```tsx
<SDKProvider value={sdkContextValue}>
  {children}
</SDKProvider>
```

### `LayoutProvider`

Compatibility wrapper over an explicitly supplied SDK context. It does not
publish ambient plugin identity or infer Agent identity from a Layout slug.

```tsx
<LayoutProvider sdk={sdkContextValue} layout={layoutConfig}>
  {children}
</LayoutProvider>
```

### `LayoutNavigationProvider`

Stores per-tab strings in browser `sessionStorage` under
`layout-<layoutSlug>-tab-<tabId>` and updates the page hash for the active tab.
Use a stable, distinct layout identity. On mount, an empty hash is restored
from the active tab's saved state before child plugins render. An incoming
hash takes precedence. A tab switch restores the selected tab's saved state.
This browser UI state lives in session storage for the current browser session.

```tsx
<LayoutNavigationProvider layoutSlug="my-layout" activeTabId={activeTab}>
  {children}
</LayoutNavigationProvider>
```

#### `useLayoutNavigation()`

Must be called inside `LayoutNavigationProvider`.

```ts
type LayoutNavigationExcerpt = {
  getTabState: (tabId: string) => string;
  setTabState: (tabId: string, state: string) => void;
  clearTabState: (tabId: string) => void;
}
```

`clearTabState` removes the specified tab's saved string. For the active tab
it also clears the URL hash and cancels its pending restoration. Other tabs
keep their saved state.

To hand state to another tab of the same Layout, write it for that tab and then
select the tab. The state is a URL search-params string. `setTabState` stores
it in sessionStorage for this Layout and updates the URL hash immediately only
when the target is the active tab; selecting a tab restores its stored hash.
The receiving tab reads its state in an effect keyed on the active tab.

```ts
import { useNavigation, useLayoutNavigation } from '@kontourai/station-sdk';

const nav = useNavigation();
const { setTabState, getTabState } = useLayoutNavigation();

// Sender, inside the `my-layout` navigation provider:
setTabState('crm', new URLSearchParams({ selectedAccount: accountId }).toString());
nav.setLayoutTab('my-layout', 'crm');

// Receiver, in useEffect(..., [activeTab]):
const selectedAccountId = new URLSearchParams(getTabState('crm')).get('selectedAccount');
```

Workspace Pane placement uses its own
[host contract](../guides/workspace-pane-authoring.md), not tab state.

---

## Agent Resolver

The current exported helper is `getAgentDisplayName(id, agents?)`. It looks up
an exact canonical Agent ID and falls back to that ID. It does not parse a
namespace, infer a Layout prefix or choose an execution target.

```ts
import { getAgentDisplayName } from '@kontourai/station-sdk';
import { agentId } from '@kontourai/station-sdk/agent';

const id = agentId('my-agent');
getAgentDisplayName(id, [{ slug: id, name: 'My Agent' }]); // 'My Agent'
getAgentDisplayName(id, []);                            // 'my-agent'
```

The previously documented `resolveAgentName`, `parseAgentSlug` and
`isLayoutAgent` functions are not current SDK exports. Plugin-qualified input
accepted by `useSendToChat` has its own explicit parser/contract; a colon in an
arbitrary ID is not evidence of plugin ownership.

---

## Voice

Registries and interfaces for client-side STT/TTS provider objects. Registration
is explicit. Station loads its voice runtime after the first view; that runtime
registers the built-in providers and passes registry changes to
`VoiceProviderContext`. Registering a browser object is not server-side provider
registration, credential configuration or proof that microphone/playback works.

Call `createVoiceSession(apiBase?)` before opening the Station voice socket.
Its `VoiceSessionGrant` can include `sessionId`, `ticket` and `expiresAt`.
A remote client needs the single-use ticket in its authentication frame.
A loopback connection without a ticket provides speech alone.

### `voiceRegistry`

```text
voiceRegistry.registerSTT(provider: STTProvider): () => void
voiceRegistry.registerTTS(provider: TTSProvider): () => void
voiceRegistry.unregisterSTT(id: string): void
voiceRegistry.unregisterTTS(id: string): void
voiceRegistry.getAvailableSTT(): STTProvider[]
voiceRegistry.getAvailableTTS(): TTSProvider[]
voiceRegistry.getSTT(id: string): STTProvider | undefined
voiceRegistry.getTTS(id: string): TTSProvider | undefined
voiceRegistry.subscribe(fn: () => void): () => void  // useSyncExternalStore-compatible
```

Retain the returned disposer: it is idempotent and removes the entry only while
that exact provider object still owns the ID. Direct `unregisterSTT/TTS(id)`
removes the current entry by ID. Duplicate IDs replace the old provider; this
older registry does not restore a previous provider when the replacement is
removed. `getAvailableSTT/TTS` returns registered entries without filtering
`isSupported`. A server capability without a loaded implementation appears
as an unsupported placeholder. A plugin that registers the matching ID
replaces it. Check support before starting capture or playback.

### `STTProvider` interface

```ts
interface STTProvider {
  readonly id: string;
  readonly name: string;
  readonly isSupported: boolean;
  readonly state: 'idle' | 'listening' | 'transcribing' | 'error';
  readonly errorMessage?: string;
  readonly unsupportedReason?: string;
  readonly transcript: string;
  startListening(opts?: STTOptions): void;
  stopListening(): void;
  cancelListening?(): void;
  subscribe(fn: () => void): () => void;
}

interface STTOptions {
  lang?: string;
  continuous?: boolean;
  interimResults?: boolean;
}
```

A batch provider uses `listening` during recording, `transcribing` after stop
while upload/recognition runs, then `idle` with the final `transcript`. It notifies
subscribers for those changes; the interface has no separate result callback.
It need not emit interim results or implement continuous capture. Optional
`errorMessage` and `unsupportedReason` supply actionable UI diagnostics.
`stopListening` finishes a clip; optional `cancelListening` discards capture or
pending recognition without delivering text. The host invokes cancellation when
an owner closes or changes providers. The compatibility voice-session adapter
projects `transcribing` and uses cancellation when ending a session, falling back
to `stopListening` for older providers. Station’s built-in **Station (local)**
registration follows the selected Station: it registers while that Station
lists `local-speech` in its preview catalog, which only a personal host does.

### `TTSProvider` interface

```ts
interface TTSProvider {
  readonly id: string;
  readonly name: string;
  readonly isSupported: boolean;
  readonly speaking: boolean;
  speak(text: string, opts?: TTSOptions): void;
  cancel(): void;
  subscribe(fn: () => void): () => void;
}

interface TTSOptions {
  lang?: string;
  rate?: number;
  pitch?: number;
  volume?: number;
}
```

### `ConversationalVoiceProvider` interface

Bidirectional provider (e.g. Nova Sonic). Extends both `STTProvider` and `TTSProvider`.

```ts
interface ConversationalVoiceProvider extends STTProvider, TTSProvider {
  readonly sessionState: 'idle' | 'active' | 'error';
  startSession(opts?: ConversationalOptions): void;
  endSession(): void;
}

interface ConversationalOptions {
  lang?: string;
  region?: string;
}
```

The [ElevenLabs example](../../examples/elevenlabs-voice/README.md) uses a
server-held API key to mint browser WebSocket authorization and closes active
resources when its registrations retire. Its scripted protocol checks and
live provider acceptance are tracked separately.

### `ProviderCapability`

Shape used in the voice lists returned by `GET /api/system/capabilities`.
`configured` is the server's capability observation, not a successful live
provider probe. Station can register configured server entries as display
stubs whose methods warn that a plugin bundle is still needed; presence in the
registry alone does not establish a working provider. The hook disposes its
stubs when the observation is empty or fails, or its selected Station scope
unmounts. A plugin that has replaced a stub with its own provider keeps that
registration.

```ts
interface ProviderCapability {
  id: string;
  name: string;
  clientOnly: boolean;   // true = runs in browser (WebSpeech), no server config needed
  visibleOn: ('all' | 'mobile' | 'desktop')[];
  configured: boolean;   // false if server lacks credentials
}
```

### Voice-session adapters

`VoiceSessionAdapter` is a separate, provider-neutral extension seam for one
live voice interaction. It does not replace the STT/TTS registry above; those
exports remain available unchanged.

Import voice-session runtime contracts from the dedicated subpath so
applications that do not use session adapters carry no new runtime bundle
weight:

```ts
import {
  VoiceSessionManager,
  voiceSessionAdapterRegistry,
} from '@kontourai/station-sdk/voice';
```

Each adapter has a stable `descriptor` and declares optional capabilities
explicitly. The descriptor's `id` is the registry key; `name` and optional
`description` are display metadata. Capabilities are opt-in booleans:
`interrupt`, `reconnect`, `updateContext`, `textTurn`, and `audioInput`.

```ts
interface VoiceSessionAdapter {
  readonly descriptor: {
    id: string;
    name: string;
    description?: string;
  };
  readonly capabilities: {
    interrupt?: boolean;
    reconnect?: boolean;
    updateContext?: boolean;
    textTurn?: boolean;
    audioInput?: boolean;
  };
  getSnapshot(): VoiceSessionSnapshot;
  subscribe(listener: () => void): () => void;
  start(input?: VoiceSessionStartInput): Promise<VoiceSessionOperationResult>;
  stop(): Promise<VoiceSessionOperationResult>;
  interrupt?(): Promise<VoiceSessionOperationResult>;
  reconnect?(): Promise<VoiceSessionOperationResult>;
  updateContext?(input: VoiceSessionContextUpdate): Promise<VoiceSessionOperationResult>;
  sendText?(input: VoiceSessionTextTurn): Promise<VoiceSessionOperationResult>;
  sendAudio?(input: VoiceSessionAudioInput): Promise<VoiceSessionOperationResult>;
}
```

`VoiceSessionSnapshot` carries an immutable lifecycle projection. Its
`revision` is monotonic for an adapter or manager projection. It deliberately
keeps `controlSessionId` (the controlling connection) separate from
`conversationSessionId` (the conversation identity); callers must not treat
them as interchangeable. Lifecycle states are available through
`VOICE_SESSION_LIFECYCLE_STATES` and include `disconnected`, `connecting`,
`connected-idle`, `listening`, `transcribing`, `thinking`, `speaking`,
`stopping`, and `error`.

### `voiceSessionAdapterRegistry`

Use `VoiceSessionAdapterRegistry` when isolation is needed, or the exported
`voiceSessionAdapterRegistry` singleton for shared registration.

```ts
const registration = voiceSessionAdapterRegistry.register(adapter);
const active = voiceSessionAdapterRegistry.get(adapter.descriptor.id);

// Safe to call more than once. This removes only this registration.
registration.dispose();
```

Registrations are identity-scoped: disposing one handle never removes another
registration with the same descriptor ID. For duplicate IDs, the newest live
registration is returned by `get()`. Disposing that newest registration reveals
the preceding live one; disposing an older, shadowed registration does not
remove the current winner. `getAll()` returns the visible adapters and
`subscribe()` reports visible-surface changes.

### `VoiceSessionManager`

Construct a manager with a registry, select an adapter ID, then drive its
lifecycle with `start`, `stop`, `toggle`, `interrupt`, `reconnect`,
`updateContext`, `sendText`, and `sendAudio`. `sendAudio` accepts
`{ audio: Uint8Array }`; the manager serializes optional operations with its
lifecycle work. The adapter contract forbids projecting those bytes into
snapshots/results. Custom adapters must honor that contract: the manager is
not a sanitizer for arbitrary extra fields or telemetry emitted by adapters.

```ts
const manager = new VoiceSessionManager(voiceSessionAdapterRegistry);
manager.select('my-voice-session');

const result = await manager.start({
  controlSessionId: 'control-42',
  conversationSessionId: 'conversation-42',
});

if (result.ok) {
  console.log(result.snapshot.state, result.snapshot.revision);
} else {
  console.error(result.error.code, result.error.operation);
}
```

Lifecycle intent is serialized: duplicate starts coalesce, reconnect is blocked
while stop owns transport teardown, and late adapter completions cannot overwrite
newer intent. Once started, the manager retains
the exact active adapter until it stops it, even if selection changes or that
adapter's registration is disposed. A later `start()` resolves the current
selection independently.

Every lifecycle call returns `VoiceSessionOperationResult`. Successful results
contain a snapshot. Failure results contain `VoiceSessionError` with one of
`unavailable`, `unsupported`, `unconfigured`, `rate-limited`, or
`operation-failed`. `VoiceSessionError` also declares an optional `cause`;
the manager replaces thrown failures with a generic error, but it does not
sanitize an adapter's returned error object. Adapters must keep sensitive
provider details out of public errors. With no selected live adapter, an
operation returns `unavailable`; requesting an optional operation that the active adapter
did not declare and implement returns `unsupported`.

`dispose()` is terminal and asynchronous. It coalesces concurrent disposal,
cancels queued starts, and waits for an in-flight or active provider to stop.
Await its typed result before releasing host resources. A failed provider stop
leaves the manager snapshot in `error` and retains cleanup ownership; calling
`dispose()` again retries cleanup. The manager reports `disconnected` only
after cleanup succeeds.

After disposal begins, `stop()` joins the same cleanup operation (or retries a
retained failed cleanup) instead of reporting ordinary no-active-session
success.

```ts
const disposed = await manager.dispose();
if (!disposed.ok) {
  // Surface diagnostics, then retry according to host policy.
  await manager.dispose();
}
```

### Conformance testing

`createSyntheticVoiceSessionAdapter()` creates a framework-neutral adapter with
immutable snapshots, call logging, and optional deferred operations.
`runVoiceSessionAdapterConformance()` drives start, every enabled optional
operation, and stop; the fixture's `exercise()` callback emits the adapter's
intermediate states. Assert its report in the test that defines an adapter's
supported capabilities.

```ts
import { VoiceSessionError } from '@kontourai/station-sdk/voice';
import {
  createSyntheticVoiceSessionAdapter,
  runVoiceSessionAdapterConformance,
} from '@kontourai/station-sdk/testing';

const adapter = createSyntheticVoiceSessionAdapter({
  capabilities: {
    interrupt: true,
    updateContext: true,
    textTurn: true,
    audioInput: true,
  },
});

const report = await runVoiceSessionAdapterConformance({
  adapter,
  exercise: () => {
    adapter.emit({ state: 'listening' });
    adapter.emit({ state: 'transcribing' });
    adapter.emit({ state: 'thinking' });
    adapter.emit({ state: 'speaking' });
    adapter.emit({
      state: 'error',
      error: new VoiceSessionError('operation-failed', 'test failure'),
    });
  },
});

if (!report.ok) throw new Error(report.violations[0]?.message);
```

The report includes the snapshots observed and typed violations for
capability-method mismatches, identity preservation, required lifecycle
states, snapshot immutability, and monotonic revisions. These helpers have no
UI or server requirement when used with synthetic adapters. They invoke the
adapter's enabled operations; passing a real adapter can therefore have real
effects. Passing conformance establishes only the exercised contract checks,
not microphone permission, audio quality, provider health or safe data handling.

---

## Context Registry

For providers that contribute ambient message context, such as timezone or
attached files. Station's `MessageContextContext` subscribes to registry membership
and toggle changes; the chat send/drain callers explicitly request composed
context. Importing the SDK does not attach context to every API call.

### `contextRegistry`

```text
contextRegistry.register(provider: MessageContextProvider): void
contextRegistry.unregister(id: string): void
contextRegistry.toggle(id: string): void
contextRegistry.getAll(): MessageContextProvider[]
contextRegistry.get(id: string): MessageContextProvider | undefined
contextRegistry.getComposedContext(): string | null  // all enabled providers joined by \n
contextRegistry.subscribe(fn: () => void): () => void
```

Registration replaces the entry for an existing ID; unregister removes the
current entry by ID. Composition calls each enabled provider's `getContext`
and joins nonempty strings. It does not catch a provider exception or subscribe
to each provider's own change stream. Providers should return bounded,
appropriate context and avoid secrets that should not enter an Agent prompt.

### `MessageContextProvider` interface

```ts
interface MessageContextProvider {
  readonly id: string;
  readonly name: string;
  enabled: boolean;
  getContext(): string | null;
  subscribe(fn: () => void): () => void;
}
```

### `ContextCapability`

```ts
interface ContextCapability {
  id: string;
  name: string;
  visibleOn: Array<'all' | 'mobile' | 'desktop'>;
}
```

---

## Layout Providers

Browser data-provider factories scoped to a layout, for example a CRM data
source. These SDK functions delegate to host-injected functions. The default
`SDKAdapter` installs the core registry functions in an effect; a custom host
must arrange that binding before registration/access. They do not register a
server provider, grant permissions, or persist configuration.

### `registerProvider(id, metadata, factory)`

Registers a factory under its layout/type/ID. `layout: '*'` is a global
fallback. Registration alone does not select or instantiate it.

```ts
registerProvider('my-crm', { layout: 'sales', type: 'crm' }, () => new MyCRMProvider());
configureProvider('sales', 'crm', 'my-crm');
const crm = getProvider<MyCRMProvider>('sales', 'crm');
```

### `getProvider<T>(layout, type): T`

Resolves the configured ID, checking the named layout before `'*'`, invokes
its factory once and caches the instance. Throws when the host binding,
configuration or registered factory is missing.

### `hasProvider(layout, type): boolean`

Returns `true` when a configured ID has a registered factory. It does not call
the factory or check external service health; it returns `false` before host
function injection.

### `getActiveProviderId(layout, type): string | null`

Returns the instantiated cached provider's ID. It remains `null` after mere
configuration until `getProvider` successfully creates the instance.

### `configureProvider(layout, type, providerId)`

Sets the in-memory configured ID and drops the cached instance for this pair.
It neither invokes disposal on that instance nor validates the new ID eagerly.
The registry has no persistence or ownership-scoped unregister API; host/plugin
lifecycle code must account for those limits.

### `ProviderMetadata`

```ts
interface ProviderMetadata {
  layout: string;
  type: string;
}
```

---

## Notifications API

### Revision-bound Inbox completion

Use the current Station request scope for Inbox reads. The attention query
accepts that scope as its target. The notification query accepts the scope
as its third argument, after the list filter and query options. Set
`inbox: true` on the list filter to request the completion revision on
eligible stored updates.

`completeInboxUpdate(target, requestScope)` completes one displayed
revision. Pass `{kind: 'attention', id, version}` for a projected item,
using its `updatedAt`, or `{kind: 'notification', id, revision}` from a stored
row's `completionRevision`. The server returns whether it saved the update.
A 404 from an older Station asks the user to update.

### Attention and notification snooze hooks

These exports from `@kontourai/station-sdk` use Station's authenticated
transport. A Station released before December 21, 2026 accepts attention
mutations only while its **Attention snooze** (`attention-snooze`) Feature
Preview is on. The notification helper uses the existing stored-notification
route.

```ts
// until is an ISO timestamp string. Attention helpers accept apiBase?: string.
const { snoozedUntil } = await snoozeAttentionItem(itemId, until, apiBase);
await unsnoozeAttentionItem(itemId, apiBase);
useSnoozeAttentionItemMutation(apiBase).mutateAsync({ itemId, until });
useUnsnoozeAttentionItemMutation(apiBase).mutateAsync(itemId);
await snoozeNotification(id, until);
useSnoozeNotificationMutation().mutateAsync({ id, until });
```

Attention helpers call `POST` / `DELETE /api/attention/:id/snooze`. The POST
sends `{until}`; it returns the server-normalized `snoozedUntil`. Attention
hooks invalidate the `['attention']` prefix, including queries with an explicit
API base. `snoozeNotification` posts `{until}` to
`/notifications/:id/snooze`; its hook invalidates both `['notifications']` and
`['attention']`, like dismissal. IDs are URL-encoded.

All helpers throw for a non-OK response or unsuccessful envelope, preserving
the server's error message. A host without the new attention routes is
unsupported: an unknown-route 404 suggests updating Station, whether its body
is JSON or plain text. A typed disabled-preview
404 instead carries the server's Settings remedy; a missing-item 404 remains
an error. Unlike `acknowledgeAttentionItem`, snooze never treats a 404 as success.

The [attention API](session-api.md#review-work-in-the-attention-inbox) owns
validation and versioning: attention snoozes must end strictly in the future
and within 30 days, and a newer source version resurfaces immediately. Pending
counts exclude both acknowledged and actively snoozed items while retaining
them in the projection's `items`.

Snoozing a stored notification changes its delivery time for everyone who
can read that record. Send a future UTC timestamp with milliseconds, as
returned by `Date.toISOString()`. The [route](../../src-server/routes/operations/notifications.ts)
returns 400 for an invalid or elapsed time, 404 for a missing or unreadable
record and 403 for a Project member trying to postpone a live approval.
The [service](../../src-server/services/notifications/notification-service.ts)
reschedules only pending or delivered records. A settled notification or
one with an action in progress returns 409. Refresh the Inbox before
choosing another action.

Source: [attention domain](../../packages/sdk/src/query-domains/attention.ts),
[notification domain](../../packages/sdk/src/query-domains/notifications.ts).
[Mutation tests](../../packages/sdk/src/__tests__/snooze-mutations.test.tsx)
verify request shape, error propagation, and actual mounted-query refetches.

### Person notification query domain

`fetchPersonNotifications`, `markPersonNotificationRead`,
`dismissPersonNotification` and their `usePersonNotificationsQuery`,
`useMarkPersonNotificationReadMutation` and
`useDismissPersonNotificationMutation` hooks use `/api/me/notifications`.
They require a captured `{ apiBase, authorityKey, isCurrent }` request scope;
cache keys include that authority and late responses are refused after it
changes. Read and dismiss take an id and an optional `clientSessionId`: callers
without a paired Device identity must supply the session id. A host without the
list route reports that person notifications are unsupported and suggests an
update. A mutation's 404 can also mean the notification was not found, so it
reports both possibilities. See [person notification routes](api.md#person-notifications).

### `fetchWebPushRegistration(apiBase?, options?)`

Reads the selected Station's VAPID public key and its optional paired-device
registration status. The status contains an opaque fingerprint of the
subscription or a null fingerprint when the current device is unregistered.
Older Stations can omit the status. Request options can carry a bound
`requestScope` and an abort signal, including when subscribing or
unsubscribing. The discovery read retains HTTP status and raises
`DevicePairingRequiredError` for an explicit pairing refusal.

### `NotificationsAPI`

Imperative REST wrapper with `schedule`, `list`, `dismiss`, `action`, `snooze`,
`clearAll` and `clearActivity`. There is no `create` method. It uses the supplied
base URL and optional constructor bearer token with `fetch`; it does not
capture Station's selected-connection/native transport authority for the caller.
Use it only with a host-owned transport/authentication arrangement appropriate
to that endpoint. Request admission and delivery remain server responsibilities.

```ts
import { NotificationsAPI } from '@kontourai/station-sdk';

const api = new NotificationsAPI(apiBase);
await api.schedule({ category: 'build', title: 'Build complete', priority: 'normal' });
await api.dismiss(notificationId);
const notifications = await api.list({ status: ['pending'] });
```

Scheduled deliveries and expiries beyond the native timer range retain their
persisted deadlines. The server wakes at bounded intervals, rechecks the
current record, and arms the remaining time when needed.

---

## Query Factories

### Project readiness and trust reports

`useReadinessQuery(projectSlug)` and `useTrustBundlesQuery(projectSlug)` can
hold the previous Project's data while the next read loads. Check
`isPlaceholderData` before using a displayed value to start setup or select
a report. Label held data with its previous scope. A failed refresh must
withdraw the earlier verdict, even if the query still has cached data.
Readiness, trust bundle and Flow run queries preserve the HTTP status on
`StationHttpError` so callers can distinguish denied access from a failed connection.

`useRefreshReadinessMutation(projectSlug)`, `useInitReadinessMutation(projectSlug)`
and `useInitFlowMutation(projectSlug)` bind each operation to the Project
that started it. Changing the selected Project does not cancel a write
already sent to Station. Setup, `evaluateFlowGate` and `acceptFlowException`
reject with `StationHttpError` on a non-2xx response or when the success
envelope omits `data`. A refused response cannot confirm
a decision even if its body claims success.

When readiness setup returns `no-cli`, the Project needs a local
`@kontourai/veritas` executable even if it already has a `.veritas/` folder.
The optional `command` is an installation suggestion for the Project's
package manager. The Readiness pane offers **Copy command** and, for a
matching Project with terminal access, **Open project terminal**. Opening
the terminal runs no installation. After installing, choose **Retry setup**
and confirm. Station uses the local CLI and preserves an existing workspace.

`TrustBundleSourceVM` distinguishes `workspace`, `station-home` and
`veritas-evidence`. The [report service](../../src-server/services/evidence/trust-bundle-service.ts)
resolves the first matching ID in inventory order, checking the workspace,
plugins in alphabetical order and then Veritas. Resolve duplicate IDs before
sorting by date. Pass the resulting ID and Project to
`useTrustReportQuery(projectSlug, bundleId)`. A null ID disables the read.

### Protected Basis and exact tool results

The `answer-basis`, `task-basis`, `task-tool-results`, and
`flow-gate-evaluations` subpaths expose
protected queries without importing Station app internals. React-free clients
are also exported from `@kontourai/station-sdk/client`.

- `useSessionToolResultQuery(sessionId, eventId, { requestScope })` inspects one
  exact terminal result without writing. Its content is Thread's bounded inert
  projection, not raw tool arguments or structured payloads.
- `useTaskToolResultReferencesQuery(taskId, { requestScope })` reauthorizes kept
  identities. Available rows include their published Surface `ref`.
- `useTaskFlowGateEvaluationsQuery(taskId, { requestScope })` reads only kept
  immutable Flow gate receipts. Its owner projection preserves historical
  verdict and current standing, without promoting either into a Task answer.
- `useAttachTaskFlowGateEvaluationMutation({ requestScope })` retains one exact
  Flow tuple and invalidates its retained-receipt and Basis views.
- `useAttachTaskToolResultReferenceMutation({ requestScope })` retains only the
  exact Session/event tuple in the explicitly selected Task. It invalidates
  that authority's kept-result and Basis queries; it never implies support.
- `useAnswerBasisQuery` and `useTaskBasisQuery` accept the same captured scope.
  Whole Task uses collection v4; portable MCP delivery uses page v3 with
  separate streams of up to eight answers and 16 rows each for unassociated
  items, kept results and retained Process evaluations, within a 128 KiB page.
  Retained Flow gate evaluations are not answer associations and do
  not establish Task standing. Unknown versions or a missing Process stream
  are unavailable.
- `refreshAnswerAssessmentQueries(queryClient, payload, requestScope)` is the
  `answer-basis` subpath helper for an authorized
  `answer.assessment.updated` notification. It accepts only the closed
  `{ sessionId, turnId, revision, active }` payload, tombstones matching
  scoped Basis data before refetching active observers, and never refreshes
  another authority's cache.

Use `useSessionOutputInspection(sessionId, eventId, { enabled, requestScope })`
from `@kontourai/station-sdk/session-outputs` to open one output. Pass the
producing Session and event, and set `enabled` to true while the inspector
is open. The hook keeps the body separate from inventory data and hides it
during a refresh. If Station refuses access, the hook clears the cached body
and reports the error. A 503 means the file could not be read. Closing the
inspector unmounts the hook and removes its query.

`@kontourai/station-sdk/session-inventory` also exports
`useSessionInventoryInput(sessionId, eventId, turnId, requestScope)` and
`getSessionInventoryInput(apiBase, sessionId, eventId, turnId, options)`.
They reopen the exact authored prompt and attachment metadata through
`GET /api/orchestration/sessions/:sessionId/inputs/:eventId?turnId=...`.
The route uses the existing input owner, refuses mismatched identities or
revoked authority, caps the serialized data object at 256 KiB, and sends private/no-store.
Hosted mode is unavailable until a tenant-scoped input owner exists. The hook
partitions by captured authority, reauthorizes when mounted and tombstones the
selected input on access refusal. It does not hydrate a whole transcript.
For automatic reads, the hook checks the host's public handshake for the
`sessionInventoryInputRead` capability (`fetchSessionInventoryInputCapability`)
and returns `hostSupport`: `checking`, `supported`, `unsupported` (an older host
without the route, or a hosted deployment that does not advertise it; automatic
reads are disabled) or `unknown` (the handshake could not be read; an automatic
read is still attempted). An explicit `query.refetch()` can call the route even
when automatic reads are disabled. `recheckHost()` drops that host's cached
handshake and asks again after an update; it keeps one identity across renders
and resolves when the host has answered. `hostRecheck` reports that press:
`idle`, `checking` while the host is asked again, or `still-unsupported` when it
answered and still does not serve the read. The server treats an empty or
whitespace-only prompt without attachments as not found, using
`isAuthoredInputContent` (`@kontourai/station-shared/authored-input`). The SDK also
refuses malformed successful responses, including those with no authored
content, while retaining the observed HTTP status (usually 200).

- `useSessionInventoryQuery` returns the same captured current-answer Basis
  projection when that scope is selected. Consumers render its standing from
  that projection and must not issue a second `useAnswerBasisQuery`. An
  `answer.assessment.updated` event tombstones only the matching scoped
  current-answer inventory cache before active observers refetch. Every
  mount, every key a mounted hook switches to, and every time a disabled
  hook becomes enabled, makes its own read
  (`refetchOnMount` is always `'always'` here, whatever the caller passes),
  and no cached projection is shown until a read made during that mount
  succeeds; after that, a
  background refetch keeps the loaded projection in `data`. Only lost
  authority (401, 403 or the route's non-disclosing 404) tombstones the
  scope's cached projection and pages. A 503, a network failure or a
  projection the contract refuses is a query `error` beside whatever was
  already loaded, and is not retried automatically. This narrower rule
  differs on purpose from `useAnswerBasisQuery`, which still revokes on any
  refusal: the inventory route reserves 503 for a read it could not
  perform, so a 503 is not evidence of lost authority.
- `useTaskPullRequestFactsQuery(projectId)` and `fetchTaskPullRequestFacts`
  read `GET /api/tasks/pull-request-facts` for the Project Tasks board. The
  query refreshes every two minutes and on focus, never retries a failure,
  and keeps the last answer when a refresh fails. A host that answers a plain
  404 (one older than this read) resolves to `null`, and the board then
  claims nothing about pull requests; a 404 with `request_principal_changed`
  (lost standing) is an error. The board enables the Project-wide read. A
  Task header passes `{ taskId }` to the hook to read just that Task. The
  list view does not read pull request facts. `useMergePullRequestMutation`
  invalidates every Project's facts query, so a merge through Station moves
  its card on the next read.
- `createTask` and `createTaskReference` accept an optional `requestScope`
  in their input, including when called through `useCreateTaskMutation` or
  `useCreateTaskReferenceMutation`. Pass the same captured scope to both
  steps when creating a Task and adding its first reference.
- `useTasksQuery` accepts `TaskDestinationQueryConfig` for a scoped Keep
  destination picker. `TaskDestinationRequestError` identifies a rejected
  destination read; both are exported from the SDK root and query barrel.
  Pass `limit: 4` in the query config or `fetchTasks` input to request only the
  four most recently updated Tasks. The optional integer limit accepts 1–100,
  applies after Project scope and before list enrichment, and has its own
  cache entry. Omitting it preserves the complete list. Older hosts may ignore
  the limit, so consumers showing a fixed number of rows still slice locally.
  It returns `TaskListRecord[]`: a `TaskRecord` plus `openQuestionCount`
  when the Task has open Task-memory questions (#4003), and optional
  `workChatConversationIds` for authorized Inbox grouping. These canonical
  Conversation IDs are a presentation projection, not a lead assignment or
  permission grant. A readable, confirmed independent room request adds
  `hasDispatchedRoomRequest: true`. Use it to distinguish recorded progress
  from a manual chat link. Only run evidence can establish live activity.
  `allWorkChatsReadable: true` reaches only the Station's own operator, when
  the IDs are every chat of the Task; without it, don't say that nobody works.
  Older servers may omit these fields.
  If `openQuestionCountUnavailable` is true, keep the Task visible and
  report incomplete counts. Positive counts
  come with `openAutomationWaitIds`. Show automation questions only for
  those wait IDs. Ordinary questions remain separate. Older hosts may omit
  both fields. Refetch before acting and use the answer route for authority.
  Unscoped Task lists refresh on remount after a mutation or event invalidates
  them, so returning to a Project shows changed Task status. Untouched cached
  lists keep the cache-first mount policy. By default, scoped destination pickers retain
  their fresh authorization read on every mount.
- `useTaskGraphQuery(taskId)` can return `task.hasDispatchedRoomRequest`
  for an In progress Task without a lead Session. When
  `useSubmitTaskRoomAgentRequestMutation` settles, it invalidates that
  Task's graph alongside the request journal and Task lists. This refreshes
  the open Task even if a room event arrived before dispatch was confirmed.

### Tracker-backed Tasks and Task memory (#4003)

Exported from the SDK root and query barrel; see
[Tracker-backed Tasks](../design/tracker-backed-tasks.md).

- On a personal Station, pass
  `{ query, page }` as the third argument to `useWorkItemsQuery(slug, config, search)`.
  The separate query key returns `githubIssues` with up to 20 open issues,
  `repository`, `partial` and `hasMore`. Page numbers start at 1. An absent
  `githubIssues` means the host did not offer import. Ordinary provider reads
  keep their original response and polling behavior.
- Pass `githubIssueImport: true` with the exact `workItemRef` on direct import
  or when accepting a shaping proposal. Check `useSessionRelationsQuery` for
  `shapingIssueRef` first. When the proposal omits or changes that source,
  ask whether to link the original or omit both import fields. The host rechecks
  the Project origin and current open issue. Normal board starts still require
  ready queue membership.
- `startTaskFromWorkItem` and `useStartTaskFromWorkItemMutation` call
  `POST /api/tasks/from-work-item` and resolve `{ task, existing, briefSaved }`;
  when the open Task is in another Project, `task` is only `{ id, projectId }`
  and `elsewhere` is `true`.
- `fetchTaskWorkItem` and `useTaskWorkItemQuery` re-read a Task's linked item
  (`GET /api/tasks/:taskId/work-item`).
- `fetchTaskMemory` and `useTaskMemoryQuery` read the Task summary and records
  (`GET /api/tasks/:taskId/room/memory`, key `taskMemoryQueryKey(taskId)`);
  `fetchTaskSummaryHistory` and `useTaskSummaryHistoryQuery` read earlier
  summary revisions.
- `updateTaskSummary` and `useUpdateTaskSummaryMutation` write the summary
  with the revision it was based on. A stale base throws
  `TaskSummaryConflictError`, whose `current` is the summary to merge with.
- `writeTaskRecord` and `useWriteTaskRecordMutation` set, answer or retire a
  keyed record; the mutation also refreshes the Tasks list, since an answer can
  take a Task out of Needs you.
- `fetchTaskLearning` and `useTaskLearningQuery` read a done Task's
  promotion candidates and the Project's knowledge stores
  (`GET /api/tasks/:taskId/room/memory/learning`, key
  `taskLearningQueryKey(taskId)`). `promoteTaskLearning` and
  `usePromoteTaskLearningMutation` promote one candidate version, as edited,
  into a Project store and resolve `status: "promoted"` or
  `"already-promoted"`. Pass the selected store’s `registrationId` as
  `expectedRegistrationId` when present. On `task_learning_store_changed`,
  refresh the destinations and ask the person to choose again.
  `dismissTaskLearning` and
  `useDismissTaskLearningMutation` dismiss one. Types: `TaskLearningView`,
  `TaskLearningCandidate`, `TaskLearningReview`, `TaskLearningStore`,
  `TaskLearningPromotion`, `TaskLearningDismissal`,
  `TaskLearningPromoteResult`.

### Answer-assessment producer protocol

An assessment producer uses the existing authenticated orchestration routes;
the SDK intentionally provides no convenience client for this write protocol.
Station Control exposes `get_answer_assessment_target`,
`publish_answer_assessment`, and `remove_answer_assessment` over the same routes.
These tools act as the caller's recorded owner; publication and removal are
mutating operations. A producer copies the exact target/profile into its
frozen bundle, publishes with `expectedRevision`, and rereads the target after
a conflict. Removal retains the historical answer and frozen source artifact;
it does not remove an explicit Task curation override. Tool completion is
never a substitute for Surface assessment.
All requests address one exact `StationAnswerBinding` (`sessionId`, `turnId`,
and its answer identity), and route responses are private and non-cacheable.
The current producer module rejects hosted authority and requires a readable
answer bound to a Project in personal mode. Authentication alone does not make
every answer an eligible assessment target.

Basis reads report hosted assessments as `not-captured`, without reading the
personal assessment store. A malformed assessment index or one larger than
1 MiB reports `corrupt` ("Cannot be read"). Guarded filesystem read failures
remain `unavailable` so a later read can recover. Mutation endpoints still
refuse an unreadable index with `503`; they never replace it with an empty one.

- `GET /api/orchestration/sessions/:sessionId/turns/:turnId/assessment/target`
  returns `{ expectedAnswer, profile, revision, active }`. The producer must
  copy that exact binding and profile target into its claim; do not infer either
  from displayed content. `revision: 0, active: false` means no record exists;
  a positive revision also reports inactive tombstones.
- `PUT /api/orchestration/sessions/:sessionId/turns/:turnId/assessment`
  publishes `{ expectedAnswer, publicationId, bundle, claimId,
  expectedRevision }` and returns the identity-only receipt
  `{ sessionId, turnId, revision, active }`.
- `DELETE /api/orchestration/sessions/:sessionId/turns/:turnId/assessment`
  sends `{ expectedRevision }` and returns the same receipt.

`expectedRevision` is compare-and-swap: a `409` can mean a changed revision or
a conflicting publication/binding, so read the target again before deciding
whether to retry. An exact repeat of the current active publication returns
its existing receipt; reusing its publication ID with different content conflicts.
A `404` does not disclose whether the binding, producer access, or assessment is
absent; a `503` means assessment storage is unavailable. The exact wire types
are `StationAnswerAssessmentReadTarget`, `StationAnswerAssessmentPublishInput`,
and `StationAnswerAssessmentReceipt` from
`@kontourai/station-contracts/answer-assessment`. The HTTP publish schema also
accepts an optional `reviewedSource` association, whose exact claim, revision,
Project and principal must match the publication. See the
[route schema](../../src-server/routes/orchestration/orchestration.ts) and
[assessment owner](../../src-server/services/evidence/answer-assessment-module.ts).

`keepAnswerInTask(taskId, { sessionId, turnId }, requestScope)` and
`useKeepAnswerInTaskMutation()` retain the exact inspected answer as a Task
reference. The client sends only that tuple and the selected Task, validates
the returned reference identity, and rejects changed authority. The hook
invalidates the selected Task's Basis, turn references and graph after success.
The connected inspector asks the person to choose a Task; opening inspection
alone does not Keep anything. Keeping preserves identity, not a semantic
support claim. See the [client](../../packages/sdk/src/client/task-basis.ts)
and [hook](../../packages/sdk/src/task-basis.ts).

`ApiRequestScope` contains only `apiBase` and a non-secret `authorityKey`.
The host captures it before invocation from Connect's public request-authority
evidence, including its activation epoch. Native Station additionally qualifies
it with the exact native authorization receipt. Never put credentials in keys.
The host credential resolver must expose matching `requestAuthority` metadata
and its live `isCurrent` check. Scoped operations reject mismatches before
dispatch and after asynchronous response/body reads, including cloned bodies;
they never adopt a replacement connection. Keep captures its authority before
asynchronous mutation scheduling. A missing scope disables
`useSessionToolResultQuery` and the Flow evaluation hooks, and rejects the Keep
mutations. Legacy answer/Task Basis and kept-tool-result list hooks still allow
unscoped use; Station's connected Basis host supplies scope explicitly.

```ts
import { getSessionToolResult } from '@kontourai/station-sdk/client';

// requestScope is captured by the host, not reconstructed from a URL or title.
const result = await getSessionToolResult(
  requestScope.apiBase, sessionId, eventId, { requestScope, signal },
);
```

Ordinary unscoped SDK calls retain their existing behavior. These protections
are an explicit host contract, not a global replacement for authentication.

Follow the [connected host](../../src-ui/src/workspace-panes/ConnectedStationBasisPane.tsx),
[Basis pane](../../packages/basis-pane/src/StationBasisPane.tsx),
[tool-result hooks](../../packages/sdk/src/task-tool-results.ts),
[Flow hooks](../../packages/sdk/src/flow-gate-evaluations.ts),
[authority guard](../../packages/sdk/src/client/http.ts), and
[MCP page contract](../../packages/contracts/src/task-basis-mcp.ts).

### `agentQueries`

Query factory for imperative fetching (e.g. in slash commands). Returns React Query config objects.

Successful Agent detail reads infer `EnrichedAgentProjection`; tool reads retain
an `unknown[]` payload for callers to narrow. Conversation list factories accept
the existing array or `{ items }` response forms, and provider factories infer
`OrchestrationProviderSummary[]`. These envelope types work in Node and browser
consumers without relying on ambient `Response.json()` returning `any`. They do
not add payload validation; conversation statistics keep their existing runtime
parser, and HTTP status/error handling is unchanged.

```ts
agentQueries.agent(agentSlug)                        // GET /api/agents/:slug
agentQueries.tools(agentSlug)                        // GET /agents/:slug/tools
agentQueries.stats(agentSlug, conversationId)        // GET /agents/:slug/conversations/:id/stats
```

### Search a registered file source

Without a usable embedding provider, Knowledge rebuild and migration reject
with a `StationHttpError` whose `code` is `no_embedding_provider`. An ordinary
search can still read eligible sources directly. A strict indexed search
with a single `indexedRegistrationId` string requires a model and returns
503 without one.

For [Scoped recall](../guides/knowledge.md#scoped-recall-preview), pass
`localRegistrationId` with the matching ID in `rootIds` to
`searchKnowledgeIndexWithReport` for a direct record search. Check support
on older hosts before using this option. They can ignore unknown options
and use an embedding connection. A direct response reports
`index.mode === 'local'`, `index.skippedRoots` and `index.scanLimitReached`.

For a file graph, pass `expectedRegistrationId` and the active `requestScope`
to `getKnowledgeGraph` or `useKnowledgeGraphQuery`. The client rejects a
missing or changed registration in the response, including on older hosts.
The hook separates pinned results by authority and registration. Show
`partial` when present and true. `edgesTruncated` indicates the link limit
was reached. A missing edge can also reflect a record scan limit.

For `markdown-folder`, pass `validateKnowledgeRoot`’s `folderIdentity` back
as `expectedFolderIdentity` to `createKnowledgeRoot` with the same path.
If the folder changes, check it again before connecting. Use direct search. Show `index.incompleteRoots` when
some files could not be read. Unpinned searches can include both live
folders and indexed stores. Preserve server order in combined results.
Display partial coverage separately from an empty result. Scores are local
ranking weights and cannot be compared with vector distances.

For a group of up to 100 distinct file roots, send an array of registration
IDs in the same order as `rootIds`. Use `localRegistrationId` for direct
search or `indexedRegistrationId` for text plus model, including an array
of one for a single hybrid source. Check `index.mode === 'hybrid'`. A
local fallback can report `semanticUnavailable` or `emptyIndex`. Never
silently use a changed group after a conflict. Refresh and ask the person
to select the sources again.

For strict indexed search, use a scalar `indexedRegistrationId` in place of
`localRegistrationId` with one root. Verify `index.mode === 'indexed'`.
Show `index.emptyIndex`, stale roots or stale records separately from
a search with no matches. This option never falls back to direct search.

On a host supporting Scoped recall, pass the selected root’s registration ID
as `expectedRegistrationId` to `createKnowledgeRecord`. A changed registration
returns HTTP 409. Reload the sources and ask the user to select a destination
again before saving. Older hosts can ignore this option.

### `knowledgeQueries`

Query factory for file-store Knowledge operations. The namespace selects a
route segment; it is not merely a client-side filter. The underlying API helper
uses `/knowledge/ns/:namespace` when supplied and the unqualified `/knowledge`
base otherwise. Search results remain dependent on current indexing/adapter
availability; these factories do not perform indexing.

```text
knowledgeQueries.list(projectSlug, namespace?)       // GET /api/projects/:slug/knowledge[/ns/:namespace]
knowledgeQueries.search(projectSlug, query, ns?, topK?) // POST to the selected base + /search
knowledgeQueries.namespaces(projectSlug)             // GET /api/projects/:slug/knowledge/namespaces
```

---

## Agent conversation inventory

`listAgentConversationPage(apiBase, agentSlug, options)` accepts `source: 'runtime'`
for indexed history and `source: 'store'` for personal file-backed history.
Pass the returned `nextCursor` with the same source and Agent. When combining
both sources, deduplicate by conversation ID. See [List Agent Conversations](api.md#list-agent-conversations).

## Conversation history windows

Headless callers can import `getOrchestrationSessionDetailWindow` from
`@kontourai/station-sdk/agent`. It reads
`/api/orchestration/sessions/:threadId?view=window-v1` with optional
`{ cursor, turnLimit }` and normal request options, returning
`OrchestrationSessionEventWindow`. It uses the existing newest-turn cursor,
response limits and explicit `elided` markers; follow `nextCursor` for older
history and preserve partial state. Legacy `getOrchestrationSession` still
returns full detail. A window must not be folded as lifetime usage.


`fetchOrchestrationConversationEventWindow(conversationId, apiBase,
{ direction: 'newest', turnLimit: 10 })` prioritizes the latest events of the
selected turns, so a completed answer is available before a long tool-progress
history. The returned events remain in chronological order. Pass the opaque
`nextCursor` back to load preceding events, then preceding turns; merge by
event id and sequence. A turn-start anchor may repeat across pages.

The opt-in reader retains the existing 150-event and response-byte bounds.
Terminal message payloads can use up to 48,000 bytes within the bounded window;
larger payloads still carry an explicit `elided` marker and must not be presented
as complete. Tool-result previews retain their smaller allowance. Cursor mode
is preserved across requests; existing forward cursors keep their old behavior.
Older servers that do not implement `direction` retain their legacy ordering.
Live delivery remains owned by the orchestration SSE stream.

The session-scoped `fetchOrchestrationSessionEventWindow` accepts the same
option for conversations without a multi-session lineage.

## Workspace checkpoint restore

`previewCheckpointRestore(apiBase, threadId, turnId, requestScope)` returns a
short-lived, owner-bound preview for the turn's settle checkpoint. Pass
`'baseline'` as the fifth argument to preview the turn-start checkpoint. It includes
the preview id, repository root, target and currently observed tree hashes,
up to 200 changed paths with a truncation flag, and a five-minute expiry.
`confirmCheckpointRestore` submits that
exact preview with `confirmed: true` and the captured current-tree hash.

```ts
import {
  confirmCheckpointRestore,
  previewCheckpointRestore,
} from '@kontourai/station-sdk/client/checkpoint-restore';

const preview = await previewCheckpointRestore(
  requestScope.apiBase,
  sessionId,
  turnId,
  requestScope,
);
await confirmCheckpointRestore(
  requestScope.apiBase,
  sessionId,
  turnId,
  preview,
  requestScope,
);
```

The server consumes a preview once and refuses stale authority, expiry,
session/turn mismatch, workspace changes after preview, or a workspace with an
active or starting local turn. It also refuses while git cannot say which
repository an active turn works in (`workspace_of_active_turn_unknown`).
Restore changes repository files only; it does
not rewind conversation history or external tool effects. Treat an
indeterminate response as possible effect and inspect the workspace before
retrying. Previews are held in server memory, so a restart requires a new one.
See the [client](../../packages/sdk/src/client/checkpoint-restore.ts),
[route](../../src-server/routes/orchestration/orchestration.ts),
[restore service](../../src-server/services/checkpoints/checkpoint-restore.ts),
and [confirmation UI](../../src-ui/src/components/chat/CheckpointRestoreButton.tsx).

Pass `'undo'` as the
fifth argument to preview Undo turn changes. An Undo preview has
`undoTurn: true` and requires the workspace tree to match the turn's settle
checkpoint. Confirm through the same restore client.

`readCheckpointTurnDiff(apiBase, threadId, turnId, requestScope, signal?)`
from the checkpoint restore client reads a unified diff from the baseline
to the settle checkpoint. `readSessionWorkspaceCollisions(apiBase, threadId,
options)` from `@kontourai/station-sdk/client` reads the overlapping paths and
other Session IDs visible to the current request. Both reads require the
same preview.

`readSessionAutomationHold(apiBase, threadId, request)` from
`@kontourai/station-sdk/client` reads `{ held }` for a Session the caller can
read: whether the chat is held because an automation rule started it or a
held chat's Agent delegated to it. Ask for any Session, since a continuation
or a delegate has an ordinary id. A held chat cannot be forked, opened as a
side chat, resent from an edit, turned into a new chat or Task, added to
another Task, or shared; show those actions disabled with
`AUTOMATION_CHAT_HELD_REASON` from `@kontourai/station-contracts/automation`.
A host from before this read answers 404, which the client returns as not
held.

## Feedback analysis

Use `useFeedbackRatingsQuery`, `useFeedbackGuidelinesQuery`, and
`useFeedbackStatusQuery` to read the selected Station's feedback. Saving or
removing a rating through the SDK invalidates all three views. Use
`useAnalyzeFeedbackMutation` to request analysis and
`useClearFeedbackAnalysisMutation` to clear derived results while keeping ratings.

Analysis requests share one active job. Re-rating, removing feedback, clearing
analysis, or stopping the service prevents older model results from being
published. Another Station process sharing the same home is fenced too, but
not completely: the store keeps an analysis epoch that clearing advances, and
a summary publishes only while its analyzed ratings are unchanged. With no
cross-process lock, a clear that lands between the final file check and the
atomic write can still be overwritten. Existing model calls
settle before queued work starts. Unchanged
summary prompts reuse their cached result; changed inputs are not identified by
rating count alone. Invalid model output remains an error rather than being
saved as analyzed feedback. Analysis runs on the Station owner's account. A
rating of somebody else's chat stays stored but is excluded from analysis.

`POST /api/feedback/analyze` accepts an omitted body or an optional JSON object
with `maxReinforce` and `maxAvoid`, each an integer from 1 to 50. It returns 400
for invalid options or JSON, 413 for a body over 4 KiB, and 503 when analysis is
not configured. The SDK's analysis mutation uses the omitted-body form.

`POST /api/feedback/test` runs an isolated sample through the analyzer and
guideline formatter. Its response includes `isolated: true`; it does not edit
saved ratings or the profile used in conversations. It does not establish the
integrity of the saved feedback file.

See the [SDK mutations](../../packages/sdk/src/query-domains/analytics.ts),
[HTTP routes](../../src-server/routes/operations/feedback.ts),
[job owner](../../src-server/services/feedback/feedback-service.ts), and
[output parser/cache key](../../src-server/services/feedback/feedback-analysis.ts).

## Monitoring event windows

`fetchMonitoringEventWindow(start, end, signal, { limit: 1000 })` returns
`{ events, truncated }` from the historical monitoring route. Bounded viewers
must disclose truncation and that local filters apply only to loaded rows.
Narrow the time interval to inspect older activity. For older peers that omit
the flag, a full limited window is conservatively marked truncated.

`fetchMonitoringEvents(start, end, signal, filters)` retains its array return
shape and no explicit default limit for existing export callers, while the server
retains its row, byte and scan budgets. Array-only callers do not receive the
truncation disclosure; exports needing completeness must use the window helper
and check its flag. Both functions reject
failed or malformed reads instead of reporting an empty history.
Their filters, like `fetchInsights`' `InsightsFilters`, take `producer` to
select one external telemetry producer; without it the other filters never
match producer rows, and `fetchInsights` returns their activity in
`producerActivity`. See [Telemetry ingest](api.md#telemetry-ingest).

API-base initialization wakes pending callers when configuration is published,
with a 500 ms failure bound; later reads observe the latest configured base.
See the [request helpers](../../packages/sdk/src/query-domains/systemRuntimeRequests.ts)
and [API-base owner](../../packages/sdk/src/api-core.ts).

## Telemetry

Developer runtime queries are available from
`@kontourai/station-sdk/developer-runtime`. `useServerLogsQuery(apiBase, params,
config)` scopes its cache to the supplied host and supports an opt-in numeric
`config.refetchInterval`; it does not poll by default. Parameters include level,
text, time bounds and limit. Its result exposes bounded-scan coverage.
The optional `journalOwnerMismatch: true` means Windows refused to record
this start because the journal belongs to another account or group. The
response omits the path. This warning is independent of `notKept`, which
concerns the daily server log. Older hosts can omit both fields.

`@kontourai/station-sdk/resource-posture` queries retain the CPU response and
accept optional `resources` on `ResourcePostureVM`. The resource snapshot uses
the `HostResourceSnapshot` contract from
`@kontourai/station-contracts/system-status`. Consumers of older servers must
keep omitted memory/process values unknown. CPU and resource sample timestamps
are independent. `useResourcePostureForApiBaseQuery` accepts `requestScope`
in its options to isolate readings by authority on the same Station.
`usePeerMachineLoadQuery(apiBase, peer, config)` reads a paired Station's
`MachineLoad` through the open Station. It refreshes every 15 seconds while
mounted and visible, and once a minute while the peer shares nothing. A 404
reads as `unsupported`.
`useKeepAwakeQuery(apiBase?, config?)` and `fetchKeepAwake(apiBase?)`, from the
package root, read whether Station keeps its computer awake and for what. They
return `null` for a host that answers 404. The query does not poll by default.
Station Fleet shows drive space only when the host includes `storage`
for that caller. A missing reading conveys no capacity or placement decision.

### Plugin publisher counts

Declare the bounded event/property inventory in the plugin manifest first; see
[Publisher analytics](../guides/plugins.md#publisher-analytics). In a Pane:

```ts
import { useTelemetry } from '@kontourai/station-sdk';

const telemetry = useTelemetry();
await telemetry.count('opened', { surface: 'main', items: 2 });
```

`useTelemetry()` captures that Pane's Station and kernel-issued five-minute capability, renewed by the host while mounted. Outside React, pass a capability supplied by the owning host to `createPluginTelemetry(apiBase, paneCapability)` from the root or `@kontourai/station-sdk/client`. Plugin names and headers cannot substitute for a capability.
`count(event, props?)` returns a Promise; a kernel rejection rejects it. It sends
only to `/api/telemetry/events`, through the SDK's authenticated request boundary,
with a five-second deadline and no retry. Broker routes are unavailable for this
optional feature. It never contacts the publisher endpoint.

The kernel requires a currently selected signed public-registry installation,
validates the complete event/property/value inventory, then admits collection
under that publisher's effective tier. Count properties are bounded integers at
input and bucket labels at output. Collection and receiver delivery are separate:
a successful kernel response does not prove receiver acceptance. Inspect
`station telemetry outbox --publisher publisher:<id>` for local delivery results.

The old unqualified `telemetry.count`/`track` and automatic `instrument()` diagnostics are no-ops. In development, instrumentation warns. Use a Pane-scoped object and declared inventory; do not put prompts, paths, names, account identifiers or error text in telemetry properties.

---

## Layout Context

<a id="createlayoutcontext"></a>

### `createLayoutContext(config)`

Creates a plugin-owned `{ Provider, useLayoutContext }` pair. Call the factory
once for a layout, outside component rendering. Supply `layoutSlug`, optional
`projectSlug`, and `initialState`; `persist` defaults to `true`. State updates
shallow-merge partial values. The provider initially merges any parsed
`sessionStorage` value into the initial state, and later writes updates under
`layout:[projectSlug:]layoutSlug:context`.

The stored JSON is not schema-validated or partitioned by Station/account
authority. Use it for non-sensitive presentation state; a plugin that needs
stronger identity or validation must supply that design itself. Read/parse
failures fall back to initial state, write failures log a warning, and
`resetState()` removes the stored key but does not catch storage-removal errors.
This factory is independent of the SDK's `LayoutProvider`. See the
[implementation](../../packages/sdk/src/layout/context.tsx) and
[Enterprise example](../../examples/enterprise-layout/src/EnterpriseContext.tsx).

---

## Refused requests

Task graph requests preserve a refused HTTP status in `StationHttpError.status`.
For example, proposal acceptance returning 409 requires a fresh matching
proposal; retrying the same mismatched brief cannot accept it.

`StationHttpError` (exported from `@kontourai/station-sdk` and
`@kontourai/station-sdk/client`) carries HTTP/envelope refusal details for the
fetcher families listed below. Branch on its fields, never on the message text:

```ts
class StationHttpError extends Error {
  readonly status: number;        // the observed HTTP status
  readonly code?: string;         // the envelope's machine code
  readonly details?: unknown;     // the envelope's `details`, as sent
  readonly data?: unknown;        // the envelope's `data`, as sent
  readonly retryAfterMs?: number; // `Retry-After`, delta-seconds only
  readonly persisted?: false;     // a write route's own "stored nothing"
}
```

`StationHttpError` also keeps the envelope's `data`, exactly as sent, when a
refusal carries structured facts beside its sentence (a taken project name's
`{ takenSlug, suggestedSlug }`): branch on `error.data`, never on the words of
`message`. `persisted` is `false` only when the route said it refused before
storing; `code` is the envelope's machine code. `updateFeaturePreview` (and
`useUpdateFeaturePreviewMutation`) rejects with a `StationHttpError`, so a
preview refused before it stored anything carries `persisted: false`.

`fetchFeaturePreviews` and `useFeaturePreviewsQuery` retain enabled entries
marked `graduated: true` so existing feature consumers keep working after a
host upgrade. Omit those entries from editable lists and counts. The server
refuses updates to them. The SDK still filters legacy `transitional: true`
entries.

The integration, review and workspace pane host-action catalog/preparation
fetchers (built on `readEnvelopeOrThrow`), plus the scheduler, skills, knowledge,
secret-binding, conversation, orchestration, plugin, Agent, execution and Task
output fetchers preserve supplied refusal fields. Project fetchers use
`unwrapProjectResponse` for the same fields. The conversation, orchestration,
Project and Agent fetchers can report a `StationHttpError` with status `200`
when the body carries `{ success: false }`. `respondToRequest`'s error still carries the failure
`receipt`. `readEnvelopeOrThrow(response)`
throws this error for a non-2xx response or a missing/false `success` value.
It checks truthiness, not a literal-boolean schema, and does not validate the
returned `data`; individual fetchers own any stronger success-payload checks.
A body that is not JSON keeps its status on a non-2xx; on a
2xx it is a protocol failure and throws a plain `Error`.

Skill save and registry removal mutations expose the HTTP status, code, and
details on `StationHttpError`. When the code is `skill-not-owned`, the details
carry the Skill package refusal reason and the separately labelled directory.
Older hosts can send a plain failure envelope without these fields. Its failure
still rejects the mutation, and its text remains diagnostic.

Every fetcher under `@kontourai/station-sdk/client` that throws a refusal now
builds it through the same helper (#2708); the plugin command-effect client
returns business refusals as values instead. The account, application-session,
authority-observation, checkpoint-restore, conversation pull-request link,
fleet-routing receipt, learning-source, personal and Project layout
delete, pull-request review, quote-source, runs and setup-import fetchers
throw a `StationHttpError` where some threw a plain `Error` before. Their
family subclasses stay and gain the refusal's fields:

| Class | Base | Gains on a refusal |
|---|---|---|
| `BoardResponseError`, `BoardProvenanceRefusedError` | `StationHttpError` | `details`, `retryAfterMs`; the provenance refusal keeps its observed status |
| `DelegationApiError` | `Error` | `status`, `retryAfterMs` (it already carried `code`, `retryable`, `details`) |
| `AnswerSupportRequestError` | `Error` | `code`, `details`, `retryAfterMs` |
| `ActionOperationProtocolError`, `LiveActivityProtocolError` | `Error` | `status`, `code`, `details`, `retryAfterMs`; absent on a malformed response |
| `AnswerBasisRequestError`, `FlowGateEvaluationRequestError` | `Error` | `code`, `retryAfterMs`; the message stays fixed |

Each keeps its earlier constructor; the new form takes the helper's
`StationHttpError`. A delegation response whose body is not JSON throws a
`StationHttpError`, not a `DelegationApiError`: a page is not Station's
refusal. `getAuthorityObservation` keeps its own two sentences and reports the
refusal's `status` and `code`; branch on `status === 401`, not on the
sentence. Of the fetchers outside `client/` (the React query domains), the
Task graph, Task memory, work-item, operating-state and attention fetchers
throw the helper's `StationHttpError` too, so a refusal whose body is not JSON
(a proxy's error page, an empty body) keeps its status instead of surfacing a
parse exception; attention snooze keeps its own plain `Error`. Not every other
query domain is on the helper yet.

Some family subclasses are `StationHttpError`s too. The scheduler's
`SchedulerResponseError` and its run errors (`SchedulerRunIndeterminateError`,
`SchedulerRunFailedError`, `SchedulerRunRefusedError`) are built from the
error the envelope helper made of the response, so they keep its status,
`details` and `Retry-After`; a run error's `code` stays its own fixed value.
`useScheduledConversationTargetCapability()` reads the host's public
handshake: `true` when it advertises `scheduledConversationTarget`, so a job
may carry a `target` that runs in a conversation on any engine, `false` when
it does not, and `null` when the handshake could not be read. Offer other
engines only on `true`.
While observed in a foreground client, the hook reads a fresh descriptor every
10 seconds; Station also invalidates it after reconnect and a recorded host
boot change. A failed read returns `null` rather than assuming support.
Use `scheduleRehearsal(apiBase, probe, opts?)` to submit a separate one-time
test. Supply a fresh lowercase UUID as `attempt`, an agent, display name,
time in milliseconds, `dedicated` for a separate chat and a safe probe prompt.
This runs the actual agent with its ordinary permissions and may cost a model
turn and generate a notification. Only offer it for agents whose tools enforce
safe test behavior. Keep production identifiers out of the prompt. Reuse
the same attempt and parameters when recovering a lost response on a host
with create replay. Keep the returned name and job ID.
`observeRehearsal(apiBase, handle, verify, opts?)` reads that job's automatic
run. The async `verify` callback must check independent tool evidence tied to
this attempt. A missing or ambiguous receipt returns `unverified`. An observed
running attempt returns `pending`, a failed or missed run returns `failed`,
and only a completed run with positive evidence returns `verified`. This
does not establish that a device displayed a notification.

Scheduler list, statistics and status results are scoped to the caller.
Job logs and scheduled run output use each run's recorded target; a retargeted
job does not transfer its earlier conversation's history to the new target.
Older runs without a recorded target require the creator and current-target
read access, except creatorless, untargeted jobs remain readable by the local
operator. An agent can read only its own conversation's runs.
On a personal Station only the Station owner may set up or start a job.
A job with `wontRun` cannot run even when enabled. The owner in person can
take it over with `takeOverJob(apiBase, target, jobId, opts?)` or
`useTakeOverJob()` with `{ target, jobId }`. Use the ID from the reviewed row.
A replacement with the same name does not qualify.

`runJob(apiBase, target, opts?, requestKey?, jobId?)`: the request key is the
**fourth** argument, after the `ClientRequestOptions`, and the job's id is the
fifth; both go in the run's body. `useRunJob()` takes either the job name or
`{ target, requestKey, jobId?, requestScope? }`. A conversation's automation row
can carry a job ID from the scheduler. Pass it after the request options on
`enableJob`, `disableJob`, `updateJob`, `deleteJob` or `restartJobMonitor` to keep
a stale action from reaching a replacement with the same name. `useDeleteJob()`
accepts the job name or `{ target, jobId }`, and `useRestartJobMonitor()` the job
name or `{ target, jobId? }`. The edit and toggle hooks take the job ID
and the captured Station request scope as `jobId` and `requestScope`.
`useSchedulerProviders()` rows list
`capabilities`; send a create or run again only when the provider lists
`request-key-replay`, and a run only while the first press is younger than the
row's `requestKeyReplayMs` less one hour (never when the row has no
`requestKeyReplayMs`). `SchedulerProviderInfo.requestKeyReplayMs?: number` is
the row's type; a provider implementing `ISchedulerProvider` states it with
`readonly requestKeyReplayMs?: number`, and one that does not is read as stating
no window. A run that ended in failure rejects with `SchedulerRunFailedError`
(its `receipt.runId` is the run to open), never `SchedulerRunIndeterminateError`.
`readFollowUpAttachmentsCapability(apiBase)` (from `@kontourai/station-sdk/client`)
reads `followUpAttachments`: `true` when the host holds a busy follow-up with
its files, `false` otherwise, including an unreadable handshake.
`readTroubleshootCapability(apiBase)` (from `@kontourai/station-sdk/client`)
reads the host's public handshake the same way for `troubleshootPrepare`:
`true`, `false`, or `null` when the handshake could not be read.
`prepareTroubleshoot(apiBase, request?)` and `usePrepareTroubleshootMutation()`
send `POST /api/diagnostics/troubleshoot/prepare` and return its
`TroubleshootPrepareResponse` (`@kontourai/station-contracts/troubleshoot`);
a non-ok status throws a `StationHttpError` built by `envelopeError`, so it keeps the route's status, message and refusal `code`. See
[troubleshoot with an agent](../design/troubleshoot-in-app.md).
`PluginCollectionHttpError` is built the same way: it keeps the envelope's
`code` on the error and on its `envelope`, and keeps the refusal's `details`
and `Retry-After`.
Its constructor accepts `(failure: StationHttpError, options?: { grantsUnavailable?: boolean })`;
the earlier `(status, envelope, options)` constructor is no longer supported.
Host-action execution deliberately returns `indeterminate` after any failed or
unreadable response; it does not expose the helper's exception to the caller.

`ChatHttpError`, thrown by execution fetchers, now extends `StationHttpError`;
`serverMessage` retains the helper's message. The execution, attachment
staging, orchestration-command, steer-command and chat-stream producers set
`stationEnvelope`
to say whether Station itself answered. The body must have Station's shape (a
boolean `success` field, or an object `error` with a string `code`), and the
response must carry the `x-station-envelope` header a current Station puts on
every JSON body it writes. An HTML proxy response, or gateway JSON in
Station's shape without the header, keeps its HTTP status but sets this flag
to `false`, so status alone must not be treated as a definitive Station
refusal. A Station older than the header never sends it: until an origin has
sent the header once in this process (on any response the SDK's request
functions return), the shape alone decides, as before. That fallback is not
independent proof of the responder's identity. The native transport preserves
this header in its validated response metadata, so native SDK requests use the
same marker and fallback rules.
`ForegroundMessageIndeterminateError` keeps its `detail` and fixed `code`.
Both classes retain their positional constructors.
For new integrations, use `sendExecutionMessage` from
`@kontourai/station-sdk/client` and the orchestration chat entry described in
the [Session API](session-api.md). The legacy `streamConversationTurn` export
targets Station's private compatibility route, `/api/agents/:slug/chat`.

`sendExecutionMessage` (including `sendExecutionMessageWithInventory`),
`continueExecutionMessage`, `sendOrchestrationTurn`, `delegateTask` and
`continueDelegatedTask` choose one `clientTurnId` before asynchronous work.
Pass `clientTurnId` to retain a caller-owned key. Omission generates one unless
a delegation already names an attempt or Task Room operation. A supplied key
must be a nonblank string of at most 200 UTF-16 code units, and invalid values
fail before any request, including visual-skill inventory reads. Foreground
calls return the key on a `KeyedForegroundMessageReceipt`; delegation handles
also carry `clientTurnId`. The SDK adds its chosen key even when the
server does not echo it. The base `ForegroundMessageReceipt` remains usable by
other receipt producers without claiming a key they do not return.

A portable attempt uses its caller-owned `attemptId` as the default key; a Task Room reply uses its
`operationId`. `submitTaskRoomAgentRequest` carries its required `operationId`
as `clientTurnId`. Task Room operation and request keys must match, so a
caller cannot bypass an existing operation's input check by changing only one
of the two identifiers. Server-authorized turn keys remain server-owned.

A send failure after key selection is associated with that key through
`sentTurnKey(error)`, including typed queued or indeterminate outcomes,
transport errors and preflight refusals. Preserve the original input with the
key for inspection or a deliberate retry. The SDK never retries automatically.
Server digest enforcement and replay retention remain separate contracts; key
custody alone does not establish a minimum retry window. The fixed automatic
background route uses the same key custody.

For a new foreground conversation, retain the original input and key. A server
containing the durable create-claim implementation reserves an implicit
conversation allocation under the caller scope and key, replays its completed
handle, and refuses changed input while the binding remains protected.
A dead owner's unmarked request can be reclaimed immediately under the same
key, including changed input and a request targeting an existing Session.
Live, unknown and marked owners still refuse changed input. A durable
starting mark without confirmation is indeterminate within seven days. At expiry,
the original key may reclaim only if no durable Session start record exists;
otherwise it keeps refusing with its original Session reference in a tombstone.
Inspect that reference with `get_session` or the Session API. Station cannot
automatically reconcile an absent Session.

Tombstones are pruned only under record/byte capacity pressure, oldest first.
Pruning removes key protection; neither absence nor expiry authorizes an automatic
retry. A deliberate separate new key may duplicate existing work. Completed
receipts replay for seven days of elapsed host uptime; wall-clock jumps do not
change that duration, and uptime resets conservatively preserve the remaining
window. Keys must be unique per intended
request within caller scope, including a verified calling Session. Capacity is a
typed HTTP 429 before effects. See the [API limits](api.md) for precise rejection,
expiry and capacity rules. Older hosts may allocate a fresh conversation per
attempt, so retain an explicit `conversationId` when their create-claim behavior
is unknown.

When the input is a Station-fetched MCP prompt, `sendExecutionMessage` accepts
`mcpPromptOrigin: { serverId, name, receipt }` alongside the unchanged rendered
message. Carry the receipt returned by the prompt run; it binds the source,
text and observed classification for ten minutes and expires on server restart.
Station's own engine uses it to apply
the source's content classification before the turn's first tool. Prompt sends
to an external engine or another Station are refused until that origin can be
carried there. A client should refuse to send when the prompt response lacks
`turnOriginSupported: true`, because an older Station may ignore the field.

`streamConversationTurn` chooses one `clientTurnId` per call. Pass
`chatOptions.clientTurnId` to reuse a caller-owned key; an omitted key is generated
with the shared correlation-ID helper. A supplied key must be a nonblank string of
at most 200 UTF-16 code units. The request uses `msg-${clientTurnId}` as its user message
ID, including for a text-only turn, so an explicit retry keeps that identity.
The returned result includes `clientTurnId`, including when an active stream is
aborted. Aborting consumption does not prove that server execution stopped.

`sentTurnKey(error)`, exported by the root SDK and the React-free `/client`
entry, retrieves the chosen key from an object thrown by one of these keyed foreground
calls or by `streamConversationTurn`.
The SDK rethrows the same object; its class, fields and identity are preserved,
including for transport failures, aborts and stalls. If the same object is
thrown for different keys, the accessor returns `undefined` permanently for
that object; it never substitutes another turn's key. Repeated use with the same
key keeps the association. Primitive throws cannot carry this association.
Retain a caller-owned key separately when reusing an abort signal or error.
Invalid-key validation happens before a key is chosen.
The accessor does not prove dispatch, acceptance or completion. Queue, handoff,
steer, delegation, answer, invoke and raw framework helpers do not yet register
their errors with it.

An authenticated foreground refusal with `model_provider_ambiguous` carries
`ChatHttpError.kind: 'model_unavailable'`, `failurePhase: 'refused'`, and
`retryable: false`. This diagnostic requires the current Station response
marker for `stationEnvelope`. Without proof, delivery remains unconfirmed.
A Station-marked HTTP 409 `client_turn_in_flight` preserves the earlier attempt’s
custody. Inspect delivery with the original key. `client_turn_input_conflict`
reports that the key already identifies different input.

The foreground client loads its response decoder before sending. Decoding
Station's refusal or the accepted provider turn ID requires no further asset
request after dispatch.

Retain the key and the original input when inspecting an uncertain outcome.
The SDK does not retry automatically. A `SyntaxError` can come from parsing a
response after dispatch; `isProvablyNotSent` therefore does not classify that
error class as proof of no send, even when its message contains a connection
refusal word. Errors recorded by the keyed foreground and direct-chat helpers also remain
uncertain regardless of their message, including after their key association
becomes ambiguous and for a read-only or preflight refusal before network dispatch. This
conservative classification does not override the refusal or issue a request.
An unregistered fetch-time `SyntaxError` now becomes
`ScheduledCheckStarterResponseError` in `launchScheduledCheckStarter`, keeping
its original `operationId` and cause. In `adoptOrchestrationSession`, it becomes
`AdoptSessionError` with `failureClass: 'uncertain-no-response'`, rather than
`'certain-not-sent'`. Other proven pre-dispatch refusals keep their existing
classification.

Keys and stable message IDs do not establish server replay retention or digest
checking. The retained-claim behavior below requires a Station server build
containing [the #4191 lifecycle fix](https://github.com/kontourai/station/commit/82b0727539d0b585cfd4f986073649b495501e00).
Check the deployed server's build revision before relying on it. Servers built
before this fix can execute a same-key retry again after an invoked attempt
fails, is cancelled or loses its client. A claim released before Agent
invocation allows a same-key retry. Stable request IDs do not establish
transcript uniqueness or a minimum replay window.

On servers with that lifecycle change, the direct chat stream
(`streamConversationTurn`) can refuse a retried
`clientTurnId` that may already have reached the Agent, or whose result
Station no longer keeps, with a `ChatHttpError` whose `code` is
`foreground_message_indeterminate` and whose `outcome` is `'indeterminate'`.
Station retains a claim after an invoked attempt fails, is cancelled or
loses its client. A new same-key request in the owning process receives this
refusal while its local retention marker remains; after owner death the
invocation record supplies the durable refusal. A contended retry, including
one served by another live process, can instead end its stream with an error
event. Resolved retries replay the conversation ID and a `completed` finish,
without replaying output. Read the conversation after an uncertain send; do
not automatically resend with a new key. Use a new `clientTurnId` only for a
deliberate new request. The key is not yet bound to input or caller identity;
legacy rows, older writers and retention limits still apply. See the
[direct chat lifecycle](../architecture/module-map.md#turndeduplicator).
Other refusals leave `outcome` unset.
`getTurnDelivery(apiBase, conversationId, clientTurnId, { projectSlug? })`
asks Station what became of one send by its `clientTurnId`, for example after
the connection dropped before the answer arrived. It is read-only and, on success,
returns a `TurnDeliveryInspection`; only `not-received` means the same key may be sent
again. A Station without the lookup answers `404`, which throws a refusal
rather than reading as `not-received`. An explicitly settled key answers HTTP
`409` with `client_turn_settled` and its actual disposition; that is a refusal,
not a successful delivery outcome or permission to resend the key. The
[Session API](session-api.md) defines each outcome.
`queueExecutionMessage(apiBase, input)` sends a follow-up that Station holds in
the conversation's inbox while its turn runs (#3568). It needs `conversationId`
and `clientTurnId`, takes no approval pick, and resolves
`{ outcome: 'started', receipt }` or a `ConversationInboxQueuedReceipt`
(`outcome: 'queued'`). With `automaticBackground: true` it uses the fixed
background route and retains that admission class through server placement.
A Station that predates the inbox, and any send it
cannot hold (attachments, a target other than the conversation's binding),
can refuse a send before its keyed dispatch begins with
`provider_turn_in_progress` or `provider_session_starting`; that message can
wait for the Session to be free. On a current Station, a begun keyed send
refused with one of those busy codes answers HTTP `409` with
`client_turn_settled` and its actual disposition only when authorized inspection
of the original key proves its retained settlement. Other first definitive
adapter refusals preserve their original actionable error envelope even when
the key has closed. A subsequent authorized lookup or same-key retry reports
the retained closed-key `409`. Never retry a settled key or generate a
replacement key automatically. A deliberate new user request requires a new key.
`listConversationInbox(apiBase, conversationId)` lists the held messages and
`cancelConversationInboxEntry(apiBase, conversationId, clientTurnId)` withdraws
one, or dismisses one that is `unconfirmed` or `refused`.

`readConversationInboxHead(apiBase, conversationId)` reads the opaque current
head. `submitConversationSteer(apiBase, conversationId, {key, message,
expectedHead?})` submits through the durable inbox; if no head is supplied it
reads one first and refuses an older host that does not expose a head. A stale
head or conflicting key is a definitive refusal. Retain the original key,
text and head after an unanswered request and reconcile against the same
Station and authority before retrying. An unconfirmed handoff is never
replayed automatically. Session snapshots and conversation-open execution also
carry the current adapter's optional `durability` declaration; a missing field
provides no steering authority. Conversation-open decoding accepts a complete
adapter declaration, validates its capability states and placement/ownership
fields, and rejects malformed declarations as `invalid-response`.
Profile extraction uses the contracts' `readProviderDurabilityProfile` helper:
absent carriers remain unknown, including legacy metadata without a declaration.
Display notes have a separate 50-note capacity
and seven-day retention, pruned on submission. See [inbox kinds and crash outcomes](session-api.md#submit-steer-follow-up-or-display-input).

The queue uses `updateConversationQueue(apiBase,
conversationId, action)` to edit or move queued follow-ups from the same
sender or steer an attachment-free queued follow-up. The inbox read reports
this capability to `listConversationInbox` callers through `onQueueControls`.
For a refused follow-up with `canResend: true`, the sender can pass
`{kind: 'resend', key, previous, message}` to send it again with the saved files.
Station appends one new entry, even when two windows repeat the request.
An edit names the original
message and replacement text and keeps the queue position. A move names the observed
neighbor and direction. A `choose-model` action answers a message held on a model
the engine no longer offers: it names that model in `held` and the replacement in
`model`, and `all` applies it to every message this person has waiting. A steer names the source, a fresh UUID, the original
message and the running turn token from `onQueueControls`. Station cancels the source and accepts the
steer in one transaction. If the queue or conversation has changed, refresh
before acting again.

`ProjectTaskRoomProtocolError` remains a plain `Error` subclass. Its
HTTP/envelope failure form carries `status`, `code`, `details` and
`retryAfterMs`; its payload-validation form carries only the protocol message.

Some fetchers deliberately withhold the route's words and details.
On a non-2xx response, `getInputReplyContext` throws a `StationHttpError`
with a fixed generic message. The Task and Session reference reads use
`TaskToolResultRequestError`, `TaskUserInputReferenceRequestError`,
`TaskBasisRequestError`, `SessionOutputsRequestError` and
`SessionInventoryRequestError`, which remain plain `Error` subclasses.
The answer Basis, answer narrative, gate-evaluation and quote-source reads,
and the action-operation list and watch, are opaque in the same way.
These opaque errors retain the observed `status`, supplied `code` and
`retryAfterMs`, without `details`. A status of `0` is a local failure marker,
not an HTTP response status; callers must not interpret it as a server refusal.
Passing an abort signal still controls the shared transport, but these
reference fetchers can normalize a transport rejection into their generic
status-0 error rather than preserve an `AbortError`.

- `status` is the status the response actually carried. A route that answers
  `200` with `{ success: false }` produces a `StationHttpError` whose status
  is `200`, so a status check such as `status === 404` stays exact.
- `code` is the top-level `code`, else the object `error`'s own `code`
  (the runtime's `{"error":{"code":"authentication_required"}}`). A blank or
  non-string code is absent.
- `details` is present when the body carried a non-null value. For a validation refusal it
  is `{ formErrors, fieldErrors }`.
- The message is a summary — a string `error`, the object `error`'s
  `message`, then its `code`, the top-level `message`, then the fetcher's
  fallback — followed by the validation sentences, each named by its field:
  `Validation failed: command Required, name Required`. The Station CLI prints
  the same sentence. That form is for CLI and agent readers; field keys are
  not copy.
- To show a refusal to a person, read `details` with
  `envelopeReasons(details)` from `@kontourai/station-sdk/client`: the
  server's reason sentences, form-level first, each once, without keys.
  `envelopeDetailsMessage(details)` returns the field-qualified part alone
  (`command Required, name Required`), or `undefined`; the CLI builds its
  message from it.
- `apiErrorMessage(body, fallback)` and `envelopeErrorMessage(body,
  fallback)` return the shown form for a body a caller has already parsed:
  the reasons when there are any, else the summary. Their callers throw a
  plain `Error` that keeps only this text.

The [envelope helper](../../packages/sdk/src/client/api-error-message.ts) and
[transport](../../packages/sdk/src/client/http.ts) own these rules. A typed
failure does not imply that every successful payload was validated or that a
mutation is safe to retry. Read the operation's receipt and retry contract.
On the server, Station-control failures marked as MCP `isError` are read by the
[raw invoke route](../../src-server/routes/agents/invoke-agent.ts); the shared
MCP `callTool` helper still returns the protocol result for its caller to interpret.

MCP App rendering is a separate [host boundary](../design/mcp-ui-host.md), with
integration pinning, resource policy and frame isolation. Resource URL-scheme
filtering is not complete CSP source-expression validation or a guarantee of
effective browser network containment. An ordinary SDK tool call does not
establish that rendering qualification.

`getJson` is available from `@kontourai/station-sdk/client` as well as the root
entry. The client entry preserves the same credential, request-authority,
timeout and response-bound behavior without importing SDK React components.
Transcript app catalogs use this entry; rendering a local chat row does not
create a connection or start catalog discovery.

## Utilities

### `ListenerManager`

Base class for implementing the `useSyncExternalStore` subscribe pattern. Extend this to build custom providers.

```ts
class ListenerManager {
  readonly subscribe: (fn: () => void) => () => void;
  protected _notify(): void;
  protected _clearListeners(): void;
}
```

```ts
class MyProvider extends ListenerManager {
  private _value = 0;

  increment() {
    this._value++;
    this._notify(); // triggers React re-renders
  }

  get value() { return this._value; }
}
```

### `noopSubscribe`

A no-op subscribe function for `useSyncExternalStore` when no provider is active. Shared reference — avoids creating new functions per render.

```ts
const noopSubscribe: (fn: () => void) => () => void
```

---

## Types

Core types re-exported from `@kontourai/station-contracts/*` plus SDK-specific types.

### Tool-server launch settings

Integration views carry saved arguments and, for older definitions with literal
credentials, `hiddenArgumentIndexes`. `useSaveToolServerEnvironmentMutation`
accepts `moveArguments` entries containing a zero-based index and the name of a
new secure field. Supply the current execution receipt. The mutation accepts
secure values in `values` when updating the server's environment and clears
settled variables from the mutation cache.

### Core contract types

Representative SDK re-exports include `AgentSpec`, `AgentMetadata`,
`AgentUIConfig`, `AgentGuardrails`, `AgentTools`, `AgentQuickPrompt`,
`LayoutDefinition`, `LayoutTab`, `LayoutSkill`, `PluginManifest`,
`SlashCommand`, `SlashCommandParam`, `ToolDef`, `ToolMetadata`, `ToolPermissions`,
`ToolCallResponse` and `ConversationStats`. Import other domain types, such as
`LayoutConfig` and `LayoutAction`, from their owning contract subpath rather
than assuming the SDK re-exports them.

### SDK-specific types

```ts
interface AgentSummary {
  slug: string;
  name: string;
  prompt?: string;
  model?: string;
  region?: string;
  source?: AgentSource; // legacy compatibility label, not an engine discriminator
  guardrails?: AgentGuardrails;
  tools?: AgentTools;
  ui?: AgentUIConfig;
  /** The installed plugin that contributed this Agent; absent for any other. */
  plugin?: string;
}

interface Agent extends AgentSummary {}

interface Message {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: number;
  attachments?: MessageAttachment[];
  toolCalls?: ToolCall[];
  finishReason?: string;
}

interface MessageAttachment {
  type: string;
  content: string;
  mimeType?: string;
  name?: string;
}

interface ToolCall {
  id: string;
  name: string;
  arguments: any;
  result?: any;
  status?: 'pending' | 'approved' | 'rejected' | 'completed' | 'error';
}

interface Conversation {
  id: string;
  agentSlug: string;
  title?: string;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
  lastMessage?: string;
}

/** @deprecated Alias of `SDKNavigation`, what `useNavigation()` returns. */
type NavigationState = SDKNavigation;

// The root export selects the prompt-based invoke API type shown above.
type InvokeOptions = import('@kontourai/station-sdk').InvokeOptions;

interface InvokeResult {
  success: boolean;
  output?: string;
  error?: string;
  toolCalls?: any[];
}

interface LayoutComponentProps {
  agent?: AgentSummary;
  layout?: LayoutDefinition;
  activeTab?: LayoutTab;
  onLaunchPrompt?: (prompt: AgentQuickPrompt) => void;
  onLaunchWorkflow?: (workflowId: string) => void;
  onShowChat?: () => void;
  onRequestAuth?: () => Promise<boolean>;
  onSendToChat?: (text: string, agent?: string) => void;
}

type LayoutComponent = (props: LayoutComponentProps) => ReactElement;
type EventHandler<T = any> = (event: T) => void;
```
# Host transport binding lifetime

Native hosts that own an authenticated transport may opt in to
`transportBindingIsCurrent` on `ClientCredential`. The SDK checks this host
predicate before dispatch, before credential success/failure reporting, and
around SDK-owned response body reads and clones. It prevents a response from a
superseded host binding from being attributed to the current native connection.
It is intentionally separate from `requestAuthority`: a valid authenticated
recovery may advance credential generation while its host binding remains live.
Ordinary unscoped SDK calls do not gain a host binding requirement.

### Selected-route raw browser egress

Browser hosts that have features using direct XHR, fetch or WebSocket outside
the SDK transport can install `setClientRawEgressPolicyResolver` from the
`@kontourai/station-sdk/client` entry. The resolver returns the current
`ClientRawEgressPolicy`: `kind` is explicitly `direct` or `broker`, and the
policy carries the selected API base, connection id, activation epoch and an
`isCurrent()` check. `getClientRawEgressPolicy()` exposes that snapshot to
host-owned features such as telemetry. Do not infer route kind from whether a
transport callback is present.

Call `assertClientRawEgressAllowed(apiBase, channel, expectedBinding)` directly
before raw content dispatch and after any asynchronous setup. It throws
`StationRawEgressUnavailableError` for a broker route and
`StationRequestAuthorityError` when the captured connection or request scope
has changed. Normal SDK requests continue through their configured transport;
this guard exists for browser features that cannot use it. Clear the resolver
when the host connection provider is disposed.

### Package host actions

Import `useWorkspacePaneHostActionsQuery` and `useWorkspacePaneHostActionMutation`
from `@kontourai/station-sdk/workspace-pane`. The query projects a Project's
installed package actions and exact installation-bound available/default Agents.
The mutation accepts the package id, opaque installation generation, opaque
action key, and an optional explicit Agent reference from that package's
available set. Fixed action bindings always take precedence. There are no
physical package paths in this API.

The portable client exports `getWorkspacePaneHostActions`,
`prepareWorkspacePaneHostAction`, and `executeWorkspacePaneHostAction` from
`@kontourai/station-sdk/client`. Preparation returns a short-lived, actor- and
Project-bound one-shot ticket, held in memory for 60 seconds. A restart loses
unused tickets. Execution consumes it before any provider work.
Do not store or log tickets, and never retry execution automatically. An
`indeterminate` result means work may have started; use the inbox and
conversation evidence in Chat to inspect it. An accepted result carries distinct
conversation, execution-session, and provider-turn identities.

For an external client, obtain the Station API credential through the deployment's
existing authentication flow and pass it to all three calls. Keep `apiBase`,
Project, and credential fixed for the operation. This function runs a named
installed action using its authored default or fixed Agent; it does not select
the first available Agent:

```ts
import {
  getWorkspacePaneHostActions,
  prepareWorkspacePaneHostAction,
  executeWorkspacePaneHostAction,
} from '@kontourai/station-sdk/client';

export async function runPackageAction(
  apiBase: string,
  projectSlug: string,
  credential: string,
  pluginId: string,
  actionId: string,
) {
  const options = { headers: { Authorization: `Bearer ${credential}` } };
  const catalog = await getWorkspacePaneHostActions(apiBase, projectSlug, options);
  const contribution = catalog.contributions.find(
    ({ projection }) => projection.owner.pluginId === pluginId,
  );
  const action = contribution?.projection.actions.find(({ id }) => id === actionId);
  if (!contribution || contribution.reason || action?.availability !== 'available') {
    throw new Error('Review the installed package and its Project Agent configuration.');
  }
  const prepared = await prepareWorkspacePaneHostAction(apiBase, projectSlug, {
    ...contribution.projection.owner,
    actionKey: action.key,
  }, options);
  if (prepared.state === 'unavailable') return prepared;
  return executeWorkspacePaneHostAction(apiBase, projectSlug, prepared.ticket, options);
}
```

Render an `unavailable` reason for the user to resolve, and expose the returned
Session/conversation identities for an `accepted` result. Treat a thrown catalog
or preparation error as an unavailable operation; do not downgrade to an ordinary
chat launch. For `indeterminate`, direct the user to the inbox without calling
this function again automatically. Catalog availability is a display snapshot;
preparation and execution repeat authorization against the current installation.

Host actions require the package's current `agents.invoke` permission. They use
captured Project and Agent authority at provider invocation and cannot substitute
an ambient Agent, override a fixed action, or revive a retired installation.
Host actions currently admit `own-plugin-agent` references. Those package-owned
Agents may use Station's engine or an external engine, in shared or provisioned
Project worktrees; a `station-agent` reference to an arbitrary global Agent is
not admitted. Native execution preserves the configured Agent and model. Its
private relay verifies the runtime generation and repeats admission immediately
before the model call. Provisioning binds the exact Session, Project and working
directory. The native relay uses that directory for Project context, Bash
children and relative file operations; explicit MCP resource roots keep their
configured meaning.

A host-created Session retains server-stamped `workspacePaneHostAction` metadata:
package id, action id, and opaque installation generation. These coordinates
survive completion and package removal alongside the existing Session command
receipts. Public metadata/options cannot forge this reserved field; callers
receive the existing client-origin and principal attribution as well.

Host action reads and mutations accept the standard `ApiRequestScope`/client
request options. Pass a captured scope to keep preparation and execution on the
same Station and authority; omitted scopes retain legacy ambient behavior.
Before exposing a result, the mutation waits for its canonical Session and
conversation-inventory refresh attempts to settle, including failures. In
Station's host UI, **Open
conversation** uses canonical resolution and hydration; **View result** stays
anchored to the execution Session returned by this invocation. A removed Agent
falls back to read-only evidence, never to another default Agent.

The [host UI](../../src-ui/src/workspace-panes/WorkspacePaneHostActions.tsx),
[SDK client](../../packages/sdk/src/client/workspace-pane-host-actions.ts),
[ticket owner](../../src-server/services/plugins/workspace-pane-host-actions.ts),
[invocation admission](../../src-server/services/plugins/workspace-pane-host-admission.ts),
and [runtime bridge](../../src-server/runtime/routes/workspace-pane-host-actions.ts)
own these stages.

## Package lifecycle results

`listPlugins` reports `browserDisabled: true` for an installed plugin whose
browser code was disabled in [Safe mode](../guides/plugins.md#safe-mode).
`hasBundle` describes the installed artifact.

`listPlugins` also reports optional `installationReadiness`: `ready`,
`pending` (with `recovery: "review"`: the plugin is not active), or `unavailable`.
A row also carries `activationInFlight: true` while this server is still
activating the plugin: it settles on its own, so offer no recovery and read the
list again until the flag is gone, for no longer than the activation deadline
plus a margin (Apps › Library stops at 15 seconds). A row carries
`changeInterrupted: true` when Station ended partway through removing or updating
the plugin: offer a removal to finish it, or a recovery to reinstall it. It carries
`changeUnconfirmed` instead when Station cannot prove that the earlier Station ended.
Ask the operator whether another Station uses this home, and only on their answer call
`confirmInterruptedPluginChange(apiBase, name, change)`. Every row, a rejected one
too, can carry `removalRevision`: the installation it shows. A rejected row can carry
`installBlocked`: do not offer to install it again; its reason says why. For the operator a
row can carry `filesPutAside`, earlier files Station put aside when it changed the plugin: show
its `folder` and size, and call `deletePluginFilesPutAside(apiBase, name)` when the person wants
them gone. Absence preserves compatibility
with older servers; it is not a new readiness proof. Keep pending rows visible,
but do not load their bundles or enable their actions. The server sets
`hasBundle: false` until readiness is established. Project Pane availability
uses `installation-pending` or `installation-unavailable` diagnostics, separate
from distribution-policy disablement. Readiness notifications refresh the
Project Pane and host-action catalogs as well as the installed-plugin list.

For a `ready` row, `listPlugins` also reports the plugin's validated palette
`commands` (an empty array when it declares none), an opaque
`installationGeneration` that a command request echoes back, and
`commandsRejected: { reason }` when Station dropped invalid declarations.
Pending and unavailable rows omit all three. The generation is not authority:
Station admits each command effect against the installed declaration (see
[Plugin Command Effects](api.md#plugin-command-effects)). `listPlugins` rejects
a response whose `installationGeneration` is not bounded text or whose
`commands` is not an array. Station's palette admits and settles effects
through `@kontourai/station-sdk/client/plugin-command-effects`
(`admitPluginCommandEffect`, `settlePluginCommandEffects`).

`listPlugins` includes optional `retainedOnRemoval` metadata for packages using
retained code generations. Normal package updates keep their stable data
scope. `usePluginInstallMutation` accepts optional `dataPolicy`: `preserve`
is the default; an explicit `retain-and-reset` starts a new data scope while
retaining the previous scope. The latter is a reset choice, not a claim of
state-preserving update. The host preview exposes `existingDataScope` so the
first-party confirmation can explain the choice before submitting it.

Removal success means future contributions are withdrawn. A retained package
returns lifecycle metadata with `reclamation: not-proven`; the UI must not say
its bytes or external effects were deleted. See the
[installation lifecycle](../design/plugin-installation-lifecycle.md).
### Inspect a learning source

`observeLearningSource(apiBase, reference, options?)` is available from
`@kontourai/station-sdk/client`; `useLearningSourceObservationQuery(reference,
requestScope, enabled?)` is available from the SDK root. The `apiBase` is the Station origin, as with other client operations. The reference carries
`rootId`, exact `recordId`, and `rootIdentity: knowledgeRootIncarnationKey(root)`.
The existing root identity helper remains exported by the SDK. The client sends
its URI-encoded value in the bounded `x-station-knowledge-root-identity` header;
it is a metadata mismatch precondition, never an authorization grant or immutable
incarnation. Identically restored registrations can share the same key.

The GET endpoint is `/api/knowledge/roots/:rootId/records/:id/source-observation`.
It requires a currently authorized, middleware-bound home-possession credential
or owner-device standing,
current route scope, single-operator deployment without tenant-scoped execution,
and the exact registered personal `kit-default-store` root.
Ordinary operator or other paired remote credentials do not confer this capability.
The constructor policy and route recheck authority before publishing the result.
Other roots and credentials receive an identity-free restricted outcome.

`LearningSourceObservation` (`station-contracts/learning-review`) distinguishes
`observed` with `kind: 'source-only'` from identity-free failure states. Source
status is generic record status, not learning activation. Content digest/time are
Station observations; owner revision, freshness, and transaction state remain
unknown, and the observation is non-atomic. The source read does not construct an
adapter, repair records, or mutate the store. Ordinary recall reads retain their
existing behavior.

`KnowledgeRecallBrowser` and `KnowledgeRecordDetail` accept optional
`renderRecordActions({ rootId, recordId })`. The slot is host-rendered and appears
only for the exact selected loaded record. It introduces no Station UI dependency
into the SDK. Station's Memory view uses it to open the source inspector.

The default record list honors the host’s `--background` and `--border` tokens.
When absent, it uses Station’s `--bg-secondary` and `--border-primary`. The
[Meeting Notes example](../../examples/meeting-notes/README.md) uses
`KnowledgeGraphRecordList` for narrow graph panes.

#### Public source-inspection integration behavior

This surface is usable by any host built against the public Station packages; it
does not require Station app internals or a particular company's filesystem
layout. Obtain the selected root/record from the public Knowledge APIs. Use the
[local Station launcher](cli.md#the-station-launcher) to redeem its one-time
bootstrap link for the browser's home-possession session, or the documented
[local grant flow](cli.md#scripted--non-interactive-use) for a local client. Do not
substitute an operator API credential, a claimed locality field, or a loopback URL.
A saved operator bearer takes precedence over a browser cookie; select the genuine
local device-session connection when presenting the launch session.

Hosts using Connect can capture credential evidence with its public
`useConnections()` surface and derive the request scope with
`requestAuthorityScopeFromCredentialEvidence`. Bind the SDK credential resolver
to that same current evidence. The source hook accepts that public `ApiRequestScope`;
there is no dependency on Station's private `ApiBaseContext`. The optional
`renderRecordActions` slot lets the host supply its own source presentation.

`apiBase` is the origin without `/api`. The reference must contain a selected root
ID and exact record ID (at most 200 characters each); aliases are unsupported.
Use the public root-key serializer, also available from
`@kontourai/station-shared/knowledge-root-identity`. It serializes compact JSON in
this order: root ID, scope kind, project slug or null, adapter ID, store root,
display name, creation timestamp, then the Project ID (or null) and issued
registration ID when present. Legacy roots without either field keep the original
seven-field encoding; a legacy Project-bound root has eight fields. An
author-private root then appends the policy kind and owner ID. Send its URI-encoded UTF-8 representation in
`x-station-knowledge-root-identity` (at most 8,192 characters after encoding). This
metadata comparison does not detect an identically restored registration or
provide a revision/CAS contract.

Unauthenticated ingress returns HTTP 401; missing route scope returns HTTP 403;
invalid route references return HTTP 400. An admitted route returns the standard
`{ success: true, data }` envelope: `observed` supplies only source fields, while
`restricted`, `unsupported`, `missing`, `busy`, `corrupt`, `unavailable`,
`invalid-input`, and `over-budget` contain no source identity. The reader bounds
the complete source file to 256 KiB and refuses rather than truncating it.
`busy` can be retried after the store operation settles. A stale registration must
be reselected from fresh root data; retrying the old key cannot adopt its
replacement. The SDK rejects malformed/mismatched observations and withholds
cached source data during revalidation and failed reads.

Hosted deployment and tenant-scoped execution are explicitly refused even for
otherwise valid local credentials. Project/tenant record authorization and owner
learning lifecycle intents are separate future contracts. Hosts should present
these limits directly, without treating a source read as candidate approval,
promotion, or effect evidence.
The source observation policy also refuses author-private roots; their ordinary
record reads use the root's separate owner authorization.

Follow the [SDK reader](../../packages/sdk/src/client/learning-source.ts),
[query hook](../../packages/sdk/src/query-domains/knowledgeStores.ts),
[route](../../src-server/routes/knowledge/knowledge-source-routes.ts),
[request policy](../../src-server/knowledge-store/knowledge-source-observation-policy.ts),
and [record reader](../../src-server/knowledge-store/knowledge-store-provider.ts).
The [source dialog](../../src-ui/src/views/learning-review/LearningSourceDialog.tsx)
shows how the host withholds data after authorization changes.

### Exact attention request inspection

When enabled, `useAttentionRequestInspection(reference, requestScope)` reads the
exact Session/request/opened-event tuple again on every mount. The server checks
current authority. Its query key includes the
host-captured authority; cached data is withheld until the fresh read finishes.
The imperative `inspectAttentionRequest` is also exported from the React-free
client entry. Neither API chooses a replacement request automatically.
An `open` inspection's `allowedDecisions` lists every choice the engine offers
this viewer except `cancel`, session grants included, with the single answer
labelled "Allow once". Its optional `toolName` and `preview` are one bounded
line each (the parser refuses more than 512 characters): the gated tool, and
the command or file the call touches. The preview helps a person recognise the
call; it is not a full disclosure of it.

```ts
import { inspectAttentionRequest, respondToRequest } from '@kontourai/station-sdk/client';

const inspection = await inspectAttentionRequest(requestScope.apiBase, reference, {
  requestScope, signal,
});
// Only after an explicit user decision on an open, answerable inspection:
await respondToRequest(requestScope.apiBase, {
  threadId: reference.threadId,
  requestId: reference.requestId,
  expectedRequestEventId: reference.requestEventId,
  decision,
}, { requestScope });
```

`RespondToRequestInput` also takes an optional `sessionGrantScope` with
`decision: 'acceptForSession'`. `'server'` widens the grant to the built-in
Station browser server; `'rule'` narrows it to the Bash command prefixes a
Claude engine suggested. Each applies only where the request offered that
choice; otherwise the answer is a one-call accept. `'all'` widens the grant
to every later request in the Session a grant may answer, where the request
offered it (`sessionGrantAll: true` on its payload); an engine without it
takes the per-tool grant. Omit it for the per-tool grant. A Station that
predates `'server'` ignores it; one that predates `'rule'` or `'all'` refuses
the command.
The approval decision option carries the same optional `sessionGrantScope`;
renderers must forward it separately from `acceptForSession` so a scoped
choice cannot collapse into ordinary per-tool trust.

The host captures `requestScope`; do not reconstruct it from a URL or title.
Response commands preserve their existing receipts. An event mismatch or lost
request authority is a refusal to act, requiring fresh inspection rather than a
blind mutation retry. A `chat-part-somebody-elses` refusal leaves the request
open. The owner can still deny it. Requests without canonical approval/permission evidence
keep their ordinary Session or notification fallback.

See the [hook](../../packages/sdk/src/request-inspection.ts),
[response parser](../../packages/sdk/src/client/request-inspection.ts), and
[exact-event reader](../../src-server/services/orchestration/request-inspection.ts).

## Cloud target observation

`verifyCloudMoveTarget(apiBase, options?)` from
`@kontourai/station-sdk/client` powers `station cloud verify-target`. Use an
explicit Station origin and its enrolled credential resolver, or pass
`credential` with its matching `credentialOrigin`. UI callers should also pass
the connection's `requestScope` so an authority change invalidates the read.

The function returns a `CloudMoveTargetObservation` only when discovery is
bracketed by matching instance, boot and build identities. The observation
contains no secrets and always reports `executionAuthorityTransferred: false`
and `executionResumeAvailable: false`. It is process reachability evidence,
not persistent home identity, a compatibility certification or a transfer grant.

The shared GET transport supports opt-in `requireCredential`, `redirect: 'error'`
and `maxResponseBytes` options. The probe requires SDK-owned matching bearer
attachment or a current authenticated native transport binding. It refuses
redirects, limits each body to 4 KiB and uses a shared 15-second deadline. Existing callers retain their current defaults.

The [client](../../packages/sdk/src/client/cloud-move.ts) reads identity,
discovery, then identity again; it rejects a changed instance, boot or build.
The [CLI caller](../../packages/cli/src/commands/cloud-target.ts) requires one
explicit enrolled target selector and configures credentials before that read.

### Restored conversation execution

A resolved conversation-open response may include `execution`, an observation
of the exact authorized current Session: Agent, engine provider, recorded
engine connection when known, and separately reported/retained versus accepted
model identities. This is distinct from inventory labels and mutable Agent
defaults. The read refuses a lineage change across its awaited work instead of
combining one child's labels with another child's transcript. No resume cursor
or credential data is exposed.

After a child changes, the composer refreshes this execution identity and drops
predecessor model controls and local approval state. Draft text remains; queued
messages require review. A same-child unsent model choice waits for the
model list being read, and a confirmed list that lacks the model drops it. When
that read fails, the engine gave only part of its list, or the list cannot say
which connection is meant, the choice is kept unconfirmed and the engine decides
at Send. If an older server
cannot establish a changed child's execution binding, the transcript remains
available while sending stays unavailable. Open-chat labels prefer the exact
current Session's reported/retained model rather than a persisted predecessor.

For native chats, the engine observation is separate from the LLM provider
selection. A confirmed unsent choice must match its own currently available model
connection, not an engine-connection identifier or another provider's identical
model name. The initial accepted Session launch plan is not presented as proof
of the connection used by a later turn. Unknown current-provider provenance
stays unknown rather than being reconstructed from Agent defaults.

Follow the [server resolver](../../src-server/services/orchestration/conversation-open-resolver.ts),
[wire parser](../../packages/sdk/src/conversation-open.ts),
[chat-state update](../../src-ui/src/components/chat-dock/conversationOpenController.ts),
and [revalidation caller](../../src-ui/src/components/chat-dock/ConversationOpenRevalidator.tsx).

## Home recovery disclosure

`SystemStatus.homeRecovery` is an optional, host-scoped disclosure returned by
system-status queries. `recovered-from-copy` includes `recoveryId`,
`snapshotCreatedAt`, and `authorityTransferred: false`. `not-restored` means
this home has no recovery record; `unavailable` means its record could not be
verified. Older servers may omit the field. None of these values grants
execution authority or proves a witnessed channel transfer. Do not reuse a
cached recovery notice across API-base changes; refresh the selected Station
before projecting it as current. The record exposes no filesystem path or
backup manifest contents.

The [recovery-record reader](../../packages/shared/src/station-home-archive.ts)
checks the local record; [runtime composition](../../src-server/runtime/routes/runtime-route-support.ts)
selects the public disclosure. This is not a fresh verification of every file
in the recovered home.

## Update status diagnostics

`requestCoreUpdateStatus(apiBase?, signal?)` validates `GET
/api/system/core-update` responses instead of casting them. Alongside the
existing fields, `CoreUpdateStatus` carries five optional diagnostics:
`serverIdentity` (the answering server's identity triple, from
`@kontourai/station-contracts/system-status`), `provenanceIssue`
(`'missing' | 'invalid-stamp'`, the typed reason the server's install
provenance resolver minted), `technicalDetail` (the provenance detail or
caught comparison diagnostic — filesystem paths live here, not in
`message`), `selfUpdateUnavailableReason` (why the server refuses to apply an
update to itself, as text: a desktop bundle's self-update eligibility, or a
source checkout running under a supervisor — the installed service or another
supervising process), and
`selfUpdateUnavailableCode` (the same refusal as a code: `'service-managed'`
for the installed launchd/systemd service, `'supervised'` when only a
supervisor PID is present). The parser requires a boolean `updateAvailable`
and safe-integer supplied counts, normalizes a malformed identity or an unknown
provenance or refusal code to unavailable (`null` — an unknown code never
reads as a specific one; the refusal text still accompanies it), accepts responses from older servers that omit the new fields
entirely, and never infers `applyMethod` from `updateAvailable`. A non-ok
HTTP status throws a `StationHttpError` before the body can read as success;
a genuine `error` field still throws a plain `Error` with the server's
message.

This is field-specific parsing: `installKind` and `releaseCheck` are checked
against their known values (an unknown value is left out), while `applyMethod`
is still passed through without enum validation. See the
[parser](../../packages/sdk/src/system-update-status-parser.ts) and
[request boundary](../../packages/sdk/src/query-domains/systemRuntimeRequests.ts).

`requestSystemIdentity(apiBase, signal?)` reads `GET /api/system/identity`
through the same rules: a complete identity triple is required, optional
`shaSource` and `devicePresentation` metadata is dropped when malformed, and
the 503 `identity_unavailable` branch surfaces as a `StationHttpError` with
its status preserved. Both functions are re-exported from
the root `@kontourai/station-sdk` entry. `src/queries.ts` is an internal barrel;
`@kontourai/station-sdk/queries` is not an exported package subpath.

`recheckACPConnectionRegistry()` resolves `{ status: 'rechecked', entries,
detection? }`. `detection` is what the host's one look for engines saw during
the re-check: `{ status: 'observed', observedAt, engines }` lists only the
engines whose lookup completed in a look that began after the re-check, and
`{ status: 'unobserved', reason, cause? }` (`timed_out`, `failed` or `earlier_scan`;
`cause: 'settings_unreadable'` accompanies a `failed` the host's own settings read
produced while earlier reads stay stuck, and a reader that ignores it sees a plain
`failed`)
says no look could be made (`failed` includes a `PATH` that could not be read again, or on Windows read in only one of its two parts; `timed_out` includes waiting behind another check too long, and then `entries` is empty). A host that does not report a look sends no
`detection`; treat that as unobserved. `useApplyEngineObservation(apiBase)`
returns a function that puts observed engines in the cache
`useSystemStatusForApiBaseQuery` reads, replacing each engine's row and leaving
every other row and field alone. A status reply from a request that began before
that observation does not take the row back; a request that began after it
answers for itself. Read "this engine is not installed" only from an
observed row; never from `unobserved`, an absent `detection`, or the status the
host kept.

A prebuilt release archive (#2675) reports `installKind: 'archive'`, or
`'archive-service'` when the Station service's fixed launcher runs it and can
update it. Its status carries `currentVersion`, `latestVersion` (the newest
version its signed release manifest names), `channel` (the release ring), and
`releaseCheck`: `'verified'`, `'unreachable'`, `'unverified'` (the manifest
arrived but did not verify against the pinned keys), or `'not-recorded'`. The
parser leaves out an `installKind` or `releaseCheck` it does not know rather
than passing it on. `applyMethod` is `'service-update'` for an
`archive-service`, `'station-upgrade'` for an installed archive no launcher
runs, and `'reinstall'` for any other archive copy. An `archive-service`
status also carries `serviceUpdate`, a `ServiceUpdateProgress` from
`@kontourai/station-contracts/system-status` (an update under way, a downloaded
and verified release waiting for a restart (`staged`), or the last one's
outcome). `requestCoreUpdateStatus` and `requestServiceUpdateProgress` ask for
`staged` with `?staged=1`. `applyCoreUpdate` returns `serviceUpdate: { requestId }`
when it queued such an update; follow it with
`requestServiceUpdateProgress(apiBase, signal?)` (`GET
/api/system/core-update/service-update`) or
`useServiceUpdateProgressQuery(apiBase, { enabled, scopeKey?, refetchInterval
})`, correlating the outcome by `requestId`. A progress body this SDK cannot
read parses as `{ state: 'unavailable' }`, never as a neighbouring state, and
a non-ok status throws a `StationHttpError`.

For a server the service launcher runs (#3851), the SDK has these server
update functions:
- `requestServerUpdateState(apiBase, signal?)` and `useServerUpdateStateQuery`
  read `GET /api/system/core-update/state`.
- `applyServerUpdateStateEvent(queryClient, apiBase, payload)` writes a
  `server-update:changed` payload into that cached state, under the key
  `serverUpdateStateQueryKey(apiBase)`. A payload whose failed-download
  `reason` the broadcast withheld (`withheld`) is not stored; the state is
  read again from its route instead.
- `requestServerUpdateRunningTurns` and `useServerUpdateRunningTurnsQuery`
  read the agent turns a restart would interrupt.
- `requestServerUpdateAction` and `useServerUpdateActionMutation` send a
  `ServerUpdateAction`: stage, apply the staged version, or set or cancel
  apply-when-idle.

`useCoreUpdateStatusQuery(apiBase, config?, scope?)` accepts an optional third
`CoreUpdateStatusScope` argument: `{ scopeKey?, assertCurrent? }`. When
`scopeKey` is present it joins the query key. The caller must derive a distinct
key for each connection/boot it wants to keep separate; the hook does not derive
that identity.
`assertCurrent` runs before dispatch and after the response. Return `false`
to reject with `StationRequestAuthorityError`, or throw to reject with your
own error. Returning `true` or nothing allows the check to proceed. The query
keeps its per-scope key and abort signal. Both fields are secret-free.
Existing two-argument callers are unaffected.

The [update check](../../src-ui/src/views/settings/CoreUpdateCheck.tsx) and
[source installer](../../src-ui/src/views/settings/SourceInstallerDisclosure.tsx)
both pass the [host predicate](../../src-ui/src/hooks/useConnectedServerUpdateContext.ts)
to the [shared hook](../../packages/sdk/src/query-domains/systemRuntime.ts).

## Saved answer quotations

`getAssistantQuoteSource(apiBase, sessionId, turnId, options)` from
`@kontourai/station-sdk/quote-source` reads a bounded completed answer through
`GET /api/orchestration/sessions/:sessionId/turns/:turnId/quote-source`.
Pass the host-captured `requestScope` and an abort signal. The result is
`OrchestrationQuoteSource`: exact Session/turn/message identifiers, source text,
and a SHA-256 text revision. Reads recheck current access and do not load the
whole Session. Missing and denied answers are indistinguishable; an oversized
answer is refused. A text revision detects changes, not evidence standing.

The Station composer cites an answer by reading it back here first, which
rechecks access and records the answer's revision at that moment. A draft holds up to 16 citations, each at most
4,096 UTF-16 code units with 32 characters of context on each side. Sending
serializes them into the ordinary user message as `[quote N]` links and a
trailing `<station_citations>` JSON block; it creates no capability or trust
grant, and the Station's address is not included. Opening a citation reads its
chat under current access on the selected Station. Older `#station-quote=`
links still open a source inspection that reads the original answer under
current access. No network request is made to an origin supplied by an
untrusted quote link. The saved quotation and a changed current source remain
visibly distinct. See [Citations](../design/chat-composer.md#33-citations).

See the [SDK reader](../../packages/sdk/src/client/quote-source.ts),
[turn-query owner](../../src-server/services/orchestration/session-query-module.ts),
[draft quotes](../../src-ui/src/utils/answer-quotes.ts),
[reply composition](../../src-ui/src/utils/quote-composition.ts),
[citation format](../../src-ui/src/utils/citations.ts), and
[source-inspection UI](../../src-ui/src/components/chat/QuoteSourceLink.tsx).

## In-app pull-request review

`@kontourai/station-sdk/pull-request-review` exports `getPullRequestReview`,
`submitPullRequestReview`, and `mergeReviewedPullRequest`. Pass an explicit
Station API base, a `PullRequestReviewTarget` (provider, host, repository owner
and name, native ref, and resolving Project context), and the host-captured
`requestScope`. Repository identity never comes from a display URL.

Pass `checks`, `conversation` or `files` as the fourth argument to
`getPullRequestReview` for a section read. An omitted section requests
the complete snapshot. Older servers may return that snapshot even for a
section request. Combine sections only for the same authority, target,
head and base. The workspace may expose a GitHub Actions `jobId` to the
operator. `getPullRequestCheckDetails(base, target, { jobId, headSha, page },
options)` reads one log page and checks the job, revision and page in
the response. Page zero is the tail. Increase the page while `earlier`
is true. Keep these reads out of persistent caches.

With the workspace preview enabled and a resolving thread,
`useOpenPullRequestMutation` can return `linkStatus` of `linked` or
`unlinked` alongside the provider result. A failed chat link after
successful creation calls for linking the existing PR.

Review reads validate the returned exact target and revision. Approvals and
review-origin merges carry the inspected head SHA to the provider. The provider
CLI owns forge authentication; Station does not store forge credentials.
Confirmed review acknowledgements include the observed actor. GitLab ordinary
comments are not commit-bound; their acknowledgements omit `headSha`.

Retain a draft after an indeterminate response and inspect current provider
state before another submission. A missing or unverifiable acknowledgement is
not a safe automatic-retry signal. Unsupported review adapters return an
explicit unavailable result. Diff bytes and discussion are bounded and may be
partial; the response says which content could not be supplied.

See the [SDK client](../../packages/sdk/src/client/pull-request-review.ts) and
[forge review adapter](../../src-server/services/pull-requests/pull-request-review.ts).

`usePullRequestMergeabilityQuery(provider, host, owner, repo, project, config)`
reads a repository's open pull requests narrowed to `PullRequestBranchMergeability`.
Its key, `pullRequestMergeabilityQueryKey`, names the project and repository and
no Session, so every observer of one repository shares one cache entry. It
resolves the checkout from the project alone. `QueryConfig.refetchOnWindowFocus`
opts one read back into refetching a stale answer when the window returns;
Station's client default leaves it off.

`usePullRequestContextQuery({ project, thread }, config)` reads the Session's
recorded checkout context. Its available result includes the local `branch` and
optional `pushTargetOwner`, the owner selected by the branch's push-remote
configuration and push URL. The repository identity still names the PR read
target. Mergeability rows optionally include `sourceOwner` from GitHub's head
repository owner; GitLab omits it. A conflict indicator matches the local branch
and compares these owners case-insensitively when both are present. If either
owner is absent, it matches on branch alone; the upstream branch name is never
a substitute for the local branch.

Set `config.list` to `OPEN`, `MERGED`, `CLOSED` or `ALL` to request the
checkout and its first pull request page together. On supporting hosts the
available context includes a `pullRequests` result, which can report that the
forge read failed while the checkout context remains available. Older hosts
omit this field. The SDK caches each requested state separately and seeds the
checkout-only cache from a fresh bundled response. After the app restores a
saved list, the query's `isLastKnown` flag stays set until the server returns
a new answer. Background refreshes of a live result keep that flag clear.
GitHub returns a `nextCursor` when more rows are available. Pass those opaque
cursors to `useCheckoutPullRequestPages` with the same checkout and state.
Subsequent pages have independent memory-only query keys. Pass a stable
checkout identity as the optional fourth argument to segregate pages when
the same working directory resolves to a different repository.

## Conversation pull-request links

`@kontourai/station-sdk/conversation-pull-request-links` reads, links, and
unlinks exact pull-request identities for one Conversation. Each call takes
the selected Station API base; pass the captured `requestScope` in its optional
request options to preserve that authority across awaits. The client permits
unscoped calls. A link is persisted
only after the provider resolves the exact provider, host, repository owner,
repository name, and native ref under current authorization.

Reads refresh every identity and return `observedAt` plus current,
unsupported, or unavailable state. Clients should mark an old cached
observation stale and require refresh before review or other actions. Explicit
unlink changes only the Conversation association; it never changes the pull
request or deletes Task-kept provenance.
A refresh that observes a pull request merged also lets Station reconcile the
Tasks a person opted in to closing on merge when the caller holds the operate tier;
it changes nothing in what the read returns (see the [API reference](api.md#keep-a-declared-output)).

`getPullRequestReferences(apiBase, { project, thread?, search?, ref? },
options?)` reads the composer's `#` menu list for the repository a Project's
checkout (or the Session's worktree) resolves to: recent pull requests, a
search, or one number. A Station released before the Pull request references
preview graduated (2026-12-21) rejects it with `StationHttpError` code
`feature_preview_disabled` while that preview is off.

The [client](../../packages/sdk/src/client/conversation-pull-request-links.ts)
and [route/store boundary](../../src-server/routes/pull-requests/conversation-pull-request-links.ts)
own explicit links separately from provider-derived or Task-kept references.

## Worktree settlement

`@kontourai/station-sdk/project-worktrees` exports
`getProjectWorktrees(apiBase, slug, options?)`. It reads a Project's kept chat
worktrees, which ones the caller may discard, the other linked checkouts the
caller may see, and whether the repository checks were complete.
`getProjectWorktreeSizes(apiBase, slug, options?)` reads sizes separately.
An older Station that does not offer sizes answers 404. Check
`complete` to see whether a later request can measure more folders.
See the [client](../../packages/sdk/src/client/project-worktrees.ts).

`@kontourai/station-sdk/worktree-settlement` reads the worktree a chat holds
and discards it. `getSessionWorktreeSettlement(apiBase, sessionId, options)`
returns `{settlement, worktree}`; with `inspect: true` it also returns
`inspection`, what a discard would lose now, which makes Station run Git.
`containsSubmodules` means the host blocks the discard and returns
`blockedDetail` for display. When a folder is already missing, use the
inspection's `head` if present and show that its uncommitted state is unknown.
`discardSessionWorktree(apiBase, sessionId, {requestKey, expectedHead,
acceptUncommittedLoss})` removes the folder and the branch. Only a signed-in
person may discard. Reuse the same `requestKey` and input for a retry.
A host with submodule data refuses with `worktree-has-submodules`.
With `folder-not-worktree`, send `leaveFolder: true` and the branch head
shown, if one exists. Station keeps the path and discards only the branch.
With `canClearRecord: true`, send `expectedAbsent: true` without an
`expectedHead` or `leaveFolder` to settle a fully absent worktree.
Use `discardRefusalMessage(error)`
to show the sentence only when a verified Station reply marked it for display.
Any Session of the chat names
the worktree. Pass the captured `requestScope` in the request options. See
[Session worktree settlement](api.md#session-worktree-settlement) and the
[client](../../packages/sdk/src/client/worktree-settlement.ts).

## Pull request agent feedback

`@kontourai/station-sdk/pull-request-feedback` reads a chat's pull request
feedback (`getConversationPullRequestFeedback`), sets a pull request's
switches (`writePullRequestFeedback`, with `move` to take it from another
chat), lifts a pause (`sendPullRequestFeedbackAgain`), and turns every
switch off for a pull request the chat owns (`turnOffPullRequestFeedback`,
which the Needs-you item calls). `getProjectPullRequestFeedbackDefaults`
and `writeProjectPullRequestFeedbackDefaults` read and set a Project's
defaults (the write sends only the two switches, so a stored third is kept);
`removeDerivedPullRequest` removes a pull request found on the chat's Task
branch from the chat for good. A 409 naming
another chat is read with `pullRequestFeedbackOwnerOf`. Gate the calls on
`readPullRequestFeedbackCapability` (the `pullRequestFeedback` flag) and the
`pull-request-agent-feedback` catalog entry, which reads as the
`pullRequestAgentFeedback` setting (an older Station lists its preview
choice); the routes answer 404 while it is off. The [client](../../packages/sdk/src/client/pull-request-feedback.ts)
calls the [routes](../../src-server/routes/pull-requests/pull-request-feedback.ts).

`getPullRequestFeedbackByPullRequest(apiBase, identity)` reads one pull
request's feedback whichever chat is open, for the pull request panel; it
refuses an answer about another pull request. An owner the reader may not
read is `{ readable: false }`, and a 409 about such a chat reads through
`pullRequestFeedbackOwnerOf` as `{}` (no id, no title).

While the `pull-request-head-review` entry reads as on, `reviewPullRequestHeadAgain`
runs Station's review of the pull request's current head again and
`sendPullRequestHeadReviewFindings` sends that review's required findings to
the agent. `pullRequestHeadReviewRefusal(error)` reads either one's refusal
as Station's own sentence (a busy Project, the daily limit, no reviewer, a
pause), to show as it comes. `writePullRequestFeedback` takes an optional `reviewEachHead`;
leaving it out keeps what the chat stored.

`@kontourai/station-sdk/pull-request-watch` reads a Task's pull request watch
(`getTaskPullRequestWatch`), sets the Task's own choice
(`setTaskPullRequestWatch` with `on`, `off` or `project`) and sets a Project's
setting (`setProjectPullRequestWatch`). Gate it like pull request feedback, on
`readPullRequestFeedbackCapability`. The barrel's React hooks wrap them:
`usePullRequestFeedbackCapability`, `useTaskPullRequestWatchQuery`,
`useSetTaskPullRequestWatchMutation` and `useSetProjectPullRequestWatchMutation`. The
[client](../../packages/sdk/src/client/pull-request-watch.ts) calls the
[Task routes](../../src-server/routes/orchestration/tasks.ts) and the
[Project route](../../src-server/routes/projects/projects.ts).

## Files in answers to input requests

`getInputReplyContext(apiBase, reference, options)` from
`@kontourai/station-sdk/input-reply` resolves the exact open input event to its
Agent, Conversation and declared attachment transport capabilities. It does not
turn an approval or permission request into a text-answer operation.

Use `sendExecutionMessage` with that exact current-Station target and
`expectedInputRequest: reference`. The foreground route checks the binding, and
the orchestration owner checks the same open event again before adapter input.
Opaque `attachmentRefs` use the existing current-host staging path; retries
retain the same `clientTurnId` and payload after an uncertain response. Pass the
captured host `requestScope` to each read, staging operation and send.

For a delegated task's open input request, `continueDelegatedTask(apiBase,
taskId, { message, environmentId, expectedInputRequest })` binds the answer to
`{ threadId, requestId, requestEventId }` on the Station serving the task. The
snapshot's `pendingRequest` carries `eventId`, and its `currentSessionId` is the
`threadId`. The serving Station refuses a changed request with
`input_request_changed`. A forwarding Station sends the binding only to a
Station advertising `delegatedInputAnswers` (`hasCapability`). Text-only: no
attachments travel this way.

The [SDK parser](../../packages/sdk/src/client/input-reply.ts),
[request route](../../src-server/routes/orchestration/orchestration.ts),
[dispatch owner](../../src-server/services/orchestration/orchestration-service.ts),
and [input-reply UI](../../src-ui/src/components/attention/NeedsInputReply.tsx)
show the complete binding. The UI retains an uncertain attempt and locks its
payload; only a provably unsent failure clears that attempt for editing.

## Mobile device inspection

`fetchDeviceAgentReveals(apiBase, projectSlug, conversationId, options)` reads
bounded reveal intents using the existing credential/request-authority scope.
It validates the session/host tuples and at most 200 intent rows with a 256 KiB
response limit. An intent requests composition; it grants neither view nor input
authority and does not prove a pane was displayed. Use the canonical region
opener only after checking the active Project/conversation and current Station
authority. See the [Device guide](../guides/mobile-device-workspace.md).

The opt-in `@kontourai/station-sdk/mobile-device` subpath exports
`fetchMobileDeviceInventory(apiBase, options?)` and
`captureMobileDevice(apiBase, target, options?, projectSlug?)`, the shared inventory/target/capture
types, and `MobileDeviceRequestError` with an HTTP status. Both use the existing
`ClientRequestOptions` credential and origin boundary. Responses are validated;
capture refuses mismatched targets and returns a timestamped PNG, not stream
readiness or foreground-app provenance. See [Mobile device inspection](../guides/mobile-device-workspace.md)
for host setup, access scopes, limits, and the web/desktop integration boundary.

Inventory additionally accepts optional `projectSlug` and `hostId` arguments;
the host defaults to `local`. Pass the active Project slug to capture a shared
device as a Project admin. The one-frame capture client currently accepts
UUID-shaped iOS IDs and Android `emulator-<number>` IDs. Use
`isCaptureableMobileDeviceTarget` before offering that action: a listed device
is not necessarily accepted by this capture API. Capture does not boot a device
or establish a live session. See the [SDK boundary](../../packages/sdk/src/mobile-device.ts).

Task Review also exposes `useTaskDeviceCaptureSessionsQuery(taskId, projectSlug)`
and `useCaptureDeviceToTaskMutation(taskId, projectSlug)`. Their device session
IDs include the host, and the capture route checks the Task Project and device
access again before storing the Screen.
`fetchTaskDeviceCaptureSessions` reads the same list directly. The
`useStartDeviceRecordingMutation`, `useDeviceRecordingQuery`, and
`useStopDeviceRecordingMutation` hooks start, observe, and stop a Task clip.
The job can finish as `completed`, `cancelled`, or `failed`; a stop can remain
`stopping` while encoding finishes. Device identity is an observation at the
start of a clip, not installed-build provenance.

## Experimental encrypted-channel transport consumer

`@kontourai/station-connect/application-channel` supplies a Fetch-shaped adapter
for the SDK's existing host credential/transport resolver. It accepts a fixed
Station origin, a connection lifetime signal, an owner-provided authenticated
channel opener and a current endpoint-trust check. It does not resolve a person,
issue a Device grant or sign an account continuation. The existing
`ApplicationSessionClient` owns those proof headers, and the Station still
verifies them.

This adapter is opt-in and currently qualified by the
[local SDK framing fixture](../guides/local-collaboration-lab.md#sdk-application-framing-over-the-encrypted-channel),
with explicit request/frame bounds and a separate full-runtime acceptance gap.
Configure the Device credential on the host resolver for channel calls. Passing
`credential` together with `credentialOrigin` as per-call options deliberately
bypasses that resolver and uses direct HTTP; an `ApplicationSessionClient` on
this transport instead uses the configured resolver with `requireCredential`.
The adapter retains explicit SDK headers separately from a browser `Request`,
whose header guard removes `Origin` in anticipation of a later HTTP network step.
The encrypted browser fixture checks that the original client Origin reaches
the receiver.

Connection owners must retain ordinary SDK authority guards and the selected
account's request scope, bound channel counts/lifetimes, and close the transport
when its endpoint trust retires. Transport readiness alone does not partition
account or Project data. An
uncertain dispatched mutation must not be retried automatically.

The [channel adapter](../../packages/connect/src/core/applicationChannel.ts)
and [credential resolver](../../packages/sdk/src/client/http.ts) show where
framing ends and the application's authority checks begin.

## Session read-model deadline

`useOrchestrationSessionsQuery(config?, requestScope?)` and
`useBoardRecentWorkQuery(requestScope?)` share the session-list cache when bound
to the same API base and authority key. Station supplies that binding through
`OrchestrationSessionsContext`. Its scope can also specify
`requiresEnrolledCredential`. The peer task reader requires an enrolled
credential or authenticated transport unless the host explicitly allows its
browser session. Both paths check the request authority.
A caught-up orchestration stream invalidates the
list on projection updates and turn boundaries. A 60-second safety poll remains
active even with a healthy stream; GET-triggered peer reconciliation is not
awaited, so a quiet peer change can take two ticks (about 120 seconds, plus
request and reconciliation time) to appear. Standalone SDK callers may supply
`refetchInterval`. Different authority keys use separate
cache entries, and request scopes still guard dispatch and response reads.

The window and resume capability helpers share one anonymous public-handshake
request per API base. Failed or malformed discovery remains unknown for window
reads and false for resume; it can retry after 30 seconds. A responding host
without window support is rechecked after 60 seconds. Manual window-capability
invalidation refreshes the shared descriptor for that host without resetting
another Session's recovery budget.

`fetchOrchestrationSessions(apiBase?)` reads the session read-model with an
explicit 30-second timeout for receiving headers, then a 30-second inactivity
timeout while consuming the JSON body. Each nonempty chunk resets the inactivity
timeout, so a slow response can take longer than 30 seconds while progressing.
A five-minute total cap also bounds responses that keep trickling bytes. This
allows over seven times the observed ~41-second healthy read on a slow tailnet
link. Either bound rejects with
`StationRequestTimeoutError`, allowing the stream's owed refresh to run after the query settles; existing cached sessions remain available
during retries. The opt-in `getJson` and `authenticatedFetch` option `progressTimeoutMs`
supersedes the configured total request deadline for this call, while retaining
the five-minute cap. Both timeout paths preserve cancellation from a `Request`
input and an explicit `init.signal`. This per-read bound does not
enable a global browser deadline for uploads or installs. See the
[fetcher](../../packages/sdk/src/query-domains/chatRuntimeOrchestration.ts) and
[deadline transport](../../packages/sdk/src/client/http.ts).

## Unknown owned-work cleanup

Session summaries expose pending custody and its reason through `ownedWork`.
The shared status vocabulary distinguishes stopping, waiting on another Station
process and unknown custody. `dispatchOrchestrationCommand` accepts
`releaseUnknownOwnedWork` with `threadId` and the literal confirmation
`child-process-may-still-be-running`. Present an explicit confirmation that child
processes may still be running and will no longer be tracked by this Session
before sending it. It removes an at-rest parent's checked unknown cleanup and
the parent record while preserving child history; it does not confirm a stop.
Known owners or changed custody refuse the command, and older hosts reject its
wire type. See [delegated ownership](contracts.md#delegated-execution-ownership).

## Orchestration approval deadlines

Orchestration command failures retain HTTP status even when the response omits
a machine code. `resolveOrchestrationRequest` accepts an optional `timeoutMs` and forwards it
to the command transport. Station's approval UI supplies 15 seconds and uses a
separate 5-second exact-request inspection after a failed send. A timeout is
not proof that a decision was refused; callers must inspect before retrying an
uncertain mutation. The request's thread, request ID and opened-event binding
continue to govern resolution.

## Harness question answers

`respondToRequest` from `@kontourai/station-sdk/client` accepts form
`content` (`InputRequestContent`, #3390) alongside `decision: 'accept'` and
`expectedRequestEventId`, for a harness question or a tool server's form.
The pre-#3390 `answers` batch is deprecated since 0.9.0 and remains
accepted in 0.10.0 for compatibility. New callers should send `content`.
Capture the request's thread, request and opened-event IDs, and pass the
current explicit `requestScope`; the server validates the exact pending
question before forwarding it. See the [Session API](session-api.md#respondtorequest)
for the wire shape and limits. Inspection preserves `requiresAnswers` for
clients that must direct the user to the inline question card.

The server validates content against the opened form whatever the client
checked. `useAgentMcpPromptsQuery(agentSlug)` reads
`GET /agents/:slug/mcp-prompts` (cache key `agentMcpPromptsQueryKey`) and
`runAgentMcpPrompt(agentSlug, { serverId, name, arguments })` reads one prompt
and returns the text to send; a refusal throws the server's reason as a
`StationHttpError`, retaining HTTP status, machine code, details and
`Retry-After` when present. The prompt-list query cancels its request when the
query is cancelled, applies a 30-second request deadline, and disables automatic
retries by default; `config.retry` can override that policy.
See the [commands guide](../guides/commands.md)
for scope and limits.


## Engine sign-in queries

The additive `@kontourai/station-sdk/engine-sign-in` entry reads and drives
sign-in for an engine run as a command (`/acp/connections/:id/sign-in*`):
`useEngineSignInQuery`, `useEngineSignInCheckMutation`,
`useEngineSignInAttemptQuery` (polls every 2 seconds while a sign-in runs; its optional
fourth argument, `poll`, turns the polling off and keeps the one read, as the engine page
does for an engine that is turned off),
`useEngineSignInMutation` (start by method id, or cancel) and
`useEngineCredentialMutation` (set a key value or clear it; the value is never
read back). Engines with reviewed CLI account actions can return
`operation: 'sign-out'` on a method and its attempt. Only the local owner
sees the sign-out method. Ask once, naming its `accountName` and the other
programs affected, then pass `{ kind: 'sign-out', methodId }` to
`useEngineSignInMutation`. A successful sign-out must not resume a chat.
When a start succeeds immediately or a running attempt succeeds, the SDK updates
the cached sign-in status for that connection and authority. Earlier reads and
checks return the updated view. An attempt already complete on the first read
does not replace the current status.

For an engine Station
signs in itself, the view carries
`hostAuth`, and `useEngineHostAuthLoginQuery` (polls every 2 seconds while the
sign-in runs; it carries the device code), `useEngineHostAuthLoginMutation`
(start with a `HostAuthLoginRequest`, or cancel),
`useEngineHostAuthSignOutMutation` and `useManagedEngineInstallMutation`
(`{ consent: true, number }`, the `number` the view's `install` carries) drive `/host-auth/login`, `/host-auth/sign-out` and
`/managed-install`; the view polls while an install runs, or while it names
another one (`install.other`) that this one waits for. Both fields are only for
a caller who may install. A
`{ identity: 'social' }` start answers with `authorizationUrl`, Kiro's page to
open on the Station's computer, and a failed attempt may carry `failure`. The
view lists `social` only for a browser on that computer and otherwise carries
`socialSignIn: 'needs-browser-on-host'`. Responses are parsed
strictly against `@kontourai/station-contracts/engine-sign-in`, and every
caller supplies a captured `ApiRequestScope`.
When an attempt turns `succeeded`, a Station-run sign-in turns `completed`, or
a check answers `authenticated`, these hooks re-read engine readiness (Agents,
the picker catalog and the connection reads), as the engine status event does.

## Engine setup queries

`@kontourai/station-sdk/track-changes` exposes `useTrackChanges(projectSlug,
workingDir, scope)`. `offer` says what "Track changes" would do in the folder a
view shows (a `TrackChangesOffer` from
`@kontourai/station-contracts/track-changes`) and follows a start that runs,
whoever began it. It is null for anyone but the Station operator and on an older
host. `start` takes the offer's `fingerprint`, so what is saved is what the
person saw. `undo` moves Station's own first history aside, and `folderChanged`
has every read of the folder made again.

`@kontourai/station-sdk/engine-setup` also exposes `useGitReadiness(scope)`,
whether Git works on the computer Station runs on and, when it is missing, a
`GitInstallPlan` with how to get it, and `readGitReady(scope)`, the short read to
repeat while it is being installed. Git itself is installed like an engine, with
the id `git`.

`useInstallation(scope)` returns `{ query, change }` for the Station's one
installation. The query holds the record as the host says it, and is read every
second while something is being installed (`isInstalling(record)`), and again
after a failed read. `change` sends one request with the `number` that was read:
`{ number, id, command }` starts, `method: 'DELETE'` stops, `path: '/check'`
looks again and `path: '/clear'` says that it has ended. Nothing is ever sent a
second time by itself: after a refusal or a lost answer the record is read
again, before the error is shown.

`@kontourai/station-sdk/engine-setup` exposes `useEngineInstallTerminal` and
`useEngineStationTools`. Both take an engine id and captured
`ApiRequestScope`; cache keys partition host and credential authority. Both
read at once; neither waits on a preview. An older host's 404 reads as unsupported,
and the `operator_only` refusal reads as nothing to show, since the setup
belongs to the Station operator. A failure kind this client does not know reads
as the installer stopping, with its exit code and output. The installer read
names the kinds this client knows (`failureKinds`). `installed` says that an
installer which ended badly installed its program all the same. The preview list drops
a `transitional` entry, which a host keeps only for older clients.

`useGitHubTool(scope)` returns `{ query, change }` for GitHub's own tool on the
Station's computer: whether it is there, how far a download is, and why the last
one failed. `change` takes `{ method: 'POST' | 'DELETE', number }` with the
`number` that was read. It reads null for anyone but the Station operator.

The installer hook reads the reviewed command, its last terminal and what that
one printed. Given the installation's record as its third argument it reads
again while that is about this engine, and once more when it is over. Terminal
attachment uses the server's target and id with `attachOnly`; it never opens a
second shell.

The tool-selection hook reads the canonical Agent's selection, explicitly adds
Station Control/Knowledge/Docs, and offers a reviewed launch repair where one
unambiguous built-in applies. It preserves unrelated authored fields and tool
restrictions. Responses are parsed against the public shapes in
`@kontourai/station-contracts/acp`. See the
[setup journey](../guides/acp.md#set-up-an-engine-from-chat).

## Engine account queries

The additive `@kontourai/station-sdk/engine-accounts` entry exposes account,
selected quota and live login queries, explicit login/account-create mutations,
and engine activity queries. Every caller supplies a captured `ApiRequestScope`;
keys partition API base, authority, engine connection and profile.
`engineAccountsQueryOptions` returns the accounts read's options (it takes the same
`{ own }`). `engineAccountUsageQueryOptions` returns the selected quota read's
options. Both let a caller run several reads together. A read the server
refused or failed rejects with `EngineAccountRequestError`, which keeps the HTTP
`status` so a caller can tell a refusal (401, 403) from a failure. Login retries
are disabled and live status polls only while a login is pending. The login
mutation's `start`, `code` and `cancel` actions take an optional `attemptId` (8 to 64
characters of `A-Za-z0-9_-`) naming one attempt: a cancel by id is effective
even before the server has registered the start, and never stops another
attempt on the same account. The mutation returns the server's answer
(`login`, and `attempt`: `yours`, `other` or `none`), and
`useEngineAccountAttemptQuery` reads one attempt's login by its id, so a caller
owns an attempt only on the server's acknowledgement. `fetchEngineAccounts` reads
the accounts once, uncached, for a check made at one moment. A `null` profile
reference is the engine's default account (Claude Code and Codex), whose account
entry also says whether the engine's own command signs it in (`terminalSignIn`) and,
where Station does not sign it in from here, why (`signInUnavailable`: `own-folder`,
`connect-through` or `connection-key`),
and the read carries `allowed.signIn` (optional), whether this caller may start,
answer and cancel it. Each account entry carries its own optional `signInAllowed`
(the default account and a saved profile are admitted by different checks), and
the default account entry an opaque `namespace` for the credential namespace it
signs in under. `useEngineAccountsQuery` takes `{ own }`, a name that gives a reader
its own cache entry, so a screen that acts on what it reads (a sign-in) never
counts an answer another view cached earlier. The read asks for the sign-in
fields (`?fields=sign-in`); an older Station ignores the query, and a Station
answers a client that does not ask with exactly the account shape it had before
those fields existed. Quota refresh runs every minute while the account query is mounted and visible, and can also be requested explicitly. Strict contracts live in
`@kontourai/station-contracts/engine-accounts`. Quota queries strictly parse
optional account/credit/model, Claude spending/breakdown/limit metadata and
response-shape audit fields and bounded hourly allowance history on both
known and unknown quota variants. `useEngineActivityQuery` takes an engine id
string and an optional
credential profile filter: `null` selects the default profile, a string selects
a saved profile, and an omitted filter includes all engine accounts. Older
usage without an account observation remains excluded from profile totals. Consumers must not treat unknown quota as zero
or credit balances as dollars. Window durations come from the provider, rather
than inferring five hours from the primary position.

These exports require a release containing this change; current source presence
is not evidence of npm publication. The Connections guide owns account-viewing,
sign-in, permission and cost-attribution limits.


### Paired-person profile reads

`usePairedDevicesQuery(apiBase?, config?)` accepts `requestScope` and
`requireRequestScope`. Scoped cache keys include API base and authority key;
the HTTP reader checks that captured authority before consuming the response.
With required scope absent, the observer is disabled under an isolated key.
The default poll pauses after HTTP 401/403; explicit retry or Profile-page remount can reauthorize the read. `QueryConfig.refetchIntervalForError` can return `false` to pause polling or a number for an error-specific interval; `undefined` preserves the numeric interval. The Profile page uses this mode for approved person bindings and current
connection projections. This list requires the pairing route's existing access
and does not share another person's usage statistics.


### Station operator usage queries

Usage and provenance consumers can import provider scope, context validation,
and cache-inclusive token helpers from
`@kontourai/station-shared/usage-semantics`. The
[shared leaf](../../packages/shared/src/usage-semantics.ts) owns these bindings;
`usage-fold` re-exports them for existing consumers and retains event accounting
and observation allocation.

For a lazy view, import `useStationUsageQuery` from
`@kontourai/station-sdk/station-usage-query`. The
[owning module](../../packages/sdk/src/query-domains/stationUsage.ts) keeps the
operator query separate from analytics used at startup. The SDK root retains
its existing hook export.

`useStationUsageQuery(scope, config?)` reads the current local instance overview
through `GET /api/analytics/station-usage`. Supply a captured `ApiRequestScope`;
without it, the query stays disabled under an isolated key. Its cache includes
API base and authority key, never credentials. The React-free client export
`fetchStationUsage(apiBase, options?)` is available from
`@kontourai/station-sdk/client` and accepts the same captured request scope.
The returned `StationUsageOverview` contains `stationId` and canonical
`UsageStats` from `@kontourai/station-contracts/usage-stats`.

The hook polls every 30 seconds while enabled and refreshes stale data on mount/focus.
HTTP 401/403 stops polling; explicit retry can reauthorize the read. A consumer
must hide cached data on an error or lost authority, as the Profile operator
panel does. A query key is not an operator grant. The server requires the bound
Station operator (home-possession or owner-device standing) on a personal host; hosted deployments and tenant
workers are refused. Ordinary usage/rescan responses omit the person breakdown.

The [monitoring guide](../guides/monitoring.md#operator-view-of-this-instance)
owns measurement and attribution limits. Source exports require a release
containing this change; source presence is not evidence of npm publication.


### Authorized receipt observers

Lazy receipt views can import `useUsageRollupQuery` from
`@kontourai/station-sdk/usage-rollup-query`, backed by the
[receipt query module](../../packages/sdk/src/query-domains/usageRollup.ts).
The SDK root retains the same hook and fetcher exports.

`useUsageRollupQuery(query, config?)` accepts `requestScope` and
`requireRequestScope`, with the same captured-authority rules as the operator
query. Scoped keys include Station, authority, and the explicit credential-profile
filter; all accounts, the default profile, and a named profile remain distinct.
`UsageRollupQuery` also takes any declared usage `provider`, and local
`connectionId`/`modelConnectionId` filters (with `localOnly`), keyed separately.
The hook and SDK root `fetchUsageRollup` check `usageConnectionFilters` before
sending either connection filter. If support cannot be confirmed, the read fails.
Callers of the explicit-API-base client must check this capability themselves
because older hosts ignore these filters and return unfiltered totals. `projectSlug` (with
`localOnly`) keeps one Project's Sessions, and `groupBy: 'project'` groups by
Project. A host from before December 21, 2026 whose `project-coordination`
preview is off ignores the filter and returns unfiltered totals. Pass a Project's
`groupBy: 'task'` rows to `projectUsageTotals` from
`@kontourai/station-contracts/usage-rollup` for its total and coordinator
share.
The Profile receipt panel requires a scope and clears its page position when
authority changes. HTTP 401/403 pauses default polling; cached rows are hidden
on error or lost authority. `fetchUsageRollup(query, options?)` forwards captured
request options, while the React-free client fetcher preserves HTTP refusal
status as `StationHttpError`. These client controls confer no access.

### Canonical usage export

The [canonical usage-export API](./api.md#export-retained-canonical-usage-observations)
has a separate request/page type in `@kontourai/station-contracts/usage-export`.
The React-free client entry exports `fetchUsageExport(apiBase, query, options)`.
Supply a captured `options.requestScope` and `query.expectedStationId` alongside
the requested `from`, `to`, `scope`, and optional `pageSize`. The transport must
have matching current authority; the client provides no ambient host fallback.
The [client](../../packages/sdk/src/client/usage-export.ts) uses the shared pure
`parseUsageExportPage` contract decoder to validate the schema,
receipt shapes and observation clocks within the selected UTC window,
selected source/window/scope, committed order and page size, with
a 2 MiB response ceiling. It preserves reported currencies, estimates and their
pricing snapshots, repeated receipt restatements, missing measurements and
unknown coverage without folding a page into a total.

For a subsequent page, retain `nextCursor` plus a `query.snapshot` containing
the previous page's `streamEpoch`, `highWater`, and last observation's
`globalSequence` as `afterGlobalSequence`. A cursor requires that snapshot;
changed epoch/watermark or non-advancing observations are refused. These values
are pagination data, never a credential or authorization grant.
Source deletion or scope changes also invalidate queued pages and continuations.
The host must clear its cursor/snapshot and start a new first page after that
refusal; these hooks do not silently replace the requested snapshot. Old opaque
cursors cannot be reused across the source invalidation upgrade.


`useUsageExportQuery(requestScope, query, config?)` is available from the lazy
`@kontourai/station-sdk/usage-export-query` entry. Its key partitions API base,
authority, expected Station, dates, scope, cursor, page size and snapshot.
Missing scope disables dispatch; the hook withholds cached data during
revalidation and on errors, never supplies the preceding key as placeholder
data, and pauses polling on failure. Its explicit `refetch()` rejects on a
refusal or a selection change while waiting instead of returning retained rows
or a replacement page as a successful answer. Hosts must
change the captured scope when current authority changes.

Server export and request-authority controls have executed against mounted
runtime composition with controlled identity fixtures; SDK fetcher and hook
controls provide focused client evidence. These checks do not establish live
source enrollment, deployment, publication or complete synced history.
The separately confirmed receiving-source page endpoint is currently a server
API; these interactive export hooks do not enroll a source, expose its private
credential, or operate a durable synchronization checkpoint.

`useUsageRollupQuery` retains its interactive limits and is not a complete
long-term export. No sync/checkpoint consumer is delivered by this page reader;
#3459/#3460 retain grant, destination credential custody, deletion, restore and
durable-index acceptance. These SDK source exports require a published release
containing them.

### Station Fleet comparison and capacity

The SDK root exports [`checkFleetPlacement(scope, input, signal?)` and
`useRunnerCapacity(scope)`](../../packages/sdk/src/query-domains/fleetPlacement.ts).
Both require an explicit `ApiRequestScope`. Comparison takes a
`FleetPlacementRequest`, verifies the order and identity of the returned
candidates, and rejects an inconsistent recommendation. Use the selected
peer's saved `updatedAt` from `usePeerCredentialsQuery({ requestScope })`.
The optional `requestScope` on the options query also partitions discovery
by authority. A check starts no task.

The capacity hook returns `query` and `update`. Submit
`{ expectedRevision, maxConcurrent, draining }` using the revision the
owner reviewed. A conflict requires refreshing the settings before another
edit. The hook invalidates that Station and caller’s reading on settlement.
Treat a missing route as unavailable. See [the fleet API](api.md#station-fleet-placement).

The [delegation client](../../packages/sdk/src/client/delegations.ts) accepts
`expectedPeerUpdatedAt` on a saved peer dispatch. Pass the revision the
person selected. The sender checks it after resolution. Older senders may
ignore this optional field. For a peer task, use the optional
`DelegatedTaskHandle.activityThreadId` to open the sender’s Activity record.
Keep the receiver’s Session ID separate. To read output, pass the task ID
and saved environment ID to `observeDelegatedTaskEvents` on the sender.

The SDK root exports
[`useFlowFleetAssignments(scope, slug, localProjectId)`](../../packages/sdk/src/query-domains/workItems.ts).
Render `query.data` for that exact Project and caller. Submit an explicit
`FlowFleetAction` with `update.mutate`. The mutation refreshes the list and
claim on settlement. It never retries a send automatically. See the
[assignment actions](api.md#station-fleet-placement).

### Station peer enrollment

The React-free client entry and SDK root export
`canReviewPeerEnrollment(apiBase, options?)`,
`startPeerEnrollment(apiBase, input, options?)`,
`getPeerEnrollment(apiBase, id, options?)`,
`completePeerEnrollment(apiBase, id, options?)`, and
`cancelPeerEnrollment(apiBase, id, options?)`. The
[client owner](../../packages/sdk/src/client/peer-enrollments.ts) always receives
the controlling Station's API base explicitly. `ClientRequestOptions` carries
its captured `requestScope` and optional cancellation signal; the remote
destination belongs only in the enrollment input.

`PeerEnrollmentInput` and secret-free `PeerEnrollment` are owned by
`@kontourai/station-contracts/environment-security`. Start uses a caller-retained
UUID plus `apiBase`, expected `environmentId`, and optional `label`. Reuse the
same UUID and exact intent after a lost acknowledgement; do not create another
request automatically. GET reads local status. Completion explicitly checks
approval and may install the separately granted peer credential on the server.
The sender refuses a self-connection. Enrollment only adds destinations.
The sender checks for an existing entry again when it saves. An explicit operator upsert remains separate.
Cancellation affects local pending enrollment, not receiver revocation.

The [query owner](../../packages/sdk/src/query-domains/peerEnrollments.ts) exports
`usePeerEnrollmentQuery(apiBase, id, requestScope?, config?)` and
`useStartPeerEnrollmentMutation`, `useCompletePeerEnrollmentMutation`, and
`useCancelPeerEnrollmentMutation`, each taking `(apiBase, requestScope?)`.
The detail query's `config.refetchInterval` accepts milliseconds, `false`, or a
React Query callback that reads the current `PeerEnrollment` and chooses when
to poll again.
Query/cache identity includes the controlling base, authority key and enrollment
ID. Mutations do not retry automatically; callers choose how to observe or
reconcile their retained request. A connected result invalidates peer inventory.
Operator authorization continues to work. For a Device, check
`canReviewPeerEnrollment` on the sender. A missing route, an older host's
disabled preview or a refusal returns false. On a personal Station, an eligible
local Device gets `awaiting-owner` with an `ownerReview` containing the decision
ID and a distinct-origin `reviewUrl` (null for a native dialog). The browser
needs its transaction cookie. Poll the same enrollment for the receiver's
match number after the sender approves. Other Device credentials cannot
resume this exchange. These hooks confer no operator or Project grant.

Server proofs and bearers never appear in `PeerEnrollment`. A pending enrollment
can carry the six-digit `matchNumber` for the requester to display. The receiving
Station’s approver must enter it to approve the exact request. Status distinguishes
awaiting-owner, pending, connected, denied, expired, unavailable, identity-changed, failed,
outcome-unknown, persistence-failed and cancelled. Connected means the peer
credential was saved, not that a Project checkout, Agent or execution offer is
ready. See [the connection guide](../guides/connections.md#saved-station-addresses)
for the independent Device and peer choices and current trusted-session limits.

The saved peer inventory, `usePeerCredentialsQuery(config?)` /
`fetchPeerCredentials()` from the
[peer-credential query owner](../../packages/sdk/src/query-domains/peerCredentials.ts),
returns secret-free `PeerCredentialSummary` rows. Each may carry an optional
`readiness: PeerStationReadiness`: how that peer's public handshake last
answered the controlling Station (`online`, `recovering`, `unconfirmed`,
optionally with `reason: 'identity-mismatch'`, or `unreachable`), probed
without its credential. The list answers from the server's stored readiness
without waiting for a probe. It omits an expired or future-dated success
while refreshing in the background. A new peer or older host may omit the
reading too. Treat missing readiness as unknown and poll the list for updates.

On a personal Station sender, rows read with the operator credential also
include `removalRevision`. The SDK root exports
[`useRemovePeerCredentialMutation()`](../../packages/sdk/src/query-domains/peerEnrollments.ts). Pass `{ environmentId, removalRevision,
requestScope }` from the reviewed entry and its original Station. The
mutation never retries or falls back to unconditional removal. Success
refreshes the saved inventory and marks the destination's delegation
options stale. A 409 means the operator must review a fresh entry.

Task-room follow-up handles optionally include `taskRoomReplyDelivery: 'posted' |
'unpublished'`. An unpublished reply can still have an acknowledged provider turn.
Keep the human draft visible. Send exactly the same input again, with the same
`operationId`, to have it posted: no second turn starts. A new `operationId` is a
new reply; the field does not grant authority for one.

### Queued foreground retries

A live retry whose key already names its own waiting inbox entry stays in FIFO
order. Identical known input returns the existing HTTP 202 queue receipt;
different known input returns `client_turn_input_conflict` without another send.
`queueExecutionMessage` returns the queue receipt. Ordinary
`sendExecutionMessage` and `continueExecutionMessage` preserve their accepted
provider-turn return types and throw `ForegroundMessageQueuedError` with
`status: 202`, `outcome: 'queued'` and the original queue `receipt`. Inspect or
withdraw that entry through the inbox APIs instead of resending it. This error
does not supply a provider turn id or report an indeterminate start.

### Keyed orchestration input conflicts

Existing keyed foreground, background, continuation and explicit handoff sends can return HTTP
409 with `code: client_turn_input_conflict` when the key already names different
submitted input. Execution callers receive `ChatHttpError` with that status and
code; no new provider turn is accepted. Resubmit the original input to replay its
result, or use a fresh key for a distinct turn. Legacy records without original
digest proof and older servers cannot enforce this comparison. Key generation
and the separate `/chat` stream ledger are outside this bounded #3567 slice.
See [TurnDeduplicator](../architecture/module-map.md#turndeduplicator) for the
submission digest scope and mixed-version limits.

## Account preferences

The React-free client entry exports `getAccountPreferences(apiBase, options)`
and `patchAccountPreferences(apiBase, patch, options, onlyMissing?)` for
`/api/me/preferences`. Use captured request authority in `options.requestScope`.
The server derives the owner; callers never supply an account or tenant id.
Send the returned `revision` as `If-Match` when replacing
`modelPickerPreferences`; a stale replacement returns 409. Omitted fields stay
unchanged and null resets a field. `interactiveApprovalModes` merges by supported
engine (`codex`, `claude`, `muse`); null removes only that engine's mode. Import
passes `onlyMissing: true` as the fourth argument to fill absent fields under
each backing document's lock. Main and appearance files are updated separately;
a patch spanning them is not one atomic transaction.

These preferences follow one person across devices connected to the same
Station. They grant no execution permissions and do not provide cross-Station
cloud synchronization. See the [settings architecture](../design/settings-architecture.md#account-preferences-and-device-settings).


## Custom appearance

The client barrel exports `getCustomAppearance`, `proposeCustomAppearance`,
`saveCustomAppearance`, `keepCustomAppearanceProposal`,
`dismissCustomAppearanceProposal` and `reportCustomAppearanceRender` over
`/api/me/appearance`. Shapes come from
`@kontourai/station-contracts/custom-appearance`. Reads and proposals are open to Station-control tool requests; saving, keeping,
dismissing and reporting are the person's own steps and answer 403 to agents. Propose, save and keep take the document's `revision`; a
stale one is 409. `useCustomAppearanceQuery(requestScope)` reads the document
(polling every 15 seconds by default) and `useCustomAppearanceMutation` runs
the person's steps and updates that cache. See the
[decision](../decisions/custom-appearance.md).

Appearance studio adds client functions `getCustomAppearanceLibrary`,
`saveCustomAppearanceLibraryTheme`, `updateCustomAppearanceLibraryTheme` and
`removeCustomAppearanceLibraryTheme`. Each takes an explicit API base, input
where applicable and `ClientRequestOptions`. Library hooks
`useCustomAppearanceLibraryQuery(requestScope)` and
`useCustomAppearanceLibraryMutation(requestScope)` use a separate library
revision and authority-partitioned cache. Mutations use `save`, `update` or
`remove`; they refresh that library cache without applying an appearance.
An older host, or one from before December 21, 2026 with the Appearance studio
preview off, returns 404 and the caller must show that the new operation is
unavailable. `useFeaturePreviewsQuery(apiBase, config,
requestScope)` accepts an optional captured authority scope for protected
cross-surface reads and partitions its cache by that authority.

A personal save can select a built-in scene or an embedded background
without the studio's style controls. Pass the existing palette, CSS and
other visual settings to keep them. The host replaces the complete appearance.
A saved null clears the background even on a home that starts in River valley.

Portable files use the contracts helpers `createCustomAppearanceThemePack`
and `parseCustomAppearanceThemePack`: `{format:'station-appearance',version:1,
appearance}` with no owner or proposal metadata. Import validation never
applies a theme. Visual settings and image bounds are documented in the
[appearance API](api.md#custom-appearance).

## Personal layouts

Use `listPersonalLayouts` and `getPersonalLayout` from the client barrel,
or `usePersonalLayoutsQuery` and `usePersonalLayoutQuery` in React. The
[Layout routes](api.md#personal-layouts) resolve the signed-in owner and
check any Project subject. Read the current answer before displaying saved
work. A previous cached result cannot establish access after a refusal.

The prelaunch cutover removes the `@kontourai/station-contracts/personal-board`
and `@kontourai/station-sdk/personal-board` subpaths, the typed dashboard on
`LayoutDefinition`, the client functions `getPersonalBoard`, `proposePersonalBoard`,
`savePersonalBoard` and `dismissPersonalBoardProposal`, and the hooks
`usePersonalBoardQuery`, `useSavePersonalBoardMutation`, `useBoardAttentionQuery`
and `useBoardRecentWorkQuery`. There is no dashboard authoring or validation
API. Treat old `config.dashboard` and `config.dashboardProposal` values as
separate, read-only JSON for [recovery](../user/personal-boards.md).
Tab navigation and plugin pane removal review keep their existing interfaces.

### Engine failure classification

`StationHttpError` and `ChatHttpError` retain an engine failure's `kind` and
`failurePhase` (`refused`, `failed` or `indeterminate`). `retryable` is computed from the closed kind rather than a
server-supplied boolean. For older servers, known diagnostic codes use the
shared mapping; an unknown code without a recognized kind stays unclassified.
A retryable failed turn may already have spent resources. Inspect its outcome
and request another attempt explicitly; this field does not authorize replay.
See [engine-neutral failures](contracts.md#engine-neutral-failures) for kinds,
code mappings, phase semantics and legacy `retriable` compatibility.

### Pull request guide client

`@kontourai/station-sdk/pull-request-review` exports `getPullRequestGuide` and
`writePullRequestGuide`. Both accept `(apiBase, target, options?)` using the
same `PullRequestReviewTarget` and request authority as the review client.
They return `{ enabled: false }` or `{ enabled: true, guide, run,
currentHeadSha, excerptContents }`. Writing starts asynchronous generation;
read again to observe completion. Obsolete guides retain their original SHA
and prose, with excerpts and line notes removed. See the
[pull request guide](../user/pull-request-guides.md) for settings and limits.

`getPullRequestGuideStatus(apiBase, target, options?)` returns only the enabled
state and process-local run status without a forge snapshot.
`writePullRequestGuide` accepts a fourth `{ force?: boolean }` argument; absent
or false reuses a completed guide for the current head.


### Analytics enrollment consent preparation

`performAnalyticsSetup(authority, {kind:"offer", ...})` accepts optional
`operationalConsent:"terminal-outcomes/v1"` and preserves it in the strict
public offer decoder. Omit it for usage-only enrollment. Consent is immutable
for an operation ID and is bound to the receiving candidate, source requester
approval and encrypted credential; rotation cannot expand it. Older strict
servers or SDKs may reject this optional profile, so use matching versions. The
server exports and stores consented terminal outcomes and serves the receiving
[outcome summary route](api.md#query-receiving-terminal-outcomes).
`fetchPrivateOutcomes` checks the `privateOperationalOutcomes` capability before
reading that route. Saved `kind:"outcomes"` definitions select completed,
aborted or failed counts grouped by engine/day; the setup UI offers the explicit
opt-in and Personal Insights renders independent source populations with unknown
coverage. Full consent-to-PostgreSQL/UI execution and installed/native
qualification remain unverified by this source review.

### Private enrolled Insights and saved views

The lazy `@kontourai/station-sdk/private-insights-query` entry exposes the scoped
private usage client and hooks. `usePrivateInsightsInventory(authority)` reads
owned recipient metadata and saved definitions. `usePrivateInsightsResult` takes
recipient ID, date/filter/group query, semantic selection key and bounded polling
interval; it advances index/summary progress without retaining a previous
selection as placeholder data. Principal/API base, recipient, account filters,
dates, group, mode and the view's semantic selection partition its key. Current
host authority is required before dispatch and display. Its `refetch()` rejects
on failure or a selection change, including the waiting caller.

`useSavedAnalyticsViewMutation` creates, updates or deletes definitions under the
captured authority; revisions prevent silent overwrites. Client helpers include
fetch/create/update/delete/export. `usePrivateInsightsSyncWindow` wraps explicit
foreground sync: one or two windows, original-operation recovery, seven-second
pacing between incomplete pages, cancellation, no retry-to-success and a bounded
page budget. It does not turn a persisted pending status into process liveness.

Current `data` is withheld on failure. Only an explicitly retained-copy, still
valid, completed snapshot may appear in the separate `historical` field during
service failure. Known source validation/access refusal invalidates older cached
snapshots across windows/remounts; earlier in-flight successes cannot undo it.
The inventory hook also fences snapshots for an observed inactive slot (including
`restore-required`), and person-level 401/403 inventory refusals fence the scope's
source snapshots. A subsequent service outage cannot revive those older copies.
A newer successful source check is required. UI consumers label historical data
and unknown coverage explicitly, and never treat a saved ID as source authority.
These APIs require matching server/contracts versions. Controlled tests and
browser fixtures do not establish native/installed/release qualification.
## Workspace visual files

`@kontourai/station-sdk/workspace-file-preview` exports
`readProjectWorkspaceVisualFile(apiBase, projectSlug, path, options?, thread?)`.
Pass the render-captured request scope and abort signal in `options`. The
read-only POST returns a validated HTML page, plus the isolated frame origin
for a browser on the Station host, or a bounded raster preview. `thread` selects an authorized Session workspace;
verified Git worktrees of that repository are also eligible. The returned bytes
are display data, not permission to navigate to a host filesystem URL. A failed
read throws `WorkspaceVisualFileError` with `status` and a `reason`
(`WorkspaceVisualFileUnavailableReason`): the server's refusal, `unauthorized`,
`server-error` or `unavailable`. Branch on `reason`, not the message.

## Walkthroughs

The React-free `@kontourai/station-sdk/client` exports `importWalkthrough`,
`getWalkthroughImport`, `listWalkthroughs`, `getWalkthrough`,
`getWalkthroughFrame`, and `walkthroughFramePath`. They take an explicit API
base and Project slug. Import takes a Blob, plain filename, UUID request id and
optional request options; it returns the operation after upload admission.
Import defaults to a two-hour upload timeout; `timeoutMs` can override it.
The server also enforces a 60-second receive-idle deadline.
Follow status separately until `outcome` is present. Reuse an id only to
observe that upload; use a new id to retry a refused import or upload new bytes.
Reads return bounded pages, a contract-validated manifest, or bounded JPEG bytes.
These calls retain normal Station authentication and Project authorization.

The [runtime composition](../../src-server/runtime/bootstrap/local-media-runtime.ts)
shares concrete acquisition/transcription instances on a personal Station; a
hosted Station does not serve these calls. Calls require the default-off
Walkthroughs Feature Preview; enable it in Settings → Advanced → Feature previews.
Off responses throw `StationHttpError` with `code:'feature_preview_disabled'`,
`previewId` and `settingsPath`, also preserved by the MCP tools. See the
[Walkthrough guide](../guides/walkthroughs.md). Missing tools are typed terminal
unavailability, never empty transcript success. The CLI and Station-control MCP
use these same fetchers.

### Task review threads

For a published answer in a guest browser, use the
[shared answer comments client](#shared-answer-comments).

`taskCodeReviewQueryKey(scope, projectId, taskId, taskCreatedAt)`,
`useTaskCodeReviewQuery(scope, projectId, taskId, taskCreatedAt, enabled)` and
`useRequestTaskCodeReviewMutation(scope, projectId, taskId, taskCreatedAt)`
are exported from the SDK root and query barrel. They call the
[Task code-review API](api.md#independent-code-review) using the supplied
authority scope. Keys include the API base, authority, Project ID and Task
incarnation. A failed read hides cached protected data; 404 explains that the
host or preview does not support this surface. The query refreshes every four
seconds only while returned requests are running, and stops after a read error.
Disable it when its view is hidden.

The mutation submits `TaskCodeReviewRequest` with retries disabled and
invalidates that exact query after settlement. The caller retains the original
Project ID/creation time, request ID and commit pair across uncertain transport
outcomes; explicit retry reuses those values. A replacement Project cannot
inherit that saved intent. A completed request is not a passed gate.

The SDK root and query barrel export `fetchTaskReview(taskId)`,
`taskReviewQueryKey(taskId)` and `useTaskReviewQuery(taskId, {poll})` for the
[Task review API](api.md#task-review-threads). `poll` defaults to false. Enable
it only while the Review tab is visible: the query polls every three seconds
while any returned thread has base state `sent`, then stops when delivery is
answered/resolved or the list query enters an error state. A person's follow-up
on a Sent thread leaves delivery in flight. Browser background polling is
disabled. The list returns item metadata, counts and `TaskReviewThreadSummary` entries,
without artifact text or full event arrays. Available entries expose `status`,
`state`, `eventCount`, `openingEvent`, optional `lastDeliveryEvent`, `lastEvent`
and anchor data. Summary event bodies are capped at
`TASK_REVIEW_OPENING_PREVIEW_CHARS` (500 UTF-16 code units), exported by both
SDK barrels; detail provides full text. Use `openingEvent.body`/author/createdAt
for the card preview and `lastDeliveryEvent` for the latest delivery, even when
`lastEvent` is a person reply or resolve. Render `status:'unavailable'`
as an unavailable card; it has no invented base state or history and does not
contribute to aggregate counts. Its optional `artifact` identifies the item on
which to render that state. The list's optional `authors` projection supplies
person and agent display labels without People-management scope or transcript
reads; missing identity facts use the UI's generic label.

`fetchTaskReviewItem(taskId, kind, id)` and
`useTaskReviewItemQuery(taskId, kind, id, options)` read one selected item through
`GET .../review/items/:kind/:id`; pass the list's opaque `item.id`, including
JSON tuple IDs for answers. The item query never polls. Its independent key is
`taskReviewItemQueryKey(taskId, kind, id, revision?)`; pass
`options.revision: item.artifact.revision` to refresh mutable content when list
metadata observes a new revision. Text exceeding 1,048,576 UTF-8 bytes or UTF-16
code units is refused, never truncated.

`fetchTaskReviewThread(taskId, threadId, signal?)` and
`useTaskReviewThreadQuery(taskId, threadId, options)` fetch `{thread}` with full
events from `GET .../review/threads/:threadId`. Enable the hook when a card is
expanded, passing `options.eventCount` and `options.revision` from its available
summary (`currentRevision`). Its key is
`taskReviewThreadQueryKey(taskId, threadId, eventCount?, revision?)`; it never
polls. A changed summary count or revision fetches fresh detail. A corrupt
thread's detail request fails with 503 while healthy cards remain available.

`useCreateReviewThreadMutation(taskId)` takes the contract's
`TaskReviewCreateThreadRequest`. `useReplyReviewThreadMutation(taskId)`,
`useResolveReviewThreadMutation(taskId)` and
`useReopenReviewThreadMutation(taskId)` take the corresponding request plus
`threadId`. Every mutation requires a stable caller-issued `operationId`,
returns `{thread}` and invalidates both the Task's list and thread-detail queries. Refusals throw
`StationHttpError` with the HTTP status and refusal code; malformed or non-JSON
responses also throw `StationHttpError`, preserving the HTTP status. The SDK re-exports
these request types, `TaskReviewThreadSummary`, `TaskReviewThreadView` and `TaskReviewView` from the
[review contract](../../packages/contracts/src/task-review.ts).

`useCaptureToTaskMutation(taskId)` takes `TaskReviewCreateCaptureRequest` with
`sourceKind:'browser'`, `sourceSessionId`, optional `label` and a stable
`operationId`. It requires `orchestration:operate`, returns `{capture}` and
invalidates the Task review query.
`fetchTaskCaptureSessions(taskId, signal?)` and
`useTaskCaptureSessionsQuery(taskId, options?)` supply live, view-authorized
Browser sessions for the picker. `fetchTaskCaptureContent(taskId, captureId,
signal?)` returns an image `Blob`; callers own any object URL they create and
must revoke it. Content stays Task-scoped, uses authenticated fetch and throws
`StationHttpError` on refusals. These functions and `TaskCapture`,
`TaskReviewCreateCaptureRequest` and `TaskCaptureBrowserSession` are exported
from both the root and query barrels.

For Task-bound Browser clips, `fetchTaskWalkthroughPage(taskId, requestScope,
cursor?, signal?)` reads at most five validated manifests. `useTaskWalkthroughsQuery`
accepts `{requestScope, taskCreatedAt}` and exposes additional pages on request.
`useTaskWalkthroughVideoQuery(taskId, clip, scope)` reads one bounded video;
mount it only for an open player. The hooks partition by Station, authority and
Task incarnation, and remove the video's cached bytes after the player unmounts.
Pass the captured `ApiRequestScope`; the SDK checks it against the active
credential on request and body reads. Callers own and must revoke object URLs.
These are Task Review reads, separate from the Project import fetchers above.

`useSendReviewThreadsMutation(taskId)` takes the shared `TaskReviewSendRequest`
`{threadIds, operationId, mode}`, where `mode` is `send` or `send-and-resolve`. It returns `{deliveryKey, status,
threads, reason?}` and invalidates the review list and thread detail queries.
`unconfirmed` carries "Send unconfirmed" for uncertain inbox evidence, including
dismissed unconfirmed entries and missing keys after retention. Only a refused
entry or one withdrawn while queued is recorded failed on retry and reopens
Sent; use a new operation id to send again. For uncertain delivery, explicitly
reply to set `pendingFollowUp` before sending a fresh follow-up. The second mode resolves only after
queue acceptance. Retry with the same operation id, selection and mode to avoid
another send; changing the mode on that same operation is a conflict. Only the recorded
lead owner may send until multiplayer is supported. Older replies are omitted from oversized messages while preserving the opening
and latest comments with an omitted count. Only selections whose minimal content
cannot fit fail with `message-too-large` before Sent; select fewer threads.

`useCaptureToTaskMutation(taskId)` takes `TaskReviewCreateCaptureRequest` with
`sourceKind:'browser'`, `sourceSessionId`, optional `label` and a stable
`operationId`. It requires `orchestration:operate`, returns `{capture}` and
invalidates the Task review query.
`fetchTaskCaptureSessions(taskId, signal?)` and
`useTaskCaptureSessionsQuery(taskId, options?)` supply live, view-authorized
Browser sessions for the picker. `fetchTaskCaptureContent(taskId, captureId,
signal?)` returns an image `Blob`; callers own any object URL they create and
must revoke it. Content stays Task-scoped, uses authenticated fetch and throws
`StationHttpError` on refusals. These functions and `TaskCapture`,
`TaskReviewCreateCaptureRequest` and `TaskCaptureBrowserSession` are exported
from both the root and query barrels.

### Private terminal outcomes

The private Insights client exports `fetchPrivateOutcomes(scope, recipientId,
{ from, to, groupBy }, signal)` and its principal-scoped
`usePrivateOutcomesResult(scope, recipientId, query, selection)` hook through the
existing private Insights query surface. The reader checks
`privateOperationalOutcomes` with `hasCapability` and provides an explicit host
update remedy when absent, then validates source identity and the bounded summary.
The hook hides cached outcome rows during refresh, errors, lost principal authority
and source validation denial; stale or revoked data is not retained for display.
Source inventory includes optional `operationalConsent` from the source intent.
These APIs report private retained observations and do not join product telemetry.

### Private analytics storage preparation

`useAnalyticsSetupMutation` accepts
`{kind:'storage-preparation', recipientId, requestId}` and returns secret-free
`storagePreparation` review metadata. It uses the captured person request scope.
The Companion operator surface uses
`useTelemetryPrivateUsagePreparationQuery(apiBase, requestId, config)` and
`usePrepareTelemetryPrivateUsageMutation(apiBase, options)` with captured operator
scope. The mutation accepts only the reviewed request ID and fingerprint.
Queries partition by authority and retain no prior review while refreshing.
A 404 means unsupported host or unavailable/expired request; request again and
consider updating the host. No operator or private-vault credential is returned.
See [the source journey](../guides/monitoring.md#connect-a-personal-source-in-insights)
for expiry, source/Device revalidation and remaining qualification limits.

### Automation operator surface

`@kontourai/station-sdk/client` has one function per
`AUTOMATION_OPERATOR_SURFACE` verb (#4513): `listAutomationDeliveries(apiBase,
{ limit? })`, `listAutomationEpisodes`, `retryAutomationEpisode(apiBase,
{ ruleId, episodeId })`, `answerAutomationStep(apiBase, { runId, waitId, choiceId })`
(#5869; `waitId` is the open question's, from the Task read's
`automation.steps.question.waitId`; `useAnswerAutomationStep()` is its
mutation hook and refreshes the Automation lists and Task reads), `listAutomationSources`, `createAutomationSource`,
`enableAutomationSource(apiBase, id, expectedFingerprint)`,
`disableAutomationSource`, `deleteAutomationSource`, `listAutomationRules`,
`createAutomationRule`, `updateAutomationRule(apiBase, id, { ...rule,
expectedFingerprint })`, `enableAutomationRule(apiBase, id,
expectedFingerprint)`, `disableAutomationRule`, `deleteAutomationRule` and
`resetAutomationPollStream(apiBase, { sourceId, stream })` (#5869: starts a
stopped `issue` or `pull_request` stream again from now;
`useResetAutomationPollStream()` is its mutation hook and refreshes the
Automation lists). Each accepts `ClientRequestOptions`. A rule's `action.projectId` and a grant's
`projectId` may be a Project's id or slug; the returned rule carries the id.

A `post-to-thread` rule can write only to the Station owner's chats.
`listAutomationRules` can return `chatRefusals` keyed by rule ID. The codes
are `chat-missing`, `chat-not-owners` and `chat-unknown`. Creating, changing
or enabling a rule for such a chat returns 409. You can still disable it.

`listAutomationDeliveries` returns `AutomationDeliveryPage` with `deliveries`
and `polls`, including partial coverage and source failures. A delivery's
`outcome` is `stopped` when a person stopped the turn it started; the
client does not validate outcomes, so an older client lists the value as is. Each delivery may
carry `decisions`: one `AutomationRuleDecision` per matched `observe` or `live`
rule with its mode, outcome (`would-start`, `suppressed` with a reason, or
`intent-retained`) and a bounded action snapshot. `listAutomationRules` and
`listAutomationSources` return the `configurationFingerprint` the enable and
update functions name. Rule functions take `AutomationDispatchRuleInput`
(`dispatch-task` only); sources are disabled `github-poll` sources
(`AutomationPollSourceInput`).

Use the local Project ID for an assigned
[team rule](../user/automations.md#assign-recurring-triage-to-a-team).
The optional `teamRuns` map on the rule list gives current names and limits
by rule ID. All calls need management access. For a stepped rule with
`action.responsibility`, only the assigned reviewer can answer from a
current direct deployment session. The operator must make every other
change in person. Everything except the disable and
delete functions needs the **GitHub automation observations** setting in
Settings → Agent runs.
A `StationHttpError` preserves the server's code: `setting_disabled` (or
`feature_preview_disabled` from an older Station) with its Settings link, `automation_not_found` for a missing rule, source or
episode, `operator_required`, or a retry refusal such as `not-exhausted`. Any
other 404 (an older host) reports the unsupported capability. See
[Operator surface](../design/automations.md#operator-surface).

### Personal conversation resolution and turn directory

`getConversationWorkState` and `setConversationWorkState` in the SDK client
read or change explicit personal settlement (Open and Settled inbox, formerly the
`conversation-resolution` Feature Preview). State is separate from turn
completion and dismissal. Reads return `null` on a 404 (an unsupported host, or
an older one with the preview off); mutations preserve a refusal with an
update/preview remedy. Requests accept `ClientRequestOptions`
for authority and cancellation. `ConversationWorkState.hidden` lists hidden
third-party Sessions by thread id and is absent from a host that cannot hide
them; `setConversationInboxHidden` hides or unhides one for the caller.
When `ConversationWorkState.snoozes` is present, the third argument of
`setConversationWorkState` can also be `{snoozeUntil, expectedRevision, snapshot}`.
Pass a future time in epoch milliseconds within 30 days, or `null` to wake.
Send the last `snoozeSnapshot` as `snapshot` and the chat's revision as
`expectedRevision`, defaulting to zero for a missing entry. On 409, refresh and use the newer state.
`ConversationWorkState.autoSettled` is, per chat, when the host settled it
because its pull requests merged (Settle when merged, part of the
`pullRequestAgentFeedback` setting); that settlement stands while the value
equals the chat's `settled` time. It is absent with it off.

Before previewing messages or appending quotes to a draft, check
`canQuoteConversations(apiBase, ids, destination, options?)`. A true result
confirms the personal scope of those chats without granting access.

When `ConversationWorkState.canReview` is true, the personal owner can
call `reviewConversationWork(apiBase, ids, checks, options?)` for one to
ten private chats. Supply `currentChat` (or null), `requirePullRequest`
and `requireWorktree`. Each result carries either a skip reason or a
revision and the counts of verified merges and removals. After confirmation
call `changeReviewedConversation(apiBase, id, { settled: true, review: checks, revision }, options?)`
once per eligible chat. Its returned timestamp is the `undoAt` for a
conditional `{ settled: false, undoAt }` change. On conflict, review again.
An unconfirmed write needs a refreshed Inbox before another decision.

`getConversationTurnDirectory` reads paginated, indexed turn metadata from the
existing Session digest; it returns `null` when that host route is
unavailable. It fetches no transcript bodies. The UI's history
owner loads bounded body pages only after a turn is selected.

## Project Library

`@kontourai/station-sdk/project-library` exports `useProjectLibraryQuery`,
`useUploadProjectLibraryFileMutation`, `useDeleteProjectLibraryFileMutation`,
`downloadProjectLibraryContent` and `readProjectLibraryCapability`. Query keys
carry the Station and authority; pass the host request scope, and an
`isCurrent` check when the connection can change. A malformed entry is
withheld and the page reads as `partial`. Gate on `readProjectLibraryCapability`
(the `projectLibrary` flag). A hosted Station leaves the Library unmounted.

## Reviewed Project context and learning

`@kontourai/station-sdk/client/project-working-configuration` exposes bounded
repository discovery and exact-revision apply. Pass the current host request
scope and immutable Project identity. A 404/501 is unavailable/update guidance;
an older host's preview refusal does not enable the feature. Working configuration
needs no preview on current personal hosts. Apply saves defaults only.

`@kontourai/station-sdk/client/learning-review` exports
`fetchProjectLearning`, `fetchProjectLearningDetail`, `prepareProjectLearningSource`,
`proposeProjectLearning` and `applyProjectLearningIntent`. Before proposing,
prepare the source and review the available result. Pass its `ref` as
`expectedSourceRef` with the original selection. This field is now required
for Task lessons as well as rated responses. Every options object carries `requestScope`
and `projectId`; the latter is a currentness precondition. The response parser
keeps stage gaps distinct and requires exact receipt references.
On an approved or rejected decision, `fetchProjectLearningDetail` can return
the operator’s recorded `projection.decision.value.rationale`. Older hosts may
omit it. The list, comparison, mutation and published lesson responses omit
this private text.

Set `publishToProject: true` on both the standing Task proposal and the
activation intent for member publication. Omit it on both for operator-only
guidance. Use `fetchPublishedLessons(apiBase, slug, undefined, options)` to
list readable revisions. Pass a returned `ref` in place of `undefined` to
open it. Only `selected` contains the lesson body. A changed Project, duplicate
lesson ID or selection that differs from the requested reference or the
returned title and revision fails the read.
`usePublishedLessonsQuery(slug, projectId, authority, selected?)` rechecks on
mount, focus and every 30 seconds while active. It clears the result after a
failed read and sets zero inactive retention. Readers sharing the same
Station, authority and Project in one query client also drop withdrawn
revisions and clear their lessons on an access refusal.

`@kontourai/station-sdk/learning-review-query` exposes the corresponding
Project index, detail, proposal and intent hooks. Query identity includes host
base, authority key, immutable Project, slug, learning id and comparison id.
The selected operator detail rechecks access on opening and sets zero
inactive cache retention. While checking, the panel hides the decision reason.
Changed authority or a reused slug cannot display or mutate an older Project's
cached learning. Classified parent/evidence/source read refusal clears protected
scope queries, closes an open inspector or copied proposal, and requires a fresh
authoritative read before reopening. An initial unsupported-host read preserves
its update guidance. Mutations route to the Knowledge Kit owner and retain its
revision conflict/unsupported/unavailable result. A transport success does not
establish activation or an observed effect.

See [bounded agent work](../guides/agent-efficiency.md) for the mounted operator
flow and the separate setup, provider and release boundaries.

### Station release notes

`@kontourai/station-sdk/release-notes-query` exports
`useStationReleaseNotesQuery(version, nativeApp, enabled?)` and
`useStationReleaseHistoryQuery(enabled?)`. They read public GitHub Releases
without Station credentials, using the host’s QueryClient. An exact-version
404 returns `null`; transport and response failures remain errors for retry.
Native app Nightlies use the cohort’s `desktop-v<version>` changelog releases; other versions
use `v<version>`. History includes versioned entries from the latest 100
GitHub releases, with `STATION_RELEASE_HISTORY_URL` for older entries. Release
prose never authorizes an update.

## Database storage report

The Settings diagnostics client uses `useStorageReportQuery(apiBase, enabled)`
from `@kontourai/station-sdk/storage-report`. Enable the query only when the
operator opens the report and the answering Station offers the enabled
preview. The shared data shape lives in
`@kontourai/station-contracts/system-status`. See the
[API reference](api.md#database-storage-report).

## Engine account allowance

Engine account usage windows may report `scope: 'account'` when the provider
identifies a whole-account allowance. An omitted scope makes no account-wide
claim. The SDK requests this field with `fields=window-scope` so older clients
can keep reading the unextended account usage response.
The engine accounts query exposes the provider allowance notice and receipt
state on eligible account rows. `useProviderAllowanceMutation(scope)` submits a
single account's accepted notice revision or withdraws it with `null`. It uses
the captured host authority and the server requires the operator to make this
choice. See [Engine accounts and usage](api.md#engine-accounts-and-usage).


## Live engine mode

`setSessionEngineMode` from `@kontourai/station-sdk/client` (or its own
`@kontourai/station-sdk/client/session-engine-mode` subpath, to load it on use)
applies an advertised
mode to an idle session. Pass the exact session ID and capture the owning
Station’s request scope. The result distinguishes an applied mode, a refusal,
an indeterminate response, and an unavailable route on an older Station.
When Station recognizes the route but the session is unavailable, the SDK
returns a refusal with reason `session-unavailable`.
