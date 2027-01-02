# Station API Documentation

On a personal Station, a device's scope limits what it may do. Station
also checks who is using it. A member can reach only the
[listed routes](../../src-server/runtime/bootstrap/account-bound-device-gate.ts)
for members and public addresses. Other routes return 403
`station_owner_only` before the handler runs. Account-bound devices and
personal tokens have further limits. A Project role does not open a
Station owner route.

## Project display metadata

Operator Project list and detail reads, and create and update responses,
include `repositoryDisplay` from the
manifest's primary Git resource, or acquisition metadata when no manifest exists.
Detected repository artwork is `derivedIcon` (at most 12 KiB before base64), not
saved `icon`. Clearing `icon` through the update route saves `iconDisabled: true`;
choosing an explicit icon clears that flag. Member views omit detected artwork
and repository metadata.

## Paired Station conversation tunnel

On a personal host,
`GET /api/environments/peers/:id/chat-connection` returns `{success:true,data}`
containing version 1, verified `environmentId`, `stationName`, `principalNamespace`,
receiver `delegationLocalConversationV1` and the source `read`/`operate`/locality
ceiling. It contains no credentials. Public capability `peerChatTunnelV1` advertises
this source protocol; missing receiver support does not enable a polling fallback.

`/api/environments/peers/:id/chat-api/<receiver path>` admits only the exact
methods, bounded queries and bodies in the [policy](../../src-server/routes/environments/peer-chat-policy.ts).
Families include chat/continue, commands/receipts, open/event-window/live events,
inbox/delivery lookup, requests/content, checkpoints, usage, projected catalogs
and attachment staging/media. The exact `GET /api/settings/managed-policy` reads
the receiver's approval-policy summary; settings writes remain denied.
Command discriminants are `interruptTurn`,
`steerTurn`, `steerTurnOnce`, `inspectSteerInput`, `respondToRequest`, `stopSession`
and `discardDraft`. Arbitrary session mutations and onward remote execution are
denied. Foreground targets must explicitly select the current receiver; its
continue/inbox locality guard also checks saved/default execution state.

The source authenticates its current owner Device/operator, rechecks the preview
and saved peer grant, verifies R's identity and forwards only its saved delegation
credential. The chat bridge grants no setup privileges. The separate **Local
task connections** preview lets eligible local sign-ins request a reviewed
enrollment. Direct credential administration requires the operator.
SSE uses streaming byte forwarding, abort/backpressure and idle revocation checks;
revocation closes the connection rather than emitting a synthetic auth event.
Attachment uploads authenticate S normally and carry the separate receiver upload
grant in the staging header; media responses retain bounded binary bytes.

R's 401/403 refusal becomes source-authored HTTP **424** with a version-1
[refusal observation](../../packages/contracts/src/peer-chat.ts): target environment,
`failureAuthority:'target'`, `remoteStatus`, `disposition:'refused-before-dispatch'`
and the original mutation key when applicable. Only a verified source envelope
bound to that target/key proves definite non-delivery. Raw upstream errors remain
relayed, without source authority; loss/unknown outcomes stay uncertain. Source
401 still means reconnect to S. See the [threat model](../security/remote-access-threat-model.md#owner-device-standing-2026-11-02)
and [connection design](../design/station-connection.md) for limits and evidence.

### Continue a conversation on a paired Station

`POST /api/environments/peers/:id/conversation-handoffs` takes
`{idempotencyKey, conversationId, targetAgent, projectSlug?, checkpointDigest?}`
(`PeerConversationHandoffRequestV1`). Admission matches the tunnel: an owner
Device or the operator on a personal host, never an agent; a hosted Station
answers **404**. The source reads the
conversation's text history with the caller's own authority (the lineage and
projection an Agent/engine handoff seeds from), bounds it to 400 messages and
512 KB, newest first, cutting a message over 64 KB with a marker, and sends it
with the saved peer credential to the receiver's
`POST /agents/:slug/conversation-imports` (`ConversationImportRequestV1`). The
bounds count JSON-encoded bytes, and the sender refuses (**413**) an encoded
request over 768 KB rather than send it. The receiver accepts only an
authenticated paired Station (**403** otherwise), names it from that credential,
and saves the history as a fork context on a new conversation for the same
Agent, in one of its own Projects. Its answer reports the counts it saved. Answers: **200** `PeerConversationHandoffReceiptV1`
(no turn has run); **409** before sending (the receiver lacks
`conversationStationHandoff`, nothing to carry, identity unconfirmed); **424**
`peer_conversation_handoff_refused` when the receiver definitely refused, any
4xx carrying its Station envelope, middleware refusals included (its text is
not relayed), with `peer_conversation_handoff_access_refused` for its 401/403
and `peer_conversation_handoff_pairing_required` when it reaches the receiver
with a person's device credential rather than a Station pairing. A receiver
failure after the save began answers **500** `outcome:'indeterminate'`, so the
same key is retried; **409** when this Station cannot read or hand off its own chat; **502** with `outcome:'indeterminate'` once sent without a
confirmed answer. A same-key retry returns the same conversation with
`idempotent:true`. The client sends the first turn through the tunnel's `chat`
leaf to the returned conversation. Both Stations advertise the
`conversationStationHandoff` capability; hosted deployments withdraw it.

The sender checks the public handshake without sending the peer credential.
A **409** with `conversation_handoff_predecessor_busy` means the source has
unsettled work or changed during the destination check. Wait for the turn to
finish, then retry with the same key. This refusal cannot resolve a previous
unconfirmed import. The destination starts a new Session on the next turn.
No running provider process, checkout or credentials move.

To review a patch, send the same selection with `reviewKey` in place of
`idempotencyKey` and omit `checkpointDigest`. This returns `data: { digest, patch }` for the last
completed turn without importing anything. Review the text before sharing.
Use that key as `idempotencyKey` and that digest as `checkpointDigest` to send.
The receiver must advertise `conversationStationCheckpoint` and return the
matching digest. It saves the patch as quoted context, never applying it.
If the source changed, a retry looks up the original receipt without sending
new text. Keep the original key and digest until the outcome is known.

## Session Goals

`GET /api/orchestration/sessions/:threadId/goal` reads the exact live Session's
capability and observed Goal. It uses Session read authority and never starts
or resumes an engine. A missing live engine is unavailable; an adapter without
Goal support is unsupported. Responses are private and no-store, with current
authority checked after provider I/O.

`POST` to the same path accepts one strict command:
`{operation:'set', objective, tokenBudget:number|null}`, `{operation:'pause'}`,
or `{operation:'clear'}`. It requires an authenticated person with
`orchestration:operate`. Setting a Goal requires permission to change
the Session. Permission to end work there suffices to pause or clear it.
Agent callers are
refused. The objective is nonblank and at most 4,000 characters; a non-null
budget is a positive safe integer. No native thread or implementation identity
comes from the request.

The first Codex implementation saves objectives paused and preserves native
accounting when the engine does. It does not advertise activation/resume.
A Muse Session on `muse serve` advertises `read`, `pause` and `clear` only:
Muse's `goal/set` and `goal/resume` start a goal turn outside Station's turn
admission. Its capability declares `tokenBudget: 'unsupported'`, and its Goal
omits `tokenBudget`, `tokensUsed` and `timeUsedSeconds`; an absent figure is
unreported, never zero. After a Station restart its Goal reads unavailable
until Muse states it again.
Results distinguish applied, refused, unsupported and indeterminate. A timeout
after invocation is indeterminate; pending native acknowledgement blocks another
mutation. Refresh is observation, not permission to retry an uncertain write.
Goal completion never mutates Task or workflow status.

## Engine continuity and rewind

`GET /api/orchestration/sessions/:threadId/continuity` reads what the live
Session's engine declared it can do natively (`{ live, rewind, fork }`), under
Session read authority and the orchestration read scope; it never starts an
engine. `POST /api/orchestration/sessions/:threadId/rewind` with
`{ turnId }` rewinds that engine's context in place to before the turn. It
requires the current request principal with Session mutation authority and
the orchestration operate scope, and answers a typed `SessionRewindOutcome`.
The transcript is never edited. See
[session API](session-api.md#engine-continuity-and-rewind-sessionsthreadidcontinuity-rewind).

## Worktree output settlement

### Kept Project worktrees

`GET /api/projects/:slug/worktrees` uses Project and Session read authority.
A paired device needs `orchestration:read`. A signed-in Project member can
read their chat worktrees on an account-bound device. Agents and Station
Control callers receive a 404. The response contains `success` and `data`.
The data fields are `kept`, `unrecorded`, `repositories`, `inventoryLimited`,
and optional `unrecordedLimited`. For a member, `path` in both `kept` and
`repositories` contains only the folder name. `unrecorded` is empty.

- `kept` contains `conversationId`, `title`, `branch`, `path`,
  `lastActivityAt`, `turnRunning`, `folderState`, `discardPending`, and
  `canDiscard`. `cleanupPreservedReason` can be `submodules`, `unsafe-config`,
  `status-unavailable`, `unsaved-work`, `unfinished-operation`,
  `other-branch`, or `agent-failed` when cleanup preserved the worktree. With `unsaved-work`,
  `cleanupUnsaved` counts the `files` and `commits` that are saved nowhere
  else. `ignored` says how many of the files Git ignores, and `names` has one
  file. `buildFolders` names folders such as `dist` that hold only what a build
  made; they aren't in `files`.
  `canDiscard` reflects the caller's authority to end work in that Session
  and operate scope. Account-bound devices have read access to this view.
  The folder state is `present`, `missing`, `unread`, or
  `not-checked` when Station reached the Git listing cap or could not find
  the recorded repository. A permissions error verifying a registered
  folder yields `unread`.
  It is newest first. Stopped Sessions still appear while their worktrees are
  kept. The 1,024-chat limit uses the Project recorded when the worktree first
  started. Task-owned and settled worktrees are excluded.
- `unrecorded` contains `path`, `folderName`, and a nullable `branch` and
  `removeCommand`. Only the owner of a personal Station receives these rows.
  Station excludes the main checkout, Project folders and their nested
  checkouts, checkouts containing a chat's recorded working folder or the
  working folder configured on an unstarted Task, and
  checkouts containing the Station home or process working folder. It also
  excludes names used for reviews or provisioned worktrees. Both command
  paths must use only letters, combining marks, decimal digits, spaces,
  `. _ + @ , = ~ : / -`, or backslashes on Windows. On Windows, the command
  uses double quotes, adds a dot after a trailing backslash, and is
  unavailable for UNC paths. Other unsafe paths also omit the command.
- `repositories` gives each checked repository's `path`, `truncated` flag,
  and `unread` flag. Station checks up to 256 Git entries per repository. One
  failed repository read leaves its affected rows unreadable and the rest visible.
- `inventoryLimited` marks an incomplete kept list. When present,
  `unrecordedLimited` means Station withheld other linked checkouts because
  it could not check all protected folders.

Use the Session settlement route to inspect or discard a recorded worktree.
Each list caller can wait up to eight seconds, after which the route returns
503. Worktree path probes have a two-second deadline and are reused while
outstanding. These probes share two filesystem slots with the size reader.

`GET /api/projects/:slug/worktrees/sizes` has the same person-only Project
and Session read checks. It
returns cached results and queues only visible, verified kept folders.
The response is
`{success: true, data: {sizes: [{conversationId, size}], complete}}`.
`size` is `measured` with `bytes` and `measuredAt`, `partial` with
`atLeastBytes` and `stoppedBy` (`time`, `entries`, `other-device`, `changed`,
`links-changed`, `link-limit`, or `directory-limit`), `unreadable`, or
`not-measured` with a `reason` of `queued`, `turn-running`, `settling`, or `busy`.
Every visible present or unread folder has an answer. A folder whose
verification could not complete is `busy` unless it already has queued work
waiting for the shared budget. `settling` means an earlier filesystem call
is still outstanding. A person-triggered `?retry=1` rechecks partial,
unreadable and busy results and can restart an idle measurement.
`complete` is false while a reported folder is queued. The list read has
five seconds and returns the same 503 as the list route when it fails.
The size request can reuse a recent Git listing for the same worktrees.
It checks chat access and the checkout paths again before queuing measurements.
The request does not wait for the size reader.

### Session worktree settlement

`GET /api/orchestration/sessions/:threadId/worktree-settlement` uses Session
read authority and the orchestration read scope. The response data contains
a [`WorktreeOutputSettlement`](../../packages/contracts/src/workspace-isolation.ts)
or `null`. It also contains `worktree` with `path`, `branch`, `baseRef`, and
`createdAt`, or `null` if the conversation has no worktree of its own.
After a Session's end removed the worktree, `evidence.branchesLeft` lists each
`branch` that stayed, how many `commits` it has over the base branch, and when
its newest one was made (`at`).
A person can request `?changes=<branch>` for one of them. The response data is
then `baseBranch` and `diff`, the patch against the point where the branch left
the base. It is a 404 for any other branch and when Station can't compare, and a
413 when the patch is over 4 MiB. Submodules aren't in it.
When the Session's end left an undecided worktree in place, `preserved` gives
the same `reason` and, for `unsaved-work`, the same numbers (`unsaved`).

A person can request `?inspect=1` while the worktree is open to a decision.
This adds `data.inspection` (`WorktreeDiscardInspection`). The state
`folder-not-worktree` means something other than the chat's worktree is there.
It gives the branch head (or `null`), the kind of path, and whether an unfinished
discard likely left it there. Older hosts can return `left-behind` or
`different-checkout`. Other states are `missing`, `unreadable`, and `present`.

A `present` inspection has `head`, `uncommittedChanges`, and `ignoredFiles`.
Its `unsaved` says what a discard loses for good, with up to 50 file `names`.
It is absent when Station can't tell.
It also has `commitsNotOnBase`, `baseBranch`, `turnRunning`, and
`branchCheckedOutElsewhere`. A branch with new commits and no comparable base
has `commitsNotOnBase: null`. The plain read uses only Station's records.
Station runs Git for inspection, one read at a time for a Session. When Git
holds submodule data for the worktree, inspection returns
`containsSubmodules: true` and a server-authored `blockedDetail`.
A running turn or a branch checked out elsewhere also has a `blockedDetail`. When the folder itself is gone,
`missing` includes `folderMissing: true` and the branch `head` if available.
Use that head as `expectedHead` when confirming or finishing a discard.
A worktree with a Git lock has `locked: true` and a `blockedDetail`, even
when the folder is missing. If Git supplies a lock reason, `lockReason`
carries that text separately, shortened to 200 characters where needed.
A present folder whose branch is gone has `state: 'missing'` and a
`blockedDetail`, with no `folderMissing` flag.
`nothingLeftToDiscard: true` means the folder, its Git record, and the
branch are absent and there is no pending discard to finish. When
`canClearRecord: true` is also present, the host supports `expectedAbsent`.

A conversation's worktree belongs to its first Session, whose id is the
conversation's. Any Session of the conversation names it in the path: a later
Session's id resolves to that owner, the record is kept under the owner, and
the caller needs authority over both.

`POST` to the same path settles it once. It requires an authenticated person
with Session mutation authority and the orchestration operate scope; agent
callers are refused. The strict body is one of
`{requestKey, outcome:'discarded', acceptUncommittedLoss?, expectedHead?, leaveFolder?, expectedAbsent?}`,
`{requestKey, outcome:'kept'}` or
`{requestKey, outcome:'released', pullRequest:{provider, host, repository:{owner, name}, ref}}`.
`requestKey` is 1–128 characters of `A-Z a-z 0-9 . _ : -`. A body that names
an `actor` is refused with 400: the actor is the request's principal.
`expectedHead` is the commit the person was shown. If its branch has moved,
Station returns `branch-moved` and leaves the checkout and branch intact. The
Session must have started in a worktree of its own, and no turn may be running
in it. A discard removes files the repository ignores without
`acceptUncommittedLoss`; the record counts the ignored paths `git status`
listed (`ignoredEntries`). When the folder is already gone at inspection,
the record carries `folderAlreadyMissing: true`; its last uncommitted state
and ignored files could not be read. If Git still lists that path on the
chat's branch, Station removes the entry with `git worktree remove`. If the path
comes back during the check, Station refuses with `worktree-path-returned`.
A worktree with submodule data is refused even when the folder is missing or
`acceptUncommittedLoss` is true. A fresh discard refuses a branch that moved
or is checked out elsewhere. A retry can finish when the worktree is already
gone. It records why Station kept the branch in `branchKept`. When a checkout
starts during ref deletion,
Station restores the ref at the recorded head if it is still absent. A branch
used for a rebase or bisect blocks a fresh discard before the pending record.
This includes branches scheduled for update by a rebase. An offline checkout
still protects its branch. If a different process recreates the ref before
Station can restore it, Station keeps that ref and does not overwrite it.

Send `leaveFolder: true` with `expectedHead` from a `folder-not-worktree`
inspection. Omit `expectedHead` if that inspection has `head: null`.
`checkout` identifies the chat's checkout on another branch or in detached HEAD.
`pathListed` says whether Git still lists a worktree at the path.
Station leaves the path and its Git record. A chat's original live worktree
is refused with `folder-is-worktree`. The settlement records `leftFolder`,
`leftFolderBy`, and `registrationLeft` when applicable.

Send `expectedAbsent: true` without a head or a folder or loss choice to
settle an empty record. Station rechecks the absence of the folder, Git's
record, and the branch without changing Git. A pending discard or an item
that reappeared is refused with `discard-not-empty`.

A `kept` base must name a local or remote-tracking branch. Station reads a
branch name as that branch even when a tag shares its name. `HEAD` names the
currently checked-out branch. A detached checkout, tag, or commit id is
refused. The cleanup record's
`afterCleanup` reports what was observed gone afterwards, not who removed it.

A new record answers 201 with `data:{status:'recorded', settlement}`; a replay
of the same request key and request, a discard that completed an earlier
half-done one, or a discard requested after another person already recorded
it, answers 200 with `status:'existing'`. For a different request key, its
`expectedHead` must be absent or match the recorded head. Session authority is
checked again after Station's Git and forge reads, immediately before anything
is recorded or removed. A refusal answers 409 (404 for a Session without its
own worktree, or `authority-changed`) with a `code` such as
`already-settled`, `request-key-mismatch`, `settlement-pending`,
`session-running`, `uncommitted-changes`, `worktree-has-submodules`,
`branch-checked-out-elsewhere`,
`branch-moved`, `branch-unreadable`, `rebase-in-progress`, `bisect-in-progress`,
`worktree-status-unavailable`, `removal-failed`, `folder-left-behind`,
`worktree-path-not-a-directory`, `worktree-replaced`, `folder-is-worktree`,
`discard-not-empty`, `worktree-path-returned`, `worktree-other-branch`,
`worktree-detached`,
`repository-missing`, `base-detached`, `base-is-session-branch`,
`base-does-not-contain-head`, `no-new-commits`, `pull-request-mismatch` or
`task-owned-worktree`, and the record in the way when there is one. A refusal
records and removes nothing, with one exception. Discard refusals with
`details.kind: 'worktree-discard-refusal'` have a host-authored sentence for
display in the dialog. With `removal-failed`,
Git refused, could not finish, or was interrupted by a signal. The reply
describes what happened and the discard stays pending. Git can drop its
record while files remain, or delete the folder while its record remains.
If a partial removal left files, the next inspection reports
`folder-not-worktree` with `leftByDiscard: true`. A plain discard can answer
`folder-left-behind`; the `leaveFolder` choice can finish it.
A missing folder is `missing`. A discard can finish it when the remaining
Git state permits removal. Unhandled failures return 500.
Outcomes, evidence and crash behavior are described in
[worktree output settlement](../design/isolated-agent-runs.md#worktree-output-settlement).
The SDK's `worktree-settlement` client reads this route and sends a discard;
no CLI command calls it.

This reference explains selected HTTP route families and their current owners.
It is not a complete endpoint inventory. Request examples use illustrative IDs;
replace them with identities returned by the selected Station. Response excerpts
show relevant fields rather than every optional field.

**Base URL**: the selected Station's server origin. The CLI resolves an
unbootstrapped Stable loopback target to `http://localhost:18141` through the
shared runtime context; development/bootstrap ports are explicit, not fallback
documentation. Prefer the endpoint from `station target` instead of assuming a
channel or port. Protected routes
require a supported credential and the route's authority checks; loopback is not
an authentication bypass. Paired devices, application sessions, and internal
server requests have different authority paths.

**Endpoint authority**: See [endpoints.md](./endpoints.md) for OpenAPI and auth
authorities. The [runtime composition](../../src-server/runtime/routes/runtime-routes.ts)
mounts handlers and their request boundaries. A handler existing in source does
not mean every deployment mounts or admits it.

## Personal conversation resolution

The ordinary conversation list includes rename and read state. The compact
`GET /api/conversations?view=discovery` response instead lists permitted
titles, source coverage, continuation and separate read and settlement
permissions. The personal owner's `view=review` lists open private chat
metadata only. See [personal review](session-api.md#review-personal-chats)
for the optional `canReview` flag, evidence checks and conditional writes.

**Open and Settled inbox** (formerly the `conversation-resolution` Feature
Preview) adds `GET /api/conversations/work-state` and
`PUT /api/conversations/:id/work-state`. Both inherit `orchestration:read`
transport admission and require a current person/owner-device identity.
The GET returns `{success:true,data:{settled:{[conversationId]:timestamp}}}`
with private, no-store caching. The PUT accepts `{settled:boolean}`,
rechecks conversation read admission and current authority before
persisting, and returns `{success:true}`. Read admission is the conversation read rule
(every Session of the conversation is readable by the caller), or a
conversation that resolves to open; a conversation the inventory lists but
that no longer opens is therefore still settled. Invalid input returns 400;
missing person or stale authority returns 403; an unreadable conversation
returns 404. A Station released before December 21, 2026 with the preview
off returns 404 with `code:feature_preview_disabled` and a Settings link. Settling
(`{settled:true}`) a conversation whose current Session waits on the person
(the status ladder's **Needs you**: an open approval or question this Station
can still answer, or a block) returns 409 with `code:conversation_needs_you`
and records nothing. The route never answers, resolves or cancels a request.
A request nothing on this Station can answer does not refuse the settle, and
`{settled:false}` is never refused on this account.

The GET also includes `snoozeSnapshot` and `snoozes:{[conversationId]:{until,revision}}`.
Each entry records a wake time in epoch milliseconds, or `null` after a wake.
To snooze or wake instead of settling, PUT
`{snoozeUntil:number|null,expectedRevision:number,snapshot:number}` under the same admission
checks. Send the last `snoozeSnapshot` as `snapshot` and the chat's revision,
or zero for a missing record. A snapshot from before a request or failure on
that chat, or from before a Station restart, is stale.
The time must be in the future and within 30 days. A stale revision returns
409. Read again and keep the Station's choice. A request, failure or stop
wakes the chat for everyone who snoozed it. Deleting the chat removes its
snooze records.

With `keepsTasks:true` in the GET, a Task the caller may read can be snoozed and
pinned too, under the id `task:<taskId>`. A Task with a chat of its own shares
that chat's snooze and revision, so changing either changes both.

The GET returns `pins:{[id]:pinnedAt}` in epoch ms. To pin or unpin, PUT
`{pinned:boolean,ago:number}` under the same admission checks, where `ago` is how
many milliseconds ago the person chose it. Of two devices the later choice
stands, and an earlier one is answered 200 without effect. A Task and its chat
are pinned apart. A host without `pins` in its GET keeps none. Deleting the chat
removes its pins.

The GET also returns `hidden:{[sessionThreadId]:timestamp}`: third-party
Sessions the person hid from their inbox. `PUT /api/conversations/:id/inbox-hidden`
accepts exactly `{hidden:boolean}` for a Session thread id, under the same
person and current-authority checks; it rechecks Session read
admission and returns 404 for an unreadable Session. A host without `hidden` in
its GET cannot hide Sessions. Deleting a conversation removes every person's
settled and hidden record for it.

With the `pullRequestAgentFeedback` setting on, on a self-hosted Station, the
GET also returns
`autoSettled:{[conversationId]:timestamp}`: when the Station settled each
conversation because its pull requests merged. That settlement stands while
the value equals the conversation's `settled` time. The Station settles a
conversation recorded as its operator's when its pull request poller sees a
pull request change to merged (stored as not merged, then stored as merged)
whose claim that conversation holds, if every pull request linked to the
conversation is then recorded merged and the conversation is quiet. A pull
request first read when it was already merged settles nothing. The preview is
read once, in the poll that first stores the merge, after that poll's
feedback is delivered: off at that read, the merge is never acted on later.
It makes no forge request of its own. Reopening is the ordinary
`PUT /api/conversations/:id/work-state`; that write, and a settle made with
it, also removes the conversation's entry from `autoSettled`, so a
conversation a person settles is never listed there. With the preview off the field is
absent and every route here answers as described above. A hosted Station does
not offer the preview.

State is personal and durable across devices. Settlement changes neither
provider execution nor history, and is separate from dismissal and deletion.
The host clears it whether or not the preview is on: a person's own message
through `/api/orchestration/chat`, a steer or a queued inbox message clears that
person's record, and a `request.opened`, a failed turn or a `session.stop-settled`
clears everyone's for that conversation. An engine-opened turn that finishes
normally keeps it. Station Control's `settle_conversation` and
`station conversation settle|reopen` call the same PUT. See the
[reopen owner](../../src-server/services/orchestration/conversation-resolution-reopen.ts)
and its [tests](../../src-server/services/orchestration/__tests__/conversation-resolution-reopen.test.ts).
See the [route owner](../../src-server/routes/chat/conversation-work-state.ts),
[route tests](../../src-server/routes/chat/__tests__/conversation-work-state.test.ts)
and [SDK helpers](sdk.md#personal-conversation-resolution-and-turn-directory).

## Local speech and media tools

Personal hosts mount these Project-independent routes; hosted deployments do
not. All requests require current authentication. See [local speech](../guides/local-speech.md)
for limits and the implementation/evidence owners. A personal host also lists
`local-speech` in `GET /api/feature-previews` as a read-only graduated entry
that reads on; clients use it to tell that this Station serves these routes.
The media-tools routes serve both Local speech and Walkthroughs and need no
switch.

| Route | Authority | Response |
| --- | --- | --- |
| `GET /api/media-tools/status` | Operator; paired scope `orchestration:read` | `{ success: true, data: { components } }`, including version, bytes, resolution and active byte progress/failure |
| `POST /api/media-tools/download` | Operator; paired scope `terminal:operate` | 202 status; body `{ "consent": true, "components": ["ffmpeg", "speech-runtime", "speech-model"] }` (components optional) |
| `POST /api/transcription` | Current authenticated principal; paired scope `orchestration:operate` | `{ success: true, data: TranscriptionResult }`; raw binary browser audio body, no host path |

Download requests without literal `true` return 400. Read status until each
required component is ready; acceptance does not mean installed. Transcription
rejects uploads above 32 MiB with 413, including chunked requests. Receive time is bounded to 60 seconds. Inputs
use the browser container/audio-codec policy in the [guide](../guides/local-speech.md);
playlist and virtual inputs are refused. Transcription
failure/unavailability is a typed result, never a fabricated empty transcript.
Queue overflow instead returns HTTP 503 with `{success:false, code:"busy", error}`
and `Retry-After: 5`; one recognition runs while at most four requests wait FIFO.
The 15-minute transcription deadline includes waiting, and queued aborts leave
the queue.
The server checks principal freshness before and after processing.

## Project tool defaults

Project create and update bodies accept optional `toolDefaults` with
`mcpServers` and `knowledge`, through the [Project schema](../../src-server/routes/schemas/schema-definitions/content.ts).
The nested object rejects unknown fields. Server IDs must pass the configured
MCP ID validator; the list is limited to 32 IDs of at most 128 characters.
These values configure additive tool delivery, subject to the Agent's existing
restrictions and ordinary Project edit authority. See [configuration](./config.md#project-tool-defaults).

## Station MCP endpoints

`/mcp/station-control` serves platform controls. `/mcp/station-knowledge`
serves five default read/capture tools, plus three S3 read tools when the
experimental S3 flag is enabled; see the [Knowledge guide](../guides/knowledge.md#agent-tools).
Both accept only loopback connections with a live credential scoped to a recorded Session
for that exact server. They use MCP authentication rather than a paired Device
credential. Tokens for one server cannot open the other, and in-process tokens
cannot be presented over HTTP. Ordinary API and Project authorization still
apply to each tool operation.

An existing local client can obtain a separate, explicitly selected Station
Control lease through the [personal-host setup recipe](session-api.md#external-clients-using-station-tools).
Its operator-only setup, expiry and revocation are separate from runtime token
delivery. Binding that lease to a retained Session record does not start an
engine or establish that the Session is active.

## Visual replies

`html_preview` and `html_render` on station-control act only for the verified
calling Session, and never for one whose network Station restricts (#4769:
the guard answers 403 `station_control_network_restricted`). The internal POST leaves `/api/html-replies/preview` and
`/api/html-replies/render` accept bounded self-contained HTML, not a caller-chosen
Session or workspace. Preview returns PNG data, contentHeight and console output;
render returns a page reference. Both POST leaves require operate scope; preview launches Chromium rather than performing a read-only query. `GET /api/html-replies/:sessionId/:pageId` reads
JSON only after canonical Session-read authorization. The read is no-store and
does not execute HTML on the app origin. Deleting the publishing Session removes
its page bytes. See [visual replies](../user/html-replies.md) for limits,
engine approval behavior and physical-deletion semantics.

Render accepts an optional `choices` array of `{id, label, summary?}` records. A
page read returns `interactive: true`, any retained choices in `data.choices`,
and the artifact destinations available to the requester in `actions`. The
existing `POST /api/board/pin` accepts `{reference, htmlReply}`; the existing
`POST /api/tasks/:taskId/outputs` accepts `{htmlReply}`. In both, `htmlReply`
is the publishing Session and page reference, and the server rechecks the
source and destination. Ordinary widget pins reject names beginning with
`html-reply:`. With the preview off, the new write forms answer
404 with `feature_preview_disabled`. Kept Task outputs download as
attachments. See the [sandbox decision](../decisions/html-replies.md).

## Personal preferences

`GET /api/me/preferences` reads the verified person's preferences on this
Station. `PATCH` changes named fields; null resets a field. The server derives
the person and trusted tenant boundary from the request, never a supplied owner.
A paired device with no person binding is the operator's, so it reads the
operator's preferences (and changes them with `orchestration:operate`).
Internal Agent callers and remote Stations are refused. Device-only keys and
unknown fields return 400. Model-picker replacement requires the current
`If-Match` revision; a conflict returns 409. `?onlyMissing=true` imports only
unset choices under the write lock. Preferences grant no execution access.

See [account preference contracts](contracts.md#account-preferences) and
[the SDK](sdk.md#account-preferences).

## Person notifications

`GET /api/me/notifications` returns `{ success: true, data: Notification[] }`
for the authenticated request's resolved person. The server never accepts a
person identifier from the caller. An operator sees that operator's personal
feed here; the existing `/notifications` route remains the separate owner feed.
Internal Agent callers and remote Stations cannot use the person feed; a device
with no person binding reads the operator's.
Account-bound Devices need the normal current account session and pairing scope.

`POST /api/me/notifications/:id/read` returns the read outcome in
`data.outcome`; `DELETE /api/me/notifications/:id` dismisses the entry. Both
operate only on the caller's feed and return 404 when the id is absent there,
including when another person owns it. The server records the verified
device-credential identity as the surface, including the headless identity of
a personal access token, or requires a valid `X-Station-Client-Session` for a
caller without one. Responses carry `Cache-Control: no-store`. The feed is
durable on this Station and keeps the latest 100 entries per person. Its first
producer is the Project room mention (#4799): category `room-mention`, a `path`
target that opens the exact message, written only for the person named and
checked against their membership at delivery. The second is a person who joined
with an invitation: category `member-joined`, written for the Project's owner and
for whoever sent the invitation, with a target that opens the Project's people.
It is silent (`interrupt: 'silent'`). Push delivery of these entries is separate
work.

## Endpoint Legend

- Method and path identify the route, not its permission tier.
- HTTP success can mean persisted or accepted while activation remains pending.
- Readiness, health, catalog discovery, and a completed model turn are distinct
  observations. Response fields and receipts state which one was observed.

## Copying chats from other tools

`copyEngineChats` (boolean) on `POST /api/projects` and
`PUT /api/projects/:slug` decides whether Station copies the conversations
Claude Code, Codex, Grok, OpenCode and listed ACP engines have in the Project's
folder, or in any worktree of its repository. Only `false` keeps them out and is
stored; `true` is the absent value.

- `false` is decided before a transcript is read, and applies from the next
  poll. A poll already copying stops within about a second, once it is done with
  the transcript in hand.
- While a Project has `false`, a transcript whose repository cannot be told is
  not read either; the next poll asks again.
- What was copied stays. An explicit import from third-party history still works.
- Changing `false` to `true` needs the authority that choosing
  `workingDirectory` needs; without it the write is 403
  (`copy-engine-chats-not-granted`) and nothing is saved.

## Project new-chat defaults

A Project chooses how a person's new chat in it starts. `PUT /api/projects/:slug`
(and `POST /api/projects`) accept three fields; `null` drops each:

- `defaultModelSelection`: `fixed` (absent) starts a new chat on the Project's
  `defaultProviderId`/`defaultModel`. Station-engine Agents always use that
  pair. An Agent app uses it, ahead of your last pick for that app on this
  device and the model the app reports, only when the app's catalog lists
  that exact model; otherwise its usual chain applies. `last-used` starts on the
  model the caller's last chat in this Project started with for the same
  Agent, while it is still offered, then falls back to the `fixed` chain. A
  model picked in the composer always wins for that chat.
- `defaultApprovalMode`: `ask`, `auto` or `never`. A new chat here starts in it
  when its Agent sets no default of its own. It sits above the Station's
  `defaultApprovalMode` and above the person's per-engine default hint (see
  below), and applies to every session start in the
  Project, as the Station default does. Raising it to `never` needs the grant
  raising the Station default needs (the operator in person or
  `approval:full-access`), checked against the Project revision the update
  replaces; without it the write is 403 and nothing is saved. Resending a
  stored `never` is not a raise.
- `defaultApprovalModeSelection`: `fixed` (absent) applies
  `defaultApprovalMode`; `last-used` applies the mode the caller's last chat
  here started in. A recorded full access is reapplied only to a start whose
  caller may grant it; otherwise the fixed mode applies. The value is
  Project-wide rather than per Agent: it is how the person chose to work in
  this Project, every approval-capable engine shares the ask/auto/never
  vocabulary, and an Agent that needs its own posture sets its own default,
  which wins.

While the machine's [managed policy](../guides/managed-policy.md#settings)
locks `defaultModel` or `defaultLLMProvider`, the Project's
`defaultProviderId`, `defaultModel` and `defaultModelSelection` do not apply;
while it locks `defaultApprovalMode`, `defaultApprovalMode` and
`defaultApprovalModeSelection` do not. Reads omit those fields, and writes
treat them as described under [Update App Configuration](#update-app-configuration).

The Project's saved default Agent, `defaultAgent`, is the Agent a new chat
here starts on when the person has no remembered or recent choice. `GET
/api/projects` returns it with the other new-chat defaults
(`defaultProviderId`, `defaultApprovalMode`, `defaultApprovalModeSelection`)
on each Project the operator lists, so an engine page's **Default for** can
name the Projects that start on that engine. A shared member's Project view
omits it.

A chat whose first send carries an explicit **Default** pick
(`connection-default`) records that pick, and it resolves to the Agent's
default, then the Station's, without the Project layer; the composer shows the
same.

"Last used" is what a successful start recorded
(`<home>/project-chat-last-used.json`, per Project id and person: the Agent, its
model and the approval mode); a failed
start records nothing. Only a person's own interactive chat records or
inherits it: the `/chat` route marks a request as one unless it may be an
agent's, comes from a paired Station's delegation credential, carries a
delegation, or is an automatic replay. A start without that mark (delegations,
webhooks, scheduled and agent-caused starts) takes the fixed mode. An agent
that runs `station chat` with a person's own CLI credential cannot be told
apart from that person. An unreadable record is moved aside to
`project-chat-last-used.json.corrupt-<time>` and writing starts fresh; a record
that would exceed its 512 KiB bound drops the oldest entries first.

`GET /api/projects/:slug/chat-defaults` returns the caller's
`ProjectChatDefaultsView`: both selections, the recorded models (newest first,
one per Agent), `lastAgent` (the Agent they last started a chat with there, so
every device offers the same one), the recorded approval mode, and `approvalMode.resolved`, the
Project layer resolved for the caller, with `fallback: 'no-history'` or
`'full-access-not-granted'` when `last-used` could not supply it. A shared
member admitted to the Project reads it too, with only their own values,
because the start applies the same approval layer to their chats; any other
caller gets 404. A member's composer does not see the Project's model fields,
so for a member `fixed` means the Agent's own model chain; `last-used` still
uses the member's own recorded model. The composer shows “Set when the chat
starts” until it reads the approval default. The first send can resolve
approval even without a cached answer.

For Projects that resolve to worktree mode, `worktreeBase` is `commit` when
HEAD resolves to a commit and `no-commits` when it does not, as with a new
repository or an orphan branch. `jj` means the repository is worked with jj,
where a Git worktree would have no `.jj`. `unchecked` covers a folder without a
repository, a read that is refused or fails, a busy repository, and a read
that reaches its deadline. Shared workspace mode and shared member reads
omit the field. The composer blocks Start on `no-commits` and `jj` when the draft runs
on this Station and rechecks while the blocked composer is visible.

An eligible local Project read also returns `workspaceChoice` with the effective `defaultMode`, the managed
`locked` flag and a `worktreeBase` for either default mode. In this view
`not-git` identifies a folder without a repository and `unchecked` means
Station could not verify the repository. Shared member reads omit this view.

The person's personal per-engine approval default is queued for a chat's
first send as before (with its account namespace, so offline replay and
account switches behave as they did). In a Project chat it travels on `/chat`
as `personalApprovalDefault` (`ask`, `auto` or `never`), a hint rather than a
pick; outside a Project there is no Project layer and it goes as a carried pick,
except when the Station reports a managed
[approval-mode ceiling](../guides/managed-policy.md#approval-mode-ceiling): then
it goes as the hint everywhere, so the server lowers it as a default instead of
refusing it as a pick. A recorded hint's `session.approval-mode-set` event is
marked `source: "personal-default"`. For a new conversation of a person's own chat the server
records it as the conversation's decision only when nothing above it decides,
so the order is: explicit pick, Agent default, Project layer, personal
default, Station default. A `never` hint that would apply is refused (403
`approval-full-access-not-granted`) without the caller's full-access grant,
exactly as a carried pick is; one that would not apply is ignored. A recorded
hint is reported in the response's `approvalMode`; a hint not applied is
spent with that send. An agent's station-control call that carries the hint
(on `/chat`, its continue route or a handoff) is refused with 403
`station_control_posture_not_allowed`, as a carried pick is. When this route answered 404 (a Station that may
predate the hint), the composer sends the default as the pick it used to be;
with no Project layer the order is the same. Accepted gap: a Station that
predates the hint and whose chat-defaults read this composer never made (or
has not answered) ignores the hint, so that first chat starts in its Agent or
Station default instead of the personal default. That is never looser than
the person chose; detecting it would need a capability flag the client does
not read today.

See [project chat defaults](contracts.md).

## Project lifecycle

`POST /api/projects/:slug/lifecycle` with `{action}` (`pause`, `resume`,
`archive` or `unarchive`) sets `ProjectConfig.lifecycle`
([`project-lifecycle`](contracts.md)). Pause and Archive write the state
first, so the Project's chats admit no new turn (a refused turn says
"This Project is paused. Resume it to continue."), then interrupt every
running turn in the Project through the orchestration's own interrupt,
looking again until none runs or `PROJECT_LIFECYCLE_STOP_WAIT_MS` (10 s)
passes. `interrupted` counts stop requests, `stillRunning` counts turns
still active, and `failed` counts interrupt failures observed by then.
The scheduler skips held Projects. Only Unarchive can lift an archive.
An older Station refuses Pause with 404 `feature_preview_disabled` while its
`project-pause-archive` preview is off. Shared members cannot change a
Project's lifecycle. `PUT /api/projects/:slug` and `POST /api/projects`
refuse a body naming `lifecycle` (400).

`GET /api/projects/:slug/deletion-preview` counts what
`DELETE /api/projects/:slug` removes: Layouts, knowledge documents, memory
notes, recordings, Project skills, app data, Library uploads, the Project's
schedules, whether its Browser keeps logins and visited pages and its
terminals what was typed and shown, a knowledge library stored inside the Project's folder, and any
other file there. It also counts the running chats Delete stops and what it
keeps: Tasks, chats, agents, automations, and the names of registered
knowledge libraries. `channels` counts the channel messages Delete removes, how
many of them other people wrote, the chats that began when an agent was asked
in a channel (they stay, and are part of the chat count), and the people who
lose access. It names copies on other Stations, which can't be deleted from
here. `workRecords` says whether there are reviews, proposed changes or Factory
runs. `keeps.checkout` is `repository`, `folder` for a folder without one, or
`false`, and `keeps.folder` says where that is. `keeps.schedules` is how many schedules work in the Project without
belonging to it. `keeps.olderCopies` says whether a failed update left copies of
older data that can still contain the Project: `in-updates` when Updates shows
the asker where they are, `somewhere` when it doesn't, or `false`. `guests` lists folders of
something else inside the Project's own. Documents of a category kept in a
repository or a chosen folder stay and are not counted, unless their only text is
in the search index, which goes. A count that can't be
read is `null`, never 0. The Task count includes records saved with the Project's
ID or slug. If a slug matches another Project's ID, the ID takes precedence.
`DELETE` holds the Project and stops its running turns as Pause does.
If a chat is still running at the deadline, Delete returns 409 and leaves the
Project and schedules on hold. Retry once the chat stops. If Delete fails with
an error before the Project is removed, it takes back the hold it set; a Project
that was paused or archived before stays so. Station reads the
Project's jobs before removing the exact revision it put on hold. A Resume,
edit or replacement while chats stop or jobs are read returns 409 without
deleting jobs or Library uploads. If the Project's Library folder changes while
Delete moves it aside, Delete returns 409 and deletes nothing. A host that cannot
resolve Library folders safely, or a folder Station may not move, returns 503
and deletes nothing. After removal, Station attempts to clear the retired
Library folder, clear the search index of its knowledge documents, remove each
listed job by its recorded ID and end the Project's terminals. A Library cleanup
failure does not skip the other steps: it is logged and an unfinished removal
finishes in a later cleanup. A folder that changed identity is left untouched.
Delete answers 409 and changes nothing while this Station holds the safety copy
of the Project's channels (`blocked: 'standby'`), while the channels are being
moved (`'moving'`), while the last messages haven't reached the safety copy
(`'unconfirmed'`), and when they can't be read. It also answers 409 while `guests`
isn't empty, and while another Delete of the same Project runs. It answers
`{ cleaned }`: `false` when something couldn't be removed yet. Before it removes
anything, Delete writes down the Project. Mentions in notifications, channels with their
files, and members with their invitations are removed after the Project itself,
and again after a while and at the next start until nothing is left.
Deletion still succeeds if cleanup fails. Station logs the failure and
holds any remaining jobs because their Project is missing.
Shared members cannot preview a Project. On a personal Station only the
Station owner can delete one, on the host or a device of theirs with full
access. The Project owner role alone is insufficient. If the Station
owner uses a device with limited access, they get 403 `project_delete_owner_only`
at the delete route. Hosted Stations keep their tenant rules.
A member with `edit` may `PUT /api/projects/:slug` the brief
(`goal`, `instructions`) and `description`, and the owner may also change
`name`; any other field is the operator's. A principal-scoped agent request is
refused every write to the Project itself. The request guard rejects
unauthorized mutations with 403 and hides inaccessible Projects with 404.

## Project checkout freshness

`GET /api/projects/:slug/checkout-freshness` says how far the Project's
working directory checkout is behind its upstream branch. A Station from
before December 21, 2026 with its `stale-project-checkout` preview off answers
404 with `code: 'feature_preview_disabled'` and reads nothing. A shared member, like an unknown Project, gets 404
`Project not found`: the answer names a host path.

`GET /api/projects/:slug/memory` lists a Project's memory notes without their
bodies, newest change first; `GET /api/projects/:slug/memory/:id` reads one;
`POST /api/projects/:slug/memory` saves `{title, body}` (201);
`PUT /api/projects/:slug/memory/:id` changes one; and
`DELETE /api/projects/:slug/memory/:id` forgets one (#5065). They answer
only the Station operator (403
`restricted` otherwise). A title is one line of at most 120 characters, a body
at most 4,000 characters, and a Project holds at most 200 notes (409
`project_memory_full`). Shapes are in `@kontourai/station-contracts/project-session-context`.
Agents use the Station Control tools `list_project_notes`, `read_project_note`,
`remember_project_note` and `forget_project_note`, whose internal-only
`/api/orchestration/station-control/project-memory` routes read the Project from
the calling Session's start record. Only the Station owner's chats whose
answers nobody else can read have access to the notes. The index also
stays out if somebody else sent the start. Changing notes requires
the Agent to act for the Station owner.

The [reader](../../src-server/services/projects/project-checkout-freshness.ts)
uses local refs only and never fetches, so `behind` counts what the last fetch
brought in. Every git call goes through `readProjectRepository`, the same
confined read the coding routes use. The answer (`ProjectCheckoutFreshness`,
[contracts](contracts.md)) is one of:

- `unknown` with a `reason`: `no-working-directory`, `missing-directory`,
  `not-a-repository`, `detached-head`, `no-upstream` (none configured, its
  remote does not exist, its ref is not present locally, or the configured
  value is not a ref name), `config-refused`
  (the repository's own config sets options Station does not run git with,
  such as a credential helper or an ssh command) or `unreadable` (refused,
  timed out or changing). None of these is an error response.
- `stale` or `not-stale`, with `branch`, `upstream` (`origin/main`),
  `upstreamCommit`, `behind`, `ahead`, `behindSince`, `upstreamFetchedAt`,
  `thresholds`, `staleBecause` and `updateCommand`
  (`git -C <directory> pull --ff-only`,
  naming the working directory's absolute path, shell-quoted for a POSIX
  shell). Station never runs that command; it refuses when both `ahead` and
  `behind` are above 0.

`upstreamCommit` identifies the commit used for both counts. When the upstream
is an annotated tag, Station follows it to the commit. Older Stations may omit
this field.

`behindSince` is the later of the committer date of the oldest missing commit
on the upstream's first-parent line and the time the upstream ref's reflog
first moved past HEAD (the newest 32 entries are examined). A committer date
alone can be much older than when a commit arrived; the reflog time is never
earlier. Without a reflog only the committer date is available.
`upstreamFetchedAt` is the newest of the worktree's and the repository's
`FETCH_HEAD` when it lists the compared commit (a fetch of a fork at that
same commit or `git fetch --append` also counts),
the upstream ref's reflog and the configured remote's `HEAD` reflog (which
`git clone` writes; `git remote set-head` and `git gc` also touch it), for an
upstream from a remote only. It is absent when none exists. Reflog times are
estimates and can reflect a later fetch during the read. A record reached
through a link anywhere below the git directory is ignored, and one whose path
or file identity changes while it is read is discarded. A swap made and
undone between those checks is not detected.

`staleBecause` lists `commits` when `behind` reaches 50, `age` when
`behindSince` is at least three days old, and `fetch-age` when
`upstreamFetchedAt` is that old, even with nothing behind. Local refs cannot
show what a fetch would reveal. The whole read, including file access, has a
15-second limit. After that it answers `unreadable`. Station remembers
successful reads per directory for ten seconds. Concurrent requests share
the same read. The station-control `get_project` tool adds this answer as `checkoutFreshness`
when the route returns one; it leaves the field out otherwise and never fails
the Project read for it.

## Track changes in a Project folder

For a Project folder without a history. All three are for the Station operator
in person; anyone else, an Agent included, is refused.

| Route | Answer |
| --- | --- |
| `GET /api/coding/git/track-changes?projectSlug=&path=` | `path` is the folder the view shows; only the Project's own folder gets an offer. `offer` with the number of `files` a start saves, what it `leavesOut` (up to 1,000 names, `leavesOutMore` counts the rest) and a `fingerprint` of exactly that, `failed` with the reason of the last start, and `install` when Git is missing; `saving` while the first snapshot is being saved; `refused` with a `reason` and, where one stands in the way, a `path`; or `none`, with `undo` and `leavesOut` while Station's first snapshot is all there is. Reading writes nothing in the folder. |
| `POST /api/coding/git/track-changes` | `{ projectSlug, path, fingerprint }`. `saving`, to be followed with `GET`; `busy` while an agent works in the folder, inside it or around it, with `unknown` when Station can't tell; or `look-again` with the present offer when the folder isn't what the `fingerprint` names. |
| `DELETE /api/coding/git/track-changes` | `{ projectSlug, path }`. `undone` with the folder the history was moved to (`kept`), `busy`, or `not-possible` once anything else was saved. |

Station starts only where there is nothing called `.git`: another history, an
empty one included, is left alone. It makes the whole history in a new folder
beside the files (`.station-history-new-…`), which only its owner may open: the
rules, exactly the listed files, and one commit, "Starting point" by "Station".
Then it asks once more whether the person still may and the Project still is
this folder, and puts the history in place as `.git` in one step that fails when
something is there. Cut short before that, nothing has happened, and the next
start clears what Station itself left, by its exact name. The person's own Git
settings, templates, hooks and filters have no part in it, except the name of
the first branch and the ignore rules they keep for all folders.

What stays out is noted in the history's own `info/exclude`: files whose name
often stands for secrets, small files that begin with a private key,
`.env.example` and its like with values in them, files over 100 MB, and folders
a tool makes again (`node_modules`, virtual environments, `.next`). A person's
own ignore rules count and are stronger. A password in an ordinary file isn't
recognized and goes in.

The undo moves `.git` to `.station-history-<date>`. It is there while Station's
commit is the only one, on any branch or in any stash, with no other branch,
tag, remote or staged file.

A start is refused for the home folder and folders above it, disks, system
folders, Station's own folder, folders with a repository or another version
control system in or around them, files Station can't open, files with a
`filter`, `ident` or `working-tree-encoding` in `.gitattributes` (Git LFS), more
than 2 GB, more names to leave out than the view could read again, and more than
50,000 files; that refusal says how many it `found` and the `limit`. It fails
with `not-private` on a disk that can't keep others from reading the history.

## Git on the computer Station runs on

`GET /api/coding/git/ready` answers `{ ready }`: whether Git answers when it is
started. It never opens Apple's install window. With `?install` it adds, when Git
is missing, `install`: `run` with the command Station would start, `copy` with
one for a person, or `guide`. Only the Station operator in person may ask; anyone
else, an Agent included, is refused.

`GET /api/coding/repos` says `gitMissing: true` for a Project folder with
repositories in it, or inside one, on a computer without Git. It never names
the folder above. Git is installed as `POST /acp/installation` with the id `git`.

For an existing Project in a standalone Jujutsu workspace, the list includes
the workspace with `versionControl: 'jj'` and an empty branch. Station does
not offer a Git install for it. Git status reports `isRepo: false`, and Git
diff returns `409 uses-jj`. Neither describes a Git checkout above the
workspace. A closer Git repository inside the workspace still has its own
status and diff. When Git and jj share a checkout, Git reads remain available.
Use jj for checkout, commit and push in either kind of jj workspace.

## GitHub's own tool, fetched by Station

`/api/github-tool` answers and fetches GitHub's `gh` for a computer without it.
Only the Station operator in person who may run commands on this computer gets an
answer; everybody else, an Agent included, gets 403 `operator_only`.

| Route | Request and result |
| --- | --- |
| `GET /api/github-tool` | `found` (`person` or `station`: whose copy Station starts), the `version` and `bytes` Station would fetch (`bytes` is absent when GitHub has no build for this computer), `number`, and where they apply `received`, `ending`, `other` and `failure` (`unreachable`, `not-as-published`, `not-saved`). |
| `POST /api/github-tool` | Fetch it, with `{ number }`. A second press joins the first, and one that is there by now is answered as `found`. |
| `DELETE /api/github-tool` | Stop, with `{ number }`. |

It takes the Station's one place for an [installation](#guided-acp-engine-setup): a request
that doesn't fit is answered with 409, `installation-running` or
`installation-changed`, and the present view in `data`. Station fetches exactly
the build pinned in `github-tool.ts` from GitHub's release page, follows no
forwarding except the one to GitHub's file host, and checks length and SHA-256
before it unpacks. The one program goes to `tools/gh/bin` in Station's home, which
is searched last, so a `gh` of the person's own always comes first. Station writes
nothing outside its home for it; the sign-in is the tool's own and stays where
the tool keeps it on that computer. After an update that pins a newer version,
Station replaces a copy it fetched earlier.

## Project Open Factory

`GET /api/projects/:slug/open-factory` reports what the Project's Open Factory
Spec 0.2.0 declaration asks for, behind the `open-factory-inspection` Feature
Preview, on personal Stations only. The preview is selected first: while it is
off the route answers 404 with `code: 'feature_preview_disabled'`,
`previewId` and `settingsPath`, and looks up no Project. The caller must be
the current Project operator; anyone else, like an unknown Project, gets 404
`Project not found`, and losing that standing before the answer is delivered
withholds it. Responses are `Cache-Control: no-store`.

The [route](../../src-server/routes/projects/project-open-factory-routes.ts)
resolves the Project's verified execution root (`resolveProjectExecutionRoot`,
the root a start would use) and the
[reader](../../src-server/services/projects/project-open-factory.ts) passes
its real path to `inspectOpenFactoryProject` from the published
`@kontourai/flow-agents/open-factory-inspection` package, with at most 200
stages and 200 kept diagnostics. The inspector reads only the spec's layout
and referenced prompt files, refuses links, special files and paths outside
the root, and runs, fetches and writes nothing. The commit is read through
`readProjectRepository`: HEAD, and `git status` limited to the layout paths and
referenced prompt files. Nothing is cached; concurrent requests for one root
share a read, and a read is bounded at 20 seconds (503 past that, or when the
inspector itself fails).

The answer (`ProjectOpenFactoryView`,
`@kontourai/station-contracts/project-open-factory`) is `state: 'absent'` with
`reason` `no-checkout` (no verified checkout on this Station) or `no-factory`
(no `factory.yaml` at its root), or `state: 'inspected'` with `status`
(`complete`, `incomplete`, `invalid` or `unsupported`),
`executionApproval: 'not-granted'`, the declared and supported spec versions
and pinned revision, `source` (`git` with `commit` and `changed`,
`not-a-repository` or `unknown`), a sha256 `digest` of the inspector's result,
the diagnostic summary, `diagnostics` (severity, category, code, message,
hint, file, pointer, line, column, rule) and an `inventory` that is `null`
for an unsupported version or a refused `factory.yaml`. The inventory carries
names, references, digests and text cut at 2,000 characters. Secret names
are never resolved. It lists workers with effective settings, skills, the blueprint with
handoffs and gates, automations and triggers, runners, webhooks, scorers,
benchmark suites (names and counts), requested capabilities and rejected
files. An invalid or unsupported declaration is a 200 answer carrying its
diagnostics.

## Open Factory runs

`/api/open-factory-runs` supports Open Factory Spec 0.2.0 on personal
Stations with the off-by-default `open-factory-runs` preview. The rehearsal
host `station.read-only-review` records Git change facts without a model.
The `station.local-ollama` host sends bounded text to the local Ollama
server through a private provider Session. It supplies no tools or credentials.
Each stage records its inputs and results. A completed local stage reports
`promptSent: true`. The legacy `promptFollowed` stays false because Station
cannot verify that a model followed the instructions. A model stage also reports
`inference` with the Agent, model, Session, turn, input digest and answer.
See the
[routes](../../src-server/routes/projects/open-factory-run-routes.ts) and
[service](../../src-server/services/open-factory/open-factory-run-service.ts).

Every leaf requires the Station operator in person and not an agent
(`open_factory_operator_required`, 403, checked before the preview), with
pairing scope `access:manage`; run leaves also require current read and
execution access to the run's Task. Responses are
`Cache-Control: private, no-store`, `{ success: true, data }` on success and
`{ success: false, code, error, revision?, diagnostics? }` on refusal. With the
preview off, preview, grant, launch, respond and resume answer 404 with
`code: 'feature_preview_disabled'`, `previewId` and `settingsPath` before any
feature work; reading runs, revoking a grant and canceling a run stay available
as retained maintenance and cannot start or move a run. An untyped 404 or 405 means the Station
does not offer the route. A typed 404 can also identify a missing Project, grant or run.

| Method and path | Body | Success | Needs the preview |
| --- | --- | --- | --- |
| `GET /policy?projectId=…` | — | 200 `{ runId: string or null }` | No |
| `POST /policy` | `{ projectId, runId, expectedRunId }` | 200 `{ runId }` | Yes to set, no to remove |
| `POST /preview` | `OpenFactoryRunPreviewRequest` | 200 `OpenFactoryRunPreview` | Yes |
| `POST /grants` | Preview request plus `reviewDigest` | 201 `OpenFactoryRunGrantView` | Yes |
| `POST /grants/:grantId/revoke` | None | 200 `OpenFactoryRunGrantView` | No |
| `POST /runs` | `{ grantId, reviewDigest, idempotencyKey }` | 201 `{ run, replayed: false }`; 200 on replay | Yes |
| `GET /runs?projectId=` | None | 200 `OpenFactoryRunSummary[]`, omitting runs whose Task you can't use | No |
| `GET /runs/:runId` | None | 200 `OpenFactoryRunView` | No |
| `POST /runs/:runId/responses` | `{ requestId, expectedRevision, stage, attempt, gate, answer, note? }` | 200 `{ run, replayed }` | Yes |
| `POST /runs/:runId/resume` | `{ expectedRevision }` | 200 `OpenFactoryRunView` | Yes |
| `POST /runs/:runId/cancel` | `{ expectedRevision, reason }` | 200 `{ run, replayed }` | No |

A preview is never permission. `revision` is `HEAD` (default), a full object id
or a plain ref name; `change` is an optional `{ base, head }` of the same kind.
`mapping.workers` maps the worker to the selected host. For local execution
also send `local: { agentId, modelId, subject?: { taskId, requiredAnswer } }`.
The server binds the current Agent, local connection, model artifact, committed
Factory and optional Task brief into the review. Both Task permissions apply.
Only a completed local run for that Task with the required response at every
gate can establish a Project requirement. `POST /policy` compares the current
run ID against `expectedRunId` (null for an unconfigured Project). Supply a
new approved run ID to set or replace the rule, or null to remove it. A stale
comparison returns 409. See [scope and limits](../user/settings.md#require-an-approved-review-for-task-dispatch-and-resume).

`gates[stage][gate] = { answers: string[1..16], notesRequired? }` must
cover every gate. A preview with no mapping or gates still returns the plan
(`status: 'blocked'` with `mapping.unmapped-worker` and `gate.open-vocabulary`
diagnostics), which is how a client discovers workers and gates before asking
the operator. A gate’s optional `x-station` policy requires an exact match
for `answers` and optional `notesRequired`. Grant re-previews
and must match `reviewDigest` (`open_factory_review_stale`, 409). The digest
binds the selected Project folder even if another checkout has identical commits.
A grant allows one launch within 30 minutes and can be revoked. Launch is idempotent on
`idempotencyKey`, creates one Task and advances the run to its first pause.
`requestId`, `idempotencyKey` and `grantId` are 8–128 of `[A-Za-z0-9_-]`;
unknown keys are 400.

A response is accepted only on the open stage, attempt, gate and run revision
(`open_factory_stale`, 409, with the current `revision`), from the bound
answers (`open_factory_answer_refused`, 400), with a note where required
(`open_factory_note_required`, 400); the responder is the server-side operator
id. Only that operator can replay a `requestId` with the original body,
including `expectedRevision`. A different operator or changed body receives
`open_factory_idempotency_conflict`. Before a response or
resume moves the run, the definition is re-read at the bound commit and
re-planned; a mismatch leaves the run paused with `attention` set
(`open_factory_definition_changed`, 409). A run whose grant was revoked can
only be canceled (`open_factory_grant_unusable`, 409). Other refusals are
`open_factory_invalid_request` (400), `open_factory_project_not_found` and
`open_factory_grant_not_found` and `open_factory_run_not_found` (404),
`open_factory_task_not_permitted` (403), `open_factory_checkout_unavailable`,
`open_factory_blocked` (with `diagnostics`) and `open_factory_terminal` (409)
and `open_factory_unavailable` (503). Runs are stored in
`<home>/open-factory/runs.json` and survive a restart; the run's Task is
`blocked` at a pause, `in_progress` at work, `done` when completed and
`canceled` when canceled. Shapes and parsers are in
`@kontourai/station-contracts/open-factory-run`; the operator journey is in
[Factory runs](../user/settings.md#factory-runs-rehearsal).

## Project short names

`POST /api/projects` takes an optional `slug`, the Project's short name. Without
one, Station makes it from the name and takes the next free one, such as
`pier-2`. With `slugFromName: true` a given `slug` is treated the same way,
except that a living Project with it still answers 409. Otherwise a `slug` that is
used answers 409 with `{ takenSlug, suggestedSlug }`.

A short name is used while a Project has it, or while something that stayed after
a Project's deletion names it: Tasks, chats, agents, automations, webhooks,
schedules that work in it, rules, proposed changes, reviews, or files in the work
folder Station made for it. Upper and lower case are the same. The refusal doesn't
say what uses it.

If one of these places can't be read, no name is known to be free. A name made
from the Project's name then ends in random letters, and a given `slug` answers
409 with the code `project_short_name_unknown`. Station's log says what can't be
read.

`POST /api/projects/attach` refuses in the same way. A setup bundle reports a
conflict instead; with `takeBack: true` it brings the Project back under its old
short name, with everything that still names it.

## Durable Project creation

`POST /api/projects` optionally accepts a UUID `creationRequestId` alongside an
explicit `slug` and the ordinary Project fields. This first recovery path
requires the Station operator. Requests without that field retain their existing
caller permissions and behavior. The normalized creation input is limited to
32 KiB when retaining an intent.

Station persists the exact intent and a reserved Project ID before creating the
Project. Concurrent duplicate requests join the same outcome; changed inputs
under the same UUID return 409. A lost response can be inspected with
`GET /api/projects/creation-requests/:id` (operator only, 404 when absent).
The result includes `requestId`, `projectId`, `phase` and, when observed,
`project`. The observation is `created`, `uncertain` (no committed result can be
proven), or `unavailable` (a previously confirmed Project is absent). A matching
reserved Project identity can be recovered even if publication completed before
the final receipt write. A replacement at the same slug is never that result.

The first POST returns the ordinary Project response on success. Repeating the
same request returns that Project while it still exists. While the first is
still running, a repeat waits up to 10 seconds and then returns 409 with
`code: "project_creation_running"`. Unresolved or unavailable outcomes return 409
with the operation in `data`.

An attempt keeps a mark (`attempt.json`) from before the Project is made until it
exists. If Station stops in between, the next start finishes that Project under
its reserved ID, without a repeat. When a Project can't be made, at that start or
in the first request, Station removes the empty folder the attempt made
and then the request. It never removes a folder that was there before or that has
something in it. The request then reads as absent (404): nothing was made, and
the same UUID can be sent again.

A Project appears with its portable identity (`manifest.json`) in one step. A
requested Project without one, left by an earlier Station that was stopped
between its two files, gets it at the next start.
`POST /api/projects/:slug/identity/prepare` does the same on request; the app
sends it once by itself when someone opens the channels of a Project without one.

Station assigns the portable Project ID once. If it cannot establish the
initial repository at startup, it logs why and leaves the Project as it is.
In that case, `prepare` and requests to enable sharing return 409 with code
`project_setup_unfinished`. They write nothing and report the reason in
`details.obstacle`.

| `obstacle` | What it means | What a person can do |
| --- | --- | --- |
| `folder_missing` | The Project's folder is not there | Put it back, or choose another folder in the Project's settings |
| `source_repository_missing` | A source is anchored to a repository other than the one in the Project's folder | Choose the folder with that repository |
| `origin_unclear` | The repository has several remotes and none is called `origin` | Rename the one to use to `origin` |
| `git_missing` | The folder holds a repository, and Git isn't installed on the computer Station runs on | Install Git |
| `repository_unreadable` | Git gave no answer for the repository in the folder | Make Git work there |

A folder without a repository needs no Git. When Git takes too long, the answer
is `repository_unreadable` for any folder, and the next try settles it.

The answer names no path of this computer; the log has the details.

An `uncertain` request without the mark, saved by an older Station, may name a
Project that was deleted since, so Station never makes it by itself. It never
resurrects a deleted Project. Receipts are corruption-checked;
unreadable storage fails rather than becoming an empty intent. These endpoints
also cover a selected starter when `starterLayoutId` (or explicit `null`) is
retained with the creation request. That selection is metadata, not Project
configuration. `GET /api/projects/creation-requests` reports `{available}` for
the current caller, so other callers retain the ordinary creation path.

### Where a new Project goes

A Project that names no `workingDirectory` gets a new folder called like the
Project, outside Station's own data. Station makes it in `parentDirectory`, or
where the last one went, or in its own folder:

| Station | Folder for Projects |
| --- | --- |
| The installed app, Nightly or service | `~/Station`, or `~/station-projects` when `~/Station` is somebody's repository |
| Another instance on the same computer | `~/Station-<instance>` |
| Station's container image | `<Station home>/workspaces`, on the data volume |
| A data folder elsewhere | `<data folder>-projects` beside it, or `<Station home>/workspaces` when the data folder is a volume of its own |

A name that is taken there gets a number (`harbor-map-2`); nothing is replaced.
`copies` is kept for separate copies of repositories in Station's own folder.
When Station makes its own folder, only its owner can open it; a folder that is
there already, or that you choose, keeps its rights.

`GET /api/projects/creation-requests?name=<name>&parent=<folder>` tells the
operator in person beforehand, and makes nothing. An empty `parent` asks about
Station's own folder. `data.folder` has `parent` and `folder`, `usual` with
Station's own folder when `parent` is another one, `taken` when a folder with the plain name is already there, and
`problem` when it can't be made: `missing-parent`, `not-writable` or
`inside-station`. Another caller gets `{available: false}` and no paths. Creation
decides again, so a name taken in between still gets the next free one.

`parentDirectory` needs the same permission as `workingDirectory` (403 with
`working-directory-not-granted`). It isn't stored on the Project. A place that
can't be used is 400 and creates nothing.

`POST /api/projects/:slug/layouts/apply` optionally accepts
`{layoutId, creationRequestId, retryUncertain?}`. The creation request must name
that exact starter and still resolve to the same Project identity. Station
persists a reserved layout ID before calling the existing catalog application
owner. A duplicate or lost response recovers that layout, including its current
slug. A held attempt without an observed layout returns 409 until a deliberate
`retryUncertain:true` request. A confirmed applied starter that was removed is
unavailable and is never recreated through the old receipt. Existing catalog
visibility, namespace convergence and Project revision checks still apply.
Recovery metadata does not install a layout or change its execution grants.

The New Project UI retains the operator's creation intent in browser storage,
partitioned by Station and account. **Finish setup** checks the exact server
receipt when creation could not be confirmed. Earlier browser records with a
starter can open an existing Project directly. A lost create response keeps
the same Project reservation. **Set this aside** clears the browser selection
and keeps Projects, checkouts and server receipts. A Station that predates the
availability endpoint uses the ordinary creation path.

## Project views

`GET /api/projects/:slug/layouts` lists saved views and the built-in Tasks
view. If there is no saved Tasks config, the response includes the built-in
view without creating a record. Its default detail is available at
`GET /api/projects/:slug/layouts/tasks`. A missing Project returns 404.
`PUT` to that Tasks detail stores the first customization. `DELETE` on a saved
Tasks config restores the default. A member with project read access can read
the layout declaration. Layout writes still require `manage-layouts`, and the
member response omits the operator's working directory. The member Tasks tab
reads its shared work from `GET /api/projects/:slug/shared-work`.

## Repository acquisition

Operator-only `GET /api/projects/repository-providers/:provider?page=1`
accepts `github` or `gitlab`, returning `RepositoryProviderPage`: observed host
CLI account, one page of at most30 accessible repositories, explicit HTTPS/SSH
clone URLs, visibility/default branch and a possible-next-page indicator. Page
must be1–1000. Each provider command runs from a neutral directory with a7-second
deadline and512KiB output limit. A changed account or malformed/mismatched
transport withholds the page. Unavailable `gh`/`glab` authentication returns503
with a fixed sign-in recovery action. Discovery exposes no tokens and does not
authorize or perform a clone. Current operator admission is rechecked after
provider calls and at response-body release.

`POST /api/projects/repository-providers/github/sign-in` signs the Station's `gh`
in to github.com without a terminal and answers `GitHubSignInView` at once; `GET`
reads it and `DELETE` cancels. `signIn` is the current one (`null` before the
first), and `gitKeepsOwnSignIn` is true when Git's settings there name another
sign-in for exactly GitHub's address, which Station then leaves alone.
`onlyForStation` is true with Station's own copy of `gh`. The
`phase` goes from `starting` to `awaiting-approval`, which carries the one-time
`userCode` to enter at `https://github.com/login/device`, then `checking` and
`completed`, or ends as `failed` with a `reason` (`tool-missing`, `git-missing`,
`not-started`, `no-code`, `expired`, `not-confirmed`) or `cancelled`. There is one
sign-in at a time; a second `POST` joins it. `completed` means GitHub confirmed the
account, not that the tool ended without an error. All three are for the operator
in person, and a sign-in ends when its starter may no longer operate the Station.
No answer carries a token.

`GET /api/projects/repository-providers/github/account` answers `{"login": …}`: the
account signed in on the Station's computer, or `null`; 503 when GitHub can't be asked.
`POST /api/projects/repository-providers/github/sign-out` with `{"account": "<login>"}`
signs that account out in the Station computer's `gh`, for everything there that uses
the tool; newer versions also withdraw the sign-in at GitHub. It is for the operator in
person. When another account is active, nothing is signed out and the answer is 409
`github_account_changed`; when the account is still there afterwards, 503
`github_sign_out_failed`.

`POST /api/projects/repository-acquisitions` accepts
`{requestId, sourceUrl, sourceRef?, subdirectory?, projectName?, parentDirectory?}`. Retain the UUID `requestId` across uncertain
responses. The clone lies in `parentDirectory`, or in
[Station's folder for Projects](#where-a-new-project-goes), and is called like
`projectName`, or else like the repository. Until it is ready it has the name
`.station-clone-<requestId>-<attempt>` there; then it gets the first free name in
one step, which never replaces anything. A place that can't be used is 400 and
starts nothing. This host-local operation uses the operator's Git configuration;
operator authority is required for every read and write. The operator can start,
cancel, or retry from their own paired device with owner-device standing or
tailnet browser. Project route
admission returns 404 to members. Agent-originated internal requests that reach
the acquisition routes receive 403 with `code: "repository_operator_required"`.
Other request admission refusals, including origin, device scope and sign-in,
carry their own codes.

The response is `{success:true,data}` where `data.phase` is `acquiring`, `ready`,
`failed` or `cancelled`. A ready receipt includes `checkoutPath`, `canonicalRemote` and
`resolvedCommit`. Failed acquisition is a recorded domain result, returned with
HTTP 200 and a fixed safe explanation; `cause: "git-missing"` says the Station
computer has no Git, so the source is not at fault.
`cause: "github-sign-in"` says its Git has no sign-in at all for GitHub, which the
repository needs. Invalid input is 400 and records nothing;
`details` carries the validation reasons. For a refused source, `error` names
the rule it broke; a body that fails the request schema answers
`Validation failed`. Reuse of an ID for
a different source/ref is 409, and unavailable storage is 503.

`GET /api/projects/repository-acquisitions/:id` reads the receipt (404 when
absent). `POST /api/projects/repository-acquisitions/:id/retry` explicitly starts
a fresh directory for a failed or interrupted attempt. Repeating the original
POST returns the same receipt; it never retries acquisition implicitly. A ready
receipt is retained even if the remote branch later moves. Cross-process locking
serializes attempts. Optional `subdirectory` is a forward-slash repository-relative
directory without traversal or Git metadata segments. Acquisition verifies it
exists without a symlink redirect and returns `workingDirectory` separately from
the owned `checkoutPath`; Project creation rechecks the directory and retains the
subdirectory in source provenance. Raw subprocess output and credentials are not response data.

Operator-only `POST /api/projects/:slug/identity/repositories` accepts
`{expectedIdentity, expectedLocalProjectId, acquisitionId, useForCode}`. The
acquisition must be ready and identify a portable remote repository. The owner
rechecks its pinned checkout, binds its repository root with a current-binding
precondition, then updates the existing portable manifest under the exact local
Project revision and expected identity. Existing resources and primary selection
are preserved; `useForCode: true` explicitly selects the acquired subdirectory
as the execution root. It does not edit `ProjectConfig.workingDirectory` or
knowledge settings. An empty resource list requires `useForCode: true`; otherwise
the operation refuses to introduce an implicit code-work fallback. Changed
identity or binding returns 409. Authority is checked at
binding write, immediately before manifest rename and at response release.
Binding publication precedes manifest publication: an uncertain result may have
recorded a private binding without declaring the resource yet. Retrying the
same acquisition and expected identity recovers that intent; a different
binding requires explicit repair. No setup command or remote credential grant
is performed.

To correct the recorded repository, open **Checkout and access details** in
Project settings. For the current operator,
`GET /api/projects/:slug/identity?repositoryChoices=1` adds
`repositoryChoices` to the identity view. These are other canonical Git
addresses from the Project folder's configured remotes. An empty list offers
no change. Older Stations and ordinary identity readers omit the field.
If Station cannot verify the checkout, discovery and correction return 503.
**Check again** reads the current choices without submitting a change.

The operator can send `{expectedIdentity, expectedLocalProjectId, replaceWith}`
to `POST /api/projects/:slug/identity/repositories`. Use one listed address for
`replaceWith`. Station checks the folder again and refuses a stale choice,
Project or identity with 409. Refresh before choosing again. A correction
keeps the Project ID, folder and starting subdirectory. It changes no files in
the checkout and does not change Git's fetch or push settings.

This applies to a single Git repository without an explicit checkout binding,
acquisition record, aliases, default branch or repository-based knowledge
source. Another account's current or past membership, a pending invitation
that can still be accepted, a shared Task, another person's channel activity
or a known Station copy also prevents correction.

Operator-only `GET /api/projects/repository-acquisitions?sourceUrl=...&sourceRef=...&subdirectory=...`
searches at most 1000 retained operation directories and returns up to 20 ready
receipts matching canonical repository identity, requested ref and subdirectory.
This is discovery of historical receipts, not a fresh checkout verification.
`POST /api/projects/repository-acquisitions/:id/reuse` revalidates current origin,
pinned commit, cleanliness and selected directory, returning the same operation
without cloning or fetching. Drift returns 409 and preserves files. Both routes
recheck current operator authority after asynchronous work and guard response
release. Reusing a default-branch receipt retains its pinned commit even if the
remote default has since moved.

`POST /api/projects/repository-acquisitions/:id/cancel` records durable
cancellation for an acquiring or failed operation (404 if absent, 409 if already
ready). Cancel and retry require current in-person operator authority. Cancel
stops the clone child owned by this process and waits up to five seconds for
the operation to settle. It then removes the partial checkout when the owned
path is safe and no Project uses it. The receipt remains cancelled across
restart. `cleanup: 'pending'` records work for the next startup sweep.
Cancellation and terminal publication share a cross-process lock.

At startup an abandoned `acquiring` receipt becomes `failed` with
`interrupted: true` and a fixed restart message. If its clone was finished and
already lay in its place, the receipt becomes `ready` instead and names that
folder. The sweep tries partial
checkout cleanup, pending cleanup, and unclaimed checkouts from older cancelled
acquisitions. A verified checkout, a corrupt
receipt and a record locked by a live process are kept.

The request retains an explicit clone transport rather than deriving one from a
canonical identity. Clone, remote read, commit resolution and checkout
are bounded. The checkout is on `sourceRef` when that is a branch, or on the
default branch, and follows the remote's. A tag is checked out without a branch. The shared Git runner disables hooks. Before checkout, acquisition
refuses unsafe repository-local configuration and excludes system/global Git
configuration so repository attributes cannot select installed filters. Clone
transport still uses the operator's configured authentication.
A clone that fails is removed at once. Receipt publication failure
preserves uncertainty; inspect the operation before retrying. These endpoints do
not create a Project, install dependencies, authorize setup or promise that a
previously acquired directory remains unchanged.

To create a Project from a ready acquisition, send its UUID as
`repositoryAcquisitionId` in `POST /api/projects`. This requires the operator.
Station derives the owned checkout path; a supplied `workingDirectory` must
match it. Creation rechecks repository containment, origin, HEAD and a clean
working tree against a fresh index, including ignored/untracked files. Existing
index flags cannot hide edits from this check. Missing, changed or unverifiable
checkouts return 409 without deleting files. The Project retains a server-owned
`repositorySource` with acquisition ID/attempt, explicit source/ref, canonical
remote, commit and acquisition time. Clients cannot set or update this record.
It describes acquisition at creation, rather than granting execution authority
or asserting that future filesystem contents are unchanged.

## Reviewed operator setup

Local-operator-only `POST /api/projects/:slug/operator-setup/preview` accepts
`{id, expectedProjectId, command, inputPaths, timeoutSeconds?}`. `id` is a UUID;
`timeoutSeconds` is 1–600 (default 30). It records the command/deadline, exact
local Project ID, resolved execution directory, Git commit and declared input
hashes without executing. Inputs are execution-directory-relative regular files (32,
1 MiB each, 8 MiB total); missing inputs are recorded as absent. A different
intent cannot reuse an ID. Oversized receipts refuse before persistence with
room reserved for the eventual outcome. History is capped at 1,000 operations.

`POST /api/projects/:slug/operator-setup/:id/run` requires `{authorize: true}`.
It checks the current Project/root and declared inputs, durably records a start,
then launches the reviewed trusted command under its deadline and 1 MiB output
bounds. Per-Project locking serializes setup operations. Repeating the request
returns the retained outcome; started commands are never replayed. States are
`previewed`, `running`, `uncertain`, `succeeded`, `failed` and `stale`.
`GET /api/projects/:slug/operator-setup/:id` checks the retained outcome and
freshness. A missing or mismatched operation is409; unavailable storage is503;
missing authorization body is400. Current operator authority gates admission,
command launch and response release.

Abrupt owner loss leaves `uncertain` even if the directory later disappears;
the command may still run. Failed/running outcome reads do not require a healthy
checkout. No output or credentials are response data, and files are never rolled
back. POSIX same-group descendants are retired at shell exit/deadline; deliberate
group escape is not contained and the live deadline cannot survive server SIGKILL.
Windows preview refuses until descendant ownership is supported. These are local
operator command receipts, not portable preparation or filesystem isolation.
See [setup limits](../guides/connections.md#review-local-repository-setup).

## Knowledge source capabilities

`GET /api/knowledge/capabilities` reports `canManageSources`, `canAttachLegacy`
and `canCheckHostPaths` for the current request. It is a UI observation, not a
grant; mutation routes enforce their own policy. Account-bound readers may query
it and receive false for these operator capabilities. Missing or failed reads
keep management controls unavailable until a successful refresh.

When no usable embedding provider is available, `POST /api/knowledge/index/rebuild`,
`POST /api/knowledge/migrate` and a `POST /api/knowledge/index/search` that
needs a model answer 400 with `code: 'no_embedding_provider'`. This includes a
configured connection that Station can't use. Branch on the code; the `error`
sentence may be reworded.

### Scoped recall

With [Scoped recall](../guides/knowledge.md#scoped-recall-preview),
`POST /api/knowledge/index/search` accepts a query and up to 100 distinct
file root IDs in `rootIds` for a pinned search. Send matching registration
IDs in the same order. A changed or inaccessible selection returns 409
before embedding. Both options together, missing pairs or repeated roots
return 400.

| Registration option | Search |
| --- | --- |
| `localRegistrationId` as a string or array | Direct text with `index.mode` set to `local` |
| `indexedRegistrationId` as a string | One strict index search with `mode` set to `indexed`. Returns 503 without a model |
| `indexedRegistrationId` as an array, even for one source | Text plus model with `mode` set to `hybrid` when both rankings are used |

Direct and hybrid searches accept up to 1,024 characters without metadata
filters. A folder-only selection stays local. Hybrid search can return
`local` with `index.emptyIndex`, `index.staleRoots` or
`index.semanticUnavailable`. Check `skippedRoots`, `incompleteRoots`
and `scanLimitReached` before treating an empty result as complete.
Unpinned searches can combine Kit records with the index automatically.
Without a model they use direct reads. An unpinned empty selection searches
no roots.

For the `markdown-folder` adapter, send the operator-selected `storeRoot` to
`POST /api/knowledge/roots/validate`. Return its `folderIdentity` as
`expectedFolderIdentity` with that path to `POST /api/knowledge/roots`.
A missing or changed identity returns 409. The server pins the opaque
`folderIdentity` and rechecks it when serving file content. Keep this field in
the observed registration for disconnect. Folder records are read-only.
Use `localRegistrationId` for pinned search. An indexed folder query or a
folder-specific rebuild returns 400. Rebuilding all roots skips folders.
Unpinned mixed queries combine live text matches with indexed results.
`index.incompleteRoots` identifies partially readable sources. A search
limited to an unavailable folder returns 503. See [live folder limits](../guides/knowledge.md#search-a-live-folder-or-obsidian-vault).

`POST /api/knowledge/roots/:rootId/records` accepts `expectedRegistrationId`.
A mismatch or a registry unable to pin that registration returns 409 before
creation. Older hosts may ignore the field. A host from before December 21,
2026 honors it only while its Scoped recall preview is on.

<a id="private-memory-preview"></a>

## Private memory

With the default-off `privateMemory` setting on (it replaced the
`private-memory` Feature Preview on 2026-12-24; a home whose preview was on
keeps it on, and older clients still find `private-memory` as a `graduated`
catalog entry that follows it) on a personal Station, `POST /api/knowledge/memory/root` lets the host operator register their
author-private memory root. `POST /api/knowledge/memory/proposals` takes
`{requestKey, candidate, evidence}` and stages a Corpus create proposal; the
body is limited to 1 MiB. Matching retries return the same proposal ID, while
a conflicting key returns 409 with `REQUEST_KEY_CONFLICT`. `GET
/api/knowledge/memory/proposals` is the explicit owner-authorized proposal
query. Pending proposals do not appear in ordinary record lists or search.

The operator can also post `{requestKey, draft: {topic, value}}` to
`/api/knowledge/memory/proposals` or use `{replaces, value}` in the draft
to correct a reviewed claim by ID. The key is 1–128 characters, topic 1–80
and value 1–2,000. A new topic can create the private root. Success returns
201 with `data.id`. A conflicting key, duplicate topic, stale target or
competing correction returns 409. Approval requires a separate decision.

For chat preferences, `GET /api/knowledge/memory/chat-modes` returns
`data.modes` on supported personal hosts. The owner can read or update `/api/knowledge/memory/chats/:conversationId` with
`GET` or `PUT`. Send `{mode}` and read `data.mode`. The values are
`normal`, `read-only` and `temporary`. A missing route or a hosted Station
returns 404; with the `privateMemory` setting off, a current host answers 404
`setting_disabled`, and an older host whose preview is off answers 404 too.
Access to another person's chat is refused.

A chat a person starts gets [Station's default tools](../guides/self-configuring-agent.md#station-tools-in-your-own-chats).
To start one without them, add `"stationTools": "none"` to the foreground
message that starts the conversation. The field can only remove the tools,
is ignored on a send into a conversation that already started, and an older
Station ignores it.

To start a restricted chat, post the foreground message with
`initialChatMemoryMode` set to `read-only` or `temporary` to
`/api/orchestration/chat/with-private-memory`. Only a new, person-authored
chat on this Station can use this path. If the request fails, never retry
on the ordinary chat endpoint. Preserve the message key and the selection.

A fresh foreground Normal chat turn can return
`data.privateMemory: "pending-review"` after the provider accepts the message
and Station verifies the pending proposal in the owner's queue. Only the
host operator's direct, single-line request qualifies. Supported
[chat requests](../guides/knowledge.md#private-memory-preview) include
`Remember: topic = value`, personal facts, preferences, routines and
corrections to one current personal fact. A replay omits the field.
Review is still required.

To [delete a memory](../guides/knowledge.md#delete-a-memory), use the ID of the
proposal it began as. Both routes answer only the owner in person: an agent's
request gets 403.

- `GET /api/knowledge/memory/proposals/:id/deletion` changes nothing and returns
  `{ title, revision, alsoDeleted, kept }`. The lists hold the titles of memories
  that rest only on this one, and of those that also rest on something else.
- `DELETE /api/knowledge/memory/proposals/:id?revision=<revision>` removes the
  selected private memory from Station and returns `{ cleaned }`. With `false`,
  file cleanup is pending. Existing chats, backups and a connected Neo4j graph
  can still hold copies. A 409 with `memory_changed` means Station refused the
  request without deleting anything. Read the preview again. If the result is
  uncertain, repeat the request with the same revision. A previously successful
  request succeeds again.

Review, recall and briefing use the same authority, root-access check and
delivery-time recheck, advertised by the `privateMemoryReview` handshake flag
(withdrawn on hosted deployments):

- `GET /api/knowledge/memory/queue` returns `{ items, recallableWithoutReview }`.
  Each item has a `question`, plain-language `reasons`, the `proposed` claim, the
  `current` claim it conflicts with or replaces (or `null`), each with its source
  excerpt, a `status` of `pending` or `decided`, and the standing human
  `decision`. Optional `canDraftSkill: true` marks a current approved
  routine that was repeated after approval. Recheck the queue before export.
- `POST /api/knowledge/memory/queue/:itemId/open` marks that the reviewer opened
  the item; its review time starts here.
- `POST /api/knowledge/memory/queue/:itemId/decision` takes
  `{ outcome: accept|correct|reject|hold, correctedValue?, rationale?, requestKey?, fileAnchors? }`
  (16 KiB). The body is strict: a reviewer or `reviewerKind` field is a 400. The
  host records a Survey `ReviewDecision` with the reviewer it attested from the
  request, and returns `{ itemId, outcome, reviewerKind, promoted, reviewSeconds }`.
  `promoted` is true only when a human decision changed what recall and the brief
  show; a decision by anyone else is kept as a note. Every field comes from the
  record that was kept, so a retry with the same `requestKey` returns the first
  decision whatever the retry asked for. `hold` leaves the item in the queue.
  On confirmation or correction the owner can supply `fileAnchors` with a
  `projectSlug` and one to four workspace-relative `paths`. Station records
  the Project ID it can verify for that decision.
- `GET /api/knowledge/memory/recall?q=&limit=` returns `{ entries, withheld, notes }`.
  Entries carry the Kit's display `text`, `review.label`
  (`confirmed`, `corrected`, `in-review`, `unreviewed`), `review.routing` (`not-evaluated`, `uncontested` or `routed`), the source
  excerpt, and `replaces`, `replacedBy` and `conflictsWith`. A current reviewed
  claim eligible for an owner correction has `canCorrect: true`.
- `GET /api/knowledge/memory/brief[?includeUnreviewed=1]` returns the
  owner's brief for inspection (`text` is `null` when nothing qualifies,
  at most 6,144 bytes). An automatic first turn uses confirmed entries only.
  It also filters Project memories to the Session’s verified Project ID.
- `GET /api/knowledge/memory/measurement` returns `station.memory-measurement/1`:
  figures for the whole root, `runs` with one entry per distillation run,
  and `lineages` with one row per change, each naming its run.

Unknown identity, hosted access, Project membership and delegation do not grant
memory access. With the preview off, direct memory requests return the standard
`feature_preview_disabled` 404. Erasure is not exposed by these routes. See
[Private memory](../guides/knowledge.md#private-memory-preview).

## Project knowledge source identity

The operator's `GET /api/projects` response includes `hasKnowledge` when Station
can observe a regular document metadata file in the Project's local knowledge
namespaces or its legacy documents directory. The Project **Sources** list
reports registered stores. **Project knowledge** reports document and index
status.

New Project root registrations require `expectedProjectId`, compared with the
server-owned Project. A missing or mismatched precondition returns409. The
stored `projectId` is resolved on the server, not accepted from a caller. Managed storage uses that ID in its path.
Member reads require a registration bound to the admitted Project ID; a slug
match alone is insufficient. Legacy roots remain visible to the operator.

`POST /api/knowledge/roots/:id/attach-project` accepts
`{ expectedRoot, projectSlug, projectId }`. The operator explicitly selects an
unbound legacy Project registration and the current Project. A stale Project or
root returns409; malformed references return400. The registry compares the exact
observed root inside its file mutation before changing ownership. An already
bound registration cannot be reassigned. No files are moved or deleted. The
optional provider capability returns503 when unavailable on an older provider.

## Project document imports

`POST /api/knowledge/document-imports` accepts
`{ requestId, expectedRoot, documents: [{ filename, contentBase64 }] }`.
The UUID identifies one durable exact intent. Only current Project-bound,
generation-bearing `kit-default-store` registrations are supported. Inputs
must be canonical base64 of nonempty UTF-8 Markdown or text: up to eight files,
256 KiB each and 1 MiB decoded total. The HTTP body is bounded to 2 MiB.
The response contains per-file hash, byte count, record identity and observed
phase, plus an aggregate `pending | imported | partial | uncertain | unavailable`
phase. Reusing a UUID with changed files or registration returns 409.

`GET /api/knowledge/roots/:rootId/document-imports/:requestId` observes the saved
receipt. It may persist an observed publication witness or repair the store's
existing indexes; it does not create missing imported records.
`POST /api/knowledge/roots/:rootId/document-imports/:requestId/resume` accepts
`{ expectedRoot, retryUncertain }` and uses retained originals. Uncertain missing
publication is retried only with explicit `retryUncertain: true`. Previously
confirmed records that disappear stay unavailable. Import and receipt recovery
require current operator authority, including after asynchronous file locks.
If the saved registration has been disconnected or replaced, observing the
receipt or resuming the import with that registration returns 409.

`GET /api/knowledge/roots/:rootId/document-imports/:requestId/originals/:index`
downloads exact original bytes as a text attachment, with no-store and nosniff
headers. It requires root read access and rechecks current registration/access
before releasing the response. Disconnect retains the original bytes. Their
saved link returns 404, even after the same directory is registered again
under the same root ID. None of these routes expose a host
path or raw credential in errors. See [document import](../guides/knowledge.md#import-documents-from-your-computer).

## Experimental Project S3 sources

Only `STATION_EXPERIMENTAL_S3_SOURCES=1` enables these routes; otherwise data
routes return 404 and S3 Knowledge tools are not advertised. Real AWS acceptance
is outstanding. `GET /api/knowledge/s3-sources/capabilities` returns
`{ enabled, canManage }`. Operator-only `GET /api/knowledge/s3-sources/profiles`
returns existing host profile names and availability, never credential values.

The base path is `/api/knowledge/s3-sources/projects/:projectSlug`:

| Method and suffix | Contract |
| --- | --- |
| `GET` base | Current Project-visible `ProjectS3Source[]`; no profile or actor secret material |
| `POST` base | Operator selection `{ id: UUID, expectedProjectId, displayName, profile, accountId, region, bucket, prefix, shareWithProject: true }`; missing sharing consent refuses; stale Project returns409 |
| `POST /:sourceId/disconnect` | Operator `{ expectedSource }` exact comparison; retains a tombstone and never deletes S3 objects |
| `GET /:sourceId/objects?cursor=…` | One page of at most50 selected-prefix objects with ETag/size and optional continuation token; never a whole-bucket coverage claim |
| `GET /:sourceId/object?key=…&etag=…` | One nonempty UTF-8 Markdown/text object, at most256KiB, conditional on its listed ETag; returns source/object/hash/version/citation and observed text |

POST bodies are bounded to16KiB. Registrations bind the durable Project ID;
renames retain that binding and replacement slugs do not inherit it. Source
UUID reuse must match the exact original selection and actor. Disconnected UUIDs
cannot reconnect. Active reads require current Project view authority and exact
source identity, including after credential resolution, during body consumption
and at transport release. Operator-selected profiles are explicit shared source
grants, not a fallback for personal connected accounts. Client source listings
omit the profile identifier; only the operator profile chooser returns names.

Listings and reads use one AWS SDK attempt and a20-second bound. The bucket
owner is supplied as `ExpectedBucketOwner`; reads supply `IfMatch`. Unknown
credentials/permission/network failures return503, changed/deleted objects409,
and oversized supported reads413. No custom endpoint, S3 write/delete, import,
index or execution mount is exposed. See [the S3 guide](../guides/knowledge.md#experimental-read-only-s3-prefixes).

## Knowledge source disconnect

`POST /api/knowledge/roots/:id/disconnect` accepts `{ expectedRoot }`, the exact
`KnowledgeStoreRoot` observed from the root listing. It requires the ordinary
Knowledge operate transport scope and the root management policy. An invalid or
missing reference returns 400, an unavailable or unauthorized root returns 404,
and a changed registry entry returns 409. The built-in conversation root cannot
be disconnected. Successful disconnect removes only the registry entry and keeps
source files. Refresh and review a changed source before retrying.

`DELETE /api/knowledge/roots/:id` retains the older deregistration protocol
without an expected-root comparison. It now uses the same root management
policy. Sources uses the exact POST protocol.

Account-bound people may GET the root and adapter listings and the record/graph
read leaves for accessible Projects. Source registration, host-path validation
and member HTTP mutations remain refused. Pairing transport grants alone do not
supply Project membership or permission to name a host directory.

With [Scoped recall](../guides/knowledge.md#scoped-recall-preview),
`GET /api/knowledge/roots/:rootId/graph?expectedRegistrationId=…` reads one
registered default, Obsidian Kit or live Markdown source. A mismatched
registration returns 409. Access is checked again before delivery. The
response adds `registrationId` and `partial` to `data`, and `agent` and
`updatedAt` to its nodes. A bounded scan of up to 1,000 records excludes
expired and retired records. Edges connect distinct returned nodes through
stored links, creation sources or supported folder links. Beyond 5,000 links
the graph sets `partial` and `edgesTruncated` to true. No record bodies
are included. Omitting the parameter keeps the original graph response.

## Choosing a working folder

Naming a folder takes the authority to run commands there: for a paired
device, the operator's `coding:exec` grant (the same rule `POST /api/projects`
applies to a Project's folder). A device without it, including a `delegation`
or `standard` preset device, gets `403` with
`code: 'working-directory-not-granted'` and nothing starts or saves. The rule
covers exactly these routes:

- `POST /api/orchestration/delegations`, `/chat`, `/chat/delegated`,
  `/chat/background`, `/conversations/:conversationId/handoff` and
  `/conversations/:conversationId/staged-handoff`, when
  `target.workspace` is `{ kind: 'directory', cwd }`;
- `POST /api/tasks/:taskId/dispatch` and `POST /api/starter-work/launch`
  (`start-task`), when `runtimeConfig.cwd` is not the Task Project's own
  folder;
- `POST /api/projects/attach` with a `workingDirectory`, and
  `PUT /api/projects/:slug/identity/execution-root` setting a path.

A `{ kind: 'project' }` workspace is unchanged. The operator, and the desktop
app on the Station's own computer, are not decided by the rule. Other routes
that take a path are not covered by it.

Choosing a command for Station to run takes the same authority, decided by the
same check, and answers `403` with `code: 'command-not-granted'` and nothing saved
or run. It covers exactly: `POST /acp/connections`, and `PUT /acp/connections/:id`
when `command`, `args` or `cwd` change; `POST /acp/registry/:id/install` for a
public agent registry listing; `POST /integrations`, and
`PUT /integrations/:id`, when `command` or `args` are set or change; `POST
/api/projects/:slug/flow/runs/:runId/evidence/command`; and `PUT /config/app`
when `terminalShell` changes (an agent's station-control call may not change it
at all). The same code covers a tool server's `env` or `secretEnv` on a
command-launching server, a URL-transport record changed to launch a stored
command, `POST /api/plugins/install`, `/:name/recover` and `/:name/update`,
`POST /api/registry/plugins/install` and `POST /api/registry/integrations/install`;
entering an API key for a command-launching tool server from a paired device now
needs the grant. Binding a secret to a command-launching server
(`POST /api/secret-bindings/:id/bind`, `migrate-stored-env`, and `PUT` on a binding
already bound to one) and `POST /api/registry/agents/install` take it too. A bind is checked for a missing or hidden
binding too, so a caller without the grant gets `command-not-granted` there and one
with it gets the service's `404`; a person-owned binding still answers the
service's `400`; no env name is
exempt. A saved
Environment's dispatch that names no Project
is sent with the verified project folder; if that Station answers
`working-directory-not-granted`, the caller gets a fixed message naming a Project
or the grant.

A stored-environment migration accepts the current `executionReview` with the
binding selections. Confirm the local launch settings before submitting it.
Station turns the server off and checks the bound environment before deleting
the previous credential entries. The server stays off until a separate enable
action.

## Flow gate evaluation

`POST /api/projects/:slug/flow/runs/:runId/evaluate` returns Flow's committed
outcomes and run state. For a named gate on an already completed run, Station
binds re-evaluation to the prior run head. A concurrent head change returns
409. When the evaluation reopens that run, `data.reopened` identifies the
observed gate, verdict, missing expectations and any bounded diagnostics
recorded by Flow.

The run console exposes `display_diagnostics` beside a recorded gate outcome.
The projection carries expectation identifiers, available reason text and
bounded gap messages. Historical outcomes can omit diagnostics. A session
completion check that finds the run already complete emits `not-evaluated`
instead of claiming a fresh pass. One case differs: if that session was held at
a gate whose exception was accepted since, it emits the `pass` Flow recorded for
that gate.

## Integration capability status and Task write-back

`GET /api/integrations/status` is an operator-in-person read, not available to
Agents or members. It requires `orchestration:read` for paired Devices and
rechecks the current principal after probing. A refusal is 403; responses use
`Cache-Control: no-store`. Success is `{success: true, data: {connections}}`.
Each connection has `connectionId`, `provider`, and action records with
`action`, `computedBy`, `state`, and `reason`. GitHub observes `gh auth status
--hostname github.com --no-refresh` on the host, so a status read never
refreshes a credential. A GitHub CLI older than 2.103.0, which has no token
refresh, rejects that flag by name and is asked once more without it within the
same deadline. Success does not establish repository permissions. GitHub
reports `update-status` as `unverified` on a personal Station and
`unsupported` where Task updates are not served (hosted Stations). Automatic issue closure is unsupported. Discord
reports gateway state, and webhooks report configuration and active start
grants. Neither proves delivery. Slack is unavailable. Linear and Jira report
`unverified` on a personal Station and `unsupported` on a hosted one. Project and issue checks run only on request.
Probe diagnostics omit credentials.

`?include=github-authentication` additionally requests optional `authentication`
on the GitHub connection: `{state, observedAt, account?, scopes?}`. `observedAt`
is Unix milliseconds. Authority is checked before the probe and response release.
A Station from before December 21, 2026 with its **Repository sign-in details**
preview off returns 404 with `code: feature_preview_disabled`. Default requests keep
the earlier closed response shape, so older parsers receive no new fields.
An older host may ignore the opt-in and omit metadata; omission is not a healthy
account or a repository permission result.

The metadata read runs the Station’s `gh auth status --hostname github.com --json
hosts --no-refresh`, with the same older-CLI retry, never `--show-token`. It selects one active account, refuses
malformed/beyond-bound metadata, and projects only health, account and scopes.
Process/output bounds are five seconds/8 KiB and results cache for ten seconds.
JSON-mode exit zero alone is not sign-in proof. No credential refresh, login,
repository read/write, scoped credential binding or Peer aggregation is performed.


`GET /api/tasks/:taskId/write-back` requires the personal Task room's current
person and Task scope and paired `orchestration:read` where applicable. It is
mounted with the personal Task room runtime, not hosted Task execution.
The route rechecks Task incarnation and authority before returning; a refused
or missing Task is 404 and an unavailable store is 503. Success is
`{success: true, data: {entries}}` with `Cache-Control: no-store`.
Entries are ordered attempts with target, initiator, attempt time, state,
failure reason and `retryOf` identifying the first attempt. Terminal outcomes
are separate append-only records. The store refuses new attempts beyond 256
per Task incarnation. This history covers reviewed Jira and Linear changes and the GitHub updates below. Separate
PR routes and comments made outside Station do not appear here.

`POST /api/tasks/:taskId/write-back` requires a personal Station,
the personal operator, Task edit authority and paired `orchestration:operate`
where applicable. Pass `taskCreatedAt`, `action` and optional `comment`.
Actions are `status`, `comment` (up to 2,000 characters), `task` (supply
an HTTPS origin in `comment`), `pull` (kept PR links) and `result` (the
completed Task summary). The initial request only reads. It returns
`{success: true, data: {destination, actor, action, content, revision, blocked?}}`.
After review, repeat the request with the returned `revision` to send once,
or to record the `blocked` reason without writing to GitHub. The server
rechecks the Task, Project origin, host account and open issue. It refuses
changed or duplicate approvals and uncertain delivery with 409. A Station that does not serve
Task updates (hosted), or an inaccessible Task, returns 404, invalid input 400 and an
unverifiable target or missing content 422. Check history before retrying.
See the
[contracts](contracts.md#integration-status-and-task-write-back) and
[SDK](sdk.md#integration-capability-status-and-task-write-back).

**GitHub Task updates** let you inspect history, review and send updates in Task
Details for Tasks created from verified GitHub issues. **Jira and Linear**
shows history on Tasks imported from those trackers. The read route checks
Task authority on its own. Both were Feature Previews until 2026-12-21; the
catalog still lists them as on (`graduated: true`) on personal Stations,
where Task Details shows their controls. Retiring **Chat apps** (#6294)
leaves recorded attempts in the orchestration database, accessible through
this route and the SDK. Station ignores any saved `chat-apps` choice in
`<home>/config/feature-previews.json`.

## The Task board

`GET /api/tasks` is the operator's board of every Project's Tasks. A person (or
another Station) receives `{ success: true, data: [] }`: their Tasks are listed
in the Projects they were added to, through the Task room leaves. The board's
other `/api/tasks` leaves refuse them with 403.

## Create a Task from a chat proposal

The caller must be able to read and change the source Session. If they
can only read it, Station returns 404 and creates no Task.

`POST /api/tasks` accepts an optional `shapingSource: { sessionId, turnId }`
when a person accepts a chat proposal. The normal `title` carries the proposal title; `description`
carries the Goal sentence, and `proposalBrief` carries the accepted markdown for the shared Task document. Station requires an authorized, normally completed
assistant turn in the same Project (or a conversation without a Project), parses its `station-task-proposal` block using the shared contract, and requires an exact title, Goal and brief match. Inline edits are not supported; mismatches return 409 before creation. A brief longer than a Task document can hold (about 5,400 characters of plain text, against the 12,000-character proposal limit) returns 413 `task-document-full` before creation. Proposal seeding retains a replaceable revision candidate and does not consume the Station-wide receipt ledger. A full ledger therefore does not prevent Task creation or brief seeding. Missing document authority/runtime availability returns 503 before creation. Station then commits the Task and its `spawned_session` link together. When the chat belongs to the Task's Project and the person may read it, the same save links it as a work chat, as `POST /api/tasks/:taskId/work-chats` does: `DELETE` on that route takes it out again, a later acceptance of the same source does not restore it, and other readers see it only if they may read the chat. Reaccepting the
same source returns the existing Task; acceptance leaves `sessionId` and `agentId` unset. The user-sourced link records `shapingTurnId`, and `proposalBriefSaved: true` only after successful seeding. Changing its destination Project is
refused. This is Station proposal acceptance, not a Builder Kit gate receipt. Seeding uses the room runtime's human edit-plan/batch authority. Station repeats a seed that finds the document unavailable twice, after 0.3 and 1.2 seconds. If it stays unavailable, the response is 503 with a recovery message after the Task and Session link have persisted; retrying the same source reuses that Task and seeds only an empty document. Concurrent accepts that commit the matching brief both succeed. A successful response is returned after seeding. This is recoverable creation across the graph and document stores, not a cross-store transaction.

### A chat an automation rule started

A chat started by an automation rule is held. So is a later Session of the
same conversation, and a chat the held chat's Agent delegated to, which
counts as its own. A person's Start of a rule's Task starts an ordinary
chat. Station refuses these for a held chat, whatever the Feature Preview
state:

- `shapingSource` naming the chat, a Task reference to it on any Task but the
  rule's own, and a share link for one of its answers. Each answers 403
  `{ success: false, code: "automation_chat_held", error }`, with `error`
  set to `AUTOMATION_CHAT_HELD_MESSAGE`. A caller who cannot read the chat
  gets the route's own answer instead.
- `POST /api/environments/peers/:id/conversation-handoffs` for the chat. It
  answers the same 403 once the caller's read of the chat is confirmed. It
  sends nothing to the peer.
- A Station Control caller from another conversation reading the chat or
  sending it work, and a request a paired Station forwarded. These answer
  403 `automation_chat_held` with `AUTOMATION_CHAT_HELD_READ_MESSAGE`, after
  the caller's ordinary read is admitted:
  - `GET /api/conversations/:id/read`;
  - `GET /agents/:slug/conversations/:id/messages`;
  - `GET /api/orchestration/session-activity/:sessionId/digest`;
  - `POST /api/search/read-message`;
  - `GET /api/orchestration/sessions/:threadId`, its `event-page` and its
    `event-window`;
  - `GET /api/orchestration/sessions/:threadId/turns/:turnId/basis`;
  - `GET /api/orchestration/sessions/:threadId/turns/:turnId/assessment/target`,
    and `PUT` and `DELETE` of that turn's `assessment` and `narrative`;
  - `GET /api/tasks/:taskId/basis`, `POST /api/tasks/:taskId/basis/app-read`
    and the Task reference reads, when an answer, input or kept tool result
    in them came from the chat;
  - `POST /api/orchestration/session-control/send` and
    `POST /api/orchestration/session-control/interrupt`;
  - `POST /api/orchestration/chat` naming the chat's `conversationId`;
  - `POST /api/orchestration/chat/:conversationId/continue`;
  - `GET /api/orchestration/delegations/:taskId` and its `events`, for a
    held chat's delegated task;
  - `POST /api/orchestration/delegations/:taskId/continue`, `respond` and
    `interrupt`;
  - `POST /api/orchestration/conversations/:conversationId/memory-continuation`;
  - `GET /api/orchestration/session-control/:sessionId/wait`;
  - `POST /api/orchestration/commands` acting on the chat (a steer, an
    adoption, an interrupt, a stop, a discard, an approval).
- An outside Agent's `search_conversations`, `list_active_work` and
  `list_project_activity` leave the held chat out, the same as a chat outside
  its grant.
- In that caller's searches, `GET /api/conversations/work/search`,
  `POST /api/search` and the knowledge search
  `POST /api/knowledge/index/search` leave the chat's rows out, so no snippet
  of it is returned. On the `root:conversations` knowledge root,
  `GET /api/knowledge/roots/:rootId/records` leaves it out and
  `GET /api/knowledge/roots/:rootId/records/:id` answers 404 for it.
  `GET /monitoring/events` (history and live) leaves out its rows, and
  content rows that name no Session. For a
  job whose runs land in the chat, `GET /scheduler/jobs/:target/logs`
  answers the read refusal, and `GET /api/runs`, `GET /api/runs/:runId` and
  `POST /api/runs/output` leave its runs out; the job's state and schedule
  stay listed. In
  another Session's `GET /api/orchestration/station-control/task-brief`,
  the held chat's line keeps its state and loses its last request and
  outcome.
- The held chat's own Agent, or a delegate's, sending work into, starting,
  interrupting or renaming (`POST /api/conversations/:id/agent-title`) a
  conversation other than its own and its delegates, here or on another
  Station, through the same routes. These answer 403 `automation_chat_held`
  with `AUTOMATION_CHAT_HELD_SEND_MESSAGE`. A new chat it starts here is its
  delegate and is held with it.
- The held chat's own Agent, or a delegate's, deleting another conversation
  (`DELETE /agents/:slug/conversations/:id`) or writing an assessment or
  narrative of another chat's turn. These answer 403 `automation_chat_held`
  with `AUTOMATION_CHAT_HELD_CHANGE_MESSAGE`.
- The held chat's own Agent, or a delegate's, starting work outside its
  chat: `POST /scheduler/jobs`, `PUT /scheduler/jobs/:target`, its `enable`
  and `POST /scheduler/jobs/:target/run` for a job whose runs would not all
  land in its own chat, `POST /scheduler/jobs/:target/monitor/restart`, and
  `POST /api/projects/:slug/reviews`. These answer
  403 `automation_chat_held` with `AUTOMATION_CHAT_HELD_START_MESSAGE`. A
  later Session a person's turn starts in the conversation acts for that
  person, so this does not rest on the role.

The chat's own Agent, its delegates, a person in the app and Station itself
are not refused. A request from an Agent with no caller identity is refused,
because it cannot show the chat is its own.

A coordinator chat's wake names a held chat's Session and its state but
quotes none of its notification title.

Not held: the chat's title in lists (taken from the first prompt, and the
Agent can set it); state in lists and the session read model (a claim's
note in Project activity rows, a Session's child-work title and progress,
last runtime error and blocked reason); the session inventory (attachment names, tool names,
output items, child Session ids); what the chat's own Agent writes to its
Task, Project memory, the library and notifications; the person's own export;
and whole-home transfer.

`GET /api/orchestration/sessions/:threadId/automation-hold` returns
`{ held }` for a Session the caller can read. Otherwise it returns 404.

## Task remote delegations

`GET /api/tasks/:taskId/remote-delegations` returns up to 20 recent attempts
for the Task's lead conversation on a personal Station. The read requires
the **Remote delegation recovery** setting (`peerDelegationRecovery`; off, it
answers `404` with `code: "setting_disabled"`), the current Station operator
in person, and access to the Task and conversation. The response is private
and uncached.

Each attempt identifies the original runner and attempt ID and records
`unknown`, `refused` or `accepted` evidence. An accepted entry includes the
runner's Task and turn IDs and the bounded delivery text if the original
turn's result is retained. For a prepared attempt with matching Git evidence,
`evidence.workspaceRevision` contains `resourceId`, `scheme: 'git-commit'`,
`value` (the full object ID), and `checkedAt`. `more` indicates older attempts
were omitted.
The read queries the coordinator's records and sends no request to the runner.

## A Task's worktree

`GET /api/tasks/:taskId` answers the opened Task. When its Project isolates
Sessions in worktrees and the Task has one, the response adds
`taskWorktree: {path, branch, kept?}`, and `workspaceBinding.worktreePath`
and `branch` name that worktree; `workspaceBinding.workingDirectory` stays the
Project checkout. `kept: {reason, at, detail?}` explains why Station kept the
worktree or its branch after the Task finished. Reasons include `policy`,
`uncommitted`, `unpushed`, `session-running`, `unsafe-config`, and `failed`.
`checked-out-elsewhere` means another checkout still needs the branch.
`branch-recreated` means the branch was recreated during cleanup and kept.
See [Task dispatch](../design/task-dispatcher.md#workspace-isolation) (#4507).

The Task dispatch and board-intent routes return 409 for a Task worktree
refusal. `task-worktree-locked`, `task-worktree-has-submodules`,
`task-worktree-parent-unavailable` and
`task-worktree-create-unfinished` carry `details.worktreePath`.
`task-worktree-parent-unavailable` also carries `details.worktreeParentPath`.
`task-worktree-project-dirty` carries up to three filenames in
`details.changedPaths` and a `details.remainingChangedPathCount`.
Station can also report `task-worktree-path-occupied`,
`task-worktree-branch-in-use`, `task-worktree-base-unavailable`,
`task-worktree-uses-jj`, or `task-worktree-repository-config` when preparing the checkout.

`GET /api/tasks?projectId=` carries the same `taskWorktree` (or
`taskWorktreeUnknown: true` when the worktree record cannot be read and a
worktree exists on disk) on each row, from one record read per list. A row's
`workspaceBinding` stays as recorded at creation; a reader shows
`taskWorktree` first. A worktree record left by an earlier Task with the same
id is not projected. The optional `limit` query parameter accepts an integer
from 1 through 100; invalid values return 400. It selects the most recently
updated Tasks within the Project before work-chat, memory, summary and worktree
enrichment. Omitting `limit` returns the complete list. The canonical store
read remains a full read; this limit bounds enrichment and response rows.

## Personal Work map

The [Work map routes](../../src-server/routes/orchestration/work-follow-up.ts)
run on personal Stations for the current human operator. Disabled preview
requests return 404. Other callers are refused. Reads are private, no-store.

- `GET /api/pull-request-feedback/work-map` returns a snapshot with items,
  notification preferences, observation time and revision. Pass `?since=`
  with the previous revision. A delta includes every current key in order
  and the changed rows. Drop keys absent from the response. A response
  without keys replaces the entire snapshot.
- `GET /api/pull-request-feedback/work-map?projection=review-selection`
  returns `{success: true, data: WorkReviewSelection | null}`. Only the
  [selected package](../guides/distribution-profiles.md#offer-a-review-order)
  is inspected. Missing, incompatible and changed packages yield null.
  No Project inventory or local bindings are read.
- `POST /api/pull-request-feedback/work-map` accepts a strict
  [WorkEdit](../../packages/contracts/src/work-follow-up.ts), up to 12 KiB.
  A create requires a UUID and an accessible Task incarnation or session.
  An exact retry reuses the record. Updates use the current history length
  as revision. Settings carry their own revision. Invalid input returns 400
  and a stale edit or changed source returns 409. Refetch after a write.

- `GET /api/pull-request-feedback/work-map/review-draft` returns the
  personal owner's [draft state](contracts.md#private-review-drafts).
  Initially `current`, `previous` and `revision` are null. An older Station
  may return 404. Check the preview and update Station if needed.
- `POST /api/pull-request-feedback/work-map/review-draft` takes
  `{expectedRevision, draft}` up to 2 KiB. Use the last returned revision.
  A change saves the old draft as `previous` and returns the new state.
  An identical retry returns the current state without rotating history.
  For a different stale edit (409), read again and compare before saving.
  To undo, submit `previous` against the current revision. Invalid choices
  and additional fields return 400. The [store](../../src-server/services/projects/work-review-draft.ts)
  holds choices only. No Task, schedule, grant or message is created.

## Read Project work facts

Use `projection=work-facts&projectId=<local-id>` on the GETs below.
All return `{success: true, data: ProjectWorkFacts}`. Choose the audience
before reading. Private reads require the Work map preview.

- `GET /api/pull-request-feedback/work-map` uses the personal Work map.
  Each page reads the Task graph, joins local Session and PR records,
  checks readable active claims against Session liveness and reads eligible
  supervision records. Liveness can refresh the Session read model.
  More than 500 visible active claims leaves claims unknown. Cached PR
  observations need a head and valid time within the last 15 minutes to
  carry a verdict. Older observations are stale. This read never contacts
  the forge. Linked PR waits require linked snapshots and readable chats.
- `GET /api/projects/:slug/room/coordinator` on personal Stations requires
  the same owner and Work map access, plus view access in `#general`. It uses the same private read. Both private paths
  can report free coordinator slots against the Project setting when the
  coordinator is readable and occupying rows belong to this room.
- `GET /api/projects/:slug/shared-work` requires Project read access and
  a matching local Project ID. It checks explicit shares (up to 512), Task state
  and publication access, then repeats that check before releasing the
  response. Only shared summaries are in scope. This deployment has no
  room coordinator. Slots, private claims, supervision and PR evidence
  stay unavailable.

`limit` defaults to 25 and accepts 1 through 50. It bounds Task rows.
Each page still scans the authorized inventory and has a 1 MiB data budget.
Rows follow Task ID order. `coverage: complete` applies only to this
audience's Task inventory in one response. For `coverage: page`, pass
`nextCursor` as `cursor` until it is absent. A malformed page request
returns 400. A changed revision returns 409. Discard the pages and start
again. An unavailable read gives no evidence that work is clear.

The [coordinator](../../src-server/services/projects/project-room-coordinator.ts)
reads these facts separately from preparing a reply. Its 12-row working
set and a room Agent's bounded context (16 items, 4096 bytes) cannot prove
coverage. The projection starts no work, reserves no proposal and needs
no transcript, digest or model turn.

## Pull request facts for the Task board

`GET /api/tasks/pull-request-facts?projectId=` answers
`{observedAt, tasks: {[taskId]: {taskCreatedAt, pullRequests, partial?}}}`
for the Project's live Tasks (not done or canceled). Pass `taskId` to
restrict the read to one Task in that Project. Each entry lists the
pull requests kept on that Task whose declaring session the requester may
read, each read from its provider at its exact identity:
`status: {state: "current", pullRequestState, title, draft?, reviewDecision?,
readiness?, mergeability, sourceBranch, headSha?}` or `{state: "unavailable" |
"unsupported", reason}`. A current fact carries `feedback: {state, headSha,
at?}` (`watching`, `waiting-on-checks`, `sent`, `fixing` or `paused`) only
while the `pullRequestAgentFeedback` setting is on and the requester may
read the chat that gets that pull request's feedback. It is per Task:
`fixing` only when that chat is the Task's own run and its open turn is a
failing-checks feedback message. `readiness` is `clean`, `blocked`, `checks-not-passing`,
`conflicting`, `behind`, `draft` or `unknown`; absent means the provider did
not report it. On GitHub `checks-not-passing` is `UNSTABLE`: some checks are
failing or still pending, none of them required. A failing required check is
`BLOCKED`, which the board words "Blocked by repository rules" (a known limit:
it does not yet say which rule). Pull requests kept on the most recently
updated Tasks are read first, at most 60 distinct ones, 4 at a time. The
answer waits at most 8 seconds: a pull request past the bound, or not read by
then, is listed `unavailable` and its Task is `partial`. Reads still pending
at the deadline keep going in the background, so the next refresh finds them.
GitHub reads ask for status fields only and share one `gh pr view` per pull
request for 150 seconds (longer than the board's 120-second refresh); a write
to the repository through Station clears it. Each fact's `observedAt` is when
the forge was read, which for a shared answer is earlier than the request.
Known limit: a change made outside Station (on the forge, or by an agent's own
`gh`) can take up to about two board refreshes (roughly 240 seconds) to show,
because a refresh inside the 150-second cache window is answered from the
cache. The read moves no Task (close-on-merge is separate) and is
`Cache-Control: private, no-store`. `projectId` is required (`400` without
it, before anything else). A hosted request answers `tasks: {}`. A requester whose
standing changed during the reads gets `404` with `code:
"request_principal_changed"`, which a client can tell from a Station without
this route (a plain `404`). The board derives its lanes
from these facts with `deriveTaskLane`
([`task-lane`](../../packages/contracts/src/task-lane.ts)).

## Start a Task from a tracker item

With **Jira and Linear** enabled on a personal Station, the current human
operator can send JSON commands with `provider` (`jira` or `linear`) and `op`
to `POST /api/projects/:slug/work-items/tracker`. The body limit is 16 KiB.
Paired owner devices need `orchestration:operate`. Account changes use
`POST /api/projects/:slug/work-items/tracker/account` and `access:manage`.

| Endpoint | Operation | Input and result |
| --- | --- | --- |
| Account | `connect` | `owner` (site or workspace), `board` key, `token`, Jira `email`. Verifies the person and board. Returns public account settings. |
| Account | `configure` | Current `account` revision, `comments` boolean, `statuses` mapping Task statuses to distinct native IDs and optional HTTPS `stationOrigin`. Replaces preferences. |
| Account | `disconnect` | Remove the binding and credential locally. |
| Tracker | `account` | Verify the current account and list workflow states, or return an empty object when disconnected. |
| Tracker | `search` | Title `query` (up to 160 characters) and optional `cursor`. Returns up to 20 issues and a continuation cursor when available. |
| Tracker | `preview`, `import` | Pass `issue` as a key, canonical URL or scoped reference. Echo the preview’s `review` with import. Returns Task ID, `existing` and `briefSaved`. |
| Tracker | `task`, `send` | Pass `taskId`. Send also needs the current `review` and a proposed `action` ID. The server derives the payload and checks issue, Task and session access again. Read the write log for delivery outcomes. |

Responses use the Station envelope and disable caching. Invalid commands
return 400, unavailable access returns 404, and stale or unverifiable
targets return 422. [Setup and limits](../user/getting-started.md#connect-jira-cloud-or-linear).

On a personal Station, the operator
can request `GET /api/projects/:slug/work-items?githubIssues=&page=1`.
An empty search lists open issues from the local Project’s GitHub origin.
Supply words, `label:`, `assignee:`, a number or a canonical issue URL to
filter. The search accepts up to 160 characters and pages 1 through 50.
The response contains `providers: []` and `githubIssues` with `repository`,
`items` (up to 20 observations), `hasMore` and `partial`. Omitting the
`githubIssues` parameter preserves the ordinary provider listing.

Set `githubIssueImport: true` on either create request below to use a
fresh read of an open issue in that repository in place of board membership.
On `POST /api/tasks` this requires a verified shaping proposal. For the
operator, `GET /api/tasks/sessions/:sessionId/relations` can return
`shapingIssueRef` from the first person-authored prompt in that Session.
When present, only that issue can be imported from this proposal. Otherwise
the goal must have one `Source: https://github.com/owner/repo/issues/42`
line naming the requested issue. The accepted proposal supplies the brief.
The preview is checked at request time. It returns `404` when disabled,
`403` for a non-operator, `422` for an ineligible issue or missing GitHub
origin, and `503` for an unavailable tracker. A successful import records
the same Project provenance and uses the same duplicate checks as the board.

By default, `POST /api/tasks/from-work-item` takes `{projectId, workItemRef, agentId?,
workspaceBinding?}`, where `workItemRef` is a `github:owner/repo#N` issue the
Project's board lists; owner and repository compare case-insensitively and
are stored lowercase. The board is checked first. When the issue already has
a Task that is not done or canceled, the response is `200` with
`existing: true` and that Task, or, when it is in another Project, only
`{id, projectId}` with `elsewhere: true`.
Otherwise Station re-reads the issue through the host's `gh` login, creates a
Task seeded with the issue body and its latest comments, and answers `201`
with `briefSaved` saying whether that copy reached the Task document. A ref
that is not a github.com issue is `422`, a ref the board does not list is
`404`, and a failed read is `404` (not found), `422` (unsupported) or `503`
(no `gh` login, or unavailable).

By default, `POST /api/tasks` with a `workItemRef` in the `github:` namespace accepts it
only when it is a github.com issue ref (else `422`) and the Project's board
lists it (else `404`), and records `workItemProvenance: "project-board"`.
Any create naming a work item that already has a Task that is not done or
canceled is `409` `work_item_has_open_task`, with `data: {taskId,
projectId}`. A Project-verified GitHub ref is matched across Projects (against
other Project-verified Tasks); every other ref only within the same Project.
`workItemRef` is at most 512 characters and `sourceProvider` at most 128.

`GET /api/tasks/:taskId/work-item` re-reads the linked item for the Task
header, returning comments created after the Task's `workItemObservedAt`.
It reads only a ref with `workItemProvenance: "project-board"`; any other
answers `unsupported` without reading the tracker.
Both routes are personal-runtime only (hosted requests get `404`), and no
Station Control tool names them. See
[Tracker-backed Tasks](../design/tracker-backed-tasks.md).

## Account-bound Task room access

Everybody except the Station's owner needs a current Project role and
the Task must be shared with that Project. This holds for an account, a
network login such as Tailscale, a token or a device tied to a person.
The room checks access on every read and write and for
every frame of a live stream, and refuses as for a Task that doesn't exist.

On a personal Station, an account-bound Device may reach the exact Task room
leaves `GET /api/tasks/:taskId/room`, `/room/history`, `/room/document` and
`/room/events`, and `POST /room/messages`, `/room/live` and `/room/edit-plan`.
Reads require `orchestration:read`; POSTs require `orchestration:operate`.
The resolved account must have current Project membership and the Task must be
explicitly shared to that exact Project and Task incarnation. `view` admits
room reads and presence, `discuss` admits messages, and `edit` admits edit
planning. An unshared Task or a membership action refused by the room returns
404; transport and account gates can refuse earlier. The member
revision and current transport/account authority are checked again before
effects and delivery. Membership changes wake subscribed streams; an invalid
captured admission closes the stream, and the 15-second idle recheck remains.

Account-bound Devices cannot settle `/room/batches` or reach attachments,
memory, personal review or personal agent requests. Discovery omits document writing.
[Shared Task agent requests](#shared-task-agent-requests) use a separate
preview, publication check and execute permission. Member history and live
updates carry only messages from people, never an agent's answer or its chat
IDs. The default-off
`task-collaboration` preview changes member presentation and adds a
[publication review](#review-a-task-audience-before-publishing).
Room permissions stay the same. Hosted and human acceptance remain open.

### Shared Task updates

`GET /api/projects/:slug/shared-work/:taskId/history?share=<publication-id>`
with `Accept: text/event-stream` watches a single publication. Station checks
current Project access and the exact published Task before releasing each
frame. The stream sends `changed` for human discussion and `document-changed`
for a saved Brief, including one of each when the stream opens. Both carry
only `{}`. Use the same publication ID to read `history` or `document` again.
An edit plan, a duplicate submission or a cursor movement triggers no Brief
update. Refresh manually on older hosts.

After withdrawing a publication, the host closes its open streams without
waiting for a heartbeat. No final content or reason is sent. On disconnect,
read again against that publication before treating it as current. Network
loss can also end a stream.

### Shared Task presence

Shared Task presence is served on personal Stations.
The [guest endpoint](../../src-server/routes/projects/shared-task-presence.ts)
uses `/api/projects/:slug/shared-work/:taskId/presence?share=<publication-id>`.
Send exactly one `share` query parameter. Supply `X-Station-Presence` as
`encodeURIComponent(JSON.stringify({ project, task: { id, createdAt }, principalId }))`.
Use the exact Project scope and Task from the shared listing and the signed-in
account ID. These values identify the expected visit. Station independently
checks the account, approved browser, membership, Task incarnation and share.

| Request | Required access | Result |
| --- | --- | --- |
| GET | Direct account session, matching approved Device with `orchestration:read`, Project `view` | Other people who chose to appear in this publication |
| POST `show` | Same plus `orchestration:operate` and a current participating Device | Start a 30-second visit and return its `leaseId` |
| POST `renew` | Same person, browser, session, publication, generation and live lease | Extend this visit for another 30 seconds |
| POST `typing` | Same checks as renewal plus Project `discuss` and `X-Station-Typing: 1` | Set or clear this visit’s activity without extending the visit |
| POST `hide` | Same checks as renewal | End this visit. A second visible tab can keep the person visible. |

POST accepts up to 2 KiB of JSON. Send `{ command, generation, visitId }` for
`show`, using the generation from GET and a new visit UUID. Include the
returned `leaseId` on `renew` and `hide`. Renew every 10 seconds while visible.
Neither a GET nor a subscription publishes a person.

A successful response wraps `data` in `{ success: true, data }`. Its version is
`station.shared-task-presence/v1`. It includes `shareId`, `generation`,
`canPublish` and `people` with opaque `key` and `label` pairs. A publisher
can preview `selfLabel` before consenting. Show, renew and typing return the
visit’s `leaseId`. The [service](../../src-server/services/projects/shared-task-presence.ts)
counts each person once across visits and excludes the reader. A label such as
**Participant 123** applies to this publication. It cannot identify a message
author, a Device or a member in another Task.

**Optional typing indicators.** Include `X-Station-Typing: 1` on presence
GET and POST to receive the following optional fields. Without this header
the original roster shape is unchanged and the typing command is unavailable.

| Field | When it appears |
| --- | --- |
| `canType: true` | The caller can publish presence and has `discuss`. Ask separately before sharing typing. |
| `people[].typing: true` | At least one visible visit for this person has current typing activity. Even read-only observers can see it. |

After consent and a successful `show`, send exactly
`{ command: 'typing', generation, visitId, leaseId, sequence, typing }`.
Use a positive safe integer `sequence` that increases across starts, refreshes
and stops within the visit. Older and equal values are refused. Send `true`
while editing a reply and `false` on stop. Never send draft text or cursor
positions. A missed stop expires five seconds after the last accepted `true`.
No typing activity enters Task history.

The [history watch](#shared-task-updates) accepts the optional `X-Station-Presence` header.
Eligible subscribers get `presence-available` on admission and
`presence-changed` when a fresh GET is due. A refresh hint also arrives on
the 10-second sweep while others are visible. `presence-unavailable` clears
the roster. Each frame carries only `{}`. Losing access to the underlying
publication can end the stream. Clear presence on disconnect and wait for
a new admission. A Station that does not serve presence leaves the ordinary
Brief and Chat watch unchanged.

A Station that does not serve presence returns 404. A host released before
the `shared-task-presence` preview graduated (2026-12-21) returns 404 with
`code: 'feature_preview_disabled'` while that preview is off. Unknown routes,
stale visits and denied requests can also return 404. Earlier authentication gates can refuse access
first. A full publication or exhausted lease capacity returns 429 on show.
The service permits two live visits per person and 32 people per publication.
Withdrawing and sharing again requires fresh consent. Restart clears all visits.

## Task room attachments

Personal Task rooms expose these authenticated routes:

- `POST /api/tasks/:taskId/room/attachments` takes `{taskCreatedAt, attachments}`,
  where each input has `kind`, `name`, `mimeType`, `size` and an inline `dataUrl`.
  It returns `{success: true, data: TaskRoomAttachment[]}`. Limits are five files,
  5 MiB each and 15 MiB decoded total. An image's bytes must start with the
  declared image type's signature (a prefix check, not a full decode). This exact POST has a 22 MiB JSON body
  ceiling and the standard mutation rate budget. If the batch's new unique
  bytes would exceed the Task room store's size budget, the request returns 409
  before publishing any files in the batch.
- `GET /api/tasks/:taskId/room/attachments/:attachmentId?taskCreatedAt=...`
  returns authenticated bytes as `application/octet-stream`, with `nosniff`,
  sandbox CSP and `private, no-cache`. Unavailable reads return 404 and `no-store`.

Upload and resolution require current room message-write authority; reads require
history-read authority. Station rechecks upload authority and the current Task
binding while holding the store-wide lock through publication. The canonical
Project, Task and creation time bind each reference. Returned descriptors can be sent as optional `attachments` on room
messages, `taskRoomRequest` on delegation, or `taskRoomReply` on continuation.
Public requests carry references rather than paths or provider input bytes.
See [SDK calls](sdk.md#task-room-attachments) and
[persistence compatibility](../design/task-room-agent-requests.md#images-and-files).

## Task memory

Task memory (#4003) is a Task's summary and keyed records; see
[Tracker-backed Tasks](../design/tracker-backed-tasks.md#task-memory). A
person reads and writes it with the Task room's request authority. These are
personal-runtime routes; hosted tenancy composes no Task room.

- `GET /api/tasks/:taskId/room/memory` returns `station.task-memory/v1`: the
  current `summary` (absent until the first write), every key's newest record
  version in any state, and the limits. Hosts that accept conditional answers
  also return `supportsAnswerVersionCheck: true`.
- `GET /api/tasks/:taskId/room/memory/summary/revisions?limit=1..100` returns
  the newest summary revisions and the total.
- `PUT /api/tasks/:taskId/room/memory/summary` takes `{text, baseRevision}`.
  A stale `baseRevision` is `409` with `code: "task_summary_stale_base"` and
  the `current` revision; over 4,000 characters is `400`
  (`task_summary_too_long`).
- `POST /api/tasks/:taskId/room/memory/records` takes `{kind, key, action?,
  text?, importance?, reason?, keepInBrief?, expectedVersion?}`. A person
  can bind an answer to the question version they read with `expectedVersion`.
  If another writer replaces that open question first, Station returns
  `409 task_question_version_changed` and preserves the replacement as open.
  Clients omit the version when the memory read does not advertise support.
  Older callers may omit the version. On this personal route, an
  `answer` with `keepInBrief: true` retains that version for new Task sessions
  and engine handoffs. A Station from before December 21, 2026 with its Task
  answer handoff preview off returns `404 feature_preview_disabled`. An invalid key is `400`
  (`task_record_key_invalid`); a live-record cap, a missing record or a state
  that does not allow the action is `409`.
  A recorded answer also queues one message for the Task's lead Session
  ([lead wake](../design/tracker-backed-tasks.md#lead-wake)). The response
  does not report it, and a failed delivery does not change the response.

Agents write through Station Control: `task_summary_update` and
`task_record` (REST sides `POST /api/orchestration/station-control/task-summary`
and `…/task-record`, internal-only, keyed on the verified caller's own bound
Task). `GET /api/orchestration/station-control/task-brief` takes an optional
`include=all_records|summary_history`. `GET /api/tasks` adds
`openQuestionCount` to a Task with open questions, and `latestReport`
(`{text, at}`: the first line of its current Task summary, at most 160
characters, and when that revision was written) to a Task with a summary.

If the open-question count cannot be read, the list still returns the Tasks
with `openQuestionCountUnavailable: true`. Treat counts as incomplete until
the next successful read. A positive count
includes only automation questions routed to the current reader, alongside
ordinary questions. `openAutomationWaitIds` lists the included automation
waits for that Task, or an empty array if none qualify. Neither a count nor
a wait ID authorizes an answer. The answer route rechecks the person, the
wait and the run.

Task-list rows can also include `workChatConversationIds`, an optional array
of canonical Conversation IDs for Inbox presentation. It combines the Task's
primary Session, dispatched independent Task-room requests, and explicit
work-chat links. Each association is rechecked against the current Task and
Project incarnation and the caller's Conversation read authority before
delivery. It grants no access and does not modify the Task's lead assignment.
The list includes `hasDispatchedRoomRequest: true` only when the caller can
read a confirmed independent Agent request's Conversation. A linked chat or
an unconfirmed request alone leaves the field absent. It gives no indication
that a turn is running. For the Station's own operator the row carries
`allWorkChatsReadable: true` when the list holds every chat of the Task. Nobody
else receives it, with or without a chat they may not read. Older servers may
omit these fields.

For an `in_progress` Task without a lead Session, `GET /api/tasks/:taskId/graph`
can include the same flag on `task`. The graph omits the Conversation ID
list and uses `private, no-store`. If the progress lookup fails, the caller
can still read the graph without the flag. A changed principal or replaced
Task during the lookup returns `404`.

### Lessons from a done Task

When a Task is done, its active, standing decisions and dead ends are
candidates for the Project's knowledge store; see
[Tracker-backed Tasks](../design/tracker-backed-tasks.md#learning-promoting-a-done-tasks-lessons).
Same authority as the routes above. No Station Control tool names these
routes, so an agent's request is refused (`403`,
`station_control_route_unmapped`) before they run.

- `GET /api/tasks/:taskId/room/memory/learning` returns
  `station.task-learning/v1`: `offered` (the Task is done), the Project's
  writable knowledge `stores` (empty when it has none), and each candidate
  with its `knowledgeRecordId` and `review` (`open`, `promoted` with its
  `rootId`, or `dismissed`). A Task that is not done has no candidates.
- `POST /api/tasks/:taskId/room/memory/learning/promote` takes `{kind, key,
  version, rootId, title, text}` and creates one `raw` knowledge record in
  that Project store through its adapter: the edited `text` as the body,
  category `task-learning.decisions` or `task-learning.dead-ends`, and
  `provenance` with `agent: "station-task-learning"`, the authoring Session's
  `session_id`, and a `note` naming the person, Task, Task creation time,
  record version and work item. `201` with `status: "promoted"`; a version
  already in any Project store is `200` with `status: "already-promoted"` and
  writes nothing. `409` codes: `task_learning_not_done`,
  `task_learning_not_a_candidate` (not the current active standing version),
  `task_learning_dismissed`, `task_learning_no_store`.
- `POST /api/tasks/:taskId/room/memory/learning/dismiss` takes `{kind, key,
  version}` and records the dismissal; a second one answers
  `status: "already-dismissed"`. A version with a recorded promotion is
  `409` `task_learning_promoted`, and nothing is written. A dismissal is
  checked first and wins: a dismissed version reads `dismissed` whatever
  the stores hold. Otherwise a version reads as `review.state` `promoted`
  whenever its record, written by Station's Task Learning for this Task, is
  in any of the Project's current stores. Otherwise, with a recorded promotion, it is
  `pending` when the recorded store is still one of the Project's
  (promoting finishes it there), or `promotion-store-gone` when it is not,
  a closed review. The recorded store is matched by its adapter and its
  directory's native real path. Promote decides by the same rule, so
  promoting a `promotion-store-gone` version is `409`
  `task_learning_store_gone`, and promoting a `promoted` one is `200`
  `already-promoted`. When a record not written by Task Learning already
  uses the version's id, promote is `409` `task_learning_id_taken`.
  `POST /api/knowledge/roots/:rootId/records` refuses (`400`) a
  `provenance.agent` of `station-task-learning`, which is reserved.

A destination must match both the Project slug and its durable ID. Reattach
an unbound legacy store before promoting into it. If the selected store
includes `registrationId`, send it as `expectedRegistrationId` with the
promotion. A disconnected or replaced registration or a pending write to a
different store returns `409 task_learning_store_changed`. Refresh the list
and confirm the destination again. Older clients can omit this field and
retain the original pending write behavior. File-backed hosts hold the
registration through the write.

Promotion does not rebuild the embedding index. Run
`POST /api/knowledge/index/rebuild` to include the record in semantic search.
[Scoped recall](../guides/knowledge.md#scoped-recall-preview) can find the
saved record directly in a supported store before a rebuild.

## Legacy Project conversation list

`GET /api/projects/:slug/conversations` returns HTTP 503 with code
`project_conversations_unavailable` when the Project read is admitted. The
legacy file-memory inventory lacks an authoritative Project binding; admission
to the selected Project cannot establish which records belong to it.
Existing transport and Project admission refusals still apply. The Project UI
uses the scoped Project Room and Task room endpoints for its conversation list.

## Shared Project Room

Project Rooms use `/api/projects/:slug/room`. Their identity binds the Station,
portable Project identity, local Project incarnation and Room UUID. Discovery
does not create a Room. Every mutation except initialization includes
`expectedRoomId`, `expectedProjectId` and `expectedActorId`; these guards pin
intent and grant no permission.

| Method and suffix | Input | Result |
| --- | --- | --- |
| `GET` base | none | Room identity, current actor/capabilities, note, checkpoint and presence |
| `POST /init` | `{ expectedProjectId }` | `{ scope, roomId }`; requires discussion permission and is idempotent |
| `GET /messages` | `after` sequence, `limit` 1–100 | ordered history, checkpoint, `nextAfter`; byte limits may split a page |
| `POST /messages` | guards plus `{ intentId, text, replyTo?, attachments?, mentions? }` | committed message; an exact actor/Room/intent/payload retry returns that message as it now stands (its tombstone once deleted, its latest text once edited) and never needs its files again; a changed payload conflicts |
| `PUT /note` | guards plus `{ expectedRevision, markdown, sourceMessageIds }` | revision-checked shared note |
| `POST /presence` | guards plus `{ clientId, state: 'join' | 'leave' }` | current leased participants |
| `GET /events` | none | SSE `changed`, `presence`, terminal `revoked`, and heartbeat comments |
| `POST /agents` | guards plus `{ intentId, agentId, text, replyTo? }` | durable explicit Agent request handle |
| `GET /agents/:requestId` | none | current handle without private Session/correlation coordinates |
| `POST /agents/:requestId/reconcile` | guards | inspect completion and publish the authorized selected answer once; does not relaunch |
| `POST /agents/:requestId/cancel` | guards | cancel request and fence later publication |

### Named channels

A Project's room is divided into named channels. `/room` addresses the
default channel, `#general`; every per-room operation above except `POST /init`
is also served at `/api/projects/:slug/channels/:channelId`, where `channelId`
is that channel's room UUID. Messages, the shared note and Agent requests
belong to one channel. A host that predates channels answers 404 for these paths.
A Project that is not on this Station answers 404 `project_room_project_not_found`
on every room and channel path, so clients show "no such Project", not an
outage; a Project without a portable identity answers 409
`project_identity_not_prepared`, because its setup was never finished; a room the
Project never opened answers 404 `project_room_not_found`,
and storage that cannot be read answers 503 `project_room_unavailable`.

| Method and path | Input | Result |
| --- | --- | --- |
| `GET /channels` | none | `{ channels }`: default first, then by name; empty before the room opens. Needs `view` |
| `POST /channels` | `{ expectedProjectId, expectedActorId, name, topic? }` | the created channel. Needs `edit` |
| `PATCH /channels/:channelId` | the same guards plus at least one of `name`, `topic` (`null` clears), `archived` | the updated channel. Needs `edit` |

A channel is `{ channelId, name, topic?, archivedAt?, isDefault }`. Names are
1–80 characters of lowercase ASCII letters and digits in hyphen-separated runs
(`design`, `launch-plan`); they are parsed exactly, never normalized, and are
unique within the Project, archived channels included (`409
project_room_duplicate`). Topics are one line of at most 250 bytes. A Project
holds at most 50 channels, archived ones included (`429 project_room_capacity`).
Past either limit the server refuses rather than truncating. An archived channel
serves discovery and history, but refuses messages, note edits and Agent
requests (`409 project_room_archived`). The default channel can be renamed but
not archived.

Upgrading moves each Project's existing room into `#general` with its room UUID,
history, note and Agent requests unchanged. Rooms created by an older Station
after the upgrade are adopted the next time the store opens. A room whose stored
record does not match its row is never adopted; that Project's room and channels
stay refused, as before the upgrade. A database from a newer Station is refused
before any schema change or migration.

### Reactions, edits, deletes and files

These routes exist under `/room` and under `/channels/:channelId`. A host
advertises them with the handshake flag `projectRoomMessageActions`; an older
host answers 404. Each takes the room guards and needs `discuss`, except a file
read, which needs `view`.

| Method and suffix | Input | Result |
| --- | --- | --- |
| `POST /messages/:messageId/reactions` | guards plus `{ emoji, reacted }` | the message. Sets the caller's own reaction; repeating either state changes nothing |
| `POST /messages/:messageId/edit` | guards plus `{ intentId, text, mentions? }` | the message with the new text and `editedAt`; an exact intent retry replays |
| `POST /messages/:messageId/delete` | guards plus `{ intentId }` | the tombstone; deleting again returns it |
| `POST /attachments` | guards plus `{ attachments: [{ kind, name, mimeType, size, dataUrl }] }` | stored descriptors `{ id, kind, name, mimeType, size }` for the next message |
| `GET /attachments/:attachmentId` | none | the file's bytes as `application/octet-stream`, sandboxed |

History projects each message from separate records: `text` is the latest
edit's, with `editedAt`; a deleted message has `deletedAt`, empty `text`, and
no files or reactions, and keeps its author, time and place, so replies to it
still read. `reactions` lists `{ emoji, actors }` in the order people first
reacted. The stored message row is never rewritten.

- **Who may change a message.** Only the person who wrote it may edit or
  delete it, and nobody edits or deletes an Agent's message (`409
  project_room_forbidden`; not 403, which clients read as lost access). An
  edit or reaction on a deleted message is `409 project_room_conflict`.
- **Limits.** A reaction is one emoji of at most 32 bytes. A message holds at
  most 20 distinct emoji and 100 reactions, and at most 50 edits and deletes.
  Past a limit the server refuses with `429 project_room_capacity`. Files use
  the Task room's limits: at most 5 per message, 5 MiB each and 15 MiB in all,
  as images, PDF, text, Markdown, CSV or JSON (`400 project_room_invalid`). An
  uploaded file can be sent only by the person who uploaded it, in one
  message, in the room it was uploaded to. Its bytes can be read only while
  that message stands. An image's bytes must start with the declared image
  type's signature (a prefix check, not a full image decode). Each uploader
  may hold 1280 files in a room. Deleting a message releases its files, and
  an uploader's next upload in a room first releases their unsent files there
  older than a day (no timer runs). Uploads, releases and messages naming
  files hold one store-wide lock across processes, with access re-checked
  once it is held, and the store never evicts by age or size.
- **What a release deletes.** Before changing anything a release reads every
  file record in the room's store. It never deletes bytes that another record
  still names. For the bytes it must delete, it keeps the record, the
  uploader's quota charge and the retry until their deletion is confirmed: an
  unlink that succeeds, or a path that is already absent (`ENOENT`). Any other
  failure, such as `EACCES`, `EIO` or a directory that cannot be traversed,
  keeps the record, and a later upload's sweep retries it. A damaged record
  names a reference only when its text holds exactly one `sha256-` token and
  that token is a whole `"blobRef":"sha256-<64 hex>"`. If any record's
  reference cannot be known (unreadable, or damaged in any other way, such as
  a truncated, over-long or second hash), the release fails closed: it
  removes and deletes nothing and keeps the released records and their bytes.
- **When uploads are refused.** Every upload re-derives the store's health
  under the store's cross-process lock, by the same scan of `bindings/` that a
  release uses. While any record is unknown, new attachments are refused with
  `503 project_room_files_unavailable`. While the computer Station runs on is
  almost full they are refused with `409 project_room_disk_low` (see
  [chat attachments](config.md#chat-attachments)). Sending text, reading and downloading
  existing files keep working. Nothing is cached between uploads, so every
  Station process sharing the home refuses alike, and no file write is needed
  for the refusal. `reclamation-blocked.json` in the store names each problem
  when it can be written; it is a diagnostic only. When it cannot be written,
  the server log names each record and its reason (operator logs only; room
  members see just the code). The `bindings/` root, or
  any directory under it, that is a symbolic link, is not a directory, or
  cannot be looked up for any reason other than not existing (such as
  `EACCES`) counts as a problem, not as empty: a linked `bindings/` is not
  supported and pauses uploads until it is a plain directory again. A Station
  home reached through a linked ancestor (such as macOS `/var`) is fine. A
  write that fails while storing a file (its bytes, its record, a directory
  for them, or the store root or its lock file, for example on `ENOSPC` or
  `EACCES`) is refused with
  the same `503 project_room_files_unavailable` and leaves no staging copy;
  input Station refuses (limits, a wrong image type) stays `400`.
- **Supported repair (offline only).** To repair the store:
  1. stop every Station process using that home;
  2. under `<STATION_HOME>/project-room-attachments/bindings/`, fix each
     record the marker names: restore its content, fix its permissions, or
     remove it once you have decided its file is not needed;
  3. start Station again.

  Uploads stay refused until a scan finds no unknown record, then resume on
  their own. The kept releases are reclaimed by later sweeps, so the quota
  they held recovers. Changing `bindings/` while any Station process runs is
  not supported, and Station cannot detect it: a release scanning at that
  moment could miss a record and delete bytes it names, so the storage
  guarantees above assume it is not done.

  A `repair/` directory in the store was the live repair inbox of earlier
  development builds. While it holds any entry (including `.claimed-*`
  files), or is a link or cannot be read, uploads are refused with `503` and
  releases delete nothing, and the marker names it. Station never applies or
  deletes anything in it. To clear it, stop Station, apply any repair it was
  meant to carry to `bindings/` by hand, remove `repair/`, and start Station.
  An absent or empty `repair/` is fine.
- **Bound.** Live data is bounded per binding, not across the store: one
  uploader in one room holds at most 1280 files of up to 5 MiB (6.25 GiB),
  unsent uploads included until that uploader's next upload after a day.
  While a block lasts, released bytes stay counted against their uploader
  because their records are kept. Reported limits, not separately proven:
  - a crash, or a failed write, between writing bytes and their record can
    leave up to 15 MiB unreferenced per upload, which nothing reclaims yet
    (records are written whole, and a failed write removes its own staging
    file, so neither leaves a torn record);
  - each release, and each upload's admission check, reads every record in
    the store, so their cost grows with the store (#4942).
  Account-bound devices may read room files, and send messages, reactions,
  edits and files once the operator grants the device operate scope (account
  binding starts read-only); unlike Task-room files, these never reach an
  Agent request.
- **Read state.** Reactions, edits and deletes do not move the room's
  `checkpoint.lastSeq`, which read markers count, so they never mark a channel
  unread. They do wake `/events`, which sends `changed` with the same `lastSeq`
  so open clients re-read history.

Schema version 2 adds these records' tables to an existing version-1 file
without changing any stored row. Version 3 tracks a single writer per channel.
A process unable to take ownership refuses new room writes with HTTP 503
and `project_room_writer_unavailable`. Reconnect to the Station hosting the room
and retry the same message intent. The next writer continues the existing
sequence. Clients supply no writer identity.

Version 4 adds durable Project-wide writer fences. The optional
[personal mirror](../guides/home-transfer-controller.md#mirror-a-project-room)
requires separate operator enrollment on both personal Stations.

With no manual mirror, use the operator credential or the desktop's current
local grant on each personal Windows, macOS or Linux host.
`GET /api/home-authority/project-rooms/setup/:slug/:projectId`
returns available paired Stations or the current setup phase. POST to the same
path using the local Project ID on that host.

| Where | Body | Result |
| --- | --- | --- |
| Empty standby | `{"kind":"allow","deviceId":"…"}` | Reserve for the selected source for five minutes |
| Empty standby | `{"kind":"cancel"}` | Release a pending approval |
| Source | `{"kind":"check","peerId":"…"}` | Verify the partner and get an expiring review ticket |
| Source | `{"kind":"start","ticket":"…"}` | Start background copying, leaving writes local |
| Source | `{"kind":"move","ticket":"…"}` | Verify the latest copy, seal the source and open only the destination |

Use the current `moveTicket` from a `ready` or `behind` source after explicit
confirmation. The initial check ticket cannot authorize a move. `version` and
`updatedAt` describe the last confirmed copy. An interrupted copy can be
stale. After an uncertain move, read the state again. The source reports
`moving` until activation is acknowledged and `moved` afterward. The destination
reports `active` when writable. A passive copy cannot promote on timeout.

For a 409, check `room_standby_files` (linked files), `room_standby_capacity`
(snapshot over 1 MiB) or `room_standby_conflict` (check pending Agent requests).
Otherwise read the setup again. A refused or unsupported read
can return 403 or 404. Setup never returns a credential or the mirror key.
The paired `standby` and `mirror` exchanges are private server protocols.

`GET /api/home-authority/project-rooms/status` returns the operator's local
`slug`, `role`, `phase`, mirror `version`, `updatedAt` (Unix milliseconds or
null) and `lastAttemptFailed`. A background copy adds `manualMove: true`.
The paired mirror POST is a private replication
protocol. Clients continue using the normal room routes. An unconfirmed send
can have committed on the source. Check status before retrying it and never
repost it as a new message on another Station without checking history.
With a third Station, the mirror reports `witnessed: true` and the source
also reports `standbyVersion` (null until known). The witness reports only
`role: "witness"`, phase, version and update time. Authenticated Project room
discovery with `?continuity=1` can return a takeover hint. A following client
verifies the active copy through its own saved Device connection.

The [Task room replica](../guides/home-transfer-controller.md#copy-a-sealed-task-room)
reserves an empty target before sealing the source. Both copies stay sealed
after replication. Only a separate target approval and controller
`POST /api/home-authority/transfers/:operationId/activate` can open the
verified copy for edits. Retry the same operation after a lost response.
The stored activation receipt protects edits made after the first success.

Reads, discussion, note editing and execution require their distinct current
Project actions plus transport permission. Only the Station's owner makes Agent
requests in a Project's channels: for everybody else `capabilities.execute` is
`false` and `/agents` answers `403`, whatever their role or their device's
grants, because the Agent works on the owner's account and computer. A message
that names an Agent is stored and shown like any other. The owner's requests also
need current host execution permission and the selected Project execution root.
[Shared Task agents](#shared-task-agent-requests) stay open to the people the
owner set them up for. Membership
does not grant connector credentials, a private transcript, or general Project
mutation. Agent contexts and answers are bounded; oversized publication records
a durable failure rather than silently omitting or repeatedly retrying it.

After an explicit Agent request, the runtime registers a bounded in-memory completion
observer for the original requester. It probes once at registration and responds to
terminal orchestration events, refreshing current authority before reconciling the exact
captured Session and turn. The observer retains at most 128 requests for ten minutes
each; expiry, authority loss, failure or restart ends observation. Check answer remains
explicit recovery and can rearm observation with fresh execution authority. Neither
observation nor reconciliation launches the Agent again. Inspect request is read-only;
the UI refreshes it when the Room checkpoint changes. There is no browser answer-polling
loop or implicit cancellation on unmount.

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

### Live stream, typing, members and mentions

A host advertises these with the handshake flag `projectRoomLive`; an older
host answers 404, and clients keep the per-room `/events` stream.

| Method and path | Input | Result |
| --- | --- | --- |
| `GET /api/projects/:slug/rooms/live` | `channel=<channelId>` once per room (1–50, the default room by its own id) and `client=<uuid>` | one SSE stream for all of them; frames below |
| `POST …/typing` (`/room` or `/channels/:channelId`) | guards plus `{ clientId, typing }` | `{ typing }`. Needs `discuss` |
| `GET …/members` | none | `{ members: [{ id, displayName, kind: 'person' }] }`: the Project's active viewing members with current names. Needs `view` |

Each channel on the stream is admitted exactly as a history read of that
channel, and that admission is checked again before every frame about it.
Losing access to one channel ends only its subscription with `revoked`; a
channel the caller cannot read, or that does not exist, answers `unavailable`
(the same frame for both); losing the Project refuses the whole request (403)
or ends the stream. When a check gets no answer, because storage or the
sign-in service is unavailable, the stream sends nothing and asks again for up
to 10 seconds. It then carries on, or closes without `revoked`, and a client
reconnects; a new request answers 503 while the outage lasts. The per-room
`/events` stream does the same. Frames are named by kind and carry `key`, the
channel id:

- `subscribed { roomId, lastSeq, activity }`: the room's checkpoint at
  subscription. Clients reconcile with history once on every (re)connection.
- `append { message }`: the next message. Its `seq` is the room's next
  sequence; a client that sees a larger one has missed frames and reads the
  messages between from history before applying it.
- `update { messages, fromActivity, activity }`: every message whose
  reactions, edit or delete moved the room's activity counter from
  `fromActivity` to `activity`, as history projects it. A client whose counter
  is not `fromActivity` re-reads the room instead.
- `resync { lastSeq, activity }`: the server cannot describe the change
  exactly, including a writer change, missing edit IDs or a batch that exceeds
  the message or byte limit. The client re-reads history.
- `typing { actors }`, `presence { participants }`: who is typing and who is
  here. A typing signal lapses after six seconds unless renewed, and both are
  cleared the moment the `client` stream that registered them closes. Presence
  no longer needs renewing while that stream is open.
- `agents { requests }`: the room's newest 20 Agent requests, plus its newest
  50 still working: reserved or started with no recorded failure. Newer
  settled or failed requests never take those 50 places; with more than 50
  working, the oldest are left out. At most 70, each as its record holds it:
  `requestId`, `agentId`, `actor`, `state`,
  `replyTo?`, `publishedMessageId?`, times and an unsettled `failure?`. No
  Session, correlation id, prompt text or Agent output crosses this frame.

**Mentions.** A message or edit may carry up to 32 structured mentions
`{ kind: 'person', actorId, display, offset }`. The text keeps `@display` at
`offset` (UTF-16), so a reader without mention support still reads it;
clients render the span by `actorId` with the person's current name. Spans are
in text order and never overlap. Mentioning anyone who is not a viewing member
of the Project is refused (`400 project_room_invalid`). An edit's mentions
replace the original's; a deleted message keeps none. Each person a committed
message newly names (never its author) gets one notification in their private
feed (`GET /api/me/notifications`, category `room-mention`), addressed to that
principal and checked against their current membership when it is delivered;
it opens `/projects/:slug?section=room&channel=<id>&message=<messageId>`.
Read-marker summaries report `mentioned: true` for a Project room whose unread
messages (within the 99-message unread cap) name the caller.

Messages and shared notes notify after commit. SSE coalesces wakes and does not
repeat unchanged content while idle. Twenty-second heartbeat comments and a
shared consistency check are separate from bounded two-second authority checks.
Other-process writes may wait for that consistency check. Reconnect refreshes a
durable checkpoint; clients recover content from ordered history rather than
treating the notification stream as a durable message log. Presence expires and
is not resurrected after restart. Slow readers are closed after the bounded
write deadline. See the [transport decision](../decisions/project-room-realtime.md).

### The coordinator in #general

Behind the `projectRoomCoordinator` capability flag (personal Stations with
Project sharing and deployment sign-in disabled), an Agent
request in a Project's default channel is answered by the Project's
coordinator. Its answer ends with a `<station_routing>` block that Station
parses (`parseCoordinatorReply`) and replaces with a line saying where the
message went: answered in place, proposed Tasks (a card), or sent to a
coordinator Task's chat. The leaves exist under `/:slug/room` only. An older
Station answers each with 404 `code: 'feature_preview_disabled'` while its
`project-room-coordinator` preview is off.

- `GET /api/projects/:slug/room/coordinator` (the room's view action) returns
  `ProjectRoomCoordinatorView`: the Project's effective
  `ProjectRoomCoordinatorSettings`, how many coordinator Tasks are working and
  waiting, and the newest 20 cards, each with its message id and rows.
  Card refusals give a recovery step. Detailed Task diagnostics stay in the
  private coordinator journal.
- `POST …/room/coordinator/proposals` (execute) takes the room guards and
  `{ requestKey, messageId, title, prompt }` when the view advertises
  `answerProposals: true`. Set `requestKey` to the original Agent request’s
  `requestId` and reuse it on retry. The host checks that the request
  published this message and uses the same key for automatic and reviewed
  cards. Only the person who asked can propose from their
  published answer. Station derives the Agent from that answer. The trimmed
  title is one line of 1–120 characters and the trimmed prompt is 1–4,000.
  This returns the updated view. The card always waits for Start. Retrying
  the same input returns the existing card while it remains in the view.
  A conflicting or older card outside the view returns 409. No private
  transcript or attachments are copied.
- `POST …/room/coordinator/proposals/:proposalId/start` (execute), body the
  room guards plus optional `rowIds` (absent is **Start all**), moves the
  card's proposed rows to waiting as the caller, starts as many as the
  Project's limit allows, and returns the view. Repeating it changes nothing.
- `POST …/room/coordinator/sweep` (execute), body the room guards, posts one
  message in `#general` with a line per open coordinator Task. Each line
  links the Task, reports whether a written answer exists, and says what it
  waits on. The route returns `{ messageId, tasks }`.
- `PUT /api/projects/:slug/room-coordinator`, body
  `{ startWithoutAsking, maxConcurrentTasks (1–10), pullRequests:
  'when-asked' | 'allowed' }`, sets `ProjectConfig.roomCoordinator`. The
  runtime Project guard admits only the Project's owner.

Station enforces the limits itself: rows claim slots in one SQLite
transaction against `maxConcurrentTasks`, Tasks are created only on Start
(or at once when `startWithoutAsking`), and a coordinator Task whose person
did not ask for a pull request has recognized opener calls refused when they
pass through Station's pre-tool policy. This includes supported `gh`, `glab`
and forge MCP forms. Each row keys its Task, first turn and room result. A
successful turn holds its slot until the Task is Done. Restart resumes durable
work without repeating these effects. Station posts a linked settlement only
while the starter may still start work in the same Project incarnation.
The Task entry point owns access to the Task's actual answer and failure details.
Earlier preview result text that differs from the link-only message stays in
the private coordinator journal and is withheld from replay into Room history.

## Review a Task audience before publishing

`PUT /api/projects/:slug/shared-work/:taskId` accepts an optional `review`
alongside the existing `project` and `task` identities. The operator must also
be able to read Project administration for this form. Send the displayed
`title`, `actorId`, active `viewers` (ID and revision, sorted by ID) and sorted
`pendingInvitationIds` using the [SDK helper](sdk.md). The host refuses a stale
review with the same 404 as an unavailable target. Review again before retrying.
This adds no guest authority and leaves the original publication and revocation
forms available. See [what gets shared](../guides/deployment-authentication.md#invite-and-manage-people-from-a-project).

## Task deliverables and linked work chats

The dedicated `createTaskRelationshipRoutes` factory is mounted by runtime
composition at `/api/tasks`; the factory alone does not enable these endpoints.
It requires request-derived Task/Project authority and current canonical
Conversation reader capabilities. The relationship lane's mounted-route tests
exercise a real TaskGraph store, without qualifying production composition.

Task relationship routes compose current transport authority with a live local-account
session or supported account-bound Device standing witness. Account members may read
only individually shared Task incarnations in a currently readable Project; a shared
parent does not reveal private children or their count. Work chats additionally require
current canonical Conversation lineage and reader access. Ordinary account membership
does not authorize relationship mutations. Linking neither publishes a Task or private
conversation nor grants execution.

| Relative route | Body or query | Success data |
| --- | --- | --- |
| `GET /:taskId/children` | `taskCreatedAt` query | `{ task, children: TaskRecord[] }` |
| `POST /:taskId/children` | `{ operationId, parent, task }` | `{ task: TaskRecord, relationship }` |
| `PUT /:taskId/parent` | `{ operationId, child, parent, expectedRevision }` | `{ child, parent, previousParent, revision }` |
| `GET /:taskId/work-chats` | `taskCreatedAt` query | `{ task, chats: [{ conversationId, revision }] }` |
| `GET /:taskId/work-chats/:conversationId` | `taskCreatedAt` query | `{ task, conversationId, linked, revision }` |
| `POST /:taskId/work-chats` | `{ operationId, task, conversationId, expectedRevision }` | linked association result |
| `DELETE /:taskId/work-chats` | same body | unlinked association result |

`task`, `child`, and `parent` identities use `{ taskId, taskCreatedAt }`;
`parent: null` detaches. Child-create's `task` is the creation payload
(`projectId`, `title`, optional `description`, `priority`, `skillName`, `agentId`).
Operation IDs retain exact retry receipts. Changed payloads or stale revisions
conflict; replaying a successful attach after detach cannot restore it.
A candidate work-chat read retains the revision after unlink for explicit relink.

The success envelope is `{ success: true, data }`. Refusals expose a generic
message with `invalid` (400), `conflict` (409), or `unavailable` (404); unexpected
store failures return 503. Lists omit unreadable children/chats without hidden
counts. Relationships neither execute Agents nor publish Tasks/private chats,
and child completion does not change parent status. Canonical Conversation IDs
open through the existing chat inbox resolver, independently of dispatch Session
identity. See [Task contracts](contracts.md#task-deliverable-and-work-chat-relationships)
and [SDK Task mutations](sdk.md#task-mutations).

<a id="personal-session-group-preview"></a>

## Personal Session groups

Personal Stations serve **Session groups**; hosted Stations do not. The
`cliSessionGroups` handshake flag indicates API support. Session groups
graduated from a Feature Preview on 2026-12-21. Running a group can spend
provider credits; Tasks that already started keep their individual Session
controls. `POST /api/orchestration/session-groups`
records a group of Tasks for local, explicitly bound external Engines.
Creation records the plan without starting a Session. It accepts an operation
ID, a deadline, up to 32 named members with dependency IDs, a concurrency
limit, and an optional dispatch limit. A zero dispatch limit creates a closed
group.

The operation ID binds to the current verified credential and the captured
plan. An unchanged request returns the existing group. A changed plan under
the same operation ID conflicts. `GET /api/orchestration/session-groups/:groupId`
reads the group projection for the creating credential. A disabled preview or
unavailable group returns 404. A credential that becomes stale during creation
cannot authorize the durable write. The projection contains group and member
state without exposing the captured Task prompts. `GET /api/orchestration/session-groups`
lists only groups created by the current credential. Results are ordered by
group ID and capped at 16 groups and 256 KiB per response. If `hasMore` is true,
pass `nextGroupId` as `afterGroupId` to read the next page.

`POST /api/orchestration/session-groups/:groupId/run` runs ready members
through local Task dispatch. Station checks the creating credential, the
group deadline, and the reserved Session and first-turn IDs at dispatch.
Running a group can spend provider credits. A completed dependency requires
positive terminal evidence for that member's accepted initial turn.
If Station cannot record that evidence, the completed member keeps its
outcome. The group reports `completionIssue` with reason
`completion-not-recorded`, the affected `seatIds`, and a message that
identifies the first waiting dependent, if any. A successful HTTP response
returns the current state even when a member is pending. Station tries to
record missing results again when another member finishes or you inspect
the group by ID. Inspection never starts a session. Run the group again
to start ready members within its original limits.
`POST /api/orchestration/session-groups/:groupId/cancel` closes further
admission and requests stops for the group's confirmed initial turns.
Station rechecks the live request before committing the cancellation.
It retains one stop intent per accepted member and rechecks credential and
preview authority before the provider interrupt and any escalation. Losing the
run connection stops new admission for that run. Station can still request
interruption for its confirmed initial turns while that credential remains
current. Exact group stops require the current provider Session.
Deferred interrupts and owned cascades use their separate Session owners.
Missing acceptance or stop evidence remains unconfirmed. Paired callers need
`orchestration:read` for inspection and `orchestration:operate` for mutations.
A group request whose caller disconnects or times out before Station answers
ends with `group_request_aborted` and status 499 (client closed request), not
the 403 `group_authority_required` a stale or mismatched credential receives.

`POST /api/orchestration/session-groups/:groupId/sync` requires the group's
owning credential and the `orchestration:operate` pairing scope. Supply
`operationId`, `runId`, `content`, and `deadlineAt`. The folded content must
fit within 128 KiB of UTF-8 inside the 256 KiB request. For a new operation,
the deadline must be within 30 minutes and every member must have completed
its exact initial turn. Station checks each retained Session and runtime
before reserving an attempt. Replaying a matching operation observes its
receipt without another send.

The sync response includes `contextSync`. On group GET and list requests,
pass `includeContextSync=1` to inspect a receipt. Older clients can continue
reading the original group view. A receipt identifies observed completion
and does not grant native, portable, or financial authority.

## Who changed a Task

`GET /api/tasks/:taskId/history?taskCreatedAt=<ISO>` answers whoever may read
the Task; anybody else gets the `404` of a Task that is not there. `entries`
are newest first, 100 unless `limit` (at most 500) says otherwise, and fewer
when their texts are very long; pass `before` from the answer for the
ones before them, until it is absent. `total` counts all.

An entry is one save: `at`, `by`, `texts` (the fields that changed, with `before`
and `after`), `status` when the state changed, and `agent`, the agent that then
had the Task. `by.kind` is `person`, `agent`, `automation`, `station` or
`unknown`. A person is a `name`, with `you` for the reader and `owner` for the
Station's operator; `former` has left and cleared their name. An agent's `for`
is the person its Session acts for, which does not say who asked. A person's
sign-in is never part of an answer. The history says which sign-in or tool call
a change came from, not who was at the keyboard; an agent's `unverified` means
that its Session is only what the call said. `unconfirmed` means that Station stopped
while saving. `kind` is `restored` or `gap` when a backup of the Task or of this
history came back.

A text is given only for the Task's own fields and for a kept pull request this
reader sees on the Task. For a chat, a Session, another Task or any other link,
`link` says `added` or `taken_off` and nothing about what it is.

`states` has every change of state, oldest first, whatever page was asked for.
`complete` is false for a Task older than its history.

`POST /api/tasks/:taskId/history/:changeId/remove-texts` with `{ taskCreatedAt }`
takes the old and new text of a change away for good, and exactly the same text
wherever else it stands in this Task's history: in a title, a description or the
plan. It takes the right to edit the Task, and a person in one of Station's own
windows (`canRemoveTexts`): a request from an agent, the CLI or another Station
gets 403. The entry stays and carries `textsRemovedBy`. The Task itself, and
backups made earlier, keep what they have.

Station refuses both routes to agents' tools.

## Shared Task agent requests

[Shared Task agents](../design/task-room-agent-requests.md#shared-work-negotiation)
use a personal host. Append each path below to `/api/tasks/:taskId/room`
and supply exactly one `share` query parameter with the current publication
UUID. Each call needs a direct local account, its participating browser
(`orchestration:operate`) and current Project execute access. The response
is never cached. Older Stations with the preview off return 404 with
`feature_preview_disabled`. Missing access or a changed publication can
also return 404. A failed response cannot establish a command's outcome.

| Method | Path | Result or input |
| --- | --- | --- |
| GET | `/agent-requests/shared-capabilities` | Eligible Agent IDs with definition fingerprints, exact local model IDs, `definitionBinding: required` and the current Brief snapshot. |
| POST | `/agent-requests/shared` | Submit a versioned `SharedAgentRequest` with `expectedDefinitionFingerprint` copied from the selected Agent. Keep the exact request for reconciliation. |
| GET | `/agent-requests/shared` | Request records for this requester, original sign-in, browser grant and membership revision. |
| DELETE | `/agent-requests/shared/:operationId` | Send the matching `SharedWithdrawalCommand` as JSON. Only a waiting request can be withdrawn. |
| GET | `/agent-results/shared` | Published answer references, Agent, model and requester IDs. |
| GET | `/agent-results/:sessionId/:turnId` | Add `sequence`, `proposalDigest` and `contentDigest` from that reference to read the exact Markdown answer. |
| GET | `/agent-decisions/shared` | Return `canApprove` and the accepted references, approvers and timestamps for this share. |
| POST | `/agent-decisions/shared` | Send only `expectedActorId` and the exact published `reference`. Requires Project approve permission as well as execute. |

A decision accepts one answer per shared conversation. The host verifies the
published bytes and rejects an older answer or an unsettled successor.
An identical retry while that answer is current returns the original receipt.
A conflicting decision, lost permission or disabled review returns 404.
Read the decisions again after a lost acknowledgement. Acceptance starts no
run, grants no tool permission and leaves Task status unchanged.

If no model is eligible and the current publication has earlier answers,
a permitted reader receives `kind: "unavailable"` and `reason: "agent"`
from `shared-capabilities`. The guest can open **Past answers**. This response
includes no Brief or model choices. The results and comments endpoints
check access independently on every read.

A POST can return `not-sent` for a new request when the reviewed Agent
definition is missing or stale (`definition`), the original thread can no
longer accept refinements (`thread`), the selected context changed (`context`)
or the request exceeds the journal limits (`capacity`).
Check the actor, Project, Task, creation time, operation ID
and input digest before treating that reply as proof of non-acceptance.
An exact retry of an accepted request uses its original snapshot even if
the Brief has since changed.

See the [HTTP handlers](../../src-server/routes/orchestration/task-room-shared-http.ts)
and [SDK retry rules](sdk.md#shared-task-agent-request-negotiation).

### Shared answer comments

These routes are served with Shared Task agents. The account,
browser and Project checks above apply even to reads. Start with the exact
answer URL and append `/review` before the query string. Supply only
`share`, `sequence`, `proposalDigest` and `contentDigest`, once each. Send
`X-Station-Review-Actor: <encoded-id>` on every call, using
`encodeURIComponent(principalId)` for the signed-in account. The header
checks that the account still matches. It grants no access.

Paths below are relative to `/api/tasks/:taskId/room/agent-results/:sessionId/:turnId`.
Success returns HTTP 200 with `{success: true, data}`.

| Method | Path | JSON body | `data` |
| --- | --- | --- | --- |
| GET | `/review` | — | `{reference, threads}` |
| POST | `/review` | `SharedAnswerReviewCreate` | `{reference, thread}` |
| POST | `/review/:threadId` | `SharedAnswerReviewAppend` | `{reference, thread}` |

The [review commands](contracts.md#shared-answer-comments) cover only that
published answer. Older Stations with the preview off return 404 with
`feature_preview_disabled`. A mismatched account, selection or publication
returns a generic 404.
The [response guard](../../src-server/services/projects/project-response-guard.ts)
rechecks access and review availability as it releases the uncached body. A response
can stop after the 200 headers. [Read the thread again](sdk.md#shared-answer-comments)
before acting on an uncertain write.

To send feedback, use `POST /api/tasks/:taskId/room/agent-requests/shared?share=<uuid>`
with the existing thread, one exact answer, a new prompt and the optional
[`review` selection](contracts.md#shared-answer-comments). Use the original
Agent and model. Supply `expectedActorId` in the request body. The host must serve
review. Invalid selections and unavailable review can return a generic 404.
With current access, a new request whose selected events all match but
include a resolved thread returns `not-sent` with reason `context` and the
input digest. An exact retry of an accepted request still returns its receipt
after resolution.

An `accepted` response records the request. After publication, `GET /review`
relative to the source answer adds `agentReplies` to each selected thread.
Follow the returned reference through the exact answer route. Comment
mutations return the human thread without these links.

## Personal Task room agent requests

`GET /api/tasks/:taskId/room/agent-requests` returns the authorized, versioned
request projection. A client must verify `station.task-room-work/v1` before
sending an additive `taskRoomRequest` through `POST /api/orchestration/delegations`.
That object requires `taskId`, `taskCreatedAt` and a stable `operationId`;
the normal prompt and execution target remain outside it. Supporting servers
also advertise `contextVersion: 'station.task-room-context/v1'` and an authorized
Task/shared-document snapshot in the read response. A create can supply only its
`context: { version, digest }` reference. The server captures and saves that exact
brief for a new operation; an existing operation reuses its saved snapshot.
A stale/unavailable context is refused before invocation, and changed context
under an existing operation conflicts. This initial path
admits current-Station execution in the exact Task Project, with the existing
read/operate, readiness and provider-effect authority gates. A request receipt
does not establish Task completion or result quality.

A request that surely never reached its agent answers `409` with
`data.kind: 'refused'` and one of these reasons. It can be sent again under a
new `operationId`.

| `data.reason` | Meaning |
| --- | --- |
| `folder-busy` | Another agent works in the Project's folder. `data.task` has the `id` and `title` of its Task when the requester may see it. |
| `own-copy` | The Project gives each agent its own copy of the folder, which a Task room start cannot use yet. |
| `not-started` | The agent could not be started. |

Ordinary `POST /api/tasks/:taskId/room/messages` can include
`expectedTaskCreatedAt`; the room's history grant rechecks that incarnation
before commit. See the [ownership and failure contract](../design/task-room-agent-requests.md)
and [SDK clients](sdk.md#task-room-agent-requests). These routes are personal-runtime
composition; this reference does not claim hosted, anonymous-public or invited
participation acceptance.

Completed room-requested turns append agent-published text with exact Session,
turn and (when available) run correlation in the closed browser history DTO.
Optional `actor.id` is an opaque grouping identity; `actor.label` is display
text. Records can include `occurredAt`, `execution`, `threadSessionId` and
`system`. Older records remain readable. These are room messages, not an
implicit publication of private tool events or transcripts.

`POST /api/orchestration/delegations/:sessionId/continue` can include
`taskRoomReply: {taskId, taskCreatedAt, operationId, attachBrief?}`. It retains the
existing continuation owner and defaults to attaching the latest saved brief
as readable markdown. The server rechecks the request journal, immutable room
binding, Task incarnation and current caller at the provider effect. A room
reply cannot select another environment/model or replace its Session.
An unavailable brief is a pre-invocation `409` with
`code: task_room_context_unavailable`; it can be retried or explicitly omitted.
The same request with the same `operationId` can be sent again when no answer
came, also after Station restarted: one turn starts and one room line is posted.
`409` names what else a repeat can meet: `client_turn_in_flight`,
`provider_session_starting` or `turn_start_busy` while something has not finished,
and `client_turn_input_conflict` when that `operationId` was taken in with other
text, for example because the attached brief changed. Never retry an unknown
execution error under a new `operationId` automatically.

`PATCH /api/tasks/:taskId/title` accepts `{title, expectedCreatedAt}` (1–512
trimmed characters), refusing another Task incarnation. The existing status
route continues to enforce `canTransitionTaskStatus`; confirmed changes append
quiet room messages. A first room request atomically starts only todo/ready
Tasks. `GET /api/tasks/:taskId/kept-pull-requests` lists Task-curated identities
only for Sessions the caller may read; it does not assert live provider status.

### Keep a declared output

`POST /api/tasks/:taskId/declared-outputs/:sessionId/:eventId/keep` accepts
`{operationId}` and resolves the declaration from the authorized Session owner.
The [route](../../src-server/routes/orchestration/task-outputs.ts) captures the
Task's Project, creation time and workspace. Its publication witness refuses a
changed Task incarnation, Project or workspace, including at the pull-request
commit boundary. Reusing an ID and path does not make a replacement Task the
original target.

The [Session output owner](../../src-server/services/orchestration/session-outputs-module.ts)
checks the durable declaration and source workspace. File curation reaches the
[immutable output store](../../src-server/services/projects/task-output-module.ts),
which checks declared digest/length against captured bytes and rechecks the
publication witness under its lock. A successful keep is `201` with a
`task-declared-output-keep/v1` result; conflicts are `409`, previously deleted kept outputs
are `410`, unavailable storage is `503`, and lost current authority is opaque
`404`. A keep preserves an artifact or reference; it does not establish agent
attribution, accepted quality or feedback. Exact-version review is described below; it remains a human statement rather than Task acceptance.

`POST /api/orchestration/sessions/:threadId/outputs/:eventId/inspect` reads a
declared file for a person who may read the Session. It always shows the content
the agent delivered. `folderFile` says what became of the file in the chat's
folder: `same`, `changed`, `gone`, or `unreadable` when Station can't read the
folder now. Station keeps a delivered file with its chat
([Chat attachments](config.md#chat-attachments)), so the content also comes when
the file or its folder is gone; `keptRef` then names the copy for
`GET /api/attachments/:ref`. A pull request has neither field.

Without a copy, because the file is from before Station kept them or there was no
room, the file in the folder must be the delivered one: no link, inside the
workspace, with the declared length and digest. Otherwise it answers `503` with
code `session-output-changed`, or `session-output-folder-gone` when the chat's
folder isn't there any more; a file Station cannot read now is `503` without a
code. None names the path or the cause, which goes to Station's log. Lost
authority is an opaque `404`.

An agent on any engine declares a pull request with the Station Control
`declare_pull_request` tool, which writes the same declared-output record as
Station's own `declare_output` (see [the tool](../guides/self-configuring-agent.md)).
Its REST side, `POST /api/orchestration/station-control/declare-pull-request`, is
for Station's own tool code only: it answers 404 to any request the runtime
boundary did not accept as Station's internal principal, derives the Session and
its running turn from the verified caller, takes a body of exactly
`{provider, host, repository: {owner, name}, ref, label?}` (the conversation link
identity), and answers `{status}` with `declared`, `already-declared` or
`no-active-turn`. A pull request in another repository than the Session's, or one
the provider cannot return at that identity, is `409`. The declaration lands with
the turn's completion: it is held, with no time limit, while the turn runs, and
is dropped if the turn is aborted, interrupted, ends in an error or is replaced
(a retried transient error keeps the turn alive), or if Station
restarts before the turn completes (declarations wait in memory until the
terminal event is stored). The keep above applies to it unchanged.

`declare_file` does the same for a file, by
`POST /api/orchestration/station-control/declare-file` with a body of exactly
`{path, mediaType?, label?}`. The caller, the scope and the turn follow the rules
above. `path` is relative to the Session's folder or absolute inside it, and the
file follows the rules of `declare_output`: a regular file of at most 5 MB, inside
the folder, with no link on the way. Anything else is `409` with the reason in
words. `already-declared` means the same content at the same path in this turn.

`POST /api/tasks/:taskId/overview-reopen` accepts `{}` and sets the Task's
`overviewReopenedAt` to now, restarting the Project Overview's auto-resolve
clock (#5064). It leaves `updatedAt` alone, refuses a done or canceled Task
with 400, and no Station Control tool reaches it. A paired device needs
`orchestration:operate`, the Task family operate tier that close-on-merge also uses.
An older host without the route answers 404, which the SDK reports as
`TaskOverviewReopenUnsupportedError`.

`PATCH /api/tasks/:taskId/status` accepts a stored Task status. A transition the
Task cannot make returns 409 with `task_status_transition_refused` and
`persisted: false`. The `details.from` and `details.to` fields contain the stored
and requested status codes. The error sentence uses their labels. While
dispatch is establishing its execution, the Task graph projects `statusLocked: true`
and the write returns 409 with `task_status_locked` and `persisted: false`. Both refusals leave the Task unchanged.
An unknown Task returns 404. An unexpected status write failure returns 500.
Both responses use fixed text.

`PUT /api/tasks/:taskId/close-on-merge` accepts `{enabled}` and sets or clears the
Task's `closeOnMerge` flag. It is a person's opt-in: no Station Control tool
reaches it, and the authority guard refuses an agent's request to it. A Task with
the flag moves to `done` when every pull request kept on it reports `MERGED` at its
provider, matched by declaration and pull request (one turn's declarations share
an event, so the event alone is not the match), if it is still the same Task
incarnation, nothing was kept since the reads, and `canTransitionTaskStatus` allows
`done`: a Task in todo, ready, triage or blocked never closes by itself. A pull
request closed without merging does not complete it; un-keeping an unmerged pull
request lets the remaining merged ones close it. The check rides the conversation
pull request refresh (`GET /api/conversation-pull-requests/:conversationId`): a
refresh that observes a merged pull request reconciles the Tasks that kept it, in
the background, but only when the viewer holds the pairing scope
`PATCH /api/tasks/:taskId/status` needs (`orchestration:operate`), and never for a
Station Control tool call. There is no timer, so a merge is noticed when an
operate-tier viewer next refreshes that conversation, and nothing reconciles
without one. A store carrying the flag is refused by older Station builds: clear
it before a rollback.

`GET` and `POST /api/tasks/:taskId/resume` resume an ended Task (#4554), only on
a personal Station: hosted mode mounts neither, and its handshake withdraws the
`taskResume` flag. A Station from before December 21, 2026 with its
`task-resume` preview off answers both with `404` `task_resume_unavailable`. The caller must
be the Station operator in person and not a request that may be an agent's
(`isOperatorInPersonNotAgent`), on top of the task family's tier (read for the
`GET`, operate for the `POST`), and must currently be able to read the Task,
execute in its Project and reach `POST /api/tasks/:taskId/dispatch`; no Station
Control tool names either route, so the authority guard refuses an agent's
request. The `GET` answers what the confirmation shows: `endedAt`, the resume
`deadline` (14 days after it), `refusal` when the Task itself rules resume out,
the earlier lead (`previousLead`), and the GitHub follow-ups recorded since the
end (`followUps.items`, newest first, at most 20, with `total` and
`seenThrough`). Those observations may be stale or absent, and their text is
quoted data. The `POST` takes exactly `{resumeId, expectedCreatedAt,
expectedEndedAt, reason, followUpsSeenThrough?}` (`reason` 1–500 characters)
and moves a `done` Task on a board-checked GitHub work item, not created by an
automation, to `ready` within 14 days of `endedAt`: it clears `endedAt`,
`closeOnMerge` and the lead attachment (`sessionId`, `dispatchedAt`), appends one
immutable record to `TaskRecord.resumes`, and starts nothing; dispatch the Task
separately. It answers `{task, resume, replayed}`, where `task` is the Task as it
is now. A retry with the same `resumeId` and inputs by the same person answers
the stored record with `replayed: true`; other inputs are `409`
`task_resume_conflict`. Refusals write nothing: `403` `task_resume_not_permitted`;
`409` `task_resume_not_supported`, `task_resume_not_ended`,
`task_resume_canceled`, `task_resume_end_unknown` (ended before Station recorded
end times), `task_resume_expired`, `task_resume_conflict`,
`task_resume_work_item_taken` (with `details.existingTask`),
`task_resume_dispatch_reserved`, `task_resume_turn_running` or
`task_resume_limit` (20 per Task incarnation); `503` `task_resume_unavailable`
when the Task store cannot be read. `PATCH /api/tasks/:taskId/status` still
refuses every move out of `done` and `canceled`. A Task's status is a person's
to change, so that route also answers `403` `task_status_person_only` to a
request Station can attribute to an agent: Station's internal principal, its
agent-tool origin marker or caller credential under a person's credential, or
another Station's delegation device
([`agentAttributableRequest`](../../src-server/security/person-authorship.ts)).
An agent that runs the `station` CLI from an unconfined shell under the
operator's own credential carries no marker and is not refused.

New snapshots store their Task creation identity and, for admitted Session
declarations, the declaration's Session/event/turn/tool identities privately.
Public output records remain schema version 1 and omit those private fields.
Reads and operation receipts for new outputs do not cross a Task incarnation;
legacy outputs retain unknown provenance rather than receiving invented values.
Legacy deletion receipts conservatively continue to block the same declared
candidate under a fresh operation ID.

The private index becomes schema version 2 on the first new snapshot. The new
reader accepts existing version 1 rows; older binaries reject the version 2
index, so downgrade requires an explicit migration. Task deletion clears its
retained identity reservations only while the Task remains absent under the
output lock. This module contract has no current mounted cascade caller and
does not establish a joint transaction with TaskGraph.

### Task benchmark cases

Three routes turn a done Task into one
[Open Factory 0.2.0](https://github.com/warpdotdev/open-factory-spec/blob/b1eb020dfc8de1c475c6bfdc8d2a9b6274370785/SPEC.md)
benchmark suite with one task (#6583). They require the default-off
`open-factory-benchmarks` Feature Preview, and only a personal Station mounts
them. With the preview off each answers `404` `feature_preview_disabled` with
`previewId` and `settingsPath`. The caller must be the Station operator in person
and not a request that may be an agent's. The caller must also have the task
family's pairing tier (read for the `GET`, operate for the `POST`s) and current
read access to the Task. No Station Control tool names these routes. None of
them writes state, starts work or contacts a provider. Shapes are in
`@kontourai/station-contracts/task-benchmark`.

- `GET /api/tasks/:taskId/benchmark/open-factory?taskCreatedAt=` answers
  `TaskBenchmarkDraftView`. Its suggested fields come from the Task title and
  description, with known credential shapes removed (`redactedFields`). Success
  criteria start empty. `startingPoint` is `pinned`, with `ref`
  (`<host>:<owner>/<repo>@<commit>`) and `seenOnRemote`, or `unpinned` with a
  `reason`. The commit is the `baseCommit` in the Task's own worktree record,
  checked to exist in its repository; Station never reads a checkout's current
  `HEAD`. `seenOnRemote` reports remote-tracking refs at the last fetch.
- `POST /api/tasks/:taskId/benchmark/open-factory/export` takes exactly
  `{taskCreatedAt, suiteName, suiteSlug, taskSlug, description, title, prompt,
  successCriteria, tags, includeStartingRef}`. It re-reads the starting point
  itself; `includeStartingRef: false` can only remove it. It answers
  `{files, startingPoint}`, where each file has `path`, exact `content`,
  `sha256` and `bytes`. The suite targets `scopeMode: task` and declares one
  `baseline` configuration without a model or provider. The receiving host
  must bind it explicitly. Station reserves the task slug `suite` to prevent
  a download collision and refuses criteria repeated in the prompt.
  The task file carries `x-station` provenance (specification revision, export time and
  starting-commit source or unpinned reason). Field problems answer `400`
  `task_benchmark_invalid` with `issues`. A known credential shape or a path
  on this host (home directory, Project folder, worktree or repository) answers
  `422` `task_benchmark_privacy` with `findings` (`field`, `kind`) and never the
  matched text.
- `POST /api/tasks/:taskId/benchmark/open-factory/inspect` takes
  `{taskCreatedAt, files: [{name, content}]}`: one `suite.yaml` and up to 50
  `<task-slug>.yaml` files, 128 KiB each. It answers `TaskBenchmarkInspectView`
  with `issues` by file and field. `roundTrip` (when valid) contains Station's
  rendering, whether it reads back unchanged and which inputs were already
  byte-identical. Each configuration has `mapping: 'required'`, and
  `matchesThisTask` marks a task whose starting commit is this Task's.

The supported subset is every field in the pinned `benchmark-suite.schema.json`
and `benchmark-task.schema.json`: suite `name`, `description`, exactly one of
`worker`, `stage` or `scopeMode: task`, `correctnessScorer`, `configurations`
(with `model` or `harness` worker overrides) and `tasks`; task `title`,
`prompt`, `successCriteria`, `tags` and `startingRepoRefs` in shorthand or
object form. Unknown fields are refused and `x-` extensions are kept as data.
YAML is read with the core schema and no aliases. Every listed task needs a file
and every file must be listed once. Station does not check that a named worker
or stage exists in the repository. Other refusals: `403`
`task_benchmark_not_permitted` (also for a missing Task), `409`
`task_benchmark_task_changed` or `task_benchmark_not_done` (draft and export
only), `413` `task_benchmark_too_large`, and `503` `task_benchmark_unavailable`.

### Task benchmark runs

Six routes replay a done Task's benchmark case on local models and compare the
runs (#6583). They require both `open-factory-benchmarks` and the default-off
`open-factory-benchmark-runs` Feature Preview, and only a personal Station
mounts them. With either preview off, every route except cancellation answers `404` `feature_preview_disabled` with
`previewIds` and `settingsPath`. The caller must be the Station operator in
person, with current access to this Task incarnation at the level that may
dispatch it. The engine and run lists use the task family's read tier; the
`POST`s take operate. No Station Control tool names them. Shapes are in
`@kontourai/station-contracts/task-benchmark-replay`.

- `GET …/benchmark/open-factory/replay/engines?taskCreatedAt=` answers the
  engines and models an arm can use now. ACP-family engines, engines missing a
  required prerequisite and engines that cannot apply an approval mode are
  listed with `unavailable` and never accepted.
- `POST …/benchmark/open-factory/replay/plan` takes `{taskCreatedAt, files,
  arms}` and starts nothing. Files are read with the
  [case codec](#task-benchmark-cases). A run needs `scopeMode: task`, exactly
  one task with exactly one starting reference equal to this Task's recorded
  starting commit, no `correctnessScorer`, no extension other than the task's
  `x-station` provenance, at most one worker per configuration and no harness
  credentials (`422` `task_benchmark_replay_unsupported` or
  `task_benchmark_replay_unpinned`, with `issues`). Each of two to four arms maps
  a suite configuration (or, with none declared, a label) to an engine, a model
  and `approvalMode` `ask` or `auto` (`422` `task_benchmark_replay_mapping`). A
  configuration that names its own worker model maps once. It answers
  `TaskBenchmarkReplayPlanView`: `planDigest`, the case's starting reference,
  exact prompt for review, input and prompt digests, each arm (with `declared-model-differs` when the
  choice is not the file's model), isolation, cost (`estimate: 'unavailable'`)
  and warnings. Every worktree shares Git history. `task-history-visible` means
  Station detected later commits or could not check. Planning refuses known
  credential shapes, local paths and prompts containing the full success criteria.
- `POST …/benchmark/open-factory/replay/runs` takes the plan request with
  `planDigest` and `confirm: {scope, isolation, cost}` all `true`, plus
  `visibleHistory: true` when the plan warned `task-history-visible`. It plans
  again and answers `409` `task_benchmark_replay_inputs_changed` when the digest
  differs, `400` `task_benchmark_replay_unconfirmed` without every confirmation,
  and `409` `task_benchmark_replay_busy` while another run of this Task
  incarnation is under way. Otherwise it answers `202` with the run. Each arm,
  in order, gets a new worktree for its own chat at the starting commit from
  the local repository with no fetch, checked before the next arm starts (the
  arm's own, in the Task's repository, at the commit, no changed files or
  submodules, not the Task's checkout or the Project folder); the chat starts on
  the chosen engine and model with no Agent, Task binding or Project brief and
  memory, must report that folder, and receives the task prompt only. A failed
  receipt stops later arms. The run stops an arm when a preview turns off, the
  Task changes or the operator loses access, and after an hour. A failed or
  timed-out stop request records `stop-unconfirmed`. Check the chat before retrying.
- `GET …/benchmark/open-factory/replay/runs?taskCreatedAt=` answers this Task
  incarnation's runs, newest first, with `warnings` derived now
  (`task-changed`, `starting-commit-changed`, `reported-model-differs`,
  `incomplete`). Cost, tokens and the reported model appear only when the
  engine reported them. `grader` is `{kind: 'none'}` and `checks` is
  `{state: 'not-run'}`. A run under way when Station stopped reads
  `interrupted` with `station-restarted`. `unreadable: true` means the run
  record could not be read.
- `POST …/replay/runs/:runId/cancel` takes `{taskCreatedAt}` and stops a run
  under way. An authorized operator can still cancel with previews off.
- `POST …/replay/runs/:runId/arms/:index/verdict` takes `{taskCreatedAt,
  verdict: 'meets' | 'does-not-meet' | null, note?}` for an arm that ran, and
  records it as the operator's, never as a model score.

Other refusals match the case routes; `404` `task_benchmark_replay_not_found`
names a run or arm that is not this Task's.

### Pull request workspace

`GET /api/pull-requests/:provider/:host/:owner/:repo/:ref/review` takes
`project` and optional `thread` and `workingDirectory` for checkout resolution.
Choose `part=checks`, `part=conversation` or `part=files` for a section of
the [review snapshot](contracts.md). Omit `part` for a full read. For a
supported GitHub Actions job, the current operator can add `job`, `head`
and a zero-based `page` to the checks
request for a log page counted from the end. The server verifies the job on
the PR head. Responses are private and carry `no-store`. The provider keeps
at most one completed redacted log in memory for up to a minute for paging.

`POST /api/pull-requests/:provider/:host/:owner/:repo/open` requires the
operator and a title, with optional body, base and head. When the request
names a readable thread in the Project, Station
tries to link the returned PR to its conversation. Check `linkStatus`
separately from creation. If the link failed, link the PR that was created.

### Pull request references

`GET /api/pull-requests/references` serves the composer's `#` menu. A host
released before the `pull-request-references` Feature Preview graduated
(2026-12-21) answers the typed `feature_preview_disabled` 404 while that
preview is off. It takes `project` and optional `thread`, like
`/context`, and at most one of `q` (1–100 characters, searched by the
provider) or `ref` (a pull request number). With neither it lists up to 50
recent pull requests in any state; `q` returns up to 20 matches; `ref` returns
the one match or an empty list. Each row carries identity, title, state,
draft, author and URL only (`PullRequestReferences` in
[contracts](contracts.md)). `available: false` says why nothing can be listed,
with `cause` `no-remote`, `unsupported-forge` or `no-provider` when known. A
provider without a narrow reference read answers `q` with its recent list and
`searchUnsupported: true`. Answers for one repository are reused for 30
seconds (64 at most); failed reads are not kept. Every request is admitted
first, and a caller whose access changes during the forge read gets 403. See
the [route](../../src-server/routes/pull-requests/pull-request-routes.ts) and
[reads](../../src-server/services/pull-requests/pull-request-reference-reads.ts).

### Pull request agent feedback

Behind the `pullRequestAgentFeedback` setting (every route answers 404 while
it is off; it replaced the `pull-request-agent-feedback`,
`pull-request-head-review` and `settle-when-done` Feature Previews on
2026-12-21, whose catalog entries now read as the setting) and the
`pullRequestFeedback` capability flag, which a hosted Station withdraws:

- `GET /api/pull-request-feedback/conversations/:conversationId` lists each
  pull request linked to or kept on the chat with its owner, switches, status
  and newest 20 deliveries (`ConversationPullRequestFeedback`).
- `PUT` on the same path, body `{ identity, settings, move? }`, sets a pull
  request's switches. A pull request another chat owns answers 409
  `pull_request_feedback_owned_elsewhere` with `details.owner`, whose
  `conversationId` and `title` are present only when the requester may read
  that chat (the GET's `owner` follows the same rule, and to such a
  requester the GET also reports that pull request's switches off and status
  `off`); `move: true` takes it. A pull request not linked or kept on this chat answers 409
  `pull_request_not_linked`.
- `DELETE` on the same path, body `{ identity }`, turns every switch off.
- `POST …/send-again`, body `{ identity }`, lifts a pause for one round; 409
  `pull_request_feedback_not_paused` otherwise.
- `DELETE …/derived`, body `{ identity }`, removes a pull request found on the
  chat's Task branch from the chat for good, and releases its claim unless it
  is also linked or kept there; 404 when there is no such row.
- `GET /api/pull-request-feedback/projects/:projectSlug/defaults` reads a
  Project's defaults (`ProjectPullRequestFeedbackDefaults`) for a reader of
  the Project, with `canChange` and `stillOn` (open pull requests they still
  send for, in chats the reader may read). `PUT` on the same path, body
  `{ settings: { fixFailingChecks, addressReviewComments, reviewEachHead? } }`,
  sets them; a switch left out keeps its stored value. Only this Station's
  owner in person may set them; anyone else is answered 404.
- `GET /api/pull-request-feedback/by-pull-request?provider&host&owner&name&ref`
  answers one pull request's feedback whichever chat is open
  (`PullRequestFeedbackByPullRequest`): `owner` is `null` when no chat gets
  it, `{ readable: false }` (and nothing else) when the requester may not
  read the owning chat, else `{ readable: true, conversationId, title }` with
  `status`, `settings`, the newest message sent about the head Station last
  observed (`last`, absent when the newest send was about an earlier push)
  and `sentChecks`, the failing checks sent about that head. 400 for a
  malformed identity.
- A `PUT` whose `settings` leave out `reviewEachHead` keeps the value the
  chat stored. Both reads add
  `headReview` (`PullRequestHeadReview`): Station's newest review of one of
  the pull request's heads, whether it is the `current` head's, its state,
  required findings first, and the message that carried them; and
  `headReviewWaiting` (`{ headSha, reason }`) while the observed head has
  no review yet. `POST …/head-review/again`, body `{ identity }`, runs it
  again on the current head (409 `pull_request_head_review_not_started`
  with the reason as `error` and `details.outcome` when it cannot start);
  `POST …/head-review/send` sends its required findings to the agent with
  "Address review comments" off (409
  `pull_request_head_review_nothing_to_send` when there are none,
  `pull_request_feedback_paused` while paused). Both answer 404 while that
  setting is off, and follow the writer rule below.

Reads need the chat's read access (`orchestration:read`). Writes need the
operator in person (`access:manage`); Station's internal principal (an agent's
tool call) and a delegation credential are answered 404. A paused pull request,
or one whose chat's agent stopped with feedback waiting, also appears in
`GET /api/attention` as a `pull-request-feedback` item for readers of that
chat, with `viewerMayChange` derived from the same writer rule. A pull
request found on a Task's own branch also appears in
`GET /api/conversation-pull-requests/:conversationId` with source
`branch-derived` while the setting is on. See
[the decision](../decisions/pull-request-agent-feedback.md).

### Task-owned pull requests

Served wherever pull request agent feedback is composed (the
`pullRequestFeedback` capability flag; a hosted Station answers 404). While the
`pullRequestAgentFeedback` setting is off the routes still answer, nothing is watched, and the
view says `available: false`:

- `GET /api/tasks/:taskId/pull-request-watch` returns the Task's
  `TaskPullRequestWatchView`: whether it watches, whose choice decided
  (`source`), its own `mode`, the Project's setting, each kept pull request's
  watch state (`watching`, `fixing`, `ready`, `budget-spent` with the failing
  checks, `elsewhere`, `unavailable`, `closed`) with fix attempts used and
  allowed, and the newest 20 refused agent actions.
- `PUT` on the same path, body `{ mode: 'on' | 'off' | 'project' }`, sets the
  Task's own choice (`off` is Stop watching; `project` follows the Project)
  and claims or releases its kept pull requests at once. A done or canceled
  Task answers 400.
- `PUT /api/projects/:slug/pull-request-watch`, body
  `{ enabled, maxFixAttempts? }` (1–10, default 3), sets
  `ProjectConfig.pullRequestWatch` and answers the Project. The runtime Project
  guard admits only the Project's owner.

No Station Control tool names these routes, so the authority guard refuses an
agent's request to them. See
[the decision](../decisions/task-owned-pull-requests.md).


## Table of Contents

| Area | Route families |
| --- | --- |
| Work and layouts | [Starter Work](#starter-work), [Spatial Board](#spatial-board), [personal layouts](#personal-layouts), [Layouts](#layout-management), [workflow files](#workflow-management), [independent review](#independent-review-evidence) |
| Agents and conversations | [Agent management](#agent-management), [invocation](#agent-invocation), [Task room requests](#personal-task-room-agent-requests), [orchestration model selection](#orchestration-model-launch-behavior), [conversations](#conversation-management), [attachments](#attachments), [global routes](#global-routes) |
| Models and configuration | [App configuration](#configuration), [connections](#connections), [fleet inference](#fleet-inference), [Bedrock catalog](#bedrock-models), [model capabilities](#model-capabilities), [standalone model routes](#standalone-model-capability-routes) |
| Activity and observations | [Analytics](#analytics), [monitoring](#monitoring), [insights](#insights), [events](#events-sse), [analytics reset](#additional-analytics) |
| Extensions | [Plugins](#plugins), [Registry](#registry), [frontend clients](#frontend-usage-summary) |
| Host operations | [Scheduler](#scheduler), [system](#system), [additional system reads](#additional-system-routes), [filesystem browse](#file-system), [UI commands](#ui-commands) |
| Identity and protocol | [Auth and users](#auth--users), [person binding](#bind-a-paired-device-to-its-verified-person), [branding](#branding), [errors](#error-handling), [registration/auth/CORS](#architecture-notes) |

---

## Starter Work

```http
GET /api/starter-work
GET /api/starter-work/:starterId
GET /api/starter-work/:starterId/candidate
GET /api/starter-work/:starterId/observation
POST /api/starter-work/bind
POST /api/starter-work/launch
DELETE /api/starter-work/:starterId/binding
```

Starter Work links a bounded onboarding catalog to real Work owners. The catalog
offers `start-task` and `continue-session`. The five accepted endpoint IDs remain `start-task`, `continue-session`, `inspect-approval`, `inspect-receipt`,
and `run-scheduled-check`. Binding, launch and inspection candidates check only the
Agent's readiness, and need no first-run decision. Catalog/status reads describe readiness
and correlation; they do not make a browser checklist authoritative.

The [routes](../../src-server/routes/starter-work.ts) return
`{success: true, data}` for successful reads/actions. Unknown starters return 404;
invalid targets, an unavailable inspection or scheduled-check owner, or conflicting correlation return 409; unavailable
owner/storage paths return 503. Launch results with state `started`, `continued`,
or `opened` use 201; other typed dispositions use 200. Always inspect the data:
HTTP status alone does not prove useful-work completion.

- **Start a Task:** the body names `starterId`, a stable `operationId`, and
  `task` with its Project ID/title, plus optional top-level `dispatch` inputs. The
  [registry](../../src-server/services/starter-work/starter-registry.ts) checks
  readiness before creation. Deferred/unavailable readiness is retry-safe and
  creates no Task. A ready request creates the Task idempotently, then binds and
  fences dispatch. `state: "started"` can still contain unverified correlation
  or failed/indeterminate dispatch; read those fields before claiming execution.
- **Continue a Session:** the body names the Starter ID, operation ID, and
  exact source Session ID, plus an optional `target` for a Session no Project
  claims (`adoptSession`'s `target`, [Session API](session-api.md)); it never
  names a folder. A source still running is refused as `state: "failed"`,
  `retrySafe: true`, `code: "continuation_source_active"`; the same launch
  with `continueWhileSourceActive: true` proceeds. The [session owner](../../src-server/services/starter-work/starter-session-owner.ts)
  validates and adopts the source through the existing idempotency ledger.
  Its child Session/command receipt proves admission, not useful completion.
- **Inspect approval/receipt:** candidate reads return exact typed references.
  Launch revalidates the owner and returns an approval-inbox or Project Review
  layout link. Inspection does not approve a request or turn review findings
  into a gate verdict. Observation rereads the owner; it does not trust copied
  browser state.
- **Run a scheduled check:** the server prepares `station-starter-check` disabled,
  using the Station Agent, no generic retries, and a 24-hour interval. It binds
  the exact manual scheduler-run receipt before activation. Repeated operation
  IDs replay that prepared run. The Home recovery action uses the stored
  operation ID; observing `completed` proves the check ran, not that its findings
  passed a gate.

The [binding store](../../src-server/services/starter-work/starter-work-module.ts)
keeps correlation separate from dispatch fencing. Explicitly clearing a binding
does not delete the underlying Work or erase an admitted dispatch fence.
`NOT_VERIFIED` remains appropriate until the referenced owner supplies the
relevant evidence. Starter counters use the normal monitoring instrumentation;
see [telemetry configuration](env-vars.md#telemetry) for export/usage controls.
These personal Starter routes are not mounted in hosted mode.

## Spatial Board

```http
GET /api/spatial-board
GET /api/spatial-board/resolved
POST /api/spatial-board/pins
PUT /api/spatial-board/pins/:pinId
DELETE /api/spatial-board/pins/:pinId
PATCH /api/spatial-board/title
PATCH /api/spatial-board/camera
POST /api/spatial-board/cleanup
POST /api/spatial-board/undo
```

The Spatial Board is a separate, personal-mode pin store—not a personal Layout
from `/api/me/layouts`. Its [schema-v2 store](../../src-server/services/spatial-board/spatial-board-store.ts)
persists board title/camera and pins containing an ID, full WorkReference, and
bounded geometry/order. Work titles, state, verdicts, and evidence stay with the
referenced owners.

[GET resolved](../../src-server/services/spatial-board/spatial-board-resolver.ts)
groups only the current board's stored references by owner. It returns ephemeral
`current`, `missing`, `stale`, `unavailable`, `ambiguous`, or `NOT_VERIFIED`
projections rather than a general cross-product query result.

Every mutation carries `expectedRevision`, including DELETE and undo. The
[routes](../../src-server/routes/spatial-board.ts) return 409 for revision/identity
conflict, 404 for a missing pin, 413 for capacity, and a redacted 503 for unavailable
storage. Successful results use `{success: true, data}`. PUT also requires the
body pin ID to match the path.

Cleanup accepts full references that the caller observed as missing. The route
checks the revision and pin identities, then resolves only those references
using the caller's request. It returns 409 if any selected reference is no
longer confirmed missing. The store checks the revision again before removing
pins. Owners can change after the observation. Undo swaps one prior bounded
snapshot and advances the revision. These routes are mounted in personal mode.

## Agent Management

### Custom Chat Stream

```http
POST /api/agents/:slug/chat
```

The [chat handler](../../src-server/routes/chat/chat.ts) is Station's managed
chat stream, with tool approval and elicitation handling. The current chat dock
primarily enters through [orchestration](#orchestration-model-launch-behavior),
which owns durable Sessions and engine selection. Do not substitute this route
for the orchestration lifecycle merely because both stream text.

```json
{
  "input": "Summarize this project.",
  "options": { "conversationId": "existing-conversation-id" }
}
```

`conversationId` names a chat to go on in. Under a number nothing goes by yet it
starts a new chat, which is the caller's. A number that is another person's chat
is `404`, like one that isn't there, also for the Station's owner. If Station can't read whose chat it is, that
is `404` too, and a `409` that says so for the Station's owner. While the owner
still has to answer whose a device is, its chats are `404` for them here; the
chat page says where to answer.

`input` can also carry the supported chat-message array. Options and principal
handling are prepared by
[chat-request-preparation](../../src-server/routes/chat/chat-request-preparation.ts).
A supplied `userId` is not authentication. Explicit model overrides are resolved
through the selected provider/catalog; absent or unknown selector evidence does
not create an arbitrary model binding. The response is SSE; failures before
stream creation use HTTP errors, while failures during a stream must be handled
as stream outcomes.
A stream Station aborted itself (its caller went away, or a drain or restart
cut the model off) sends a `finish` frame whose `finishReason` is `aborted`
before `[DONE]` ([#6294](https://github.com/kontourai/station/issues/6294)).
The Station engine records that turn as aborted, not completed, and does the
same for a relayed stream that stops with neither a `finish` frame nor
`[DONE]`.

`options.clientTurnId` is a retry key. When omitted, Station generates one
and returns it in the `X-Station-Client-Turn-Id` response header; cross-origin
clients can read that header. Station flushes the response before creating the
conversation or invoking the Agent. Reuse that key to retry the same request.
A resolved key replays
`conversation-started` with the original conversation ID and a `finish`
frame whose `finishReason` is `completed`, without running the Agent or
replaying its output. Read the conversation for the answer. Station resolves
only a stream it drained without aborting; the model's finish reason does
not decide replay eligibility.

After the Agent may have been invoked, a failed, cancelled or disconnected
attempt retains its key. A new request in the owning process receives HTTP
409 with `code: "foreground_message_indeterminate"` and
`outcome: "indeterminate"` while its local retention marker remains. Any
process gives that refusal after the owner dies past invocation, or when the
key has expired. A contended request instead waits in the stream for up to
five minutes, then replays a resolved conversation or ends with an error
frame. A pre-invocation refusal releases the key for retry.

New keyed sends bind the submitted Agent, plugin, input, ambient context,
Project and request options (excluding the key) to a digest. Reusing a key
with different known input returns HTTP 409 with
`code: "client_turn_input_conflict"` before streaming. Older rows without a digest
remain unknown, and the key is not separately bound to the authenticated caller.
Inspect the
conversation after an uncertain send; do not automatically send again with a
new key. A new key means a deliberate new request. Retention, legacy-writer
and tombstone limits are detailed under
[TurnDeduplicator](../architecture/module-map.md#turndeduplicator).

`start-step` and `finish-step` frames carry only their type. Provider request
and response bodies, headers, metadata and nested errors are not sent in these
frames. Text and successful tool frames retain their contracts. Failed VoltAgent
tool-result frames omit the raw `output`, including error messages, stack traces
and other error properties. Their `error` carries a safe Station-composed denial
reason or the fixed `Tool call failed.` message; policy-denial badges remain.
Any other frame field holding a raw error object (for example a `tool-error`
part's `error`) is sent as the fixed text "The response stream failed.", and a
mid-stream `error` part ends the turn with a single outward error frame.

<a id="agent-management-1"></a>

### Default Agent

The public built-in Agent ID is **`station`**. `default` remains a private
Station-engine map key; use public identities returned by `/api/agents`.
Its name reads **Station Assistant** (#4388); a home created earlier stores
`Station`, which `/api/agents` reports as the new name without rewriting it.
The built-in Agent can be bound to an external engine, or run on Station's own
engine with a resolvable provider and model. A model-less Station still
starts its configuration and connection surfaces; that does not prove the
Station-engine Agent is launchable.

The [default-Agent builder](../../src-server/runtime/agents/runtime-default-agent.ts)
loads `station-control`, `station-knowledge`, and `station-docs` on the Station-engine path, installs
approval hooks and memory, and processes the configured system prompt. It also
records the estimate of that prompt and its tools that conversation stats show,
as a persisted Agent's framework does. This is not a tool-free text helper. Delivery to an external engine depends on that
engine's supported delivery mechanisms. The catalog projection is separate
from proof that a particular engine received its tools.

For a named one-shot invocation, use an available Agent such as
`POST /agents/station/invoke`; see [Agent Invocation](#agent-invocation) for its
limits. The global `/invoke` path is described separately below.

---

### List All Agents (Enriched)
```http
GET /api/agents
```

The [enriched catalog](../../src-server/routes/agents/enriched-agents.ts) merges
persisted definitions, registry defaults, and runtime observations. Rows can
include execution binding, availability/validation findings, and activation
failures; inclusion in the list is not proof that a chat can launch. A bound
row's `engineId` and `engineConnectionType` come from the connection record and
its Adapter, so they survive a failed or timed-out runtime inspection.
`engineDisplayName` and availability still need that live read.

During a configuration change the envelope can include
`catalogState: "reconciling"`. The list may contain an earlier snapshot with
its capture time in `catalogAsOf`, while `GET /api/agents/:slug` returns the
current saved definition. Wait for the matching row in a settled catalog
before offering Chat. The example below shows a subset of the fields.

`sharedRequestsIssue` appears on list and detail rows when no model on the
Agent's saved `execution.sharedTurns` list can serve a shared Task. It is one
of the `AgentSharedRequestsIssue` codes in
`@kontourai/station-contracts/enriched-agent`, such as `engine`,
`provider-off` or `default-model`, and names no connection, address or
account. `provider-unreadable` means the saved connections could not be read.
Treat an unknown code as "can't run". Absence is not readiness: installed
models, audience and approvals are checked on each request. The field sits
beside `execution`, so the stored settings still match what an editor sends
back.


**Response**:
```json
{
  "success": true,
  "data": [
    {
      "slug": "my-agent",
      "name": "My Agent",
      "prompt": "System instructions...",
      "description": "Agent description",
      "model": "anthropic.claude-3-5-sonnet-20240620-v1:0",
      "region": "us-east-1",
      "guardrails": {
        "maxTokens": 4096,
        "temperature": 0.7
      },
      "maxSteps": 10,
      "icon": "🤖",
      "commands": {},
      "toolsConfig": {
        "mcpServers": ["files"],
        "available": ["*"],
        "autoApprove": []
      },
      "updatedAt": "2025-12-08T12:00:00Z"
    }
  ]
}
```

A request from a Project member (any person but the operator, including
through a Tailscale identity or a device bound to them) never receives this
shape. The
[Agent audience gate](../../src-server/runtime/bootstrap/agent-audience-gate.ts)
answers `GET /agents`, `GET /api/agents` and `GET /api/agents/:slug` for it
with `station.member-agent/v1` views of Agents whose
[audience](config.md#audience) admits it; `/api/boot`'s `agents` section
carries the same views. Any other or unknown Agent slug, in a path or as an
orchestration `target.agent`, returns `404 Agent not found`. A turn on an
admitted Agent returns `403 member_agent_turns_unavailable`. Creating or
materializing an Agent, and updating, deleting or editing the tools or
workflows of an admitted one, returns `403 member_agent_catalog_read_only`
(a hidden slug stays `404`). All of these gate
responses are `no-store`. See
[Agent audience](../design/project-membership.md#agent-audience).

---

### Create Agent
```http
POST /agents
```

The [Agent routes](../../src-server/routes/agents/agents.ts) validate the body,
persist the definition through AgentService, and queue runtime reconciliation.
An Agent can be created with empty instructions. New attachments must be
permitted for the Agent and able to ask for approval. Station Control is
reserved for its authorized delivery paths. Creation can succeed with a
non-blocking availability warning. Raising the
effective default approval posture to full access requires its separate authority.
That includes creating an Agent which inherits a Station default of `never`,
or clearing an Agent override so that it inherits that default. Updating an
already-effective full-access default without raising it follows the existing
write authorization; an unreadable prior Agent is not evidence of that state.
See [configuration](config.md#agentjson) for admitted file fields.

Creating an Agent without `skills` saves an empty list. The server binds new
names to their current sources. To copy a reviewed selection, include both
`skills` and `skillBindings` from the source Agent. See the
[SDK contract](sdk.md#agent-skill-assignment).

**Request Body**:
```json
{
  "name": "My Agent",
  "prompt": "You are a helpful assistant...",
  "model": "anthropic.claude-3-5-sonnet-20240620-v1:0",
  "description": "Optional description",
  "guardrails": {
    "maxTokens": 4096,
    "temperature": 0.7
  },
  "tools": {
    "mcpServers": ["files"],
    "available": ["*"]
  }
}
```

**Response**:
```json
{
  "success": true,
  "data": {
    "slug": "my-agent",
    "name": "My Agent"
  }
}
```

Agent creation persists before runtime activation. When activation is queued,
the response is HTTP `202` and also includes this acceptance-time snapshot:

```json
{
  "configurationActivation": {
    "status": "pending",
    "reason": "Configuration was saved, but runtime activation is pending reconciliation."
  }
}
```

`pending` means activation was queued when the write was accepted; it is not a
live status subscription and activation may complete before the response is
processed.


---

### Update Agent
```http
PUT /agents/:slug
```

Send the agent fields being edited. Omitted fields keep their saved values.
Send `skills: []` to clear the list and its source bindings. Resending a list
of names keeps bindings for names already assigned, even if unavailable.
To restore defaults, send `maxSteps: null`, `guardrails: null` or `region: ""`.
An object supplied for `guardrails` replaces that whole block, so include
any other inference settings you want to keep.

A normal save cannot change the owning
Project of an Agent with a Project-member audience. The editor submits the
previous tool settings when it changes tools. If another write changes them
first, the server refuses the stale update with HTTP `409`. Granting access to
current and future tools requires confirmation for the reviewed server
instance.

When replacing `execution`, the current Agent editor sends the saved
`execution.sharedTurns` as `editorSave.expectedSharedTurns`. An empty
`editorSave` on that write means the editor saw no policy. The server checks
the policy and, when present, its engine, provider and model selection under
the Agent file lock. A mismatch returns HTTP `409` with `persisted: false`.
Reload the Agent before editing again. Older hosts can reject the new
intent with HTTP `400`. Retrying without it loses the comparison.

An operator managing an existing [shared model list](../guides/agent-configuration.md#inspect-shared-task-models)
sends only `editorSave.sharedTaskModels`. Include the current `principalId`,
`projectId`, Project slug in `project`, the catalog's `definitionFingerprint`,
the full saved execution in `expectedExecution` and `allowedModelIds`.
Use one to 160 distinct installed local tags on the same connection, or
`null` to turn off shared requests even when the model is offline.
An empty list or mixed edit returns HTTP `400`. The personal host checks the
preview, operator, Device, Project and reviewed Agent again under the file
lock. A refused edit returns HTTP `403` or `409` with `persisted: false`.
Reopen the list before retrying. This edit preserves personal settings and
audience and cannot add sharing to an Agent.

Direct clients that omit `editorSave` retain the existing replacement
semantics. A client that sends a partial `execution` object can remove
fields it omits. This check protects against stale editor saves. The host
still decides who may update an Agent.

**Response**:
```jsonc
{
  "success": true,
  "data": { /* updated agent */ }
}
```

Updates use the same HTTP `202` `configurationActivation` receipt described
under Create Agent when persistence completes before runtime activation.

On a plugin-owned Agent, a changed engine selection, `model`, approval default
or tool grant is recorded outside the plugin's Agent directory, and the
response and later reads show it; a plugin update keeps it. Other fields are
the plugin's and an update replaces them; see
[Agent configuration](../guides/agent-configuration.md#mcp-tool-configuration).


---

### Delete Agent
```http
DELETE /agents/:slug
```

**Response**:
```json
{
  "success": true
}
```

Deletes use the same HTTP `202` `configurationActivation` receipt described
under Create Agent when persistence completes before runtime activation.

**Example refusal** (a definition still referenced by a layout cannot be deleted):
```json
{
  "success": false,
  "error": "Cannot delete agent 'my-agent' - it is referenced by layouts: my-layout"
}
```


---

### Get Agent Health

This [handler](../../src-server/routes/agents/agent-tools.ts) inspects Station’s
active Agent/model/memory and recorded MCP status. It does not run a fresh
provider turn. An external engine can be usable through orchestration without
appearing in this active-Agent map. Missing identities return 404; known inactive
ones return 409; pending activation returns 503. A listed built-in
`station-browser` entry with no recorded status is left out of `integrations`
rather than reported disconnected. An integration reads `"connected": false,
"connecting": true` while its server has not answered yet and Station is still
trying; its tools join the Agent when it does. One that failed carries `error`.

```http
GET /agents/:slug/health
```

**Response**:
```json
{
  "success": true,
  "healthy": true,
  "checks": {
    "loaded": true,
    "hasModel": true,
    "hasMemory": true,
    "integrationsConfigured": true,
    "integrationsConnected": true
  },
  "integrations": [
    {
      "id": "files",
      "type": "mcp",
      "connected": true,
      "metadata": {
        "transport": "stdio",
        "toolCount": 5,
        "tools": [
          {
            "name": "files_readFile",
            "originalName": "files_read_file",
            "server": "files",
            "toolName": "read_file",
            "description": "Read file contents"
          }
        ]
      }
    }
  ],
  "status": "idle"
}
```


---

## Project tool library

All routes below use `/api/tool-library`, return `Cache-Control: no-store`, and
revalidate current person, Device scope and Project authority. Project mutations
pin `projectId` and `expectedActor`. Global Agent mutation APIs remain
operator-only. On a personal Station only the Station owner may discover
a source, change tool policy or create or edit Project Agents. The Project
roles below still govern teams and stewardship. A member with no Project
role sees an empty catalog.

| Method and path | Purpose |
| --- | --- |
| `GET /access` | Current Station role and effective roles across Projects |
| `GET /catalog?project=<slug>` | Safe source metadata, descriptions, provenance, recorded actions, Project permission and request state |
| `POST /sources/:id/discover` | Operator refreshes action metadata using their own account without attaching tools |
| `POST /add` | Operator installs/connects an integration (`id`, `kind: "integration"`, `expectedActor`); plugins use existing package preview/consent |
| `GET /requests?project=<slug>` | Project requests; operator may list all |
| `POST /requests` | Admin/Owner requests a permitted catalog source |
| `POST /requests/:id/approve` | Operator begins installation/setup |
| `POST /requests/:id/complete` | Operator resumes setup and admits a ready, exact-source request |
| `POST /requests/:id/decline` | Operator resolves a request, including an obsolete Project request |
| `PUT /projects/:slug/policy` | Station owner changes `mode` and `sources` with the expected `revision` on a personal Station |
| `PUT /sources/:id/sharing` | Operator changes source availability to Projects |
| `GET /projects/:slug/agents` | Admin/Owner reads agents authored through this Project surface |
| `POST /projects/:slug/agents` | Station owner creates a constrained Project agent |
| `PUT /projects/:slug/agents/:agent` | Station owner edits a bound agent in the same Project incarnation |
| `GET /projects/:slug/stewardship` | Project Agents the caller may see, with maintainer, offer, hold, history and the caller's allowed actions |
| `POST /projects/:slug/agents/:agent/stewardship` | `claim`, `offer` (`to`), `accept`, `decline`, `cancel`, `suspend` or `resume` at `expectedRevision` |
| `GET /projects/:slug/teams` | Saved teams. Hidden members are counted, not named |
| `POST /projects/:slug/teams` | Admin/Owner saves a team (`name`, `members`, `expectedRevision`, optional `id`) |
| `DELETE /projects/:slug/teams/:team` | Admin/Owner removes a team at `expectedRevision` |
| `GET /accounts/:id?project=<slug>` | Own personal account status for a permitted source |
| `POST /accounts/:id/authorize` | Start own personal account sign-in |
| `POST /accounts/:id/callback` | Finish own personal account sign-in |

The `agentStewardship` capability flag names the stewardship and team routes.
New claims, offers, suspensions and teams need the `task-collaboration`
preview. Accepting, declining, withdrawing and resuming do not. A stale
revision returns 409 and a refused action 403. A hidden Agent and an unknown
one return the same refusal. While an Agent is held, its direct turn routes
return 409 `agent_held`, and the Agent catalog reports it unavailable with the
reason. See [maintainers](../guides/agent-configuration.md#name-a-maintainer).

Agent drafts accept `name`, optional `description`, `prompt`, `engineId`, and
`tools` (`mcpServers`, `available`, `autoApprove`, `askBeforeUse`). Unknown fields
are refused. `engineId: "station"` selects managed Station and is persisted
without `execution.agentConnectionId`; other choices name an available engine
connection. The catalog includes Station separately from connection inventory.
The server generates identity, binds the exact Project, selects Ask
posture and replaces harness MCP configuration. Request states are `pending`,
`setting-up`, `available`, `declined`, and `failed`; installed alone is not
available. Approving installation cannot widen the Owner's policy or sign in to
a personal account. Personal tool accounts work with the managed Station engine. Claude Code and
Codex support remote HTTP/SSE sources through Station’s session-scoped OAuth
proxy; other external delivery reports these sources as unsupported. The owning implementation is
[tool-library routes](../../src-server/routes/tool-library.ts).

## Integration Management

Engine OAuth MCP delivery uses the internal loopback transport
`/mcp/oauth-proxy/:serverId/:sessionId` (and its SSE message leaf). It requires a
session-and-server-scoped Station credential; a paired API credential cannot
replace it. Station injects the remote bearer and owns refresh. See
[OAuth MCP setup](../guides/connections.md#connect-an-oauth-mcp-server-to-an-agent)
for lifetime and failure behavior. For a server a catalog added, the proxy
connects only to addresses it checked, and in a session that read untrusted
content a `tools/call` takes the tool's untrusted-content permission; a
refusal is a JSON-RPC error with HTTP 403
([coverage](../design/mcp-subregistry-curation.md#coverage-and-gaps)).

These routes manage MCP integration definitions through the
[MCP service](../../src-server/services/plugins/mcp-service.ts) and
[tool routes](../../src-server/routes/agents/tools.ts). A saved definition,
a successful probe, and tool availability on an Agent are separate states.

### List All Integrations

`GET /integrations` returns `{success: true, data}`. Rows are integration metadata
augmented with `builtin`, `usedBy`, recorded `connected` status, known tool
names/descriptions, and `renderAllowed`. This is not a complete raw definition
or proof that every listed tool can currently execute.

`POST /integrations/:id/reconnect` returns a redacted definition with the latest
`probe`. Check `probe.ok` independently of HTTP success. Successful discovery
includes up to 200 `probe.tools` entries with raw `name`, optional `description`
(up to 2,000 characters), and optional `group` (up to 100 characters). Legacy
`probe.toolNames` remains available. Package-owned and personal-account probes
can return this metadata without persisting it to a local integration definition.
Discovery metadata is a browsing snapshot, not execution authority.

### Check an integration’s event catalog

`POST /integrations/:id/events/discover` checks the current saved Streamable
HTTP integration as the Station operator. Station uses the shared connection
or acquires a short-lived connection. The response carries
`{success: true, data: {supported: false}}` when the server has no Events
capability, or `{success: true, data: {supported: true, events}}` for a
successful catalog read. Each entry has `name` and optional `title` and
`description`. Entries may also carry `delivery` (`poll`, `push` or `webhook`),
`inputSchema` and `payloadSchema`. `data.truncated` is true if Station reached
its catalog limits. A catalog read failure returns HTTP 502 with a Station error.

### Poll an integration’s events

`POST /integrations/:id/events/poll` uses the same operator and shared-account
checks. Send an event `name` and a `cursor`. Start with `null`, then pass the
returned cursor when checking again. Optional fields are `arguments`,
`maxEvents` (1–100, default 25) and `maxAgeMs`. Station returns the server’s
`hasMore` and `truncated` flags and its `nextPollMs` hint when present. If the
server advertises no Events support, `data.supported` is false. Station bounds
the response while reading it and checks the event count before returning the
page. Polls do not create subscriptions.

`POST /integrations/:id/events/stream` opens a bounded SSE reader for a named
event on the same shared Streamable HTTP connection. Send `name`, a nullable
`cursor` and optional `arguments`, `maxAgeMs` or `heartbeatMs` (5,000–30,000).
The response publishes `active`, `event`, `heartbeat`, `warning` and `ended`
frames. A `warning` reports a transient upstream error while the reader continues.
Station binds frames to the upstream request and rechecks operator access
before each write. Disconnecting cancels the upstream fetch. The reader
closes after 60 seconds or its byte budget. Open another stream with the
latest cursor to continue. A Station accepts up to four readers at once and
one per integration.

Authorized programs can call these endpoints without opening Connections.

### Discover transcript App tools

`GET /integrations/:serverId/ui-tools` returns `{success: true, data: string[]}`
with raw tool names whose definitions declare valid `ui://` resources. It reads
already-open, usable third-party connections and shipped in-process Station
Control definitions, excluding disabled tools. The endpoint requires
`orchestration:read`, like passive resolution and resource reads. Unknown
or disconnected servers return an empty list; this endpoint never starts one.
The browser shares this inert membership snapshot per server for five minutes.
Metadata changes can wait until a stale query refetches on mount/focus; reloading
refreshes it. This cache is never execution authority.

Transcript resolver/resource requests use `x-station-mcp-transcript: preview` to
require already-open third-party connections or shipped Station Control
resources throughout discovery and resource loading.
They do not use compatibility catalogs or open transient connections. Resource
reads still re-resolve the current tool declaration and render policy; membership
is never execution or resource-read authority.

### Create Integration

`POST /integrations` accepts the integration definition schema and returns
`{success: true}`. The handler saves the definition disabled; creation does not
automatically connect or enable it. Submitted `env` values enter the service's
secret-environment write path instead of being echoed as ordinary read data.
The id `station-browser` is reserved for the built-in browser tools: creating
an integration with it, or changing one through `PUT /integrations/:id`, returns
400 with an error that names the reserved id
([browser tools](browser-and-devices.md#agent-authority-and-human-input)).

### Get Integration

`GET /integrations/:id` returns `{success: true, data: definition}` through the
read projection. It withholds raw `env`, `secretEnv`, and credential-binding
values; clients use the returned metadata when editing. A failed lookup returns
404 from this handler.

### Update Integration

`PUT /integrations/:id` accepts a partial definition and returns
`{success: true}`. Environment updates are merged by key: omission preserves
stored values, `{env: {}}` clears nothing, and removal uses
`removeSecretEnvKeys`. Reads return a `revision`; send it back as
`expectedRevision` and a definition saved since then is kept, with HTTP 409
`code: "tool-server-changed"`. Without it, the update applies to whatever is
stored. Package-supplied definitions are read-only; the MCP
service refuses changes that would create a shadow copy. An explicit person edit or reset of
`contentTrust`, `untrustedContentPermissions` or `trustReadOnlyHints`, through
this route or `POST /integrations`, appends a receipt to
`untrustedContentChanges` (time, the authenticated request principal when
known, the new value; last 50 kept), even when the value already equals the default.
Receipts in the request are ignored and the stored history survives a replacement
while the integration remains present
([design](../design/mcp-subregistry-curation.md#untrusted-content-and-outbound-tools)).

The list and read responses carry `engineCoverage`: for each external engine
(`claude`, `codex`, `acp`), `station-gated`, `engine-direct` or
`not-delivered`, derived from the transport and how Station delivers the
server. An integration whose legacy trust settings could widen what runs and
whose ownership cannot be verified is listed and read with `trustReview`
(`fields`: the stored values, not applied) and stays unloaded.
`POST /integrations/:id/trust-review` with `{"decision": "keep" | "reset"}`
resolves it for the operator signed in as a person (403 otherwise; 409 when
there is nothing to review) and records a receipt naming them.

`GET /integrations/untrusted-content/coverage` returns
`{ nativeWebReads: NativeWebReadCoverage[] }`: for each engine (`station`,
`claude`, `codex`, `acp`, `muse`), whether reading the web with its own tools
marks the conversation (`covered`, `partial` or `uncovered`), the engine
signals Station marks from, and the reason
([design](../design/mcp-subregistry-curation.md#coverage-and-gaps)).

`GET /integrations/untrusted-content/conversations/:conversationId` returns
whether a conversation is marked as having read untrusted content, and its
clearance receipts. `POST .../:conversationId/clear` (`*` clears every
mark) clears it for the operator signed in as a person and returns the
receipt; agents' station-control calls cannot reach either route.

### Connected accounts (#3279)

An integration whose definition sets `credentialOwnership: {owner: "principal"}`
uses each person's own account instead of the shared Station credential. A turn
uses only the credential of the principal it runs as (a credential narrowed to the
Agent's Project first, then the person's own). A person without one gets a
"connect your account" refusal; the shared credential is used only when
`allowInstanceFallback` is `true`. The owner is the request's resolved human
`PrincipalRef.id`; a paired device without a person, a non-human principal, and a
hosted request cannot own an account.

`POST /integrations/:id/oauth/authorize` and `POST /integrations/:id/oauth/callback`
accept optional `owner` (`"self"` or, when fallback is allowed, `"instance"`) and
`projectSlug`. A person's consent flow is keyed by the principal who started it, so
only that principal's callback can complete it, and it never changes the
integration's shared `probe.authorization`. A successful first connection records
the tool catalog Agents load that integration's tools from.

`POST /integrations/:id/app-resource`
takes `{action, endpoint, uri}`. Use `status` for availability or `read` for
one JSON text resource. Both addresses must match the operator's saved
Streamable HTTP integration. HTTPS, the same origin, a principal-owned
account and no fallback or custom headers are required. The server derives
the person from the request. A missing person or agent request gets 403.
A host released before 2026-12-21 returns `feature_preview_disabled` (404)
while its Connected app data preview is off. Older hosts can return a plain
404. A failed read returns 502 without remote error text.
Responses are private and uncached. See [SDK states](sdk.md#connected-app-data).

`GET /integrations/:id/account[?projectSlug=]` returns the caller's own state:
`{ownership, connectedAs, personal, project?, shared, catalogAvailable,
rememberedScopes?}`. `rememberedScopes` is the caller's scope choice from
their last completed sign-in for that account (empty: the server's own). It shows
owner and availability only, never a token. `DELETE /integrations/:id/account`
removes the caller's own credential; the next call that needs it refuses.

MCP Apps reads and calls are not available yet for these integrations.

### Remote OAuth client

`POST /integrations/:id/oauth/authorize` also accepts optional `scopes`, the
signing-in person's choice for that sign-in: at most 32 distinct OAuth scope
tokens, or a 400. They replace the integration's `oauthClient.scopes` default,
which replaces the scopes the server advertises; an empty list requests the
advertised scopes. The choice also applies to a dynamic client registration.
Nothing is written back.

`oauthClient` on `POST`/`PUT /integrations` accepts `clientId`, `issuer` (an
HTTPS issuer URL), `clientMetadataUrl` (HTTPS with a path) and `scopes`. It refuses
`clientSecretRef`, which only `POST /api/secret-bindings/:id/bind` and `unbind`
with `{kind: "mcp-integration-oauth-client", integrationId, expectedRevision}`
write; that body accepts no other field. The read projection omits the binding
id; `GET /api/secret-bindings/integrations/:id` returns it as
`oauthClientSecretBindingId`. A `clientId` requires `issuer`, and so does
binding a secret. Changing `clientId`, `issuer` or `clientMetadataUrl` clears
the integration's tokens. While a secret is bound, the shared integration writer (the API, the
settings, registry installs, required plugin tools and binding) refuses a
change to the endpoint or `issuer`, and refuses a definition naming another
binding. Plugin bundles are checked before copying, and the CLI import before
writing. Registry, plugin and imported definitions never carry
`clientSecretRef`. Independently, the client-secret grant records the
`issuer`, the resource and the integration's server-created instance id at
binding. At every token request the secret is released only for a definition
matching all three, so a deleted and recreated integration needs a new
binding. A declared `issuer` refuses any
other authorization server before a secret is read, a client is registered
or a person is redirected. Without a declared `issuer`, the first completed
sign-in pins its authorization server for the resource (`.station-oauth-issuer`
beside the definition, shared by every person), and later sign-ins naming
another server are refused the same way. The callback's `iss` is checked per RFC 9207, and a
callback with more than one `iss` returns 400. A server without client registration records
`probe.authorization.state: "client-id-required"`. See
[Use your own OAuth client](../guides/connections.md#use-your-own-oauth-client).

### Delete Integration

`DELETE /integrations/:id` returns `{success: true}` after deletion.
Runtime-managed built-ins such as `station-control`, `station-knowledge`, and `station-docs` return
409 because startup recreates them. Package-supplied definitions must be
removed through their owning package instead.

---

### Get Agent Tools
```http
GET /agents/:slug/tools
```

Returns tools available to a specific agent with full schemas.

**Response**:
```json
{
  "success": true,
  "data": [
    {
      "id": "files_readFile",
      "name": "files_readFile",
      "originalName": "files_read_file",
      "server": "files",
      "toolName": "read_file",
      "description": "Read file contents",
      "parameters": {
        "type": "object",
        "properties": {
          "path": { "type": "string" }
        }
      }
    }
  ]
}
```

The [tool-catalog handler](../../src-server/routes/agents/agent-tools.ts) returns
404 for an unknown Agent, 409 for a known inactive/failed Agent, and 503 with
`Retry-After: 1` while activation is pending. A persisted external-engine Agent
returns an empty Station-tool catalog; its external engine owns its tool loop.
Tool add/remove/allow-list writes can carry the same 202 activation receipt as
Agent writes. An empty `available` list filters out all loaded tools; omit it or
use `["*"]` to include all loaded tools.

The current [Agent editor](../../src-ui/src/views/agent-editor/useAgentsViewModel.ts)
reads this catalog through [useAgentToolsQuery](../../packages/sdk/src/query-domains/agentAdmin.ts).


---

### Add Tool to Agent
```http
POST /agents/:slug/tools
```

The attachment is checked against the Agent's engine and owning Project.
Station Control is reserved and returns 403. Source-wide approval requires
confirmation of the installed instance through the Agent editor save route.
Detaching removes the source's saved approval rules and instance binding.

The reserved id `station-orchestration` is the Agent's Station tools server.
Adding it stores `tools.stationDefaults: true` and removing it stores `false`;
neither writes `tools.mcpServers` or reviews an installed source, and the
answer to an add lists the id beside the Agent's servers. The same id in the
`tools.mcpServers` of `POST /agents` or `PUT /agents/:slug` means "add" and is
not stored there; a body that omits it leaves the stored choice.

**Request Body**:
```json
{
  "toolId": "files",
  "mcpLoading": "on-demand"
}
```

`mcpLoading` is optional (`"on-demand"` or `"always"`). It sets the Agent's
`tools.mcpLoading` only when the Agent has none yet; a preference the Agent
already chose is kept, and any other value is a 400. A host older than this
field ignores it and only attaches the server.

**Response**:
```json
{
  "success": true,
  "data": ["files", "other-tool"]
}
```


---

### Remove Tool from Agent
```http
DELETE /agents/:slug/tools/:toolId
```

**Response**:
```json
{
  "success": true
}
```


---

### Update Tool Allow-List
```http
PUT /agents/:slug/tools/allowed
```

**Request Body**:
```json
{
  "allowed": ["files_*", "fetch_get"]
}
```

**Response**:
```json
{
  "success": true,
  "data": {
    "mcpServers": ["files", "fetch"],
    "available": ["files_*", "fetch_get"],
    "autoApprove": []
  }
}
```

An entry `station-orchestration_<tool>` selects one of the Station tools
server's tools. A name outside its set is a 409, here and on an Agent save,
with `Station tools has no tool named <tool>.`

---

### Get Agent Station Tools
```http
GET /agents/:slug/station-tools
```

What a new chat a person starts on this Agent gets from its Station tools
server, as the [session resolver](../../src-server/services/orchestration/session-agent-resolution.ts)
decides it. The [read](../../src-server/routes/agents/agent-station-tools.ts)
asks that resolver, so the tool list and the guidance are the ones a start
would be handed.

**Response** (`AgentStationToolsView`, `@kontourai/station-contracts/agent`):
```json
{
  "success": true,
  "data": {
    "serverId": "station-orchestration",
    "label": "Station tools",
    "attachment": "default",
    "applies": true,
    "status": { "label": "On · 2 tools", "tone": "positive" },
    "tools": ["delegate_task", "get_task"],
    "everyTool": false,
    "catalog": [
      {
        "name": "delegate_task",
        "description": "Start a tracked task on another Agent.",
        "access": "write",
        "selected": true,
        "asksFirst": "outside-project",
        "approval": "Asks first outside this chat’s Project."
      }
    ],
    "delivery": "Station runs these tools itself for Claude Code, so only the chosen ones exist in a chat.",
    "guidance": {
      "text": "<station_instructions>…</station_instructions>",
      "bytes": 1098,
      "delivery": "Sent with the first message of each chat."
    }
  }
}
```

`attachment` is `default` (Station added it), `attached` (a person added it
back) or `removed`. `catalog` always lists the whole set. When `applies` is
false, `unavailable` gives the one `reason` (`station-agent`, `removed`,
`hosted`, `switch-off`, `engine-unsupported`, `engine-outdated`, `no-tools` or
`unavailable`), a `message`, and an `action` when there is a next step;
`delivery` and `guidance` are then absent. `guidanceOff` says why a chat that
gets the tools gets no guidance.

An optional `draft` query parameter is a JSON object with an editor's unsaved
choices (`AgentStationToolsDraft`: `connection`, `stationDefaults`,
`available`, `mcpServers`, `mcpLoading`, `stationInstructions`, `browser`,
`prompt`). A present field replaces the stored one and `null` clears it. A
draft is held to the limits of a save: a tool outside the set, or a draft that
cannot be read, is a 409. An unknown Agent is a 404, as is a Station that
predates this read; the SDK's `useAgentStationTools` reads both as "cannot
answer".


---

## Layout Management

Shared Project layout mutations and personal layout promotion require the
Project's `manage-layouts` action (owner/admin). Policy changes use the separate
`manage-extensions` action through `PUT /api/projects/:slug/layout-policy`.
The [personal Project layout contract](contracts.md#personal-project-layouts-2996)
describes optional `subject`, clone from a Project or personal record,
`asTemplate: true`, and the read-only template-opening view. Personal Project
layouts stay in the caller's personal inventory and are not added to another
member's shared Project listing. Policy tightening withholds them without
removing the stored records.

Standalone `/layouts` endpoints were removed during project-layout convergence.
Use the [Project layout routes](../../src-server/routes/projects/projects.ts)
under `/api/projects/:slug/layouts`, or the separate [personal layout](#personal-layouts)
routes for principal-owned layouts.

Project layouts may declare `workspaceBinding: 'repository'`. The server derives
`config.workingDirectory` from the owning Project (or the named `config.repoId`),
never from a second persisted path in the layout. A named repository with no
local binding yields no path; it does not fall back to another repository.
Create and update reject a supplied path that differs from the derived value;
an equal value is accepted and stripped before storage. This declaration grants
no filesystem or terminal permission.

A stored `type: 'coding'` layout remains repository-bound without an installed
Coding plugin. Reads project the explicit binding; its next write preserves it,
including when its type changes. Other layouts keep their own configuration
unless they declare the binding. Request and persisted-record parsers reject
unknown bindings and `null`.

Project layout reads — the list, the detail read, and the answers to create,
update and apply — also state the layout's presentation declaration
(`primary`, `presentation`, `drillIns`; #2995), from the layout's
[contributor](../../src-server/services/layouts/layout-presentation-declaration.ts):
the built-in starter of its `type` (Coding states `primary: 'chat'`,
`presentation: 'stack'` and its six drill-ins), or the installed plugin's
current layout definition. The plugin is the one the server-owned
`catalogContribution` attribution names, never a client-writable
`config.plugin`, and only while `config.plugin` still names that plugin: a
layout naming a plugin without that attribution, one contradicting it, or an
attributed layout whose `config` no longer names its plugin states
`presentation: 'tabs'`. The list read decides each row's withholding from the
stored record, as the detail read does, and withholds a row it cannot read. A plugin layout states
`primary` only while the plugin holds `layout.primaryChat`; a disabled, unreadable or withheld plugin
layout states `presentation: 'tabs'` and nothing else. Every read states
`presentation`. The fields are response-only: they are never persisted, and
create and update strip them from the request body, so a GET→PUT round trip
is accepted and a client cannot write a layout a Chat centre.


---

<a id="personal-boards"></a>

## Personal layouts

Personal layouts belong to the authenticated principal. They are independent of the Spatial
Board's Work-reference pins. The [owner-scoped storage](../../src-server/domain/layout-owner-storage.ts)
keys personal layouts from the exact principal ID, so devices resolving to the
same person can share them. On a personal Station these routes are for
the Station owner. A member cannot open a personal layout, even from
their own chat. A device waiting for the owner to confirm it is theirs
does not share the owner's layouts. The request's identity resolver supplies
the owner. The body cannot choose it.

The [routes](../../src-server/routes/me/personal-layouts.ts) return 400 with
`principal_unresolved` when no principal can be resolved. A layout outside the
resolved owner's store has the same 404 as an absent layout. Operations use the
[personal-layout service](../../src-server/services/layouts/personal-layout-service.ts).
Every write under `/api/me/layouts` (add, add from a plugin, reorder, update,
clone, promote, remove) refuses a request that may be an agent's, including
Station's internal token, with 403 `agent_proposes_only` before anything is
read.

### Prelaunch API withdrawal

The Personal Board editor and section model have retired. These operations
have no write replacement. Upgrade clients before using this host.

| Withdrawn entry point | How to reach saved work |
| --- | --- |
| `GET` and `PUT /api/me/boards/:layoutSlug`, including surface inspection | Read `GET /api/me/layouts/:layoutSlug`. Use the current Layout response, without a Board revision or live results. |
| `POST` and `DELETE /api/me/boards/:layoutSlug/proposal` | A saved proposal remains separate, even when there is no dashboard. It cannot be applied or dismissed through these routes. |
| `station boards list`, `station boards get`, Station Control’s `list_personal_boards`, `get_personal_board` and `propose_personal_board` | Use the authenticated Layout reads or [inspect saved content](../user/personal-boards.md). Singular `station board` still manages Session and Task widgets. |
| [Board client, hooks and schemas](sdk.md#personal-layouts) | List or fetch layouts. The old browser path `/boards/:slug` and placement `board:<layoutId>` keep their identities. |

Previously promoted dashboards stay in Project storage. Their normal Project
Layout read remains authoritative. Editing Project tabs preserves any saved
dashboard and proposal. No endpoint serves private recovery files.


### List my layouts

`GET /api/me/layouts` returns `{success: true, data: layouts}` for that owner,
in the order the owner stored. Remaining layouts follow by slug.
Private work reviews and layouts with saved dashboards or proposals have
`personalOnly: true`. Omit the move to Project action. Promotion returns 409
and leaves the owner's Layout in place.

### Reorder my apps

```http
POST /api/me/layouts/reorder
```

```json
{ "slugs": ["enterprise", "daily-brief", "notes"] }
```

Stores the order of the caller's own layouts, the rows of the sidebar's Apps
section, and answers `{success: true, data: slugs}` in the new order. The order
belongs to the caller alone and is kept beside the layouts, under
`layouts/personal-order/`. A layout created later is listed after the ordered
ones, and a deleted one drops out. A duplicate slug or one the caller does not
hold answers 400 with `code: "invalid_order"` and keeps the stored order.
Extra body fields answer 400. While the `pane-apps` Feature Preview is off, the
route answers 404 with `code: "feature_preview_disabled"` and writes nothing.
Hosts that serve it advertise the `personalAppOrder` capability flag. A layout
whose slug is `reorder` stays addressable through `GET`, `PUT` and `DELETE`.

### Create a layout

```http
POST /api/me/layouts
```

```json
{ "slug": "daily-brief", "name": "Daily brief", "type": "custom", "config": {} }
```

Creation returns 201 with `{success: true, data: layout}`. A duplicate slug within
that owner's store returns 409. Unknown fields, including a supplied owner, are
refused by the strict request schema.

### Get a layout

`GET /api/me/layouts/:layoutSlug` returns `{success: true, data: layout}`.
It can add response-only `paneReferences: {unavailableTabIds}` for tabs withheld
from that viewer. The verdict contains no cause/source/action and is not stored.
Unlike Project layout detail, this handler does not merge live plugin files or
backfill a catalog contribution. See [plugin identity projection](#which-routes-return-plugin-identity).

### Update a layout

`PUT /api/me/layouts/:layoutSlug` accepts a partial writable shape, for example
`{name: "Renamed"}`, and returns the updated layout. Omitted top-level fields
remain stored; each update reads and writes under the owner's record transaction.
Concurrent replacements of the same field still have ordinary last-write
semantics, and `config` is not a deep merge of independent nested edits. Generic writes reject
`config.dashboard` and `config.dashboardProposal`. A personal layout containing
either is listed with `personalOnly: true`. Replacing its config returns 400.
Editing its metadata preserves both fields. A clone of a saved dashboard or
proposal from either scope returns 409.

The schema refuses `id`, `slug`, owner, and timestamps. It tolerates then discards
`paneReferences`. This does **not** make an entire GET response a valid PUT body;
clients must still select writable fields. The returned verdict is recomputed.

### Delete a layout

`DELETE /api/me/layouts/:layoutSlug` returns `{success: true}` or 404 when absent.
The authenticated owner can delete their own record even when Project policy
or access hides it from reads.

### Add a plugin pane as an app

```http
POST /api/me/layouts/from-plugin-pane
```

```json
{ "plugin": "drops", "paneId": "pane:plugin%3Adrops:drops:workspace" }
```

Creates the caller's own layout for an installed, enabled plugin pane that can
be an app screen (`isWorkspacePaneAppScreen`: a `plugin-component` renderer
the plugin attributes to itself, a `primary` or `standalone` region, and a
mode that needs no host context). The layout has no subject, takes the pane's
name, icon and description, and holds one tab, `main`, whose component is the
pane's renderer. It answers `201` with the layout, or `200` with the layout the
caller already has for that plugin and component, so adding twice makes one
layout. A slug another layout uses is numbered past (`drops-2`).

A plugin the caller cannot see and a pane that is not installed share one 404.
A pane whose every mode needs a project, task or other context answers 400 with
`code: "pane_needs_context"`. Extra body fields answer 400. While the
`pane-apps` Feature Preview is off, the route answers 404 with
`code: "feature_preview_disabled"` and writes nothing. Hosts that serve it
advertise the `pluginPaneApps` capability flag.

The layout records how it was made in `config.paneApp`
(`{ plugin, paneId, component, name }`). A copy of the layout
(`POST /api/me/layouts/:layoutSlug/clone`) drops it.

### Remove a removed plugin's apps

```http
GET /api/me/layouts/from-plugin-pane/boards?plugin=drops
POST /api/me/layouts/from-plugin-pane/remove
```

The GET answers `{ plugin, remove, keep }`, each a list of `{ slug, name }` of
the caller's layouts whose `config.paneApp` names that plugin. `remove` lists
the unchanged ones: same name as when made, and one tab still rendering the
pane's component. `keep` lists the ones the caller renamed, gave other tabs or
built a dashboard on. It reads only the caller's own records, whether or not
the plugin is installed. A missing `plugin` answers 400.

The POST takes `{ "plugin": "drops", "slugs": ["drops"] }`, the slugs the
remove question named, and deletes each one that is still unchanged. It
answers `{ plugin, removed, kept }`; a slug that is not such a layout is
skipped. Apps › Discover and Apps › Library call it after the plugin's removal
succeeds. Extra body fields answer 400. Both routes answer the
`feature_preview_disabled` 404 while `pane-apps` is off. Hosts that serve them
advertise the `pluginPaneAppRemoval` capability flag.
### Add a plugin layout as an app

```http
POST /api/me/layouts/from-plugin-layout
```

```json
{ "plugin": "enterprise-layout", "layoutSlug": "enterprise" }
```

Creates the caller's own layout from an installed plugin's layout (#5462). The
personal copy keeps the name, icon, tabs, default and available agents,
required providers and skills, and records `plugin` and `pluginLayout` in its
config. `layoutSlug` is optional and picks one of the plugin's layouts; without
it the plugin's first layout is used. It answers `201` with the layout, or `200`
with the layout the caller already has for that plugin and layout, so adding
twice, or adding after a rename, makes one layout. A slug another layout uses is
numbered past (`enterprise-2`).

A plugin the caller cannot see and a layout that is not installed share one
404. A layout that needs a repository answers 400 with
`code: "layout_needs_project"`: add it to a project instead. Extra body fields
answer 400. While the `pane-apps` Feature Preview is off, the route answers 404
with `code: "feature_preview_disabled"` and writes nothing. Hosts that serve it
advertise the `pluginLayoutApps` capability flag.

### Promote a layout into a project

```http
POST /api/me/layouts/:layoutSlug/promote
```

```json
{ "projectSlug": "project-slug" }
```

The body names only the destination Project. The move keeps the layout's name,
ID, and creation time. It uses the existing slug if available, or the first
available numbered suffix, starting at `-2`. The response contains the
published Project Layout and its actual slug. The personal record is deleted
after publication. A missing Project returns 404. A concurrent change that
prevents publication returns 409 and keeps the personal layout.

Before publication, the service uses the same
[layout admission](../../src-server/routes/projects/project-layout-admission.ts)
as Project creation: Agent reachability and derived workspace constraints still
apply. A coding layout cannot bring its own `config.workingDirectory`; the
Project supplies it. This data-admission step does not itself grant Project
membership. The route requires the destination's `manage-layouts` authority
and refuses promotion when that authorization dependency is missing. Malformed,
missing, other-person and policy-hidden source slugs share the same 404 response
before destination authorization.

Create-then-delete preserves the record if the process stops between writes,
but can temporarily leave both copies. Repeating promotion recognizes the
matching ID and equivalent admitted content at the destination, including at
an alternate slug, before finishing the personal deletion. If either copy was
edited, promotion returns 409 and retains both. A saved dashboard or proposal
also returns 409 to protect its original audience. This recovery is not a transaction
spanning both stores.

### Custom appearance

The calling person's palette and CSS ([decision](../decisions/custom-appearance.md)).
The owner is the request's principal; a caller that is not a person (a remote
Station, or an unbound device on a hosted Station) gets 403
`custom_appearance_identity_required`.

| Method | Path | Body / result |
| --- | --- | --- |
| GET | `/api/me/appearance` | `{revision, active, proposal, renderReport}` |
| POST | `/api/me/appearance/proposal` | `{revision, appearance}`; replaces any pending proposal. Open to agents |
| POST | `/api/me/appearance/proposal/keep` | `{revision, proposalId}`; makes the proposal active |
| DELETE | `/api/me/appearance/proposal` | `{revision}`; dismisses the proposal |
| PUT | `/api/me/appearance` | `{revision, appearance}`; `appearance: null` turns it off |
| POST | `/api/me/appearance/proposal/report` | The previewing browser's render report for the current proposal |

Every route but GET and the proposal refuses a request that may be an agent's
(403 `custom_appearance_person_only`). A stale revision, or a report or keep
for a proposal that is no longer pending, is 409 `custom_appearance_changed`.
An invalid appearance is 400 `invalid_custom_appearance` with `violations`
(shape, colour, role, CSS and contrast). Bodies over 160 KiB (1.5 MiB for personal saves and Appearance studio) are 413, and a
change that would take the stored document over 16 MiB is 413
`custom_appearance_store_full`. The render report's `stripped` list holds one
`{where: "(sheet)", what: "*"}` entry when the browser refused the whole sheet.

Appearance studio (formerly the `appearance-studio` Feature Preview) adds the
following person-only routes:

| Method | Path | Body / result |
| --- | --- | --- |
| GET | `/api/me/appearance/library` | `{revision, themes}` |
| POST | `/api/me/appearance/library` | `{revision, appearance, id?, name?, favorite?}`; create, deduplicate or replace a saved theme |
| PATCH | `/api/me/appearance/library` | `{revision, id, name?, favorite?}` |
| DELETE | `/api/me/appearance/library` | `{revision, id}` |

Every library mutation returns the updated library document. Its revision is
separate from the active/proposed appearance revision, while all writes share
one per-person atomic lock. Entries contain `{id, name, appearance, favorite,
createdAt, updatedAt}`. IDs derive from the saved appearance; editing or
renaming can return a new ID. Saving in the library does not apply a theme.
Missing entries return 404 `custom_appearance_theme_not_found`; more than 24
entries returns 413 `custom_appearance_library_full`. Current total storage is
16 MiB. A stale revision returns 409 `custom_appearance_changed`.

`CustomAppearance.visual` optionally contains `background` (`dataUrl`,
`size: cover|contain|tile`, `position: center|top|bottom|left|right`, `dim: 0..1`),
`panelOpacity: 0.5..1`, `radius: 0..24` pixels and `fontSize: 12..20` pixels.
Instead of `background`, `landscape: 0.05..1` sets the strength of the built-in
scene. The optional `scene: coast|dunes` requires `landscape`. A strength
alone selects River valley. Omit all three fields for a plain background.
New Station homes start with River valley at 0.65 for a person without a
document. A saved null clears it and persists across restarts.
Uploaded images must be bounded, canonical base64 PNG/JPEG/WebP raster data; remote
URLs and SVG uploads are refused. Raster file bytes after base64 decoding are
limited to 1 MiB, with at most 4,096 pixels per side and 16 million pixels;
animated raster headers are refused. Portable theme packs are limited to
1.5 MiB of UTF-8 JSON. Personal background saves work without Appearance
studio. The preview gates new or changed panel opacity, radius or font size,
visual proposals and their acceptance, and library operations. Disabled requests return
404 `feature_preview_disabled` with `previewId` and `settingsPath`; accepted
appearances, ordinary reads, turn-off and legacy palette/CSS operations remain.
Proposal `sourceSessionId` is derived from the verified runtime caller. It is
never accepted as an agent-supplied proposal field.

---

## Workflow Management

These routes manage retained Agent workflow **files**. Saving source does not
execute it or create a Task/Flow run. The [route mapper](../../src-server/routes/projects/layouts.ts)
calls [LayoutService](../../src-server/services/projects/layout-service.ts),
which delegates to the Agent file store.

### List Agent Workflows

`GET /agents/:slug/workflows/files` returns `{success: true, data: workflows}`.
The rows are file metadata, not completed execution receipts.

### Get Workflow Content

`GET /agents/:slug/workflows/:workflowId` returns
`{success: true, data: {content}}` after the stored-content safety check.

### Create Workflow

```http
POST /agents/:slug/workflows
```

```json
{
  "filename": "example.ts",
  "content": "export default async function example() { return 'Hello'; }"
}
```

A successful creation returns 201 with `{success: true, data: {filename}}`.
The example is stored source; this request does not verify a runtime workflow
contract or invoke its function.

### Update Workflow

`PUT /agents/:slug/workflows/:workflowId` accepts `{content: "..."}` and returns
`{success: true}` after saving it.

### Delete Workflow

`DELETE /agents/:slug/workflows/:workflowId` returns `{success: true}` on deletion.

The typed refusal mapper distinguishes missing files (404), existing files on
create (409), invalid input (400), and unsafe stored content on read (422).
Unexpected storage failures reach the runtime's correlated error boundary (500, or
507 `storage_full` on a full disk); they are not all reported as bad requests.

---

## Read markers

The [read marker routes](../../src-server/routes/read-markers/read-marker-routes.ts)
read and advance the caller's own unread state for agent conversations, Project
rooms and Task rooms ([contracts](contracts.md#read-marker-contracts)). The
handshake advertises them as `readMarkers`. Both are `orchestration:read` for
paired devices and person self-service leaves for an account-bound member's
Device: each writes only the caller's markers, and each target is re-read under
the caller's own conversation or room authority.

```http
POST /api/read-markers/summary
{ "targets": [{ "kind": "agent-conversation", "conversationId": "…" },
              { "kind": "project-room", "projectSlug": "launch", "roomId": "…" },
              { "kind": "task-room", "taskId": "…" }] }
```

The response holds one item per target, in request order:
`{ target, latestVersion, seenVersion, unread, unreadCount? }`, or
`{ target, unavailable: true }`. More than 100 targets is a 400 with
`read_marker_too_many_targets`. A Project room target's `roomId` is any of the
Project's channels (`channelId`, `#general` included); an id that is not one
of its channels is unavailable. A Task room never opened is unavailable too:
reading markers never opens one.

```http
POST /api/read-markers/mark
{ "target": { "kind": "agent-conversation", "conversationId": "…" }, "version": 1794414034117 }
```

The response is the resulting state. An older version answers the stored
state and changes nothing. A version above the current one is a 409 with
`read_marker_future_version` and `latestVersion`. A conversation the caller
cannot read is a 404, and a caller that is not a person a 403 (on a hosted
Station, a request that carries only the tenant). A marker store that does
not decode for the caller is a 503, never an answer of "read". A file-backed
conversation id keeps the conversation id contract (ids such as
`human:tailscale-serve:casey@example.test:…` are valid); one with a path
separator, a `.` or `..` segment, a control character such as NUL, or an
encoded separator (`%2F`, `%5C`) names no file, and the stored record must
carry exactly the requested id; anything else is a 404. A marker that moves is
announced as `read-markers:changed` on that person's own
`GET /api/orchestration/events` streams, with an empty payload; whose streams
those are is checked again for every change, so a device that loses owner
standing stops receiving the owner's changes at once.

History from before read state began reads as seen only for the personal
owner (`personal:owner`: the local operator and devices with owner standing).
Any other caller, including a visitor device and every person on a hosted
Station, sees that history as unread until it is rendered.

Running an older Station on a home after an upgrade and then upgrading again
is not supported for read state (#4820): the second upgrade can move the
personal owner's history baseline forward, so a file-backed conversation that
was unread can read as seen without being rendered.

An agent conversation's version is its content version: a monotonic number
from the event store that moves only when readable transcript content is
appended (a prompt, assistant text, a tool result, host images, a turn
completing, ending unfinished or failing), never on lifecycle bookkeeping.
`GET /api/conversations` items carry it as `readState.version`, or
`readState: { version, unavailable: true }` when the caller's read state
cannot be read; the conversations are listed either way. On a personal Station,
the runtime inventory includes the candidate owners of the caller's current
personal conversation account and checks each returned Session's read access.
Hosted inventory remains bound to the request's tenant and exact owner.

```http
POST /api/conversations/:id/acknowledgement
{ "updatedAt": "2026-11-11T10:15:00.000Z", "readVersion": 41 }
```

`readVersion` is the content version the client rendered and is what is marked
read; above the current one it is a 409. `updatedAt` is the inventory version
shown, recorded as "last viewed" (`acknowledgedAt`, Home's Just finished) and
refused above the current `updatedAt`. A request without `readVersion` (an
older client) records only "last viewed" and marks nothing read: what it saw
cannot be known from a timestamp, so its conversations stay unread until it
sends `readVersion`.

## Conversation Management

The [conversation routes](../../src-server/routes/chat/conversations.ts) combine
personal file-memory history with authorized orchestration history. They do not
make those storage models interchangeable. Reads use request-bound authority;
file-memory title/context/deletion operations remain unavailable in hosted mode.

### List Agent Conversations

```http
GET /agents/:slug/conversations?limit=100
```

```json
{ "success": true, "data": { "items": [], "hasMore": false } }
```

`limit` is an integer from 1–100, default 100. Hosted reads return indexed
runtime history and may supply `nextCursor`. The default personal read merges
file-memory and runtime rows by ID, sorts by recency, and supplies one bounded
page. To page personal runtime history, pass `source=runtime` on the first
request and every continuation. Use `source=store` to page personal file-backed
history, including conversations absent from the runtime index. Hosted reads
refuse this source. A conversation may occur in both sources. Deduplicate by ID
when combining them.
Follow `nextCursor` with the same Agent and source. `hasMore` without a cursor
means the listing is incomplete.

### Get Conversation Messages

`GET /agents/:slug/conversations/:conversationId/messages` returns
`{success: true, data: messages}`. A conversation can span several execution
Sessions: a follow-up its current Session cannot take, such as one after a
failed Station-agent turn, runs in a successor Session. The read covers every
Session in the conversation's lineage, oldest first, and concatenates them
([read seam](../../src-server/routes/chat/conversations.ts)). For each Session it
reads the file-memory record first and, when that has no usable record, the
authorized messages restored from orchestration. The named message and export
routes check the Agent recorded by runtime admission. An addressed Session
uses its own recorded Agent when it has no conversation-root resolution.
An Agent mismatch or refused runtime admission returns 404. A successor stores only its
own turns; earlier history reaches its model without being copied into its
record. Export and summary use the same read. A fork reads the conversation's
runtime turns first, every Session whole and authorized together, as a handoff
reads the history it carries
([`readConversationForkSource`](../../src-server/services/orchestration/conversation-lineage.ts)),
so a long or tool-heavy conversation forks like a short one. It falls back to
this read only when the conversation has no readable runtime turns, such as one
that exists only as an Agent's stored record.
The selected turn must have been answered by the source Agent named in the
path, read from that turn's Session, so a chat continued with other Agents
forks from each Agent's own answers. A stored record's owner decides only on
the fallback.
Because it reads from the first turn in one pass, a conversation holding more
than 32,000 events or 16 MiB of stored history across its Sessions is refused
with `conversation_fork_history_too_large` before any of it is loaded
([`FORK_SOURCE_MAX_EVENTS` and `FORK_SOURCE_MAX_BYTES`](../../src-server/services/orchestration/conversation-lineage.ts)).
Its saved copy keeps each message whole when it fits the 2 MB fork-context
bound and keeps only the text otherwise. Every 4xx refusal from the fork route
for a JSON body within the size limit carries a `code` from
`CONVERSATION_FORK_REFUSAL_CODES` (a body that fails its schema is
`conversation_fork_invalid_request`)
(`@kontourai/station-contracts/orchestration`), a Station Control scope code,
`conversation_lineage_too_long`, or `conversation-context-unavailable` for a
saved fork context that needs reconciling. A body that is not JSON (400) or is
too large (413) gets the shared validation envelope without a code. A fork
body may carry `relation: "side-chat"` to record the fork as a side chat of its
source, in the source's own Project: the saved context and the fork provenance
then carry it, and the answer repeats it. A target Project other than the
source's is refused 409 `conversation_fork_side_chat_other_project`, after the
source has been read as the caller. A side chat is an ordinary fork with that marker. It is recorded on
the side chat itself: nothing is appended to the source's stream, so the
source's events, history time and archive state stay as they were, and its
`forkedTo` list is read from its side chats' records. The marker is accepted
only on a person's own request: an agent credential that sends it is refused 403
`conversation_fork_caller_unresolved`. A Station released before side chats
graduated on 2026-12-21 also refuses it 404 with `feature_preview_disabled`
while its `side-chats` Feature Preview is off; a fork without the marker is unaffected
for every caller. A source that is itself a side chat is refused 409
`conversation_fork_side_chat_of_side_chat`, after the source has been read as the
caller; a conversation with 50 side chats refuses the next 409
`conversation_fork_side_chat_limit`. A held source, one an automation rule
started, is refused 403
`conversation_fork_automation_held` after the source has been read as the
caller. That covers a fork, a side chat and an edit and resend alike, whatever
the preview state. Fork provenance carries the marker on the
conversation list rows and in the conversation point read, and only while the
preview is on; `read_conversation` and every other read return an ordinary
fork's provenance and never the marker. With the preview off those two reads do
not look at side chats at all: a side chat has no fork facts in them and its
source lists none, as on a Station without the feature, so it reads as a chat
with nothing saying where it came from. `read_conversation`'s provenance still
names a side chat's parent and branch turn with the preview on or off (never the
marker or a `sourceSessionId`), and the read-marker versions use no fork fact.
A side chat is saved under an ordinary
fork's title (`Fork of …`). The point read of a side chat is the read a client
asks what a conversation is: with the preview on it carries the marker and the
parent's id. A side chat's fact carries `branchPointTurnId`, saved as a column of
its row, and no `sourceSessionId`; an inventory read never loads a fork's saved
snapshot. A damaged saved context breaks no read of another conversation and
does not change whether a side chat is listed, counted or marked; reading the
damaged fork itself answers 409 as it does for any damaged fork, marker or not.
It never wrote a fact to its source, so deleting an unsent one leaves none there,
while an ordinary fork's fact stays as it always did, in the same order. One `idempotencyKey` names either an ordinary fork or
a side chat, never both
(`conversation_fork_idempotency_conflict`). A
successor's own record
is never listed as a conversation of its own, and conversation message search
reports its hits under the conversation it continues. A conversation whose
lineage exceeds 64 Sessions is refused with 422 `conversation_lineage_too_long`
by this read, export, fork, summary and stats, rather than read partially. Messages carry the owner's current parts/metadata shape; do not depend on
every message having the old `content: string`/`timestamp` pair.

A stored user turn is the typed text (and its attachments) alone. Ambient
context such as `[Timezone: …]`, skill instructions, the Project brief and
memory index, project rules and retrieved knowledge reach only the model's
input for that turn.

A `/chat` turn that failed before producing output is recorded as its prompt
followed by a user-role `[SYSTEM_EVENT] [CHAT_ERROR] <text>` message, with no
empty assistant reply between them. `<text>` is never the model
provider's own error message. It is one of: a status sentence such as
"The model provider returned an error (HTTP 500).", "The model provider
rejected the credentials.", "Stream aborted by client", or "The response
stream failed.". A marker stored before this rule holds provider text on
disk; this route and everything behind the same read seam (export, fork and
summary), title regeneration and the knowledge store's conversation records
serve it as "The response stream failed." instead
([marker scrubber](../../src-server/runtime/conversation/chat-error-marker.ts)).
The marker never reaches a model: the Station-engine prompt, native-memory
history and a direct Strands conversation's replayed history all exclude it.

Child steering and separately paged instructions are described in the [Session API](session-api.md#lifecycle-control-commands), including authorization and uncertain delivery.

### Update Conversation

`PATCH /agents/:slug/conversations/:conversationId` renames a chat: it takes
`{title: "New title"}` and returns `{success: true, data: updated}`. Only the
title can change: a body without one is `409`, and other fields are ignored.
Hosted requests and missing records are refused.

For a chat an engine runs, Station keeps the name a person gives beside the
automatic title, in its own store; the engine's record is not touched. The name is one line of 1 to 80
characters without control or text-reordering characters, or a `400`. It shows
wherever the chat's title does, over a prompt, a generated title and a
delegation title, and stays through later turns, a continuation and a switch of
engine. An empty title clears it: the answer carries the automatic title again.

Ordinary conversation lists (`GET /api/conversations`, `GET /agents/:slug/conversations`)
and the Session read model answer `canRename` for each chat by this route's own
rule, and `titleSource: 'user'` for a name a person gave. `canRename` is false
for a read-only outside chat, a chat a paired Station runs, a chat the caller
cannot command and a device without the operate scope; those requests get `403`.
A Station that omits it cannot rename the chat. It is separate from `mutable`,
which also covers deletion.

### Delete Conversation

`DELETE /agents/:slug/conversations/:conversationId` returns `{success: true}`
after deleting file-memory history and its derived summary. Orchestration
history is refused on this path (409, `code: "delete_in_app"`), including a
conversation whose later turns run in successor Sessions and each successor
itself: such a chat is deleted by a person in the app
([Deleting a chat](session-api.md#deleting-a-chat)). Hosted
requests return 404.
A caller-scoped Station Control deletion additionally checks the stored owner.

`DELETE /agents/:slug/conversations/:conversationId/owned` uses the same
deletion lifecycle for an authenticated person on a personal Station. The
stored file owner and the Agent must both match. Missing, foreign, and
ambiguous legacy records all return 404 with `owned_conversation_not_found`.
Runtime-managed records remain read-only (409). The request's owner authority is
checked again at fork retirement and before deleting the saved files. An
already retired fork whose cleanup does not finish returns 409 with
`owned_conversation_deletion_incomplete`.

### Search Saved Conversations

`GET /api/conversations/work/search?query=<phrase>` searches saved
conversation titles and transcript excerpts. The optional `projectSlug`,
`agent`, and `limit` parameters narrow the results. The response includes a
search state and result coverage. A `partial` state can omit matching records.

Person requests use their existing conversation read authority. Verified
Station Control callers retain their Project and transcript rules, including
their Project as the default when recorded. Unverified internal callers are
refused.

### Manage Conversation Context

```http
POST /agents/:slug/conversations/:conversationId/context
```

```json
{ "action": "add-system-message", "content": "User switched to dark mode" }
```

The [context owner](../../src-server/runtime/conversation/conversation-manager.ts)
implements two actions. `add-system-message` requires content and stores a
**user-role** message prefixed with `[SYSTEM_EVENT]`; the name does not make it
a privileged model system instruction. `clear-history` clears the file-memory
messages. Success returns `{success: true, message}`. Unknown actions or a
missing adapter throw through this route's error handler. Hosted mode refuses
these file-memory mutations before invoking the owner. Both change the
conversation, so a stored conversation needs its owner, or the operator outside
an agent; a conversation that is not stored yet is the operator's to start, and
a remote Station never may. Anyone else gets 404 `Conversation not found` and
nothing changes. Statistics, fork and the session summary follow the same
ownership rule.

### Get Conversation Statistics

`GET /agents/:slug/conversations/:conversationId/stats` returns
`{success: true, data: stats}` after the shared stats parser. The owner uses
file-memory stats or authorized orchestration usage when available. Prompt/tool
estimates, reported tokens, cost, and observed model/context values are distinct
inputs; missing provider observations are not measurements of zero. Like the
message read, stats cover every Session in the conversation's lineage: stored
cumulative figures (tokens, turns, tool calls, cost) sum across the Sessions'
records, and context occupancy comes from the newest one. Without a stored
record, the orchestration usage fold runs over every authorized Session's
events in lineage order, kept per engine (#5389). An engine that reports a
running total (Codex) continues a run of Sessions only on the same native
thread: a Session whose first recorded `codexThreadId` equals an earlier
run's last one continues that run's total, and any other Session, including one that recorded
no thread id, adds a new total to that engine's earlier ones. Other engines
continue the run of the Session before them when it ran the same engine;
their tokens add per turn, and their cost continues only after a recorded
resume (`nativeSessionResumed`). `engines` lists each engine's own figures
(`provider`, `turns`, `toolCalls`, token figures, `estimatedCost`,
`reportedCosts`, `modelId`), one row per engine in the order the engines
first ran, on every engine-events view. When more than one engine reported
tokens, the response's own token figures are absent: engines count on
different scales, so no single total exists. Turns, tool calls and costs (per
unit) stay conversation-wide. Context occupancy and the model come from the
runs since the last engine change, so once a Session of the new engine has
recorded events, both are absent until that engine reports them, never the
previous engine's. A successor Session with no events yet has no engine, so
until its first event the previous engine's figures still show. After an
engine change, the context window is resolved only from a model the new
engine reported. A readable successor with an engine change or an explicit
fresh-context start reports `contextAwaiting: { provider }` before its first
usage observation. Context occupancy is absent while waiting. Each engine may
retain its newest run’s `lastContextPercentage` when that run observed the
window. The fold drops unreadable Sessions before collecting measurements. Token counts and cost that nothing recorded are absent
rather than zero, including for a conversation with no stored stats and for
the empty view, and a system prompt Station cannot see is absent too.

For a Station-agent conversation, the stored stats count every turn that
ended with an answer or reported usage, including answered turns whose model
reported no usage, so per-turn averages divide by all counted turns. A turn
that failed with nothing reported is not counted; one that failed after
reporting usage keeps its tokens. On the built-in Station agent a turn a
person stops is not counted; on a Strands Agent a stopped turn that ended in
an assistant message is. A turn's tokens are the sum over all its model steps,
so a turn that called tools counts every step. `systemPromptTokens` there is
an estimate of the prompt the Agent was built with (its configured or
bootstrap prompt, a quarter token per character), as for a persisted Agent.
The built-in Station Assistant records stats from #5390 on, so a conversation
with it that began earlier counts turns, tokens and the user-message estimate
only from its next turn on; the response does not say when counting started.

`engineMcp`, present when the engine reported its MCP servers, is the latest
`engine-mcp.status` reports folded per Session of the lineage (a later
Session starts a new list) with the latest report's `reconnect` bit.

`contextWindowPercentage` comes from context tokens and the model's context
window; when the window cannot be resolved it is the engine's own context
reading where the engine reported one, and otherwise absent. Render an absent
value as unavailable. See the
[stats owner](../../src-server/runtime/conversation/conversation-manager.ts)
and [response contract](../../packages/contracts/src/runtime.ts).

These statistics cover the conversation's own turns. Its usage with every
subagent and delegated task under it, with a total that says what it leaves
out, is the
[conversation usage tree](session-api.md#conversation-usage-tree-get-conversationsconversationidusage-tree).

---

## Configuration

### Station safety configuration

Only a verified Station Owner acting in person can use `PUT /config/app` to
change these fields (`STATION_SAFETY_KEYS` in
[the config routes](../../src-server/routes/system/config.ts)):

- approvals and confinement: `defaultApprovalMode`, `approvalGuardian`,
  `defaultWorkspaceIsolation`, `noProjectChatFolder`, `confinedNetwork`,
  `registryTrust`, `mcpUiHost`;
- what agents may read or be offered: `chatHostImages`, `promptSuggestions`,
  `chatServerLogApproval`, `stationDefaultTools`, `codexBoundTools`,
  `pluginToolGateway`, `privateMemory`;
- work Station starts or polls with nobody present: `continueUnattendedAfterRestart`,
  `coordinatorChat`, `projectSchedules`, `githubAutomationObservations`,
  `githubAutomationTasks`, `isolatedGitHubRepairs`, `durableStationAgent`,
  `peerDelegationRecovery`, `fleetConsumerProbes`, `pullRequestAgentFeedback`,
  `taskTrackerFollowUps`;
- access and data: `pinnedLocalHost`, `dynamicRoutePublications`,
  `localV1Gateway`, `memberPasskeys`, `desktopNearbyDiscovery`,
  `conversationRetention`.

Anyone else's request to change one of these fields, including an agent's or a
Member's, returns 403 `command-not-granted` with `persisted: false`. A patch
that repeats the currently stored value can save other fields it is
authorized to change.

### Get App Configuration

`GET /config/app` returns `{success: true, data, provenance}`. `data` is the
public app-config projection with applicable runtime-derived fields; it is not
a raw file dump. `?project=<slug>` adds Project provenance, while the values
remain this Station's config. It does not automatically return fully composed
Project-effective settings. Invalid/missing Project selections return 400/404.
With a [managed policy](../guides/managed-policy.md#settings) installed, `data`
holds the managed values in effect, and `provenance` reports `{source:
'managed', locked, organization, supportUrl}` for each value the policy
supplied; it never carries the value. Under the
[approval-mode ceiling](../guides/managed-policy.md#approval-mode-ceiling),
`defaultApprovalMode` is the default as it applies, lowered to the ceiling
(the `PUT` response reports it the same way); a saved default above it stays
saved until a mode at or below the ceiling is written.

### Update App Configuration

```http
PUT /config/app
```

```json
{ "defaultChatFontSize": 18 }
```

The [route](../../src-server/routes/system/config.ts) applies the settings
sanitizer and serialized config mutation. The response contains the public
updated `data`, optional `ignoredKeys`, and an activation receipt when relevant.
Ordinary success is 200; persisted changes awaiting activation can return 202.
If the stored file is edited outside Station during the save, the edit is kept
and the request is refused with 409, `code: "settings_file_changed"` and
`persisted: false`. Nothing from it was saved, so it is safe to send again.
A field being present in `AppConfig` does not mean this generic endpoint may
write it: first-run decisions, the default for new chats and revisioned
log-level changes have separate routes, and contribution/full-access choices have additional checks. A
`confinedNetwork` whose shape or any `allowedHosts` entry the egress broker
cannot read is refused with 400 and nothing is saved (#4769).
Only the operator can write `projectParallelWriterPolicies`. An unauthorized
write returns 403 `command-not-granted`. The value is a complete map of Project
slugs to `isolate`, `share-with-warning`, or `refuse`. Use an empty map to
restore the isolation default for all Projects.
Only the operator can change `trustedConsentOrigin` (403 otherwise). Saving a
new value needs the `dynamicRoutePublications` setting (404
`code: "setting_disabled"` while it is off) and an exact HTTPS DNS origin, or
`''` for automatic discovery. `null` clears a saved origin whether or not the
setting is on, restoring the `STATION_TRUSTED_CONSENT_ORIGIN` fallback.
A change to a setting the managed policy locks is refused before any other
check with 403, `code: 'managed_setting_locked'`, the setting's `key` and the
policy's denial sentence; nothing in the request is saved. Sending exactly the
locked value is dropped as a no-op. `PUT /config/app/log-level` and
`POST /config/first-run` refuse with the same body. Project create
(`POST /api/projects`) and update (`PUT /api/projects/:slug`) refuse a value for a
project field a lock outranks with the same 403 body; resending `null`, `''`
or the stored value is dropped instead, and a successful response omits those
fields, as `GET /api/projects/:slug` does.
See [config reference](config.md) for effective defaults and consumer limits.

Raising telemetry tiers (including legacy enabled writes), or changing destinations
and references, requires the operator or `access:manage`. Standard paired devices
may lower tiers, including to Off. An internal-agent request cannot write these fields. Invalid
addresses fail before persistence. Product destination changes fence the old
queue and requests; saved collector changes require restart activation. See
[telemetry settings](config.md#telemetry-destinations) for the exact fields.

### Default for new chats

```http
POST /config/new-chat-default
```

```json
{ "agent": "codex", "reason": "first-signed-in" }
```

The [route](../../src-server/routes/system/config.ts) records
`AppConfig.newChatDefault`, the Agent new chats on this Station start with when
nothing closer names one (`GET /config/app` reports it). The body has exactly
`agent`, a clean Agent id, and `reason`: `first-signed-in` when Station picks
the only engine that is ready, once it has verified its sign-in (never
Station's own engine); `chosen` when a
person picks it, in settings or because Station asked. A
`first-signed-in` record is written only while none exists, checked inside the
serialized config write: a later one answers 409 with the default that stands
in `data`, and nothing changes. `chosen` always replaces it. A malformed body
answers 400. The Agent is not looked up, so a default whose Agent was later
deleted stays recorded; the composer passes over an Agent that is gone, keeps one
that only cannot start selected, and keeps the record either way. `PUT /config/app` refuses `newChatDefault` with 400. Hosts
that serve the route advertise the `newChatDefault` capability flag.

### Use this network for the Wi-Fi listener

```http
POST /config/lan-listener/network
```

The [route](../../src-server/routes/system/config.ts) answers **Use this
network** for the opt-in
[Wi-Fi listener](../guides/connections.md#accept-connections-from-this-wi-fi)
(`lanListenerEnabled`). It takes no body, records the network this computer is
on now (default-route interface, subnet and gateway MAC address), and answers
`{ success: true, data: lanListenerStatus }`; a listener `paused` on another
network opens there. Only the operator in person on this computer (a
home-possession credential) may call it, never an agent: any other caller, the
owner's own paired device included, gets `403`. A managed policy without
`remote` clients answers `403` `managed-policy-remote-clients` (an older host
with its `lan-listener` preview off answers the typed `404`), and the setting
being off, or a network that cannot be used (none, a VPN or virtual default route, an
unidentified gateway), `409` with a sentence. A client offers it only for a
`paused` `lanListenerStatus`, which only a host serving this route reports.

### Broker restore publication policy

The standalone broker's offline `--fence-managed-restore` command supports
product/diagnostic-only restores. All receivers must be stopped and network
disabled; recreate processes after success. Compatible schema migration and
fencing commit atomically before listeners/timers or credential refresh.
There is no HTTP restore/resume API. `PgProductRepository.fenceManagedRestore()`
is the offline command owner and has the same precondition.

After fencing, Lite ingestion/feedback and publisher enrollment refuse with
503 `publication_suppressed`. Public `/v1/public/aggregates` and syntactically
authenticated `/v1/publishers/:publisher/aggregates` return empty `cells`, null
`nextCursor`, `Cache-Control: no-store`, and `publicationState` equal to
`publication permanently suppressed; history unreconciled`. Cached pages cannot
bypass suppression. Operator exact/product queries remain available; copied
product source credentials are revoked and publisher keys deleted. Historical
publication/noise/receipts remain stored. No supported API, enrollment,
configuration, restart or migration clears the fence.

Private vault custody makes the command refuse with
`private_restore_unsupported` and roll back; keep receivers offline. The older
`--fence-product-sources-after-restore` command only revokes product credentials
and does not qualify publisher or private restore. Reapply managed fencing for
every restore; arbitrary SQL/VM rollback, old binaries and live response draining
are outside the supported boundary. Already released data cannot be retracted.
See the [broker README](../../packages/telemetry-broker/README.md) for the command
and qualification limits.

### Telemetry tiers

`POST /api/usage-telemetry/installation` accepts a JSON action under
`access:manage` from an operator or managing device. Agents and plugin panes
cannot use it. The supported actions are `status`, `enroll`, `stop` and
`erase`. Enrollment requires `revision: "station-installation/v1"` and
`population` set to `external`, `internal` or `test`. An unsupported build, or
one without confirmed anonymous usage counts, returns 404. Existing enrollments remain manageable for withdrawal
and erasure. A consent mismatch returns 409. An unconfirmed deletion returns
503 and leaves sending stopped. Successful replies carry status, group,
pending and expired counts and recent day summaries, excluding secrets and
codes. See [installation analytics](usage-telemetry.md#installation-analytics).

`GET /api/usage-telemetry/status` uses the existing `orchestration:read` read
scope and returns `data.publishers.kontour` and `data.publishers.operator`, each
with an effective `tier` (`off`, `lite`, `full`) and `reason` (`DNT`, `policy`,
`default`, `user`, `disclosure`, `environment`), per-publisher `source` (`config`, `env`, `default`), optional saved `userChoice`, and `fullAvailable`. Kontour reports `endpointConfigured: true` when the build has a destination, and reports `fullAvailable: false` for a Lite-only address. Operator reports `fullAvailable: true`. Older servers may omit availability. The top-level `source` remains the operator compatibility projection. It also returns Lite/Full inventory revisions, the exact server-side Lite
field catalog in `liteInventory`, and the optional build-time author endpoint. Responses are private/no-store;
a service not yet constructed returns 503 `telemetry_not_ready`.

Save a choice with `PUT /config/app`, for example
`{"telemetryTier":{"operator":"off"}}`. The other publisher's choice is
preserved. Raising a tier requires the operator (including one of the owner's
own devices with [owner-device standing](../security/remote-access-threat-model.md#owner-device-standing-2026-11-02)) or `access:manage`; another
standard paired device may lower or keep it. Agent-originated requests cannot change
telemetry choices. `telemetryTier` must be an object
with `kontour`, `operator` or valid `publisher:<id>` keys and `off`/`lite`/`full` values; malformed maps
return a validation error with 400 before mutation. A previously saved Full
preference whose confirmation becomes stale remains effectively Lite. A new
configured Kontour Full save without its current confirmation returns 400;
an acknowledgement POST with a stale revision returns 409 instead. Agents also receive 403 from
`POST /api/usage-telemetry/disclosure/acknowledgements`, even with `access:manage`.
Handler refusals from `PUT /config/app` log `App config update refused` with a
stable `reason`, `principalKind`, and `deviceKind`. Telemetry choice refusals
include `telemetryChanges` with per-publisher `before`/`after` tier names when
the comparison was computed; agent feedback metadata is refused before validation.
No credentials, destinations, or other config values are included.
While DNT is active, acknowledgement returns 409. A Full choice saved under DNT
remains pending and needs confirmation after DNT is removed.
A new Kontour Full preference requires a receiver that supports Detailed and a
current Kontour acknowledgement when a build destination is configured. A
Lite-only receiver refuses a new Full choice, including under DNT. Its
acknowledgement route returns 409 `telemetry_detailed_unavailable`. For a
compatible receiver under DNT or an absent author destination, the preference
can be saved pending confirmation. A route constructed without that runtime consent capability
retains its default refusal. On builds without an author destination, status
reports `fullAvailable: false`; a pending preference cannot send to Kontour and
there is no author confirmation to review. `GET /api/usage-telemetry/disclosure` exposes only
`additionalHost` for an additional destination, including an environment-derived
address. `GET /api/usage-telemetry/disclosure?publisher=kontour` returns the exact
build destination for its separate, revision-bound acknowledgement.
Each disclosure response, and the acknowledgement response, also carries
`capabilities: { acknowledge, recordNotice, lower, raise, defaults }` for the
calling credential, decided by the same gates as those writes (`defaults` is
the DNT-ignored baseline a tier write is compared against); see
[Usage telemetry](usage-telemetry.md).
The two Lite sinks send independently after notice; the default Full receipt
covers operator only; author Full uses a separate destination-bound receipt. `GET /api/usage-telemetry/outbox[?publisher=operator]`
returns the bounded local payload ledger with `orchestration:read` authority. The optional `limit` is an integer from 1 to 200, defaults to 50, and selects the newest records after publisher filtering; invalid values return 400.
`PUT /config/app` may include request-only `telemetryFeedbackReason`; it sends once
for each actual lowering before the lower choice is applied, including Off. DNT
suppresses feedback, and feedback failure never blocks lowering.
`POST /api/usage-telemetry/feedback` accepts exactly publisher, action and a fixed
enum reason; `skip` and malformed payloads return 400. Feedback requires a recorded
lowering within 10 minutes, no prior reason for that change, and the shared inline
and standalone budget of one reason per publisher per UTC day; unavailable feedback
returns 409.
`PUT /config/app` may also include request-only `telemetryConsent` with a
`telemetryTier` choice: `{ "acknowledgements": [{ "publisher", "destination"?,
"inventoryRevision" }], "notices": [{ "publisher", "inventoryRevision" }] }`, at
most two of each. The host applies the receipts with delivery held, then writes
the preference, and puts every receipt back if a receipt is refused (409 with a
`code`, such as `telemetry_notice_changed`) or the preference is refused or cannot
be written, so the choice and its receipts land together or not at all. The
saved choice is confirmed as any saved choice is (the `telemetryConfirmation`
query names `onboarding` or `cli`; otherwise it is recorded as `settings`),
and a send rests on that confirmation, never on a recorded notice. It
requires the operator in person or a credential holding `access:manage` (as raising
a tier does) and refuses agent and plugin-pane principals, and it carries no other
setting. While the choice is being applied, under one per-home lock, a journal that records the tier and every receipt before and after keeps the daily count and Full
product usage closed, and a host that restarts mid-choice undoes both the
receipts and the tier from it. A choice that arrives while an earlier one stands
un-undone, or finds a journal it cannot read, is refused with 500
`telemetry_consent_recovery_pending`; a lock a live process holds is refused with
409 `telemetry_consent_busy`. Plugin telemetry started by Station's daily and Full flush waits while a
journal stands; built-in and plugin feedback are not held. Every other write
that can change a usage-sharing tier takes the same lock, and while an
unfinished choice cannot be undone it is refused the same way if it changes a
tier. Any other failure of a choice that carries `telemetryConsent` answers 400
`telemetry_consent_failed` with a fixed sentence. `GET /api/usage-telemetry/status` reports
`bundledConsent: true` on a host that takes it. The
`operator` entry of `GET /api/usage-telemetry/status` reports
`endpointConfigured` for the address in effect now.
`POST /api/usage-telemetry/lite-notices` records publisher and the
shown inventoryRevision after an explicit interaction with a visibly presented
sharing surface. Save persists the preference before recording, so notices may
also be recorded for Off or Full without enabling sending or granting Full
consent. Stale inventory and DNT return 409 without recording a receipt. Both writes require `access:manage` and refuse agent
principals. A recorded notice never authorizes sending: built-in daily delivery
requires a saved confirmation (`liteConfirmations` in the status response). See
the exact feedback enum and notice behavior in the usage reference.
Verified plugin publishers use the same map and endpoints. Each publisher entry
also carries its destination, Lite inventory/revision, Full revision and notice
status; use its own revision for a shown-notice receipt. Full acknowledgements
include its displayed destination. `POST /api/telemetry/panes` mints a five-minute token for the host mounting a Pane, bound to the current plugin, namespaced publisher, installation generation and declaration revision. Pane-marked requests cannot mint it. Plugin publishers default Off; notice receipts alone do not enable sending. Capability-bearing or Pane-marked requests cannot raise tiers, acknowledge Full or write notice receipts. Same-origin plugin frames remain a platform-wide trust boundary tracked separately. `POST /api/telemetry/events` accepts at most 100
bounded `{event, attributes}` records with a kernel-issued `x-station-plugin-capability` token. `x-station-plugin` is ignored for attribution; Agents are refused. The kernel
rejects undeclared names/properties/values and unverified installations. It counts
locally at Lite and batches acknowledged Full observations into one `plugin_events` request per flush. Per publisher, 100 count requests and 100 Full observations are admitted per UTC day; drops coalesce by publisher/day/reason;
raw observations are no longer logged. `DELETE /api/plugins/:name` can carry
`?telemetryFeedbackReason=<fixed reason>` to submit feedback before removal only while enabled; Off and DNT suppress it.
The standalone feedback endpoint cannot authorize an uninstall action.

Operator-only `publicTelemetryRegistries` classifies eligible public catalog source
keys; applied signature trust remains independently required.
`telemetryPublisherPolicy` can only lower defaults. These inputs never raise a
user's choice or authorize Full. See [Publisher analytics](../guides/plugins.md#publisher-analytics).

The [usage reference](usage-telemetry.md) owns the program and deployment limits.

### Telemetry delivery status and connection checks

`GET /api/operator/telemetry-companion/prerequisites` is a separate, no-store
host-capability read. It requires the operator in person and `orchestration:read` for
paired credentials; agents and raw internal-token callers are refused. It
returns `{data: TelemetryCompanionPrerequisites}`: either observed local
Docker/Compose versions and Linux container architecture, or a typed missing
capability. Operator authority is checked before probing and before response.
Unexpected probe failures return 503 `companion_probe_unavailable` without raw
host output. This route starts no service and proves neither artifact admission
nor storage/ingestion readiness. See the [companion profile](../../deployment/telemetry/README.md#station-host-prerequisite-api).

`GET /api/operator/telemetry-companion/product-incidents?from=<ISO>&to=<ISO>`
returns `{data:ProductTelemetryIncidents}` under current operator authority.
The UTC instants must be canonical ISO strings with `to > from`, at most 365
days apart; duplicate or additional query keys return 400
`invalid_product_incident_window`. The report groups retained received product
observations by component, classified failure and immutable build. It keeps
failed, aborted, unresolved and unknown counts separate, with observed
denominators and distinct reported installation counts. Delivery coverage is
unknown; storage probes contribute no observations. A missing qualified managed
companion, invalid report or storage failure returns 503
`companion_query_unavailable`. Responses are no-store, with operator authority
checked before the read and before release. This is an operator aggregate,
not private source detail.

Under the same prefix, `/product-incidents/<groupId>/links` supports:

- `GET` with exactly `from` and `to`: `{data:ProductTelemetryIncidentLink[]}`.
- `POST` with exactly `{operationId,window:{from,to},issueUrl}`: a retained link
  receipt `{data:{id,state}}`, where `state` is `active` or `deleted`.
- `DELETE /<linkId>` with exactly `{window:{from,to}}`: a deletion receipt.

POST and DELETE require `telemetry:manage` for paired credentials in addition
to current operator authority. Verified operator identities act directly.
Bodies are bounded to 4 KiB. Operation/link IDs are lowercase UUIDv4; group IDs
are 64 lowercase hexadecimal characters. The current installation and report
scope bind list/create. Removal permits cleanup of an owned link even when its
group is no longer in that report. Agents and plugin panes are refused. An issue
URL must parse as a supported GitHub issue reference; the URL is supplied by the
operator, and existence or access is not verified. No external issue is created.
Identical operation retries recover the same receipt; changed input conflicts,
and replay after removal cannot resurrect a link. Duplicate active references
conflict. Core retains at most eight active links per group and 1,000 records in
its 1 MiB private file. Links expire logically after 30 days; expired records
are pruned on a later successful creation, not by a timed erasure job.
Invalid input is 400, missing owned group/link 404, conflicts 409, capacity 507,
and unavailable custody/storage 503. Current operator checks fence reads and
writes. See [incident handoff](../guides/monitoring.md#review-an-incident-draft)
for draft, evidence and qualification limits.

`GET /api/usage-telemetry/delivery-status` requires `orchestration:read` and
returns the current process's product queue, exact-receipt acknowledgements,
loss/failure counters and OTel callback/probe state. It carries presence flags,
counters and the collector's host rather than addresses, keys, installation IDs or
receipt IDs.
A refused batch's optional `lastFailure.detail` is the receiver's stated reason,
at most 200 characters with those identifiers masked; older servers omit it.
`failingSince` on `product`, `otel.metrics` and `otel.traces` says since when nothing
was taken there, and is null while it is; older servers omit it.
Unsupported versions and unavailable state must not be replaced with healthy
defaults or cached success. Under a managed policy with `limits.telemetry:
false`, `product.managedDenial` and `otel.managedDenial` carry the policy
sentence, so a client can disable both connection checks; older servers omit
them.
`otel.host` names the host in use, never its path, credentials or query; it is
absent without an address.

`POST /api/usage-telemetry/connection-checks/product` and
`POST /api/usage-telemetry/connection-checks/otel` require `access:manage`.
Under a managed policy with `limits.telemetry: false` both answer `403` with
code `managed-policy-capability-disabled` and contact nothing; `PUT /config/app`
refuses a raised sharing tier the same way. Product checks use a separate content-free source/schema probe;
OTel checks send empty metrics and trace requests. Neither creates product
disclosure consent or establishes downstream delivery/query acceptance. The [usage reference](usage-telemetry.md#delivery-status-and-connection-checks)
owns the protocol, saved authority and failure limits.

---

## Connections

The [connection routes](../../src-server/routes/connections/connections.ts)
call [ConnectionService](../../src-server/services/connections/connection-service.ts).
Providers configure inference. Agent App connections identify
engines that run Agent loops. A connection ID and its `config.engineId` are
separate identities.

For legacy provider clients, `POST /api/providers` requires an explicit
`capabilities` array when creating an Ollama connection. Send `["llm"]` for
a language model connection. An omitted array returns HTTP 400 with
`persisted: false`. An explicit empty array saves a provider without model
capability. For an existing record, an Agent bound to that provider reports
whether the provider is turned off, has no saved capabilities, or has no
language model capability.

### List All Connections

`GET /api/connections` returns `{success: true, data: connections}` with connection
secrets redacted. Current Agent App rows use `kind: "agent"`; `runtime` is retained
as a write-schema compatibility spelling, not the current row kind.

Engine connection responses return the saved environment variable names in
`config.envConfigured`. `GET /config/app` and its update response use the same
field under `agentConnections.<engine>.config`. A save may send those names
back to retain their saved values. Entries supplied in `config.env` replace
the corresponding values, including an empty string to mask an inherited
variable. Omit a name from both fields to remove it. While a save retains any
value via `envConfigured`, it may add or replace credential-named entries
such as `OPENAI_API_KEY` or `ANTHROPIC_AUTH_TOKEN` and remove ordinary variables.
Other additions and replacements, routing or execution variable removals, and
changes to the engine type, proxy, program, configuration home, effective
app-home selection, or sign-in home selector require supplying every
environment value to keep. A configured name Station cannot recover
refuses the save. Changes to the sign-in namespace require engine sign-in
permission on both write routes. The settings files store the values.

Claude Code, Codex, Muse Code and GitHub Copilot SDK connections expose the
optional `config.binaryPath` setting (or `agentConnections.<engine>.config.binaryPath`
on the app configuration route). Send a full path on the Station host or a
path starting with `~/`. Omit the field on a whole-connection save to clear
it. A locked organization pin wins over the connection path, which wins over an
unlocked pin, which wins over automatic discovery. A new path with bad syntax
returns 400; sending back the value a read returned (including the empty value
shown for an invalid saved path) is not a change. Changing the program of an
engine with a locked pin returns 403 `managed_setting_locked`; an unlocked pin
does not refuse it.

Setting, changing or clearing the program, adding or replacing a
variable whose name does more than supply a credential, or removing a routing
or execution variable requires the operator or a device with
`coding:exec` on both `PUT /api/connections/:id` and `PUT /config/app`.
Without that permission the write returns 403 `command-not-granted` and saves
nothing.

Saved ACP connection responses use `argsConfigured` and
`interactiveArgsConfigured` when arguments are set. For updates, an omitted or
empty `args` array keeps saved arguments. Send a nonempty array to replace them
or set `argsClearRequested: true` to clear them. A change to the command or
working directory requires replacement or explicit clearing when arguments are
set.

### Guided ACP engine setup

On a personal Station, `GET /acp/setup`
returns bounded engine identities, setup destinations, related saved connections
and recorded handshake/HTTP-channel observations. It admits the owner in person
or a verified Agent acting for the recorded owner. It returns no executable
configuration or credential values. A handshake is not a successful chat turn
or proof of Station-tool delivery.

Only the Station operator can start, watch or stop an installer, from the
Station computer or from one of the operator’s own paired devices. Station
checks the credential each request carries, not who is at the keyboard, so a
program holding the operator’s credential can do the same. Agents, Station
Control and automations can read setup and open the setup page, but never start
an installer. Anyone else, including an Agent, is refused with the code
`operator_only`. Installation additionally requires command and
terminal-operate authority, and the read reports `allowed` and `canStop` only
for what the pairing tier of the start and stop routes would admit. The read
accepts `failureKinds=<comma-separated kinds>`: a failure of a kind the caller
does not name (other than the five every released client knows) is returned as
`stopped` with its exit code. `installed: true` in place of a failure means the
installer ended badly, but its program was missing before, is there now and
starts. Guided engine setup was a Feature Preview; the
feature-preview list still carries a `transitional` entry for it, marked on, so
a client released before it graduated keeps its installer and Station-tool
controls. The station-tools
and launch-repair routes require the current owner in person; Agent callers
cannot perform them, and launch repair requires command authority.

| Route | Request and result |
| --- | --- |
| `GET /acp/registry/:id/install-terminal` | Read the reviewed installer command, its last terminal, and why that one ended badly. A terminal whose process is still there reads as `running`, whatever its record says. |
| `GET /acp/installation` | The Station's one installation: `state` (`none`, `preparing`, `running`, `ending`, `ended`), `number`, and where they apply `tool`, `terminalId`, `unclear`, `startedElsewhere` and `result`. |
| `POST /acp/installation` | Confirm `{ number, id, command }`. Accepted only in `none` or `ended` and with the present number; the answer comes at once, and what takes time follows. |
| `DELETE /acp/installation` | Stop, with `{ number }`. In `none` or `ended` nothing is running; the number goes up, so a start that was sent before matches no more. |
| `POST /acp/installation/check` | `unclear`: look again, with `{ number }`. |
| `POST /acp/installation/clear` | `unclear`: a person says that it has ended, with `{ number }`. |
| `GET /acp/connections/:id/station-tools` | Read the canonical Agent's selection, observed HTTP support and any unambiguous recommended launch. |
| `POST /acp/connections/:id/station-tools` | Explicitly add Station Control, Knowledge and Docs while preserving existing authored fields and restrictions. |
| `POST /acp/connections/:id/recommended-setup` | Confirm `{ id, command, args }` from the reviewed recommendation; preserve the saved connection identity and check it again. |

A Station installs one thing at a time, whatever it is. A request that doesn't
fit how the installation stands is answered with 409 and the present `record`,
and changes nothing: `installation-changed` for an older number,
`installation-running` while something is being installed (the message names it),
and `engine-installer-changed` when the command is another one by now. After a
lost answer read the record; never send the change again by itself. `unclear`
means that the installer was being ended and Station can't tell whether it has.
A `result` holds the `exitCode` and, where they apply, `failure`, `installed`,
`stopped`, `cleared`, and `reason` when nothing was started, for example because
App Installer isn't on this computer. The record is kept through a restart of
Station: an installer that still runs is found again, under a new number. While
something is being installed, Station doesn't restart for its own update, and
signing in to the same engine waits (409 `installation-running`). An engine
Station downloads itself (`POST /acp/connections/:id/managed-install`, with
`{ consent: true, number }`) takes the same place; it says `cannotStop`, because
that download can't be interrupted.

Installation uses only Station’s own reviewed recipes (built-in engines, Claude
Code, Codex and Git) and a 30-minute lifetime enforced by the terminal host. A
host without that capability refuses before launch. Every installer starts with a
clean environment. These routes have their own owner/permission refusals; they do not
extend the earlier `command-not-granted` response contract. See the
[setup guide](../guides/acp.md#set-up-an-engine-from-chat) and
[SDK hooks](sdk.md#engine-setup-queries) for the person-driven sequence,
authority-scoped clients and older-host behavior.

### List providers

`GET /api/connections/models` returns `{success: true, data, failures}`. A row
that fails discovery is represented in `failures`; an empty `data` array alone
does not establish that no providers exist. Provider-reported
`config.modelOptions` is a discovery projection, not editable connection config.

The list waits for no provider. Until one has answered, its row is `degraded` and
has `readiness`: `checking` while Station asks it, `no-answer` after 12 seconds
without an answer. Station then goes on asking by itself. Its models and check
evidence are left out until they are known. `readiness` is absent once it has
answered, and on a provider that is turned off. `agents:changed` says when to
read the list again. `POST /api/connections/:id/test` asks that one again.

<a id="list-runtime-connections"></a>

### List Agent App Connections

`GET /api/connections/agents` returns `{success: true, data, failures}`. The old
`/api/connections/runtimes` spelling is not registered here.
Its rows have the same `readiness` as the providers, and it waits for no engine
either. An engine can be ready before it has listed its models: until then
`runtimeCatalog` is absent, which is not an empty list.
`GET /api/connections/agents/catalog` returns the Agent App catalog separately.

`GET /api/connections` and the Agent App catalog do wait. They have a five-second deadline and
propagate caller cancellation. On deadline they return HTTP 504 with
`connection_inventory_timed_out` and no inventory payload. Readiness checks end
after 3.5 seconds: a connection that has not answered by then is listed as
`degraded` with a required prerequisite in `error`, and the others are unaffected. Within the
deadline, unavailable observations remain distinct from live catalogs. A later
read reports unavailable evidence for an abandoned adapter operation still
settling. It neither starts a duplicate nor reuses its result.
An ACP row exposes its current `config.acpProbeStatus` when observed and
`lastCheckedAt` is the measured handshake time or null.

Rows can include `runtimeCatalog` model observations and readiness evidence.
Claude/Codex engine `config.proxyConnectionId` refers to an enabled saved
OpenAI-compatible provider; its current address/key are resolved at
launch. A write that newly routes Claude Code (which needs the Anthropic Messages
format) or Codex (which needs OpenAI Responses) to a provider first asks that
provider the same question as `POST /api/connections/:id/formats`, and is refused with
400, `persisted: false` and `code: "engine_proxy_format_unanswered"` (the
provider's address does not answer the format) or
`"engine_proxy_format_unconfirmed"` (it could not be asked: the key was refused,
it was limiting requests, or it did not answer), each with one fixed sentence.
The question is asked where the app configuration is written, so `PUT
/api/connections/:id`, `PUT /config/app` (the `agentConnections` composite),
`station config set` and Station Control's `update_config` all meet it. An engine
saved again on the provider it already uses is not asked. Editing the address or
key of a provider an engine routes through asks the new configuration before the
edit is written, and refuses it, with the same two codes and a sentence that
says to change the engine's provider first, when the provider would no longer
answer that engine's format. `config.modelRoute` is a secret-free discovery projection, not an
editable credential. Selecting a missing/disabled proxy refuses launch. A launch
is built from the provider its check was asked of: a provider edited while that
check ran is asked again as it is now, once, and the launch is refused if it
changes again.

A cached catalog, built-in selector, prerequisite check, and successful smoke
are different facts. Preserve the returned source/freshness/completeness fields;
do not label every listed selector as a model that completed a turn.
The [SDK connection query](../../packages/sdk/src/query-domains/workspaceConnections.ts)
is a current consumer.

### List Launchable Model Inventory

```http
GET /api/connections/model-inventory
```

This compatibility route returns `{success: true, data: manifest}`, where
`manifest` is the bounded **contributed** `station.fleet-contribution/v1`
projection. It requires `inference:invoke`. It does not expose the complete
`station.model-inventory/v2` value.

[ConnectionService](../../src-server/services/connections/connection-service.ts)
still builds the complete inventory in-process for model resolution and the
contribution projection. Its [inventory owner](../../src-server/services/connections/launchable-model-inventory.ts)
contains the selector, completeness, freshness, and output-budget rules. The
HTTP boundary intentionally returns only the contributed subset. See
[the fleet manifest](#read-the-contributed-model-manifest); that route wraps the
same projection as `{manifest}`, so the two response envelopes differ.

The current SDK names are `fetchContributedModelManifest` and
`useContributedModelManifestQuery`. The old launchable-inventory exports are
not compatibility aliases.

### Get One Connection

`GET /api/connections/:id` returns `{success: true, data: connection}` or 404 for
an unknown connection. This read uses the same connection projection and
secret-redaction path as the merged list. A provider that is saved but whose
record could not be read (the model inventory names it under `failures`) answers
503 with the reason, never 404: 404 is reserved for an id nothing saved holds,
so a client may treat it as proof the connection is gone and may not treat a 503
that way.

### Save a Connection

```http
POST /api/connections
PUT /api/connections/:id
```

These accept the [connection write schema](../../src-server/routes/schemas/schema-definitions/runtime.ts):
`kind`, `type`, `name`, `config`, `enabled`, and `capabilities` are required even
for PUT. PUT is not a generic partial patch. POST supplies an ID when omitted;
PUT uses the path ID. Model discovery fields such as `config.modelOptions` are
not persisted as operator choices. For an Agent App, the service resolves an
existing engine identity and saves supported overrides; posting an arbitrary
kind/name does not invent a new engine adapter.

A command-backed (ACP) engine connection the person added is not saved here.
Its name, `enabled` switch and default model (`config.defaultModel`) are saved
together, in one request, with `PUT /acp/connections/:id`, whose body takes
`name`, `enabled` and `config: { defaultModel }` beside the connection's own
fields. A PUT to `/api/connections/:id` for such a connection, registered or
not, is refused with 400 and `code: "use_engine_route"` before anything is
read for writing, so `app.json` and the registry keep their exact bytes, and
nothing is registered. The ACP route writes the settings it was sent as a merge
of only that connection's `config` keys into the stored settings, under the
settings file's own mutation authority, so a commit a peer made since the
request began is never overwritten; it writes nothing when the merge changes
nothing. The default model is read back on `GET /api/connections/:id` as
`config.defaultModel`. These settings live under the connection's own key in
the stored settings (its id, or `acp-connection:acp` for a connection that is
itself called `acp`), never under the global ACP adapter's `acp` entry, so
saving a connection can never turn every ACP engine off. A default model an
earlier version saved for a connection called `acp` under the global entry is
still read as that connection's model until the connection has its own key. The
first save through this route that changes anything, including a rename alone,
moves the model: it is written to the new key and removed from the global
entry's `config.defaultModel` in the same locked write, so no copy remains. Every
later save through this route that changes anything, a rename or a settings-only
save included, removes a model left on the global entry the same way, even when
the connection already has its own key: the own value stays as it is, and the
leftover one cannot return if a config write later removes the own key. The
global entry keeps its `enabled` switch and every other field. No empty placeholder
entry is kept for the connection: a key left with no settings is removed, so a
cleared model stays cleared, including after a `PUT /api/config/app` that sends
the settings map back as it was read, and a connection added later under the
same ID starts with none. If the `acp.json` write then fails, both the new key
and the global model go back as they were, and a peer's commit to any other key
stands.

What the ACP route does beyond the settings depends on what the request changes:

- A request that changes only `config.defaultModel` writes settings alone. It
  never rewrites `acp.json`, never connects the engine and never registers it,
  whether or not the connection is registered, and a record on disk that the
  loader accepts (an empty `cwd` or `icon`) stays byte for byte as it was. If
  the settings write fails, the answer is 500 with nothing changed.
- A request that also changes the connection's own record (`name`, `enabled`,
  `command`, `args`, `cwd`, `icon` or `provideToolServers`) saves `acp.json`,
  reconnects the engine and, once it connects, registers it. Only the
  fields the request sent are normalized (an empty `cwd` or `icon` the request
  sent means none, or the default icon); the rest of the record is kept as it
  is stored. The settings are written first; if the `acp.json` write then
  fails, the settings write is taken back (only this connection's keys, so a
  peer's commit stands) and the answer is 500, so a failed save leaves no model
  committed. A registration the registry refuses after the connection
  reconnected (a peer bound the id to another runtime meanwhile) takes back the
  record and the settings this request wrote, each only while it is still this
  request's write, reconnects the record as it was, and the request fails
  ([#5833](https://github.com/kontourai/station/issues/5833)).

`DELETE /acp/connections/:id` removes the connection's record, its
registration and the settings it kept beside the record (its default model;
for a connection called `acp`, also a model an earlier writer kept for it under
the global adapter's entry), so a connection added later under the same id
inherits none.

Registering a connection is otherwise a separate act: the ACP route's
reconnect.

For a native engine, a PUT whose identity cannot be registered (the retired
`default` id, an Agent that owns the id, an id registered under another
source) is refused with 400 before anything is written. The settings are
written before the engine is registered, so an engine saved as turned off is
never registered on its default (on) settings: a settings write that fails
registers nothing. The agent registry is held from that check through the
settings write to the registration
([#5832](https://github.com/kontourai/station/issues/5832)), so a peer
registering the same id meanwhile waits and is then refused, and a written
save never has its settings put back.

Creation normally returns 201, update 200, with `{success: true, data}`. A saved
configuration awaiting runtime activation returns 202 and
`configurationActivation`, as with Agent writes. The returned definition is
redacted. Invalid saves return a structured 400 response. An
OpenAI-compatible (`openai-compat`) provider without a non-blank
`config.baseUrl` is refused on both POST and PUT with 400 and
`code: "connection_address_required"`, and nothing is stored. One exception:
a PUT with `enabled: false` is accepted without an address, so a connection
saved before the rule can be turned off; turning it on, a create (even with
`enabled: false`), and a `/api/providers` PUT that omits `enabled` still need
the address. The `/api/providers` writes (used by the `create_provider`
control tool) apply the same rule. A POST whose `id`
names an existing provider returns 409 and changes nothing; replacing
it, including its stored API key, is a PUT.

When Station reads back a model connection saved through `/api/connections`,
a concurrent configuration change can invalidate the readiness check. Station
checks the provider once more if the stored row is unchanged. It does not
repeat the write.

A save that fails says whether it wrote anything. Every refusal made before the
write begins (schema validation, an unreadable or oversized body, an address
that needs the key entered again, a duplicate `id`, a namespace or managed-policy
refusal, a model the person must choose) is a 4xx whose body carries
`persisted: false`: the stored settings are exactly as they were. The same holds
on `/api/providers`. A status alone never says so, and a client must not infer
it from one. An error after the write began (the write itself, the quota
snapshot, reloading the saved row) is a 500 with
`code: "connection_save_outcome_unknown"` and no `persisted` field: the record
may be saved, so a client reads the saved list again before it says anything was
or was not saved. It is never a 4xx.

A delete (`DELETE /api/connections/:id` and `DELETE /api/providers/:id`) follows
the same rule. A refusal before anything was removed (an unknown id, a provider
the legacy route cannot find) is a 4xx whose body carries `persisted: false`: that
request removed nothing, which says nothing about whether the id exists (an
unknown id is such a refusal). An error once the delete began (the removal itself,
the quota snapshot, the legacy route's post-delete fingerprint read) is a 500 with
`code: "connection_delete_outcome_unknown"` and no `persisted` field: the
connection may already be gone, so a client reads it by its id
(`GET /api/connections/:id`: 404 is gone, 200 is still there) before it says
anything. A model inventory that leaves the id out is not proof, because a partial
read lists only the rows it could read. It is never a 400.

The settings that hold an API key stay bound to the address they were saved
for. A PUT that carries the page's `apiKeyConfigured` marker (rather than a new
key) and changes the provider's `config.baseUrl`, or its `type`, is refused with
400 and nothing is stored: enter the key again to use it at the new address. The
scheme and host are compared without regard to case (and a default port or a
trailing slash does not count as a change), but the path and query are
case-sensitive, so a path that differs only in case is another address. The
same holds on `PUT /api/providers/:id`.

### Check a Saved Provider's Request Formats

```http
POST /api/connections/:id/formats
```

Asks a saved OpenAI-compatible provider which request formats its own address
answers, with the key it was saved with, and keeps the answer with the provider
for that exact configuration. `data` is `{ formats, checkedAt }`, where `formats`
has an answer for each of `openai-chat`, `openai-responses` and
`anthropic-messages`: `answers`, `does-not-answer` or `unknown`. The provider's
check evidence (`readinessEvidence.check`) then carries `formats` and
`formatsCheckedAt` after a restart too, and an edit to the provider's address, the
named format or its key retires them. The stored record is Station's own: it is
never returned by the provider routes and never taken from a request. The request
format check is the one described under [Check a Provider Before
Saving](#check-a-provider-before-saving). Only a provider added by its address (a
proxy or a custom endpoint) is asked; a service preset answers 400, because its
key is not sent to routes it does not use. The route holds the draft check's
authority, with its own explicit pairing-scope row: the Station operator in
person, and a device that holds `orchestration:operate` without being the operator
answers 403 `operator_only`. A provider that is not saved is 404 with `code:
"connection_not_found"`, so a host that has no such route (a plain 404) can be
told apart from it, one with no address is 400, and a refused destination is 400
with its fixed sentence. The save that routes an engine asks internally and does not
come through this route. Before it asks, a write that routes an engine meets the
prerequisites of the dedicated route, in its words: the provider must exist, be
enabled and OpenAI-compatible, have a valid HTTP or HTTPS address without
credentials, query or fragment, and have a key. A write that names one that is not
is refused with 400, `persisted: false` and `code: "engine_proxy_unavailable"`.
The stored record holds the answers, the address, the named format and a random
credential revision that Station mints when the key changes; it holds no key and
nothing computed from one.

### Check a Provider Before Saving

```http
POST /api/connections/check
```

Checks a provider that is not saved yet, or a saved one with a key the person
has not kept, and answers what the check saw. Nothing is saved or recorded: no
connection, no check receipt. The caller keeps the settings with the create or
update route after a `passed` answer, so a refused key never replaces a saved
one and a refused new provider is never created.

The body is a connection as the create route takes it (`kind: "model"`). The
check uses only the key in the body: a saved provider's stored key is never
used here, and an `apiKeyConfigured` marker is dropped. A saved provider is
re-checked with `POST /api/connections/:id/test`, which reads its stored
address too.

The route sends the key it is given to the address it is given, so it is the
operator's alone: the Station operator in person, as for the engine installer
routes. An agent, an automation, Station's internal caller and a paired device
that is not the operator's own are refused with 403 and `code: "operator_only"`.
The pairing-scope floor stays `orchestration:operate`.

The address is held to a destination policy. Link-local IPv4 and IPv6
addresses and cloud metadata hosts are refused with 400 before any request is
made. Loopback and private LAN addresses are allowed,
because a local or LAN Ollama and a self-hosted gateway are real providers. A
redirect is never followed; the check reports it as the provider's address
moving.

A body whose `config.apiFormat` is `"detect"` (and whose provider passed) also
answers `formats`: for each of `openai-chat`, `openai-responses` and
`anthropic-messages`, `answers`, `does-not-answer` or `unknown`. The check sends
each format's route one empty-bodied request, so no model is ever run. The route
is the one the engine will use: Claude Code adds `/v1/messages` to the address
without `/v1`, and Codex adds `/v1` when it is missing and then `/responses`,
built by the functions engine launch uses. A status alone is not evidence, so each
format is also asked of a path that cannot exist. `answers` needs the protocol's
own validation error (OpenAI-style `{ "error": {…} }`, or Anthropic's `{ "type":
"error", "error": { "type": … } }`, at most a few kilobytes read, through the
guarded bounded reader) on a refusal of the empty body (400, 415 or 422), paired
with a nonexistent path that is plainly missing (404, 405 or 501). A nonexistent
path answered any other way (a validation error, a 401 or 403, limited requests, a
redirect) is a gateway's policy, not evidence about the route, and settles
nothing. `does-not-answer` needs a missing route (404, 405 or 501) that the
nonexistent path shares, from an address that answered another format's route as a
real server would. Anything else (a generic 400 for every path, a 400 on the route
and a 403 on the nonexistent path, a 404 behind a policy that hides routes, the
key refused, requests limited, a failing server, a redirect) is `unknown`. Nothing the server sent is
passed on, and each request goes through the same destination policy and never
follows a redirect. A body that names `"openai"` or sets none is not probed. A body
that names `"anthropic"` is checked as Anthropic's own endpoint (its model list and
its Messages route), so an endpoint that serves only Messages can be added, and
fails when the address does not answer Anthropic's format. A check followed by the
save of the same address, format and key keeps what it saw with the provider. Any
other value of `apiFormat` on an OpenAI-compatible save or check is refused with 400.

The `reason` is always one of a fixed set of sentences, chosen by the kind of the
failure and never text taken from it: an HTTP status class (the key refused,
requests limited, a problem on the provider's side, no model list route, a named
model not found), a network failure named by its error code (the address not
found, the connection refused or lost, no answer in time, the secure connection
not set up), a reply Station could not read, a refused destination, or a generic
"Check the address and the key, then try again." for a failure that names none
of those. A sentence says what happened and one next step, and never carries an
HTTP status code. A transport error's host, path or token,
and a provider's own error text, are never part of the answer; they stay in the
server log, redacted.

The `200` answer is `{success: true, data}` with `status` (`passed`, `failed`,
`unreachable` or `catalog-unavailable`), a `reason`, `checkedAt`, the
first 50 `models` (each `id` and `name` at most 120 characters), `modelCount`,
and `testMessage` (`sent`, `failed` or `not-sent`). A catalogue entry that
carries the submitted key is dropped, and is not counted; the
saved record, the create and update responses, a re-read, the inventory and
`GET /api/providers/:id/models` drop it the same way. A key of 8 characters or
more drops any entry that contains it. A shorter key (a local server's
placeholder such as `x` or `none`) drops only an entry that equals it or holds it
as a whole token, delimited by `-`, `_`, `/`, `.`, `:` or whitespace, so that
one letter cannot empty a working catalogue. The status is decided after that
filter. When the provider listed models and every one of them repeated the key,
the answer is `catalog-unavailable` with `modelListHidden: true`, an empty
`models` list and a `reason` saying Station hid the list; it is not `passed`
and not the provider's empty catalogue. Naming a `defaultModel` sends the test
message as for any provider, and a model that answers is a pass. The saved
connection's own check receipt says the same thing after discovery.
When the provider lists no models and the body names a `defaultModel`, one short
test message is sent to it, which the provider may charge for. The message
passes only when the model's answer has text in it: a test message that times
out, is cut off, or finishes with no text is `unreachable`, never `passed` and
never a request to add the model that was named. With no `defaultModel` the
answer is `catalog-unavailable` and asks for one. The check stops when the caller disconnects, and
after 30 seconds. An unexpected failure answers 500 with a generic message and
nothing of its cause. A host without the route answers 404; the SDK reports it
as `ConnectionCheckUnsupportedError`.

### Delete or Reset a Connection

`DELETE /api/connections/:id` deletes a provider. For an Agent App it
removes saved overrides and unregisters the engine connection from the Agent
registry. This does not uninstall the engine executable. A pending runtime
reconciliation can return 202 with `configurationActivation`.

### Set a Credential Profile's Env Overlay

```http
PUT /api/connections/agent/:id/credential-recovery/profiles/:ref/env
```

The body is `{"env": {"NAME": "value", ...}}`. It replaces the profile's
non-secret env overlay wholesale; `{"env": {}}` clears it. The
[request schema](../../src-server/routes/schemas/schema-definitions/runtime.ts)
applies the [profile env rules](../../src-server/services/connections/connection-env.ts)
and refuses the whole body with 400 when any entry breaks them: an invalid
name, a non-string value, NUL, a value over 32,768 JavaScript string code
units, more than 64 entries, `TMPDIR`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, a
Station-internal name, or a non-empty value that looks like a credential.
That last check is a heuristic, not a secret detector: it refuses names
ending in `KEY(S)`, `TOKEN(S)`, `SECRET(S)`, `PASSWORD(S)`, `PASSWD`,
`CREDENTIAL(S)`, `AUTH`, or `HEADER(S)`, or equal to or ending in `_PAT`, and
values carrying URL userinfo (`scheme://user:pass@host`), an
`Authorization`/`Proxy-Authorization` or API-key header, or a `Bearer`/`Basic`
credential. An empty string is allowed under any name so a profile can mask an
inherited credential. Error details name the variable, never its value.

A body larger than 2 MiB + 64 KiB is refused with 413 before it is parsed.
That admits an overlay at the entry and value caps (64 values of 32,768
characters) when every value is printable ASCII needing no JSON escaping and
the names total at most 65,143 bytes in compact JSON; a near-cap overlay of
multi-byte or escaped text can exceed it.

An unknown profile returns 404, and an Agent App without credential recovery
returns 404. A 409 means the registry did not end up holding the requested
overlay (for example a concurrent change) or the write failed; re-read the
profiles before retrying. On success the response is `{success: true, data}`
with the credential-recovery projection: `profiles[].env` carries a valid
overlay, and `profiles[].envInvalid.names` lists the offending variable names
of a saved overlay that breaks the rules (sessions under that profile fail
until it is replaced).

This dedicated route requires the `access:manage` pairing scope, like the rest
of the `/api/connections/agent/:id/credential-recovery` family
([route mapping](../../src-server/security/pairing-route-scopes.ts)). The
overlay is not secret: it is also readable at `orchestration:read` through the
connection listings and `GET /config/app`, and the whole credential-recovery
registry, overlay included, can be written through `PUT /config/app` at
`orchestration:operate`. That write does not refuse an invalid overlay, but it
normalizes the profiles it is given, so it persists such an overlay only as
its `envInvalid` marker. A saved overlay that breaks the rules (for example
after hand-editing `config/app.json`) makes sessions under that profile fail
closed; `GET /config/app` and the `PUT /config/app` response show it only as
`envInvalid` with variable names, and the next registry write, or a
`PUT /config/app` that includes the profiles, persists only that marker. Until
then the hand-edited values remain in the file.

`POST /api/connections/agent/:id/credential-recovery/profiles` (profile upsert)
manages the ref and label only; a body that includes `env` is refused with 400
naming this route.

### Test a Connection

`POST /api/connections/:id/test` returns `{success: true, data}` with
`healthy`, `status`, `prerequisites`, and optional `reason`/`checkedAt`.
For model providers, the test and saved check receipts use fixed failure
messages selected from the available status, code or failure category.
Transport error text is excluded from `reason` and the readiness summary.
This is a readiness/health check, not the separate bounded-turn smoke at
`POST /api/connections/:id/smoke`. A false `healthy` value remains a successful
HTTP response describing an unsuccessful check. Unknown connections return 404;
other thrown check failures return 400.

---

## Station Fleet placement

On a personal Station, **Station Fleet** gives the owner controls for placement, offers and capacity. The
[comparison route](../../src-server/routes/projects/fleet-placement-routes.ts)
accepts `POST /api/project-contributions/placement` with `projectSlug`,
`localProjectId`, `portableProjectId`, `resourceId`, `agentId`, optional
`model`, `executionAgentId` and `expectedDefinitionFingerprint`, and one
to four distinct `destinations` with `environmentId` and saved `updatedAt`.
A replaced local Project returns 409. The response gives `checkedAt`,
ordered `candidates` with outcomes and optional capacity, and a nullable
`recommendedId`. It starts no execution and grants no reservation.

When creating a delegation, `expectedPeerUpdatedAt` optionally binds the
[send](../../src-server/routes/orchestration/orchestration.ts) to the reviewed
saved peer. The [dispatcher](../../src-server/tools/station-control-delegation.ts)
rejects a changed version or a switch to SSH or local execution before
forwarding. This precondition stays on the sending Station.

For a peer dispatch the sender can also return `activityThreadId` on the
task handle. It identifies the Activity record created on the sender.
The receiver’s `sessionId` and `currentSessionId` identify work on the
receiver. The sender discards any `activityThreadId` supplied by a remote
Station. A missing field means the client has no local link from this receipt.

The owner can read up to 64 [Flow assignments](../../src-server/routes/orchestration/work-items.ts)
with `GET /api/projects/:slug/work-items/assignments?localProjectId=…`.
Open items come first. POST to the same path with `{action:"send",input}`
using [FlowFleetRequest](../../packages/contracts/src/work-item-provider.ts).
Supply a fresh UUID for each new request. For a queued item use
`{action:"retry",requestId,localProjectId}` or the same shape with `cancel`.
A queued assignment can be canceled after a folder move. Retrying it
requires the original folder. The sender accepts one open assignment per
canonical board-confirmed GitHub issue across its Projects. Local dispatch
checks active assignments before taking a Flow claim. Only board-confirmed
items participate in the cross-Project check.

Use `check` for reconciliation. Only the exact recorded grant and attempt
can confirm a send. A stale decision can return 409. If the assignment
changes during the update, the response can be 503. Refresh the record after
either response before acting. The route is unavailable in hosted mode.

The [receiver](../../src-server/routes/projects/project-contribution-routes.ts)
serves `GET /api/project-contributions/capacity`. PUT takes `expectedRevision`,
`draining` and `maxConcurrent` (1–256 or null). Concurrent edits return 409.
These controls return 403 on insufficient authority and require a runner
capacity store. Existing policy remains enforceable. A delegation peer may request
`POST /api/project-contributions/query?includeRunnerCapacity=1` with only
`portableProjectId` and `resourceId`. The receiver includes the snapshot only
for a currently usable offer when capacity data is available. Without that parameter
the original projection is unchanged.

`GET /api/project-contributions/offer` checks owner access without writing.
With no parameters it returns `{canManage:true}` in the data envelope. With
both `portableProjectId` and `localProjectId` it returns those IDs and the
current Project contribution as `expected`, or `null` for a verified absence.
The owner view excludes checkout paths. A different local Project returns
404. The review is unavailable in hosted mode. To confirm one
resource, send that exact review with `resourceId` and `enabled` to
`PUT /api/project-contributions/offer?reviewed=1`. Include `expectedFolder`
only when enabling, using the exact bound path shown to the owner by the local
resolution view. The Station checks the folder again, without storing the path
in the offer or sharing it with peers. Withdrawal also works for missing folders.
The Station rechecks owner access and review availability during the write. Stale
consent returns 409.
The existing PUT without `reviewed=1` retains its original behavior.

## Fleet Inference

The [serving routes](../../src-server/routes/inference/fleet-inference.ts) let an
authorized peer read contributed models and request token generation. The
consumer keeps its Agent loop, tools, workspace, and Session; the serving route
does not create a Session or accept tool/workspace inputs. This differs from
`delegate_task`, which starts work on the receiving Station. The serving
Station separately attempts to record a local serve receipt.

The route-family pairing scope is `inference:invoke`; ordinary authentication,
origin, and applicable request-authority checks still apply. The `inference`
preset grants this scope; Standard, Delegation, Read-only, and the historical
default grant do not. A direct loopback or SSH-forwarded request still needs a
supported credential. See [scope definitions](../../packages/contracts/src/environment-security.ts)
and [route mapping](../../src-server/security/pairing-route-scopes.ts).

The [contract limits](../../packages/contracts/src/fleet-inference.ts) are:

| Input/output | Limit |
| --- | --- |
| Request body | 128 KiB, checked while reading the stream |
| Messages | 64 |
| Total prompt text | 96,000 JavaScript string code units |
| Output tokens | 4,096 (also the default) |
| Returned generated text | 64,000 JavaScript string code units |
| Concurrent completions | 2 |
| Completion abort deadline | 120 seconds after generation admission |

The deadline and caller disconnect signal are **cooperative**. The
[service](../../src-server/services/inference/fleet-inference-service.ts) releases
a concurrency slot only when the provider iteration settles and its `finally`
runs. An adapter that ignores abort can hold its slot beyond the deadline.
The response-text ceiling stops accumulation but continues draining for terminal
usage/finish data under the same cooperative bound.

The handler's domain refusals use `{refusal: {schemaVersion, code, message,
participation?, refusedAt}}`. Earlier authentication/origin/scope middleware can
return its own error envelope. A model not contributed and a nonexistent model
receive the same contribution refusal.

| Code | HTTP status |
| --- | --- |
| `contribution-disabled`, `model-not-contributed` | 403 |
| `model-unavailable`, `contribution-unavailable` | 503 |
| `streaming-unsupported`, `request-invalid` | 400 |
| `request-too-large` | 413 |
| `capacity-exhausted` | 429 |
| `completion-timeout` | 504 |
| `request-abandoned` | 499 (recorded outcome after disconnect) |
| `execution-failed` | 502 |

### Read The Contributed Model Manifest

```http
GET /api/inference/manifest
```

Returns `{manifest}` containing the bounded `station.fleet-contribution/v1`
projection. `/api/connections/model-inventory` returns the same projection under
`{success: true, data}`, with the same pairing tier.

`participation` distinguishes `contributing`, `disabled`, `nothing-contributed`,
and `contributed-unavailable`; an empty `models` array alone cannot distinguish
them. The boundary carries at most 128 models and 64 diagnostics, adding an
`inventory-truncated` diagnostic when it trims a list. Diagnostic messages are
bounded to 240 string code units. `projectedAt` dates the projection;
`sourceObservedAt` and each model's `observedAt` date its evidence. A new
projection does not make old evidence fresh.

The public handshake's `fleetInference` capability describes protocol support,
not current participation. Read the authorized manifest to learn what this
Station currently contributes.

### Serve A Completion

```http
POST /api/inference/completions
```

```json
{
  "model": "exact-manifest-model-id",
  "messages": [{ "role": "user", "content": "Summarize this changelog: ..." }],
  "maxOutputTokens": 512,
  "temperature": 0.2
}
```

Use the manifest's exact model `id`, not a provider selector or alias. Roles are
`system`, `user`, or `assistant`; content is text. `maxOutputTokens` must be a
positive integer within the ceiling; it is refused rather than clamped above
it. Temperature, when present, must be finite and within 0–2. `stream: true`
returns `streaming-unsupported`; current delivery is buffered.

The response is `{completion}` with schema version, `delivery: "buffered"`,
model identity, `servedAt`, text `content`, `stop`, `finishReason`, `usage`, and
`elapsedMs`. `stop: "response-bound"` means Station truncated accumulated text;
`provider` means the provider ended without that truncation. `finishReason` is
separate provider output. `usage` is null unless both input and output token
figures were reported; null does not mean zero.

A serve-receipt append failure is logged and counted, but does not replace the
completion response. Successful delivery therefore does not prove the local
receipt was durably written. Receipt reading and diagnosis are separate from
completion execution.

### Who May Turn Contribution On

`PUT /config/app` writes `fleetContribution` under its normal
`orchestration:operate` tier. In addition, the
[config handler](../../src-server/routes/system/config.ts) refuses a caller
whose granted scope includes `inference:invoke` when it writes either
`fleetContribution` or the separate `contribution` map. This covers changing
connection IDs as well as enabling contribution.

An operate-only credential is not refused by that beneficiary check. The
separate Project `contribution` map also has an operator-authority check for
changed offers. Neither rule creates a credential-less loopback exception;
normal request authentication runs first. See the
[inference design](../design/inference-fleet.md) for the authority decision.

---

## Orchestration model launch behavior

Installed [Skill experiences](skill-experiences.md) use this same foreground
route when their inventory advertises `executionContract: "1.0"`. The optional
`skillExperience` selection contains pinned identity, scalar inputs, canonical
attachment-index assignments and an expected previous invocation event. Project
Environment defaults resolve normally; this contract refuses remote forwarding.
`GET /api/orchestration/sessions/:threadId/skill-experience` returns immutable
current/history presentation tied to actual canonical turns. Rich reads and
question answers bind `{identity, eventId}` in `expectedSkillExperience` and hold
the current package grant; ordinary user controls omit that frame admission.
See the [Session API](session-api.md#visual-skill-presentation) for ownership and
unavailable-history behavior.

Existing keyed foreground, background, continue and explicit handoff sends reject a different
submission under the same key with HTTP `409` and
`code: client_turn_input_conflict`, before any additional engine send. This
contract requires `clientTurnId` on orchestration sends, delegation creates and
delegation continuations; legacy `/commands` steer requires `clientInputId`.
A steer key with different input also returns `client_turn_input_conflict`.
Legacy rows without input proof remain indeterminate. See
[keyed send identity](session-api.md#find-out-what-became-of-a-send) and the
[submission digest contract](../architecture/module-map.md#turndeduplicator).

When a foreground send omits `conversationId`, or a delegation creates a new
Session, Station reserves a durable create claim. Scope includes request kind,
authenticated user, tenant and principal, plus the verified calling agent Session
when present. Use a unique key for each intended request. Within seven days of
completion, identical retries replay the original receipt and changed input
returns HTTP `409` (`client_turn_input_conflict` for foreground,
`create_request_conflict` for delegation).

A live owner holds its request lock. After its owner dies, a reservation with
no starting mark is reclaimable immediately under the same key, including changed
input, even
when it targets an existing Session. The absence of this request's mark proves
it did not invoke. Admission also frees abandoned unmarked reservations under
other keys, without consulting Session existence. Station durably marks `starting` immediately before session
start, an initial turn, or a forwarded create POST. A marked but unconfirmed
create is indeterminate within its seven-day window. Inspect the returned
Session reference with `get_session` or the Session API; Station has no automatic
reconciliation path for an absent Session.

A pre-start refusal releases this request's claim even when its target Session
already exists. A standalone typed start-refusal error releases a marked claim
only if `hasSessionStartRecord` proves no durable start exists. A confirmed typed
rejection recorded through the request's rejection capability clears the mark.
The original typed refusal is preserved.

Completed receipts expire after seven days of elapsed host uptime from completion; reusing one of
those keys later is a new request. An expired starting claim is reclaimable only
when `hasSessionStartRecord` finds no durable start. For the key being retried,
Station retains its reserved Session identity and input proof for that reclaim.
Otherwise it becomes a compact tombstone and keeps refusing the key with the
original Session reference. A live or unverifiable owner prevents expiry while
its request is running. The ledger persists remaining duration and the last uptime
observation under its mutation lock. Forward and backward wall-clock jumps do
not change the window. An uptime reset preserves the remaining duration without
credit for the unobserved interval; repeated reboots can conservatively extend
protection. Legacy timestamped claims start a full window on first observation;
unfinished claims without a start time remain indeterminate. This clock is
host-local, like the process-owner locks; it does not establish cross-host custody.
The clock protection requires a current writer; older writers retain their
wall-clock behavior. Without a durable Session start record, expiry can allow the
same key to repeat an earlier effect whose record was lost.

Tombstones are pruned only when a new admission would exceed the 1,024-record or
4 MiB budget, oldest first. Live claims and completed receipts within their
window are never pruned to admit a new request. If eligible tombstones cannot
free enough capacity, HTTP 429 `create_request_capacity` refuses before effects.
Each pending request reserves 3 KiB for its receipt plus bounded ledger
bookkeeping, including retention observations. An invalid or oversized returned receipt
remains indeterminate rather than overflowing storage.

A pruned tombstone no longer protects its key. Retain the original Session
reference and never blindly retry an old key: pruning or absence does not prove
failure or authorize an automatic resend. A deliberate separate request with a
new key may duplicate existing work. These bounds are separate from the turn
ledger's seven-day retention.

An authorized delivery lookup for an explicitly settled prepared turn returns
HTTP `409` with `code: client_turn_settled` and `disposition: cancelled` or
`definitively-refused`; it never invents a provider turn. An ordinary retry of
that retained key is refused too. A deliberate new request needs a new key;
clients must not generate one automatically. See
[settled send identity](session-api.md#find-out-what-became-of-a-send).

`POST /api/orchestration/chat` carries model selection under
`target.model: {override?, options?}`, alongside the Agent and Environment target.
The [route schema](../../src-server/routes/orchestration/orchestration.ts),
[capability planner](../../packages/contracts/src/provider.ts), and
[model-launch owner](../../src-server/services/orchestration/model-launch-planning.ts)
separate requested selection from adapter acceptance.

A plan is `station-resolved`, `engine-selected`, or `unavailable`.
Station-resolved selectors begin as `catalog-pending`; the adapter marks them
`catalog-accepted` only after validation. An adapter without a model-launch
declaration can accept omission as `capability-absent`, but cannot thereby
claim explicit override support. The orchestration start path checks its plan
before readiness/discovery; actual selector validation remains adapter-owned.

`POST /api/orchestration/chat/:conversationId/continue` keeps the persisted
Agent, Environment, and workspace binding. It accepts an optional **object**
`model: {override?, options?}` for the next turn; legacy scalar model values are
ignored by this schema. The
[continuation caller](../../src-server/tools/station-control-delegation.ts)
rebuilds the target from the authorized conversation binding and forwards that
model choice. Whether it can apply to an existing Session or requires another
lifecycle boundary depends on the engine. Unsupported lifecycle overrides have
the typed `model-override-unsupported` refusal; this is not permission to invent
an applied model after an unsuccessful request. A new ACP session whose requested
model the engine's fresh session options did not offer is refused with the typed
`model_not_advertised` code once the engine has answered; the start is settled,
not uncertain.

The [session projection](../../src-server/services/orchestration/orchestration-session-state.ts)
keeps `requestedModel`, `appliedModel`, and independently reported model facts
separate. Old `session.configured.model` echoes alone are not apply receipts.
A later effective-model boundary also prevents an older reported model from
being presented as current.

Bedrock and Ollama declare catalog-validated start/resume/per-turn overrides.
ACP now supports a fresh-start override **when that Session advertises a model
configuration option and `setConfigOption` returns the requested current
value**. Its adapter records the verified selection then. ACP does not declare
new resume/per-turn override support; restating an already retained selector is
handled separately from requesting a different model. See the
[ACP apply boundary](../../src-server/providers/adapters/acp-adapter.ts),
[Bedrock adapter](../../src-server/providers/adapters/bedrock-adapter.ts), and
[Ollama adapter](../../src-server/providers/adapters/ollama-adapter.ts).

## Bedrock Models

The [Bedrock routes](../../src-server/routes/connections/bedrock.ts) use the
shared [model catalog](../../src-server/providers/llm/bedrock-models.ts).
Catalog discovery is evidence of a selector, not proof that an account can
complete inference on it.

### List Available Models

`GET /bedrock/models` returns `{success: true, data: models}`. It includes
streaming, text-output foundation models with `ON_DEMAND` support and active
inference profiles whose complete model-ARN set resolves to one such foundation
model. Ambiguous/unresolved profile relationships are omitted. Profile rows
carry their own selector/ARN/name plus `isInferenceProfile`, `profileType`, and
`status`; their capability fields come from the matched foundation model.

### Get Model Pricing

`GET /bedrock/pricing?region=us-east-1` returns `{success: true, data: prices}`,
where `prices` is an **array**, not a map keyed by model ID. Rows include
`modelId`, optional provider/input/output price values, `region`, and `feature`.
The catalog groups returned AWS price dimensions by model and feature. The
numeric fields copy the returned USD price-per-unit value; this parser does
not normalize its unit, so the field names alone are not proof of a per-token
or per-1,000-token rate.

The region falls back through stored app config, `AWS_REGION`, and `us-east-1`;
an invalid supplied region returns 400 before lookup. Missing catalog or lookup
failure returns 500. Model/profile/pricing caches expire after 15 minutes;
pricing uses a bounded regional cache and paginated reads. Route JSON output is
also size-bounded. The catalog source contains the exact budgets.

### Validate Model ID

`GET /bedrock/models/:modelId/validate` returns
`{success: true, data: {modelId, isValid}}`. It calls selector resolution: a base
ID with exactly one eligible profile can validate by resolving to that profile.
An ambiguous match does not validate. This is catalog validation, not an
inference smoke.

### Get Model Info

`GET /bedrock/models/:modelId` returns `{success: true, data: model}` for an
**exact selector in the projected list**, otherwise 404. Unlike validation, this
lookup does not substitute a profile for a base ID. Use a selector returned by
`GET /bedrock/models` for a predictable detail lookup.

---

## Analytics

The [analytics routes](../../src-server/routes/operations/analytics.ts) read
[UsageAggregator](../../src-server/analytics/usage-aggregator.ts). This retained
summary is separate from the monitoring event stream and from authoritative
per-invocation receipts. An unavailable aggregator returns a 500 error.

### Get Usage Statistics

`GET /api/analytics/usage` returns `{success: true, data: stats}` with lifetime,
Agent, model, and date aggregates. Active reads rebuild the retained snapshot
at most once a minute, sharing an in-flight rebuild with other readers.
`snapshot.rescannedAt` identifies the completed source scan;
`snapshot.engineUsage` distinguishes available, unavailable, and unconfigured
engine sources, and `snapshot.skippedMessages` counts unreadable message rows.
`snapshot.missingMessageCosts` counts saved assistant/usage rows without a valid
cost, while `snapshot.costCoverageChecked` becomes false after message writes or
enrichment until a rebuild. `snapshot.projection: "retained-source-v1"` marks
current counters rebuilt from retained observations; corrections or deletions
can reduce them. Earlier summaries remain in `legacySummary` as unverified
migration evidence, excluded from current totals. `unallocated` keeps missing
or ambiguous date/model/provider/principal allocations explicit. `tokenReports`
distinguishes a measured zero from an unmeasured compatibility sum. Optional
`reportedCostUsd` and `estimatedCostUsd` remain separate, including in Agent
buckets alongside their combined compatibility `cost`. An omitted component is
unreported; a supplied zero is measured. Ordinary usage and rescan responses omit
`byPrincipal`.
A completed scan does not prove historical totals or every provider's accounting
are complete. The date map is `byDate`, not `byDay`.
Optional `from`/`to` date strings filter `byDate` and add `rangeSummary`; other
fields retain their existing aggregate scope. Do not relabel those other fields
as totals for the selected window.

### Read Station Operator Usage

`GET /api/analytics/station-usage` returns
`{success: true, data: stats, scope: {kind: "station", stationId}}` with the
local instance's retained-source statistics, including `byPrincipal`.
Authorization uses the runtime-bound owner predicate (home-possession, or one of
the owner's own devices with [owner-device standing](../security/remote-access-threat-model.md#owner-device-standing-2026-11-02));
request flags, another paired credential, or a person attribution do not
grant it. Hosted deployments and tenant workers are refused. Missing operator
authority returns 403 before a source read; responses use `Cache-Control: no-store`.
Peer Stations are excluded. This is an instance overview, not a person billing
statement or complete provider-wide usage. See [measurement coverage](../guides/monitoring.md#operator-view-of-this-instance).

### Read Usage Receipts and Rollups

`GET /api/analytics/usage-rollup` reads authorized canonical observations, with
an exact 7-, 14-, or 30-day Station-observation window. The window includes
both dates in UTC. `days` defaults to 14 and
`from` and `to` can supply the exact window. `groupBy` accepts `provider`,
`model`, `station`, `conversation`, `task`, `project`, `day`, `connection`, or
`modelConnection`. `pageSize` accepts 1–100.
The cursor advances the receipt drilldown without changing the aggregate.
Pass the opaque `nextCursor` as `cursor` with the same filters and dates until
the response omits it. A page can be short or empty while a Station still has
observations to check. Use `drilldown=0` to skip the receipt page and return
totals and coverage without a continuation.
`localOnly=1` excludes configured peer Stations. The normal response is
`{success: true, data: {window, rows, coverage, receipts, nextCursor?}}`.

`groupBy=agent` reads this Station only. Attributed receipts and rows carry the public `agentId`. Receipts
can also carry the recorded `agentName`.
Rows use the current registry name when available, then the latest recorded name
among the included receipts, then the Agent ID. The `agent:unattributed` row
is labeled **Unattributed**. Agent rows retain reported and estimated cost buckets
separately. This grouping omits `aggregateReceipts`
from the response.

The local aggregate selects at most 500 usage observations independently from
the page. Source observation limits and the separate global 500-logical-receipt
limit are disclosed as partial coverage. `localOnly=1&includeAggregate=1`
adds bounded `aggregateReceipts` for leaf Station transfer, after logical
replacement/deduplication. Context occupancy alone does not produce a token
receipt or consumed-usage coverage.

Cumulative token identities survive engine-process restarts. A cumulative cost
identity spans one running total: a resumed Claude process continues its
predecessor's total, while a restart without resume or a lower figure starts
another. `sourceSequence` orders
same-Station/thread observations when ingestion timestamps tie. Sparse
cumulative updates retain earlier measured dimensions; unsupported combined
model/pricing attribution stays unknown or unpriced. The window records
observations, not a billing statement or precise consumption dates. See
[Profile measurement scopes](../guides/monitoring.md#profile-usage-and-paired-people).

### Local usage before and after a pull request opens

`GET /api/analytics/landing-tax` requires owner standing on a personal Station,
`access:manage` and the default-off `pullRequestAgentFeedback` setting (off: 404
`setting_disabled`). It accepts the
same 7, 14 or 30 day UTC windows as the usage rollup and an optional
`projectSlug`. It reads local authorized aggregate receipts and cached
observations for readable Task-kept declarations. It makes no forge request.

The response includes `window`, `coverage`, counts of attributed, unmatched,
unsupported and after-close receipts, and observed merged and closed-unmerged PR
counts. Only a single distinct PR per Task with known opening time and known
state qualifies. A closed or merged PR also needs its end time. Only per-turn
reports with both input and output count. Cumulative session totals are excluded.

With attributable reports, `prePrOpenTokens` and `postPrOpenTokens` split
input plus output at PR creation. `closedUnmergedTokens` overlaps those totals.
`landingTaxRatio` is the post-open share of measured tokens and is absent
when their sum is zero. The bounded sample can be partial. Review and useful
follow-up work count too. This ratio cannot establish waste or savings.

### Export Retained Canonical Usage Observations

`GET /api/analytics/usage-export` returns
`{success: true, data: UsageExportPage}`. Required `from`/`to` are inclusive
UTC Station-observed dates, at most 366 days. `scope` defaults to `individual`;
`personal-account` explicitly selects the existing approved personal owner set
and refuses nonmembers or hosted use. `pageSize` is 1–100 observation events;
`cursor` continues the fixed committed source watermark. Its opaque state also
binds the source's transactional deletion/scope revision. Destructive changes
invalidate queued pages and old continuations; restart from a fresh first page.
The page body remains schema version 1, while old opaque cursor encodings are
not reusable after this upgrade. Unknown/repeated
query keys, invalid dates and malformed continuations refuse with 400.

The page contains `schemaVersion: 1`, `stationId`, `streamEpoch`, `highWater`,
`scope`, `window`, `observations: [{globalSequence, receipts}]`, optional
`nextCursor`, and unknown `coverage`. Canonical token and provider-cost receipts
remain distinct; no page total or provider-completeness claim is manufactured.
The version 1 receipt shape omits reasoning-token counts and serving-route
observations. These fields remain available in local usage receipts.
One event can yield multiple receipts. The continuation binds the source,
verified request person, tenant, owner set, scope and dates; it is not a grant.

Production uses the canonical request authority and checks its current
credential/account and personal owner set before response release and queued
chunks. Unbound Device attribution, local operator fallback, foreign scope or
a changed continuation context are refused. Source/storage failures and
over-budget cumulative-cost projection return 503. All responses use
`Cache-Control: no-store`.

Focused mounted-route and runtime-composition controls have exercised paging,
scope and revocation with controlled identity fixtures. This does not qualify
live source enrollment or persistent deployment. The path does not provide a
companion credential or checkpoint by itself. The separately enrolled flow
below adds credential custody, invalidation replay and durable sync/indexing.
A backup copies generic `streamEpoch`; private export instead uses a distinct
home-activation fence, described in the [recovery contract](../guides/monitoring.md#source-approval-review). See
[the monitoring guide](../guides/monitoring.md#canonical-usage-export-source)
for source bounds and the open #3459/#3460 acceptance.

### Prepare a personal source enrollment proposal

`POST /api/analytics/source-enrollments` accepts exactly `operationId` (lowercase
UUIDv4), `proposedDestination:{stationId,origin}`, `scope` (`individual` or
`personal-account`), canonical ISO `expiresAt` within 30 days, and `retention`
(`{mode:"live-mirror"}` or `{mode:"retained-copy",days:1..90}`). The origin must
be canonical HTTPS or HTTP loopback and is not contacted. The body is bounded to
4 KiB. Optional `operationalConsent:"terminal-outcomes/v1"` records a separate,
immutable opt-in for content-free terminal outcomes. Omission remains usage-only;
booleans, unknown profiles and changing consent under an existing operation ID
are refused. A grant approved from this intent adds canonical turn terminals to its
source export, and its receiving slot can query them through
[the outcome summary](#query-receiving-terminal-outcomes). No UI offers this
opt-in yet.
The current verified person and server-derived owner/tenant policy bind
the record; callers cannot supply those identities or authority flags.

GET on the collection returns the latest 20 own records. GET `/<operationId>`
reads one; DELETE cancels it. Results use `{data: AnalyticsSourceEnrollmentIntent}`
(or an array for the collection), with protocol
`station-analytics-source-enrollment-intent/v1`, source Station, proposed target,
scope/policy/expiry, recorded phase/time, `destinationVerified:false` and
`exportAuthority:false`. A prepared receipt is not a credential or an active
export grant. Repeated identical IDs return their receipt; altered intents
conflict and cancelled IDs remain cancelled. Unowned records return 404.

These routes require `orchestration:read` plus a verified person; agents,
plugins, unbound Devices and operator-only fallback are refused. They preserve
current authority through queued response release. Hosted mode accepts only
individual scope. Invalid input returns 400, conflicts/quotas 409, unsafe storage
503. Responses are no-store. This proposal alone establishes none of destination
verification, credential issuance or synchronization. The following endpoints
and the enrollment UI compose those separate steps; see
[monitoring](../guides/monitoring.md#source-enrollment-proposals).

### Prepare a receiving analytics key candidate

`POST /api/analytics/recipient-candidates` accepts exactly `operationId`
(lowercase UUIDv4), `proposedSourceOrigin` (canonical HTTPS or HTTP loopback)
and `sourceIntent` (`AnalyticsSourceEnrollmentIntent` in prepared phase). The
body is bounded to 8 KiB. The proposed destination Station must match current
serving identity. The origin and source proposal remain unverified and are not
contacted. The receiving person/tenant is derived from current authentication.

GET on the collection returns the latest 20 own views; GET `/<recipientId>`
recovers one and DELETE cancels it. `{data: AnalyticsRecipientCandidateView}`
contains `observedAt`, the proposed `sourceIntent`, candidate/expired/cancelled
phase, confirmation code, `sourceVerified:false`, `exportAuthority:false`,
`verification:"key-possession-only"` and `{claims,signature}`. The signed claims
bind the recipient slot, source intent/source identity and digest, proposed
origins, actual destination identity, local recipient/context binding, separate
X25519 encryption and Ed25519 proof public keys, and epoch-millisecond creation/
expiry (at most five minutes). The Ed25519 domain is the protocol string
`station-analytics-recipient-candidate/v1`, a newline and the owning schema's
canonical claims JSON. Private key material is never returned.

Repeated identical operations recover the same candidate/keys. Altered intents
conflict; cancelled slots remain cancelled. Invalid input returns 400,
conflicts/quotas 409, unowned slots 404 and unsafe/corrupt private state 503.
These exact leaves require `orchestration:read` plus current verified person;
agent/plugin and unbound/operator-only callers are refused. Authority is checked
through queued response release and all results are no-store. There are at most
20 unexpired candidates per person/tenant and 1,000 retained slots.

This is receiving-key custody and key-possession evidence only. It is not
remote-person authentication, a source grant or approval of a destination.
Source approval, encrypted credential materialization and explicit sync use the
separate operations below. Restored or legacy unbound slots report
`restore-required`, omit stored-credential/confirmation/sync fields, and cannot
materialize, sync or query private data. Cancel the old slot and prepare a fresh
unapproved key; restoring key bytes grants no access.

### Request source-user approval

`POST /api/analytics/source-grant-approvals` accepts exactly `operationId`
(UUIDv4), `sourceOperationId` and `recipientCandidate`, bounded to 16 KiB. It
requires a live person-bound Device, current verified person and read scope;
generic personal tokens, operator fallback, agents and plugins are refused.
The saved source scope/owner/tenant snapshot must remain current. The candidate
must match source, intent digest, proposed destination/origin and exact canonical
person ID, with valid signature and unexpired five-minute lifetime. A local
username match across different identity issuers is not accepted.

The reply contains `{approval:{id,status,reviewUrl}}` and a host-only HttpOnly
transaction cookie. The separate-origin review URL uses an opaque source/person/
tenant partition. Only that transaction's requester session can render/decide it;
operator or promoted-device consent authority does not override the policy.
The one-use review nonce and unchanged-target guard remain mandatory. The native
requester path uses a transaction-bound secret retained by the native HTTP owner,
never renderer IPC; generic native HTTP cannot relay the consent route family.
It does not fall back to operator authority. Native shell qualification remains
separate from route tests. Listener
unavailability or a different cookie hostname refuses creation with 503.

GET `/requests/<id>` returns own review status and any recorded result. GET
`/<operationId>` reads the own `AnalyticsSourceApproval`; DELETE revokes it.
Recorded results identify the source, receiving key/person claim, scope, expiry,
retention, consent transaction and approved/revoked phase. `sourceApproved:true`
is historical source-user consent; `exportAuthority:false` remains mandatory.
It does not authenticate a remote person, issue a credential or activate export.
See [source approval](../guides/monitoring.md#source-approval-review).

Approved source records bind to the current home activation. Normal restore or
in-place update rollback invalidates copied approvals even if the snapshot
predates revocation. Legacy records are not adopted automatically: create a new
source connection and obtain fresh consent. The same activation separately fences
private receipt/invalidation epochs without rewriting generic stream identity.

### Deliver and store an encrypted source credential

`POST /api/analytics/source-grant-approvals/<operationId>/delivery` requires the
approved source person, exact saved owner/tenant/set and approving Device binding,
current read access/account standing since approval, approved phase and unexpired
policy. It returns `{data: AnalyticsSourceCredentialDelivery}` with protocol
`station-analytics-source-delivery/v1`, approval/source/intent/recipient IDs,
revision, expiry, compact JWE and `exportAuthority:false`. The source stores the
credential hash and ciphertext only. Repeating delivery returns identical
ciphertext; revocation or changed eligibility refuses with 409/403.

`POST /api/analytics/recipient-candidates/<recipientId>/credentials` accepts that
exact delivery DTO, bounded to 24 KiB. The current receiving owner/tenant must own
an uncancelled slot. ECDH-ES/A256GCM decryption checks the protected type/key/context
and exact payload/delivery IDs, revision, source-intent hash, scope, retention and
expiry against the saved proposal. Altered ciphertext or outer metadata refuses;
same-revision/different-ciphertext and revision rollback conflict. An identical
retry returns the same metadata receipt. No origin is contacted.

The reply `{data: AnalyticsStoredSourceCredential}` has source/approval/recipient
IDs, revision, expiry, `credentialStored:true`, `sourceVerified:false` and
`exportAuthority:false`. Plaintext stays in private receiving custody. A slot
read also reports credential-stored phase and this metadata. Storage is not source
identity verification or active export authority. Actual synchronization remains unfinished.

### Confirm a receiving source address and read a page

`POST /api/analytics/recipient-candidates/<recipientId>/source-confirmation`
accepts exactly `{}` (1 KiB limit) and returns
`{approval:{id,status,reviewUrl}}` plus a transaction-bound requester cookie.
The existing distinct-origin consent listener reviews the exact person, HTTPS
source address, expected Station, scope, expiry and credential-generation
fingerprint. Only that requester session can decide. The source address must be
HTTPS; HTTP slots refuse with 409 `recipient_source_https_required`.

`GET /api/analytics/recipient-candidates/<recipientId>/source-confirmation/requests/<id>`
returns the own transaction's historical status. An approved slot GET additionally
includes `sourceConfirmation:{assurance:"person-approved-https-origin",origin,stationId,revision,approvedAt}`.
This records explicit address choice, not an enduring authentication verdict.
Rotation/materialization clears confirmation; it never silently transfers to a
new credential generation. Cancelled, expired, foreign-person or foreign-tenant
slots cannot read.

`POST /api/analytics/recipient-candidates/<recipientId>/read` accepts exactly
`{from,to,pageSize?,cursor?,snapshot?}` (8 KiB limit). Dates use the canonical UTC
window, at most 365 days apart; page size is 1–100. A cursor requires
`snapshot:{streamEpoch,highWater,afterGlobalSequence}` from the previous page.
Scope, source address, approval, credential and proof derive from private custody;
body identity or scope fields are refused. Success is `{data:UsageExportPage}`.

Core checks that the source resolves to a public address before each
connection. A private, loopback or link-local address stops that connection
with 403 `recipient_source_private_address`.
Core checks the approved HTTPS origin's public Station identity before sending
only the narrow credential and delivery proof. Redirects are errors; ambient
cookies and HTTP fallback are omitted. Reads have a 10-second deadline and 2 MiB
body limit. The shared canonical decoder checks exact source/scope/window,
snapshot, committed order, receipt allowlist and pricing provenance. Receiving
person/slot authority and source grant permission are rechecked before queued
release; source refusal maps to 403. Oversized, malformed or unavailable source
responses return 503. The reader captures the source mutation revision header
and requires its exact echo from HEAD; it does not substitute a later source
revision for the received page's snapshot. Deletion or scope mutation after the
page reaches Core therefore refuses queued release. This endpoint does not
persist pages or advance a durable
sync checkpoint. The enrollment SDK/UI and background synchronization remain
separate work.

### Rotate an approved source credential

`POST /api/analytics/source-grant-approvals/<operationId>/rotate` accepts exactly
`{rotationId: UUID, expectedRevision: positiveInteger}` in a body of at most
1 KiB. It requires the same current approving Device/person, owner set and
policy eligibility as delivery, and returns
`{data: AnalyticsSourceCredentialDelivery}` with a fresh credential and the next
revision. The source stores only its hash and recipient-encrypted envelope.

The expected revision is a compare-and-set condition. Repeating the latest
rotation ID and original expected revision returns the same envelope. Stale
revisions, older rotation replays or changed input conflict (409); invalid input
returns 400. Each grant retains at most 128 rotation IDs, after which a new
enrollment is required. Rotation does not change scope, retention or expiry.
Old credentials and continuation contexts refuse, including queued export
bodies. Materialization accepts the new revision and refuses rollback. A reply
lost after commit is recovered by repeating the same operation, never by blindly
creating another rotation ID.

### Read an approved source export

`GET /api/analytics/source-grant-export/<approvalId>` is an exact alternate-auth
leaf. It requires `Authorization: Bearer stax_<credential>` and
`x-station-analytics-proof`, the base64url-encoded JSON delivery proof returned
in `AnalyticsStoredSourceCredential.deliveryProof`. This static Ed25519 proof
binds receiving-key possession and the decrypted credential hash; it is not a
fresh per-request signature or source identity verification.

Only unique `from`, `to`, `pageSize` (1–100) and `cursor` query fields are accepted.
Scope and owners derive from the approved policy. Success returns
`{success:true,data:UsageExportPage,grant:{sourceApprovalId,revision,scope}}`.
When the current approval record carries `operationalConsent:"terminal-outcomes/v1"`,
`grant` echoes it, the page carries the same literal, and the committed-order page
also contains canonical turn terminals: `turn.completed`, `turn.aborted`, and a
turn-scoped `runtime.error` other than codex's deferred retry. Each is an
observation with no receipts and
`terminal:{outcome,engine,observedAt,eventId,threadId,turnId?}`: class
`completed`/`aborted`/`failed`, engine family, Station-observed UTC time and
opaque IDs. Prompts, outputs, tool data, error text and paths are not
representable. Consent comes from the grant record, never the request, and the
cursor context binds it. Usage-only grants receive byte-identical receipt pages.
Current source Device/account standing, tenant, owner set, expiry, credential
hash and proof are checked before reading and before queued bytes release.
Revocation refuses further pages and ends held responses. Continuations bind
the grant generation as well as the canonical snapshot; interactive export
cursors cannot substitute. This credential is refused by ordinary Station APIs.
Hosted ingress tenant requirements remain in force. `HEAD` on this same leaf
requires the same credential/proof, accepts no query fields, revalidates current
source authority and returns 204 without selecting or returning usage facts.
GET and HEAD return `x-station-usage-source-revision`, an integer mutation revision
separate from the credential revision. HEAD optionally accepts that same header
as the expected source snapshot; malformed values return 400 and mismatches
return 403. The receiving reader requires this header, status 204 and an exact
revision echo. Missing or unsupported source snapshot responses fail closed.
Deletion/scope tombstones remain private source metadata; invalidation replay uses the explicit mode below. No durable replica checkpoint
is delivered by these source endpoints. The receiving Station fetches only through the separately confirmed-source
page reader; a proposed origin alone grants no fetch permission.

### Replay an approved source's invalidations

`GET /api/analytics/source-grant-export/<approvalId>?mode=invalidations` requires
the same `stax_` credential and delivery proof as canonical export. Accepted
query fields are exactly `mode`, `after`, `streamEpoch`, `pageSize` and `cursor`,
with no repeats. Scope and owners derive from the grant. `after` is a safe
nonnegative integer journal revision; nonzero values require `streamEpoch`.
`pageSize` is 1–100. A cursor cannot be combined with `after` or `streamEpoch`.
Fact-export filters and body identity fields are not accepted here.

Success returns `{success:true,data:UsageInvalidationPage,grant:{sourceApprovalId,revision,scope}}`.
The page has protocol `station-usage-invalidations/v1`, Station/scope/epoch,
fixed `highWater`, `retainedAfter`, `nextAfter`, up to 100
`{revision,threadId,reason,observedAt}` entries, optional `nextCursor`, and
`coverage:"retained-invalidations-only"`. Reasons are `thread-deleted`,
`scope-changed` and `scope-entered`. Private owner/tenant fields are selected
server-side and omitted. `nextAfter` is the last page entry while more matching
entries remain, otherwise the fixed high water. Later appends are excluded;
start the next incremental cycle with that position and epoch.

A pruned checkpoint or continuation returns 410 `usage_export_history_gap`.
Foreign epochs, future positions, changed authority or rotated cursors refuse;
malformed query combinations return 400. Current grant/membership and retained
journal evidence are checked before queued release. Unlike fact snapshots,
later append-only invalidations do not invalidate an earlier replay cycle;
retention overtaking that cycle does. The source revision header denotes the
replay snapshot high water, not a lease for current fact visibility. These pages
do not themselves materialize a companion checkpoint or prove complete history.

### Capture or recover one source page

`POST /api/analytics/recipient-candidates/<recipientId>/sync` accepts exactly
`{operationId: UUID, from: YYYY-MM-DD, to: YYYY-MM-DD, restart?: boolean}` in at most
2 KiB. The UTC window is at most 365 days apart. Scope/person/tenant, private
keys, source/destination URLs and checkpoint inputs are not accepted. Core uses
the current owned slot and confirmed source, plus the selected Station's current
qualified managed companion. Agents and plugin panes cannot initiate this flow.

New capture rechecks the verified person/source before each fetch and after
target validation immediately before a private write. The operator service may
register an absent bucket by key hash only; missing management permission is 403
`private_usage_provision_required`. Existing private buckets use their own
capability. Neither key nor page body is returned in the API response.

Success is `{data:AnalyticsSourceSyncStatus}` with operation/recipient/installation,
window, credential revision, phase, optional checkpoint/counts/stored time and
`sourceAuthority:"not-established-by-status"`. Phases are `pending`, `page-stored`,
`facts-captured`, `invalidations-pending`, `cancelled`, `unconfirmed` (plus reserved `prepared`). `pending`
is durable intent, not proof that a process is active. The slot GET returns this
same metadata in `sync`. Use a new operation ID after `page-stored` or
`invalidations-pending`; repeat
the same operation after an uncertain reply. Changed input, competing intent,
reused older operation IDs and changed receiver incarnation conflict. Explicit
restart creates a fresh source fact snapshot under the existing checkpoint CAS;
it does not erase unrelated retained history. Core first replays one bounded
source invalidation page when a private bucket is already bound. An incomplete
page returns `invalidations-pending` with `invalidationCheckpoint`; no facts
advance in that action. After replay completes, a changed source revision restarts
the selected fact snapshot automatically. A retained source journal gap returns
`410 usage_export_history_gap` and requires reconciliation.

Core retains bounded fact/replay intent within its private file.
Expiry (earlier of source access expiry or 24 hours) and cancellation discard the
body; content-free expectations remain for receipt recovery. A recovered receipt
is historical acknowledgement, even if source access has since ended. If the
original body is gone and no receipt exists, the operation remains unconfirmed
and cannot be resent blindly. This status grants no live index/query authority;
queries recheck current source access separately. The enrollment and Insights UI
consume these operations without treating a stored status as permission.

### Query receiving private receipts

`POST /api/analytics/recipient-candidates/<recipientId>/query` accepts exactly
`{from,to,indexId?,after?,mode?,groupBy?,summaryId?,provider?,model?,accountKey?}` with the same valid date-window limit as sync.
`after` requires the returned index UUID. The verified person must own the slot;
agents/plugins and body-supplied identities, keys, URLs or checkpoint fences are
not accepted. Query never provisions infrastructure.

Core checks source permission, captured fact completeness and invalidation
position, then supplies the companion snapshot fences. A new query requires the
captured and current source heads to match; otherwise 409
`private_usage_sync_required` requests sync. An explicit index continuation can
finish its pinned head while new usage appends, with both heads and freshness
reported in `asOf`. Mutation/revocation checks still apply on every page and
before queued response release.

Success is `{data:{...PrivateUsageReceiptPage,recipientId,asOf}}`. `indexing`
contains no rows. Repeat with its `indexId` until `ready`; use `nextAfter` as
`after` for subsequent receipt pages. Up to four selected windows are indexed per bucket.
A changed snapshot/index or expired continuation conflicts instead of mixing
pages. `validUntil` bounds retention/source expiry; coverage stays
`retained-observations-only`. Receipt pages are not aggregate totals, invoices, complete history, or a
delivered Insights UI.

For grouped totals, set `mode:"summary"` with `groupBy` of `provider` (default),
`model`, `station` or `day`. Provider/model/account-key filters are exact canonical
attribution; account key requires provider. Unknown project/engine fields refuse.
After indexing, the result includes `summary:{id,groupBy,phase,scanned,rows}`.
`aggregating` withholds rows; repeat with both `indexId` and `summaryId` until
`ready`. Each action processes at most 1,000 normalized receipts. Ready rows page
100 groups at a time with `nextAfter`; `after` in summary mode requires its
summary ID. Group/filter changes conflict with an old summary ID, preventing
mislabelled cached totals. Receipt-mode drilldown is independent of these totals.
Currencies, estimates and snapshot provenance remain explicit buckets.

Derived caches are bounded to four index windows, eight summaries per index,
1,000 groups and a 1 MiB accumulator. Budget/storage failure does not return
partial totals as ready. These grouped rows still have retained-only coverage;
operational/product measure composition and installed/native qualification
remain unfinished. The owned definitions and shared Insights UI are described below.

### Query receiving terminal outcomes

`POST /api/analytics/recipient-candidates/<recipientId>/outcomes` accepts exactly
`{from,to,groupBy}` (at most 2 KiB), where `groupBy` is `engine` or `day` and
the window follows the sync limit. It uses the same verified-person slot,
agent/plugin refusal, managed companion and no-provisioning rules as the receipt
query. The decrypted receiving credential must carry
`operationalConsent:"terminal-outcomes/v1"`; otherwise the response is 403
`private_usage_operational_consent_required` before the source or companion is
contacted. The current source grant must echo that consent on the fencing read,
and the companion refuses a bucket whose binding lacks it.

The captured checkpoint, current source head, source revision and invalidation
position must agree, or the response is 409 `private_usage_sync_required`. There
is no pinned continuation. Success is
`{data:{...PrivateOperationalOutcomeSummary,recipientId,asOf}}` with
`observedTurns` (the denominator) and up to 400 rows of
`{key,completed,aborted,failed}`. Each opaque thread/turn counts once with its
latest committed terminal, so replay and restatement never double-count.
Withdrawn and retention-expired observations are excluded; an expired or revoked
companion binding refuses. Coverage
is `{state:"unknown",reason:"retained-terminal-observations-only",retentionDays}`.
Source revocation and person, tenant and companion changes end held responses.
The route has no capability flag or SDK/UI client yet, and is not joined to
product telemetry.

### Principal-owned saved analytics views

`GET /api/analytics/saved-views` lists active definitions for the verified person
and tenant. `POST` accepts exactly `{operationId,definition}`; the operation UUID
becomes the view ID and matching replay is idempotent. `GET /<id>` and
`GET /<id>/export` return `{data:AnalyticsSavedView}`. `PUT /<id>` accepts
`{expectedRevision,definition}`; `DELETE /<id>` accepts `{expectedRevision}`.
Conflicting revisions are 409, foreign/missing IDs 404, invalid fields 400.
Deletion erases the definition and retains a minimal tombstone so an old create
ID cannot resurrect it. The private file bounds all records to 1,000 and active
views per principal to 100; its byte budget also applies.

Definitions contain title, owned recipient references (maximum four), actual
provider/model/account-key filters, relative or fixed UTC range, optional
previous/fixed comparison, grouping and usage measure. Account-key filtering
requires provider. Metadata-source ownership is validated without treating it as
live query permission. Agent/plugin callers and body owner/tenant identities
refuse. Definition deletion remains available to its owner for cleanup; it grants
no data read or remote erasure. Data queries separately reauthorize current source
access. These APIs do not create source grants or expose credentials.

### Private companion storage API

These are receiver `/v1` endpoints, not browser-facing Core `/api` routes.
Core must authorize the actual person/source and keep the private capability out
of viewer/plugin/provider/peer credentials. The operator service may register
an empty bucket with `POST /v1/operator/private-usage-vaults` and exactly
`{credentialHash}`. Success returns `{created,receiverEpoch}`. The private key is
not returned or stored in plaintext by the receiver.

Private endpoints accept only `Bearer stai_<43-base64url-characters>`:

| Endpoint | Behavior |
| --- | --- |
| `POST /v1/private-usage/pages` | Validates `PrivateUsageCommit`; atomically stores observations, checkpoint and receipt; returns 201 `{receipt}`. |
| `POST /v1/private-usage/invalidations` | Atomically withdraws older facts and advances the private replay checkpoint; returns 201 `{receipt}`. |
| `GET /v1/private-usage/invalidation-commits/<operationId>` | Recovers the historical invalidation receipt or returns 404. |
| `GET /v1/private-usage/checkpoint?from=YYYY-MM-DD&to=YYYY-MM-DD` | Returns `{receiverEpoch,checkpoint,journal}`; null checkpoint means no committed snapshot for that window, not zero usage. |
| `GET /v1/private-usage/commits/<operationId>` | Returns the historical receipt or 404; recovers a lost reply without creating another write. |
| `GET /v1/private-usage/observations?after=0&highWater=<optional>` | Returns at most 100 stored observations and captured source revisions, with retained-only coverage and `sourceAuthority:"not-verified-by-storage"`. |
| `DELETE /v1/private-usage/vault` | Erases that capability's data and retains a revoked tombstone; repeated erasure is idempotent. |

The commit includes the expected receiver epoch/checkpoint, operation UUID,
immutable source binding (Station/approval/recipient/scope/expiry/retention),
validated captured query/page and source mutation revision. Stale checkpoints,
changed epochs/content or binding conflicts return 409. Product/operator keys
cannot access these private routes. Missing checkpoint evidence/schema returns
503; quota rejection is 507 and rolls back the whole write. Bodies are bounded
to 2 MiB. Invalidation commits use protocol `station-private-usage-invalidations/v1`,
`operationId`, `expectedReceiverEpoch`, `expectedAfter`, and the strict
`UsageInvalidationPage`. The receiver verifies the page's pinned Station/scope/
epoch, ordering, progress and retained floor. Stale positions conflict; unknown
content fields and invalid snapshot shapes return 400. Withdrawals affect earlier
source captures only. Receipt fields include protocol, operation/receiver IDs,
`checkpoint:{after,streamEpoch,highWater,nextCursor?}`, `removed`,
`refreshThreads` and stored time. Delayed older fact writes conflict across all
windows after the journal advances. The schema-v2 upgrade preserves v1 data and
starts existing journal positions at zero; older schema code refuses the upgrade.

The receiver does not replace source/person authorization or calculate
current usage totals. Core page capture/recovery is described above;
Grouped/saved Insights
remain separate work. See the [private storage contract](../../packages/telemetry-broker/README.md#private-usage-storage)
for retention, replay and qualification limits.

### Get Achievements

`GET /api/analytics/achievements` returns
`{success: true, data: achievements}` from the same refreshed aggregate snapshot. The achievement
schema and unlock rules belong to that owner, not a fixed list in this page. Cost
milestones with unavailable measurement carry `measurementUnavailableReason`,
omit numeric progress, and remain locked; a reported zero remains eligible.

### Rescan Analytics

`POST /api/analytics/rescan` returns
`{success: true, data: stats, message: "Full rescan completed"}`. It scans
Agent file-memory transcripts and folds available orchestration usage into a new
retained-source projection. Unlike an ordinary rebuild, which refolds only engine
sessions whose events changed, it discards the per-session folds kept between
rebuilds and refolds every engine session. Corrected or deleted records decrease current totals
and remove obsolete buckets. Pre-projection saved summaries remain separate,
unverified `legacySummary` evidence. Only canonical Station-agent relay provenance
selects a saved-message primary ledger; a matching conversation ID alone does not
exclude external-engine usage. `unallocated` exposes missing or ambiguous date,
model, principal and provider attribution. UTC buckets contain recorded facts,
not precise consumption dates. Optional cost components and `tokenReports`
preserve measured zero versus absence. An unavailable orchestration source is not
a measured empty source; inspect snapshot and coverage metadata. See the
[stats contract](../../packages/contracts/src/usage-stats.ts).

## Monitoring

These [routes](../../src-server/routes/operations/monitoring.ts) expose different
inputs: active-Agent maps, an in-memory metrics list, and persisted/live
monitoring events. They are not interchangeable measures of the whole Station.

### Get System Stats

`GET /monitoring/stats` returns `{success: true, data: {agents, summary}}`.
Rows come from the active managed-Agent map. `healthy` checks for a model and
memory adapter; it is not a fresh model completion. Personal mode can include
cached conversation/message counts. Nothing on this route prices usage, so it
returns no per-Agent `cost` and no `summary.totalCost`. Older Stations sent
zero placeholders for both. The legacy `activeAgents` and `runningAgents`
values are still zero placeholders, so they must not be presented as measured
activity. Hosted mode omits the personal history counts. A caller held to
Project roles (anyone but the operator) gets an empty `agents` list and zero
totals: the Agent roster and its counts are the operator's.

### Get Historical Metrics

`GET /monitoring/metrics?range=today` groups the runtime's in-memory metrics by
Agent and returns `{success: true, data: {range, metrics}}`.
`today`, `week`, and `month` mean trailing 24 hours, 7 days, and 30 days;
`all` or an unrecognized value applies no start cutoff. This is not a query of
all durable history. Each metric's `totalCost` sums only priced completions and
is absent when none was priced; `unpricedCount` counts completions with no
price. An unpriced completion is unknown spend, not free. Hosted mode, and a
caller held to Project roles, get an empty metrics list through this legacy
path.

### Get/Stream Events (SSE)

```http
GET /monitoring/events?start=2026-09-01T00:00:00Z&end=2026-09-02T00:00:00Z&limit=100
GET /monitoring/events
```

A nonempty `start` or `end` selects historical JSON:
`{success: true, data: events, truncated}`. Without a time bound, the route
opens SSE. Historical bounds accept epoch milliseconds or parseable date text;
send ISO 8601 for clarity. Unparseable supplied bounds return 400.

Historical filters are `agent`, `tool`, `engine`, `conversation`, and
`tools=true`. `limit` is optional and capped at 5,000; without it there is no
presentation count cap. Visibility and dimension filters run before the reader
retains the latest matching timestamps, up to 10,000 rows and 8 MiB of NDJSON.
The scan stops after 32 MiB or at a line larger than 1 MiB, before parsing it.
Dropped rows or an exhausted scan/line budget return `truncated: true` with the
bounded result. When scanning stops early, unread bytes may contain newer rows;
narrow the range or archive oversized files to inspect omitted history.
Results are ordered by event timestamp and a limit selects the most recent
matching rows among scanned bytes.
These dimension/limit options are implemented in the historical branch, not
as live SSE subscription filters.

Only the operator in person can name another user with `userId` or
`x-user-id`. A member reads their own rows. A principal-scoped Station
Control request reads its Session owner's rows and cannot replace that owner.
Session/tenant visibility is also
filtered by the runtime-supplied authority. User-filter text is not a substitute
for those checks.

SSE sends GenAI monitoring records, including an initial record with
`station.system.type: "connected"` and a heartbeat every 30 seconds. It does
not use the old `{type: "message"}` event example. Content is redacted before
historical or streaming output. See the [monitoring guide](../guides/monitoring.md)
for event keys and producer limits.

### Telemetry ingest

The [ingest routes](../../src-server/monitoring/otlp-receiver.ts) write rows
into the same monitoring history the routes above read:

| Route | Body |
| --- | --- |
| `POST /v1/agent-events` | One agent telemetry event (schema `0.x`) |
| `POST /v1/traces` | OTLP/JSON `resourceSpans` |
| `POST /v1/logs` | OTLP/JSON `resourceLogs` |

Two credentials are accepted, checked in the
[runtime auth boundary](../../src-server/runtime/bootstrap/runtime-http.ts):

- a **telemetry producer token** (`sti_…`), sent as
  `Authorization: Bearer <token>`. It is admitted only on these three exact
  `POST` leaves. Anywhere else it is not a credential, and the request is
  refused (`401`, or `403` for a path no route declares);
- a paired credential with the `orchestration:operate` tier, as before.

Responses for a producer token:

| Status | `error.code` | Meaning |
| --- | --- | --- |
| `200` | | Accepted. Each row carries `station.telemetry.producer: <token name>` and `station.telemetry.producer_owner: <principal id>` |
| `400` | `invalid_json`, `unsupported_schema_version`, `invalid_agent_event` | Body refused (agent events); nothing was written |
| `401` | `authentication_required` | No credential, an unknown or revoked token, or a credential in the query string |
| `403` | `telemetry_producer_expired` | The token passed its expiry |
| `403` | `telemetry_producer_remote_not_allowed` | The sender is not on this machine and the token was not created with remote access |
| `429` | `authentication_rate_limited` | Too many unknown tokens (or query-string credentials) from this address; `Retry-After` says when to try again. A recognized token sent as a bearer is not counted. A Device, browser session, delegation or relay alias this Station withdrew (revoked, expired, or signed out by managed policy) has its own allowance of 120 a minute, apart from the address |
| `413`, `429` | `rate_limited` (429) | The ordinary per-credential body and rate budgets; `429` carries `Retry-After` |
| `503` | `telemetry_producers_unavailable` | The token file is unsafe or unreadable; no token is admitted. Restore it to an owner-only (`0600`) regular file, or delete `<home>/security/telemetry-producers.json` (all tokens are lost) and create the producers again. A file written by an earlier build of this feature, before tokens recorded an owner, reads as unreadable and needs the same remedy |

`POST /v1/agent-events` validates the body before reading it: `schema_version`
must be `0.<minor>[.<patch>]`; `timestamp` (epoch milliseconds or ISO 8601),
`session_id`, `event_id`, `event_type` and `agent.name` are required.
`timestamp` is epoch milliseconds, as a string of digits or a non-negative JSON
integer, or an ISO 8601 date-time (`YYYY-MM-DDTHH:MM[:SS[.fraction]]`) with an
uppercase `Z` or a `±HH:MM` offset, within the JavaScript date range. Impossible
calendar values (`2026-02-30`, hour 24) are refused rather than rolled over, and
so are a lowercase `z`, a space separator, a bare date and other date text.
Earlier Stations read any text `Date` could parse; that looser input now
answers 400. Unknown top-level fields are ignored. The contents of `context`,
`enrichment` and `tool.input`/`tool.output` are stored as sent, within the
body limit (tool content passes the usual monitoring redaction). An `event_type` outside `session.start`, `session.end`,
`turn.user`, `tool.invoke`, `tool.result` and `agent.delegate` is recorded as
an `unknown` event. `/v1/traces` and `/v1/logs` answer `400` for a body they
cannot read.

Rows a producer token delivers are readable, through `/monitoring/events` and
`/api/insights`, only by the principal who created the token (today always the
Station operator); other people never see them, and hosted readers never do.
The session id a producer reports does not decide this: an external agent's
session is not a Station session. The owner comes from the admitted token,
never from the body, and stays on each row: revoking a token stops further
ingest but its earlier rows remain readable by their owner.

Every identity a producer reports (session, conversation, trace, tool-call and
event ids, the agent slug and the engine) is stored as
`producer:<token name>:<reported value>`; a row with no agent gets
`producer:<token name>:(unnamed)`. This prevents joins and de-duplication
collisions with Station's own rows. The `producer:` prefix is reserved: a request
without a producer token (a paired credential) whose session, conversation,
trace, tool-call or event id, agent or engine starts with it is refused with
`400 reserved_identity`, and nothing in that request is stored. The Monitoring
view shows a producer's own value only for rows its producer delivered.
Required text fields are trimmed, so a whitespace-only value is refused.

Separately, readers apply one rule to every row carrying
`station.telemetry.producer`, whatever agent, model, engine, tool or
conversation it names:

- `/api/insights` never counts it toward Station's figures (agent, model and
  tool usage, error totals and rates, chat and tool-call totals, hourly
  activity). Each producer's activity is reported apart in
  `producerActivity: {<token name>: {events, chats, toolCalls}}`. Chats are
  counted by Station's rule: once per distinct trace, each END on the
  `no-session` trace as one chat, and none for a row with no trace. An `agent`, `tool` or
  `engine` filter matches no producer row, so a filtered response's
  `producerActivity` is empty. With
  `producer=<token name>`, every figure in the response is that producer's
  alone and `applied.producer` echoes it.
- `/monitoring/events` (and the station-control `read_monitoring_events`
  tool) never matches it for `agent`, `engine`, `tool`, `conversation` or
  `tools=true`, so a Station tool export never includes producer rows.
  `producer=<token name>` returns only that producer's rows. An unfiltered
  read lists producer rows alongside Station's. On both routes an empty or
  invalid `producer` value (outside the token-name grammar) is a `400`.

The SDK's `InsightsFilters` and `MonitoringEventFilters` take `producer`, and
the Monitoring view lists producer agents in a separate "External producers"
group, outside Station's agent list and count.

The ingest receiver records no tool outcome for producer rows, so a producer
cannot report tool errors in any case. Re-creating a revoked token under the same name reuses that
namespace, so the new token's rows group with the old one's.

The station-control `read_monitoring_events` tool puts
`station.external_producer_notice` first on every producer row and once at
the top of its result when any are present. The Monitoring view names the
producer on each such row. Other readers (the CLI, the SDK, raw
`/monitoring/events` and its SSE stream) receive `station.telemetry.producer`
on those rows but no notice text.

A request counts as from this machine when it arrives on a loopback socket
with a loopback `Host`, carries no forwarding or Tailscale headers and has no
verified ingress identity, or when Station's UI proxy relays a loopback
client that addressed a loopback host. The UI proxy forwards these `POST`s
(it does not forward a `GET` to `/v1`), so a producer may use either the API
port or the UI port; a remote producer reaches Station through Tailscale Serve
in front of the UI port (`https://<serve-host>/v1/agent-events`).
Serve connects from loopback, but the proxy reports its forwarding headers and
the browser-visible host, so its requests are remote. A
plain SSH local forward is indistinguishable from a local sender.

### Telemetry producer management

[These routes](../../src-server/routes/telemetry-producers.ts) require
`access:manage` and refuse every caller but the Station operator
(`403 operator_required`; a device of the operator's paired with limited
access is refused too). A token made from a paired device ends with it. Responses use `{success, data}`.

| Route | Effect |
| --- | --- |
| `GET /api/telemetry-producers` | `{producers: [{name, createdAt, expiresAt, expired, allowRemote, lastUsedAt}]}` |
| `POST /api/telemetry-producers` | Body `{name, allowRemote?, expiresInDays?}`; `201` with `{producer, token}`. The token is returned only here |
| `DELETE /api/telemetry-producers/:name` | Revokes the token at once; `404 not_found` for an unknown name |

Names are 1–63 characters of `a-z`, `0-9`, `.`, `_` and `-`, starting with a
letter or digit. `expiresInDays` is a whole number from 1 to 3650, or absent
for no expiry. At most 32 producers exist at once; creating another, or reusing
a name, answers `409` (`producer_limit_reached`, `producer_exists`). Station
records the creating principal as the token's owner and stores only a SHA-256
hash of each token in
`<home>/security/telemetry-producers.json` (mode `0600`). An expired token stays
listed, as `expired`, until it is revoked.

---

## Agent Invocation

These [routes](../../src-server/routes/agents/invoke.ts) execute against Station's
active managed Agent map. An external-engine Agent being listed in the catalog
does not make it callable through this map; use orchestration for its lifecycle. On a
machine whose [managed policy](../guides/managed-policy.md#engines) does not
allow `station-agent`, `/agents/:slug/invoke`, `/agents/:slug/invoke/stream`
and `/invoke` answer `403` with `code: "managed-policy-engine-refused"` before
a run is recorded.
The [request schemas](../../src-server/routes/schemas/schema-definitions/runtime.ts)
distinguish `input` on named invoke from `prompt` on global/legacy stream invoke.

<a id="silent-invocation-no-memory"></a>

### Named Invocation

```http
POST /agents/:slug/invoke
```

```json
{ "input": "Summarize the supplied text: ...", "tools": [] }
```

Optional fields are `model`, `tools`, and `schema`. `silent` is not an admitted
control. The [owner](../../src-server/routes/agents/invoke-agent.ts) calls the
existing Agent's `generateText`; the route does not itself guarantee that the
Agent's memory implementation is disabled. A supplied tool list filters the
Agent's loaded tools by runtime name; it does not load a new integration.

The JSON response contains `success`, `response`, `usage`, `runId`, and any
returned steps/tool calls/tool results/reasoning. With `schema`, the route adds a
JSON instruction to the prompt and tries `JSON.parse` on the result. It does
not validate the parsed object against that schema; a parse failure leaves the
original text in `response`.

The durable native-invocation record is separate from a conversation transcript.
An indeterminate or partially completed invocation returns a coded 409 with run
identity; observe that run before retrying. Unavailable record storage returns
503. A 2xx response is not a claim that a caller's requested JSON shape was
validated.

### Raw Tool Call (No LLM)

```http
POST /agents/:slug/tools/:toolName
```

The body is the tool's arguments. The
[tool owner](../../src-server/routes/agents/invoke-agent.ts) resolves an existing
loaded tool, executes it under the captured runtime configuration, and returns
`{success: true, response, metadata: {toolDuration, totalDuration}}`. Durations
are rounded milliseconds. MCP text content may be JSON-decoded by the result
unwrapper. Tool errors, including station-control failure envelopes, are checked
before success is returned. Unknown Agent/tool identities return 404.

Station's own station-control tools run here, and in the invoke endpoints and a
client's direct `POST /api/agents/:slug/chat`, as the principal Station resolved
for the request: each request gets its own in-process `bound` caller, retired
when the response ends
([request runs](../../src-server/runtime/routes/request-station-control.ts)).
A request with no resolvable principal gets no caller, and its station-control
calls are refused with `station_control_caller_required`.

### Streaming Invocation

```http
POST /agents/:slug/invoke/stream
```

Despite the retained path name, this handler currently returns **buffered JSON,
not SSE**. Its body uses `prompt`, optional `model`, `tools`, `maxSteps`, and
`schema`:

```json
{ "prompt": "Summarize the supplied text: ...", "tools": [], "maxSteps": 5 }
```

For VoltAgent, an authored Agent cap bounds this invocation even when the
request gives a higher `maxSteps`. If the request omits `maxSteps`, this route
uses the Agent's cap or 200 steps when the Agent has no cap. Strands uses its
own limits.

With an explicit tools array, it builds a temporary Agent with the selected
loaded tools. With a schema on that branch, it asks for JSON and parses the
text; this is not JSON Schema validation. Without a tools array it calls the
existing Agent's `generateObject` or `generateText`. Both branches return
`{success: true, response, usage, runId}`. Schema behavior therefore depends on
the branch and framework, rather than a universal validated-output guarantee.
See [Custom Chat Stream](#custom-chat-stream) and orchestration for actual chat
streaming.

---

## Attachments

### Get Attachment Bytes
```http
GET /api/attachments/:ref
```

The bytes behind an attachment a transcript is showing, where `:ref` is the
`sha256-<64 hex>` content reference persisted on the turn's `attachments`
(see [attachment storage](config.md#chat-attachments)). The route requires the
`orchestration:read` pairing tier.

The response deliberately **does not name the image's type**: the store is
addressed by bytes alone and holds no MIME type, and two attachments with
different declared names can share one digest. The declared type lives on the
attachment metadata in the event, and the client applies it when it builds the
Blob. The response uses `application/octet-stream` and `nosniff` to request
inert handling rather than serve the caller-supplied MIME type as active content.

| status | meaning |
|---|---|
| `200` | `application/octet-stream`, `ETag: "<ref>"`, `Cache-Control: private, no-cache`, `Vary: Authorization, Cookie`, plus `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox`, `Cross-Origin-Resource-Policy: same-origin` |
| `304` | `If-None-Match` names this `ETag`: an empty body with the same `ETag`, `Cache-Control` and `Vary`, sent only after the checks behind `200` pass |
| `400` | `:ref` is not a `sha256-<64 lowercase hex>` reference — refused before it reaches any path |
| `404` | no readable binding for this caller, or bytes absent/reclaimed. The response does not reveal which case applies; the transcript keeps its attachment chip without a preview |

Every fetch reauthorizes a readable conversation binding; knowing the digest
is insufficient. A revalidation is answered `304` only after that
authorization and after the bytes are found, so a stored copy is confirmed only
to a caller who may read it now; a stranger or reclaimed bytes still receive
`404`. See the [handler](../../src-server/routes/orchestration/attachments.ts),
[preview consumer](../../src-ui/src/components/chat/FilePartPreview.tsx), and
[retry recovery](../../src-ui/src/components/chat-dock/retry-attachments.ts).

---

## Model Capabilities

### Get Model Capabilities

`GET /api/models/capabilities` is the Bedrock-only capability projection described
under [Standalone Model Capability Routes](#standalone-model-capability-routes).
An absent model row is unknown; it does not show that a Claude Code, Codex, ACP,
or Ollama model rejects an attachment. The current
[UI helper](../../src-ui/src/contexts/ModelCapabilitiesContext.tsx) preserves an
unknown result for an unmatched model.

---

## Error Handling

There is no universal response envelope across these retained route families.
Many handlers return `{success: true, data}`, invocation returns `response`,
some provider-facing reads return plain objects, and fleet routes use
`manifest`/`completion`/`refusal`. Read each family's contract.

The [runtime error boundary](../../src-server/runtime/bootstrap/runtime-http.ts)
returns unexpected failures as a generic 500 with
`{success: false, error: {code: "internal_error", correlationId}}`. When the
cause is a full disk or a used-up disk quota, it answers 507 with the code
`storage_full` instead. A typed
`RouteError` keeps its status and bounded message, with optional `code`,
`details`, and a correlation ID. Legacy handlers that catch errors locally can
still return a string `error`; a message substring is not a universal API error
code. Authentication, origin, scope, membership, and operation-specific refusals
also have their own shapes.

Every JSON response the runtime writes itself, success or refusal, carries the
response header `x-station-envelope: 1`
(`STATION_ENVELOPE_HEADER` in `@kontourai/station-contracts/http`), and CORS
exposes it. Because there is no universal envelope, a reverse proxy or gateway
can answer with JSON in a Station shape; the header is how a client tells
Station's own answer from one written in between. The header is set by
[one middleware](../../src-server/runtime/bootstrap/runtime-http.ts) around
every handler. The refusals Station writes outside that app set it
themselves: the [virtual application ingress](../../src-server/services/connections/virtual-application.ts)
(its admission refusals, and the 502 that replaces an app answer which tried
to set a cookie) and the self-hosted broker's
[gated application](../../src-server/runtime/bootstrap/self-hosted-broker-pion-runtime.ts)
(retired trust, forbidden origin). It
describes one hop: a response relayed from another Station through
`fetchRemoteStation` leaves without it. Non-JSON bodies (event streams, files,
plain text) do not carry it. A Station older than the header never sends it,
so its absence proves nothing about such a Station.

The SDK treats a missing header as "not Station's answer" only for an origin
that has already sent it, and forgets an origin when its credential changes
or the client switches Station. One case it cannot tell apart: Stations of
different versions behind one origin (a rolling deploy, or a downgrade). Until
the origin is forgotten, the older Station's refusals read as an
intermediary's, so a queued chat message is retried instead of dropped and may
be refused again on each retry until a reload. That fails toward retrying,
never toward dropping a message.

Clients must check HTTP status and the family's body/stream result. Treat 202
as acceptance with pending work when the response says so, 409 indeterminate
receipts as requiring observation, and a failed health result as different
from a failed HTTP request. Never retry a mutation solely because its response
was lost.

### A refusal that stored nothing

A write that refuses before it stores or starts anything can say so with
`persisted: false`, whatever its status. A client may then tell the person that
nothing changed, and may offer to try again. Without the field nothing is
promised: the write may have happened, so read the record instead. Besides the
routes that name it in their own section, these answer this way:

- `POST /api/registry/plugins/install` and `DELETE /api/registry/plugins/:id`
- `POST /api/media-tools/download`
- `POST /api/tool-library/attachments`
- `PUT /api/project-contributions/capacity`
- `POST /integrations/:id/reconnect` and `POST /integrations/:id/enabled`
- `POST /api/projects/:slug/layouts/apply`
- `POST /api/connections/agent/:id/credential-recovery/profiles/:ref/apply`

A failure after the first write, a failed cleanup or activation, and a partial
result never carry it. If the same request is sent twice, a refusal of the
second says nothing about the first.

## Frontend Usage Summary

The current public entry point is the [SDK reference](sdk.md). Its source routes
lead from query hooks and clients to their handlers; the former Context-name
inventory here no longer described current consumers.

- [SDK client](../../packages/sdk/src/client/index.ts): instance-scoped HTTP APIs.
- [SDK query domains](../../packages/sdk/src/queries.ts): cache keys and query/mutation hooks.
- [API-base provider](../../src-ui/src/contexts/ApiBaseContext.tsx): selected Station and transport binding.
- [Chat dock](../../src-ui/src/components/chat-dock/ChatDock.tsx): current orchestration-based chat consumer.

The legacy imperative SDK functions and direct `fetch` callers do not all share
the instance client's error/transport behavior. Their individual reference
entries describe those limits.

---

## Auth & Users

These [provider-backed routes](../../src-server/routes/system/auth.ts) are
mounted under `/api/auth` and `/api/users`. Provider authentication status and
user-directory identity are separate from the HTTP request's paired/account
principal and route authority.

### Get Auth Status

`GET /api/auth/status` combines the configured auth provider's status with
`user` from the user-identity provider. The identity is process-cached and may
be enriched asynchronously; this is not the request-authority observation API.
For that distinction see [the SDK authority reader](sdk.md).

It grants nothing. An app that has not answered within a second is reported as
`status: "checking"`, and after ten seconds as `"no-answer"`, with its name in
`provider` and `user: null`. The next read asks it again. `mayAskAgain` is there
for the person who runs this Station. Who the person is has the same limit: `user`
is `null` until that provider has answered, also when it failed, and the sign-in's own
answer stands.

### Renew Credentials

`POST /api/auth/renew` calls the configured provider's `renew()` and returns its
result. A thrown renewal error returns `{success: false, error}` with 500.
It is not a generic paired-device credential rotation endpoint.

### Terminal Auth Renew

`POST /api/auth/terminal` calls the same provider renewal method and returns the
same provider-defined result shape.

### Get Badge Photo

`GET /api/auth/badge-photo/:id` returns JPEG bytes when the auth provider has a
photo. The handler sets `Cache-Control: public, max-age=86400`. Missing support
or bytes returns 404; a provider fetch failure returns 502.

### Search Users

`GET /api/users/search?q=<query>` returns the directory provider's result array.
An empty query or a successful search with no matches returns `[]` with HTTP
200. An unavailable provider returns HTTP 503 with `success: false`, code
`user_directory_unavailable`, and a correlation ID. Station keeps the provider
failure in its server log.

### Lookup User by Alias

`GET /api/users/:alias` returns the directory provider's result. A thrown lookup
failure returns 404 with `{alias, name: alias, error}`; its message is the
formatted failure, not necessarily the literal `User not found`.

## Managed policy

### Get the loaded managed policy

`GET /api/settings/managed-policy`
([route](../../src-server/routes/system/managed-policy-routes.ts)) reports the
[managed policy](../guides/managed-policy.md) this server loaded at startup.
It needs the same credential as `GET /api/settings/registry` and is fixed for
the process lifetime. Without a policy:

```json
{ "success": true, "data": { "state": "none" } }
```

With one:

```json
{
  "success": true,
  "data": {
    "state": "loaded",
    "source": { "kind": "file", "location": "/etc/station/policy.json" },
    "digest": "sha256:<64 hex>",
    "summary": {
      "organization": "Example Corp",
      "supportUrl": "https://help.example.com/station",
      "lockedSettings": [],
      "limits": { "maxApprovalMode": "auto" }
    }
  }
}
```

`source.kind` is `file`, or `test-override` for an isolated test instance. The
summary never contains a setting value. `limits` holds `maxApprovalMode`
(`ask`, `auto` or `never`) when the policy sets the
[approval-mode ceiling](../guides/managed-policy.md#approval-mode-ceiling). A policy with `limits.updates` reports
`"limits": {"updates": {"mode": "auto" | "off", "mirror": <boolean>,
"allowNightly": <boolean>}}`; `mirror` says a feed is set, and the feed URL
itself is never returned. The
[capability switches](../guides/managed-policy.md#capability-switches) appear
as set (`"telemetry": false`, `"webhookAutomations": false`, and
`"registries"` with its `allowedUrls` and switches). A policy that sets
`limits.engines` (#4520) adds `summary.engines`, which names the allowed
engines (`null` for all), whether ACP registry agents may run, and each pinned
engine's `locked`, pinned `fields` and `environmentNames`, never a launch
value; `summary.limits` then omits `engines`. Routes refuse an engine the
policy does not allow with `403` and code `managed-policy-engine-refused`.
There is no error state: a server that
cannot load its policy does not start. Older servers answer 404, which
`station policy show` reports as a server too old to report a policy, and
which the UI reads as no policy.

### Refusals by the approval-mode ceiling

Under a ceiling, a request that picks an approval mode above it, or changes
this Station's default to one, is refused before it has any effect:

```json
{
  "success": false,
  "code": "managed-policy-approval-ceiling",
  "error": "Example Corp's policy manages approval modes: the broadest allowed is Auto. For help, visit https://help.example.com/station"
}
```

with status `403`. That covers `POST /api/orchestration/commands`
(`setApprovalMode`), a `setApprovalMode` carried on `/chat`,
`/chat/:id/continue` or a handoff, `PUT /config/app`
(`defaultApprovalMode`), any explicit full-access default written to a
project or Agent, adding a plugin Agent's tool grant, and a known ACP
full-access `mode` on a request's options. A mode carried on a request's
options as a default (`approvalMode`, `never` included) is lowered to the
ceiling, not refused. A turn on a chat whose recorded pick is above the ceiling is refused with the
same `code` and message as a turn refusal (`permission_denied`).

`summary.limits` carries `clients` when the policy sets it, for example
`{ "clients": ["desktop", "local-browser"] }`. Without `remote` in that list
(#4519), pairing offers and access requests answer `403` with
`{ "error": "managed-policy-remote-clients" }` (a pairing code finds no
offer to match); relay setup
approvals and invitations answer `403` with that `code` and the policy's
sentence as `message`; turning on `lanDiscoveryEnabled` or
`lanListenerEnabled` through `PUT /config/app` answers `403` with that `code`; and credentials of devices
paired earlier answer as unknown. `GET /api/pairing/devices` still lists
those devices, each with `suspended: { "by": "managed-policy",
"organization": "<organization>" }` beside an unchanged `revocation`, and
the Discord integration status reports `unavailable` with the policy's
sentence. See
[Network exposure](../guides/managed-policy.md#network-exposure).

## Branding

### Get Branding Config

`GET /api/branding` reads the active
[branding provider](../../src-server/routes/system/branding.ts):

```json
{
  "success": true,
  "data": { "name": "Station", "logo": null, "theme": null, "welcomeMessage": null }
}
```

The name is provider-supplied. An absent optional logo/theme/welcome method
produces `null`; other returned values belong to the provider contract.

`theme` is the white-label override surface: flat `--k-*` keys that are
expanded into both modes, and optional `dark` / `light` objects that override
per mode. The route passes it through unvalidated. The
[UI validation](../../src-ui/src/lib/branding-theme.ts) applies it only if
every key is one of `--k-brand`, `--k-brand-contrast`, `--k-action`,
`--k-action-contrast` or `--k-focus`, every value is `#rgb`/`#rrggbb`, and
every check from the "White-label overrides" section in
[`@kontourai/ui`'s DESIGN.md](https://github.com/kontourai/ui/blob/main/DESIGN.md#white-label-overrides)
(the package's `validateBrandOverride`) and Station's stricter text checks
pass in both modes; otherwise it applies none of it and keeps the default.
Under a named color theme an accepted override is rated again on that theme's
surfaces, and a failing slot group falls back to the theme's value
([decision](../decisions/user-color-themes.md)).
The rules and a worked provider are in
[examples/custom-branding](../../examples/custom-branding/README.md).

## Events (SSE)

### Subscribe to Real-Time Events

```http
GET /events
```

The [event relay](../../src-server/routes/orchestration/events.ts) subscribes to
the server event bus. It sends the current ACP status only to the owner's
streams, then drains events queued during that initial read. Members do
not receive the owner's engine, Agent or update events, or commands to
navigate the owner's tabs. The relay sends a named `ping` every 30 seconds.
This is a live connection-state/cache-invalidation stream, not durable Session
history replay with a resume cursor.
The browser can instead receive these events on its orchestration stream when
its current authority’s boot payload advertises `sharedRealtime: true` and the
stream acknowledges that request. Older hosts and missing acknowledgements use
this legacy route alongside orchestration. General frames have no replay ID;
authorization and presence lifecycle still apply independently. See the
[Session API](session-api.md#live-sse-feed-get-events) for negotiation and recovery.

Only events admitted by the broadcast-safety policy or the relevant scoped
notification, approval, plugin, draft, navigation, and answer-evidence gate are
relayed. A listener does not receive every internal event. The stream checks the caller's
identity and access before delivery. A change ends the stream. When an
account provider cannot recheck a live sign-in, Station ends the stream
within five minutes. The final `station:reconnect` frame gives the delay
in `afterMs` for a fresh connection. Disconnect cleanup releases the
listener's lease and subscription. See [server event keys](../../packages/contracts/src/runtime-events.ts)
for the payload vocabulary.

## File System

### Browse Directories

```http
GET /api/fs/browse?path=~
```

The [directory picker handler](../../src-server/routes/projects/fs.ts) lists
directories, not regular files. `path` defaults to `~` and is resolved on the
server's platform. On Windows, the server-emitted `\\` navigation level lists
present drive roots.

```json
{
  "success": true,
  "data": {
    "path": "/path/to/projects",
    "parent": "/path/to",
    "selectable": true,
    "entries": [
      { "name": "Documents", "path": "/path/to/projects/Documents", "isDirectory": true }
    ]
  }
}
```

`parent` is server-derived; `null` marks the top. `label` can name a navigation
level (Windows uses `This PC`). `selectable: false` identifies a navigation-only
level. Entry paths use the server platform's separators. Non-dot directories
sort before dot directories, alphabetically within each group.

For the Station operator only (the authority New Project's own form needs), an
entry also carries `isGitRepository`. The owner is the operator in person and,
on a personal Station, one of the owner's own paired devices that qualifies for
owner-device standing. A read-only device credential, a device tied to another
person, a delegation, an agent's call (even on the owner's credential) and
Station's internal principal are not the owner and get the listing exactly as
above, with no Git fact about any folder.

The flag is a structural screen, not a promise that Git will work in the folder:

- It is `true` when the folder's `.git` is a real directory holding `HEAD`, or a
  worktree's `.git` file that is exactly `gitdir: <path>` on one line followed
  only by line endings (as Git reads it, at most 4 KiB) and the path names an
  existing directory holding `HEAD`. It is `false` when it is not, and absent for
  the folders past the first 500 of a wide listing (not known, which is not "not a
  repository").
- A worktree's gitdir legitimately lies outside the listed folder, so the path is
  followed wherever it points, relative to the folder or absolute. The path is
  screened as text before any lookup: a network or device path (UNC, `\\?\`,
  `\\.\`, an automount root) is never looked up, and on Windows neither is a path
  with a component ending in a space or dot, which Git rejects. The bytes are
  decoded as UTF-8 and kept exactly, with no trimming.
- Once the path passes, the operating system resolves it as Git would: symlinks
  and Windows junctions along the path are followed, and nothing walks them to
  check where they lead. A pointer through a link can report a gitdir reachable
  only through that link.
- The check reads the file it opened, not the one it first looked at. The handle
  must be a regular file of at most 4 KiB and the same file `lstat` saw a moment
  earlier, compared by device and file id (exact, not rounded to a JavaScript
  number), so a file swapped in between reads as "not a repository". On POSIX the
  marker is opened without following a symlink and without blocking, so a link or
  a FIFO swapped in cannot be read or stall the listing. Windows has neither
  open flag, so there the identity comparison is the guard: a link swapped in is
  refused only because it resolves to a different file than the one `lstat` saw.
- What it checks is structure, nothing more: a `.git` directory or pointer target
  that holds a `HEAD` entry of regular-file type. It does not run Git, read
  `HEAD`'s contents or look at the repository's configuration, so a folder it
  marks can still be one Git refuses to use.

| Status | Error | Cause |
| --- | --- | --- |
| 404 | `Folder not found` | Missing path |
| 403 | `Permission denied reading this folder` | Filesystem access denied |
| 400 | `That path is a file, not a directory` | Non-directory path |
| 400 | `Folder path is too long` | Filesystem path-length refusal |
| 400 | `Folder path is not valid` | Invalid path argument, such as a NUL byte |
| 500 | `Folder could not be read` | Other read failure; detail remains in server logs |

These error bodies use `{success: false, error}` and do not echo the requested
path. The API's authentication and operation authority still apply.

## Insights

### Get Usage Insights

```http
GET /api/insights?days=14
```

The [insights owner](../../src-server/routes/operations/insights.ts) streams
monitoring NDJSON files and returns `{success: true, data}`. `data` contains
`toolUsage`, a 24-bucket `hourlyActivity` array, `agentUsage`, `modelUsage`,
`totalChats`, `totalToolCalls`, `totalErrors`, `totalOutcomeUnknown`,
`totalUnresolved`, `days`, and typed `coverage` from the
[Insights contract](../../packages/contracts/src/insights.ts).

- `days` defaults to 14 and must be an integer from 1 through 365; invalid
  windows return 400.
- Rows count for the request's principal and, for the operator in a personal
  Station, earlier rows from devices Station identifies as the operator's
  own. Approval alone does not make a member's device the operator's.
  A person reads their own. Rows from outside that account, and rows with no
  owner, never count. The session read check still applies to session-bearing
  rows, and producer rows stay readable only by the token's owner.
- `agent`, `tool`, and `engine` are exact filters. Engine reads
  `gen_ai.provider.name`; an event without that field does not match.
- Rows from external telemetry producers never count toward these figures;
  they are summarized in `producerActivity`, and `producer=<token name>`
  scopes the whole response to one producer (see
  [Telemetry ingest](#telemetry-ingest)).
- A positive `limit` retains the top buckets (cap 500); it does not cap the
  scanned events or recompute totals from just the displayed buckets.
- Applied filters/limit are echoed in `data.applied`. Hours use the server's
  local time. Health probes are excluded.

Chat counts deduplicate observed trace IDs, with a separate count for completed
`no-session` events. Tool calls count start records; errors, unresolved outcomes,
and unknown outcomes count end records. They are not a guaranteed joined
population: a retained end record can have no matching retained start.
`agentUsage` entries carry only `chats`. The route measures no per-Agent token
figure. Older Stations sent an unmeasured `agentUsage.tokens: 0`, which is not
token usage.

Filtering applies before aggregation. A tool filter excludes ordinary chat
records, so chat/model aggregates normally disappear. The current
[Agent-complete emitter](../../src-server/monitoring/emitter.ts) carries model
but no provider, so its model counts disappear under an engine filter; this is
a producer limitation, not evidence that the engine used no model. The route
also accepts other persisted event producers, so it cannot promise this absence
for every possible record.

`coverage.state` is `complete` for a clean retained scan, `partial` when readable
rows coexist with malformed rows, invalid timestamps, or unreadable files, and
`unknown` when history is missing or no row could be measured in an impaired
scan. An unreadable directory returns a generic 503 instead of successful zeros.
`coverage.scope` is `retained-monitoring`; `evaluatedAt` timestamps the scan and
`issues` names bounded failure categories without file paths, contents or other
users' counts. A clean scan does not prove lifetime or requested-window retention,
producer delivery, provider reporting, or inclusion of clock-skewed OTLP rows at
file-day boundaries. Missing coverage from an older server means unknown integrity.

The dashboard keeps partial totals with an explicit warning, hides totals for
unknown scans, and hides cached totals after a failed refresh. `(unnamed)` is the
bucket for a missing tool name and remains distinct from a literal `unknown`.

### The rows behind the rollup

Use the historical branch of [GET /monitoring/events](#getstream-events-sse)
with `start` or `end` and the desired dimensions. It applies the existing user
and Session/tenant visibility checks and supports bounded tail reads; the
`read_monitoring_events` MCP tool uses that route too. These are monitoring
records, not the server log lines returned by `read_logs`.

---

## Standalone Model Capability Routes

The [standalone owner](../../src-server/routes/connections/models.ts) is distinct
from the shared `/bedrock` catalog. Do not assume it has the same pagination,
cache, selector resolution, pricing normalization, or failure contract.

### Get Model Capabilities

```http
GET /api/models/capabilities
```

The handler calls Bedrock `ListFoundationModels`, keeps ACTIVE/LEGACY rows, and
maps input/output modalities to `supportsImages`, `supportsVideo`,
`supportsAudio`, and streaming/lifecycle fields. `GET /api/models` returns the
same rows as Bedrock sent them; both read one answer, kept for an hour for this
region and connection. Region uses current app config before `AWS_REGION` and the
default; the runtime supplies Bedrock auth separately.

Without an enabled Bedrock connection these routes don't contact AWS or look for
credentials. They answer 200 with `data: []`, a `warning`, and here
`complete: false`.

```json
{ "success": true, "source": "bedrock", "complete": true, "data": [] }
```

`complete: true` means this Bedrock catalog fetch succeeded, including a cached
successful fetch. It is not a cross-provider catalog or proof of live model
execution. Credential-classified failures return 200 with `data: []`,
`complete: false`, and an AWS-credentials warning, remembered for five minutes or
until the connection is changed or checked. Other failures return 500.
Never interpret a missing row as unsupported merely because `complete` is true.

The current image-support UI helper matches IDs directly or by suffix and
returns `unknown` when no row matches. For a matched row it treats any of the
image/video/audio flags as `yes`; otherwise a nonempty modality list produces
`no`, and an absent/empty list remains `unknown`. That is the helper's current
attachment-support interpretation, not a promise that every provider accepts
all attachment media.

### Get Model Pricing (Standalone Route)

`GET /api/models/pricing/:modelId?region=us-east-1` returns
`{success: true, data: {modelId, region, inputTokenPrice, outputTokenPrice, currency}}`.
The region defaults through current app config, environment, and `us-east-1`.

Without an enabled Bedrock connection this handler doesn't contact AWS: it
answers 200 with both prices `null` and a `warning`. Otherwise it makes one AWS
Pricing `GetProducts` request with `MaxResults: 100`, then matches model-name text and reads the first price dimension in each
matching item. It does not follow pagination or normalize the unit; unmatched
input/output values remain null. It is not an exhaustive price quote or the
same implementation as `/bedrock/pricing`.

---

## Plugins

[Plugin route composition](../../src-server/routes/plugins/plugins.ts) mounts
these handlers under `/api/plugins`. Installation, visibility, permissions,
selected code, retained data, and runtime activation have separate owners.
The [Agent Plugins reference](agent-plugins.md) covers the package format;
[installation lifecycle](../design/plugin-installation-lifecycle.md) covers
retained generations and recovery.

### List Installed Plugins

`GET /api/plugins` returns `{plugins}` after projecting the installed inventory
for the calling principal. Each ready row carries `installAttribution`:
`{scope: {kind: 'station', id: 'station'}, installedBy, installedAt}`, where
`installedBy` is the installing principal's id, or `null` for an installation
that predates the record. The instance operator sees the installed set;
other principals see its intersection with their visibility grants. An unresolved
principal returns 400; unreadable visibility, grants, or installation inventory
returns 503 instead of an empty success.

Rows include manifest metadata, `installationReadiness`, bundle/settings
availability, git observations when readable, and permission state. Rejected
installed entries can still appear with their rejection. `hasBundle` and a
listed provider declaration are not proof that its runtime contribution is
active. The [list handler](../../src-server/routes/plugins/plugin-install-routes.ts)
shows the complete current projection.

A row can also carry `app`, the same `RegistryAppFacts` Apps › Discover reads
for a catalogue entry (tab names, panes, where it can open, what it brings),
derived from the installed manifest and layouts, and `capabilities`, the
manifest's declared capabilities (#5462). Each is absent when the manifest
declares none or Station could not read it; an older host sends neither, and a
client treats the absent field as unknown, so neither needs a capability flag.

Each valid row also carries `registryTrust`, read from the selected
generation's activation plan: `{state: "verified", revision, receipt}` with the
persisted `RegistryAcquisitionReceipt` (registry entry, registry key digest,
package and claim digests, signer key ID and SPKI fingerprint or `null` for an
unsigned package an optional-signature profile accepted, and policy scope,
epoch and fingerprint) and the consent pin; `{state: "none"}` when no verified
claim exists; or `{state: "unavailable"}` when the persisted receipt cannot be
read. It is the receipt recorded at verification, not a fresh check, and no
state comes from package-authored metadata.

A row whose `installationReadiness.state` is `ready` also carries `commands`
(the validated command declarations, possibly empty) and an opaque
`installationGeneration`. A plugin command request echoes that generation; it
identifies the exact installed content and grants nothing. A pending or
unavailable installation omits both fields. When the manifest's command
declarations failed validation, `commands` is empty and
`commandsRejected: { reason }` says why; the plugin itself still loads.

### Discover Plugin Operational Contributions

`GET /api/plugins/operational-contributions` requires the Station operator
acting as a person. A successful response has `success: true` and the
`PluginOperationalContributionCatalog` fields `automationTriggers` and
`standingAgentTemplates`. Each row identifies its owning `pluginId` and
local declaration `id`. The route sends `Cache-Control: no-store` and checks
current installation, validation, and digest-bound grants on each request.
Grant data that cannot be read returns 503. Discovery carries no
execution authority. See [operational source declarations](../guides/plugins.md#operational-source-declarations).

### Plugin Command Effects

```http
POST /api/plugins/:name/command-effects
POST /api/plugins/command-effects/settlements
GET  /api/plugins/command-effects/withdrawals
GET  /api/plugins/command-effects/withdrawals/:id
POST /api/plugins/command-effects/withdrawals/:id/resolve
GET  /api/plugins/command-effects/uncaptured
POST /api/plugins/command-effects/effects/:effectId/abandon
```

A plugin command row in the palette grants nothing. Before a browser document
applies an argument-free `navigate` or `seed-composer` command it asks Station
to admit the effect. The
[command effect routes](../../src-server/routes/plugins/plugin-command-effect-routes.ts)
and [effect ledger](../../src-server/services/plugins/plugin-command-effects.ts)
own these results:

A `navigate` effect follows the built-in palette's destination behavior. A
region-surface destination (`home` or `activity`) opens as its `main` page
through the RegionModel; this is a synchronous action and does not enter
`navigate()`'s asynchronous guard flow. Route destinations use the ordinary
navigation guard predicate before navigation; a guard that would block the
route settles the effect as `aborted` with a notice instead of opening the
asynchronous discard dialog.

```json
{
  "documentId": "document-4f2c9a",
  "documentKey": "<random per-document secret, 32-256 base64url characters>",
  "requestId": "request-0001",
  "issuedAt": 1789600000000,
  "installationGeneration": "<from GET /api/plugins>",
  "commandId": "my-plugin.open-plugins",
  "target": { "kind": "destination", "destinationId": "plugins" },
  "context": { "projectSlug": "demo" }
}
```

`200` returns `{ "success": true, "receipt": { effectId, requestId, pluginId,
commandId, installationGeneration, effect } }`, where `effect` is what Station read from
the installed declaration (`navigate` with a destination id, or
`seed-composer` with a session id and text).

- **Identity.** Admission is idempotent on `documentId` + `requestId` within
  the caller's principal and `documentKey`; another principal or document key
  never collides with it.
- **Request window.** `issuedAt` is the document's clock in epoch
  milliseconds. A request more than five minutes from Station's clock, in
  either direction, is refused with `request-expired`.
- **Visibility.** A plugin the caller cannot see answers exactly as an absent
  one (`404`).
- **Person only.** Admission uses the
  [person-approval predicate](../../src-server/routes/plugins/plugin-person-approval.ts):
  internal agent tools and unconfirmed person-device callers receive `403`
  with `code: "person-approval-required"`. An unresolved principal returns `400`.
- **Requirements.** `active-chat` and `session` are satisfied only by a session
  the caller can read (the same predicate every session read uses); one it
  cannot read is `requirement-not-satisfied`, exactly like one that does not
  exist. `project` requires the caller's Project read authority. `task` must
  belong to a readable Project and, when supplied, match `projectSlug`.
  An unreadable or missing Project or Task is `requirement-not-satisfied`;
  an unavailable authority check returns `unavailable`.
- **Refusals.** `409` with a `reason`: `request-expired`,
  `generation-changed`, `command-not-declared`, `command-not-executable`,
  `target-mismatch`, `requirement-not-satisfied`, `permission-unavailable`,
  `capacity`, `cancelled`, or `request-conflict`. `400` is `invalid-request`;
  `503` (`unavailable`) means the ledger, grants, plugin visibility or a
  requirement check could not be read, or the admission's audit event could
  not be published.
- **Capacity.** At most 16 outstanding effects per principal, 8 per plugin and
  64 in total. A full bound refuses new admissions with `capacity`; it never
  evicts an outstanding effect.
- **Hosted deployments** refuse every route here with `403`.

The document reports how it ended each effect with
`POST /api/plugins/command-effects/settlements` and
`{ documentId, documentKey, items }`, where `items` holds 1 to 16
`{ requestId, effectId?, outcome }` entries with distinct `requestId`s and
`outcome` is `applied`, `aborted`, `cancelled` or `abandoned`. A malformed
body returns `400`. Per-item results:

| Status | Meaning |
| --- | --- |
| `settled` | This item recorded the effect's first terminal state. |
| `already-settled` | The same outcome was already recorded. |
| `cancel-recorded` | No admission exists yet (a `cancelled` without `effectId`); a later admission of that request is refused. |
| `cancel-refused` | No admission exists and this document's cancels are at capacity. Nothing was recorded; retry once the admission lands. |
| `recorded-late` | The operator already closed the effect; the first such report is recorded and audited as late, never applied. |
| `conflict` | A different terminal outcome was already recorded. Any conflict makes the response `409`. |
| `not-found` | No effect for this principal, document key, document and request, or the `effectId` does not match. |

A recorded cancel is kept for ten minutes (twice the request window): after
that no admission it could match can still be accepted. At most 16 cancels per
principal and document key, 64 per principal and 256 in total are kept; a new
cancel past a bound is refused rather than displacing one.

#### Withdrawal on lifecycle changes

Removing, updating or installing over a plugin (through `/api/plugins`,
`/api/registry/plugins`, or a plugin-backed `DELETE /api/registry/agents/:id`
or `DELETE /api/registry/layouts/:id`), and withdrawing `plugin.server` from it
(revocation, a grant or host approval against changed content), capture the
plugin's outstanding effects. The change commits at once and is never refused
or rolled back because of command effects.

- When the change captured something, the response carries
  `commandEffects: { withdrawalId, status, outstanding }`, and
  `dependencyCommandEffects` lists the same summary for dependencies the change
  removed. After releasing its locks the route waits up to two seconds for
  settlements; a response that would otherwise be `200` is `202` if any
  captured effect is still outstanding then.
- **One open withdrawal per plugin.** A later change to a plugin whose
  withdrawal is still open joins it: its newly captured effects and its cause
  are added and the same `withdrawalId` is answered. A completed or closed
  withdrawal is never reopened; a later capture starts a new one.
- When the withdrawal could not be recorded (the ledger cannot be read or
  written), the change still commits and the response is `202` with
  `commandEffectsUnavailable: true` and no summary. That is never completion.
- `status` is `completed` (every captured effect settled with document or
  Station proof), `winding-down` (effects outstanding, newest capture younger
  than 60 seconds), `indeterminate` (still outstanding after 60 seconds; not
  terminal) or `closed-indeterminate` (an operator resolved this withdrawal and
  accepted that its outstanding effects' outcomes are unknown; never a
  completed state, and a later document report is still recorded as late).
- A host approval carries the summary in its `reconciliation` projection.
  `GET /api/plugins/host-approvals/:id` re-reads it from the ledger, and the
  reconciliation never reads `completed` while the effects are outstanding
  (`winding-down`); a closed-indeterminate withdrawal makes it `incomplete`
  with a `command-effects` failure stage, as does one that could not be
  recorded.

The operator (every other caller receives `403`) lists withdrawals — every
open one, then the 16 most recent closed ones — and reads one (at most 16
outstanding effect ids).
`POST /api/plugins/command-effects/withdrawals/:id/resolve` (person only) with
`{ "disposition": "accept-indeterminate" }` is accepted only for an
`indeterminate` withdrawal (`409` otherwise) and abandons exactly its
outstanding effects.

`GET /api/plugins/command-effects/uncaptured` lists outstanding effects no open
withdrawal captured, with `abandonable: true` once one is older than 60
seconds. `POST /api/plugins/command-effects/effects/:effectId/abandon` (person
only) abandons such an effect: `404` when it is not outstanding, `409` with `reason: "captured"`
(and its `withdrawalId`; resolve that instead) or `reason: "too-recent"`.

Admissions and settlements are also recorded as
`station.plugin-command.execution/v1` operational events carrying `effectId`,
`principalId`, `pluginId`, `installationGeneration`, `commandId`, `target` and
`outcome` (never effect content), plus `settledBy` for a settlement and
`disposition: "conflict" | "late"` for a report that did not become the
effect's state. The ledger is written first: a crash between the two can leave
a recorded admission or settlement with no event.

### Revoke Plugin Permissions

```http
DELETE /api/plugins/:name/grant
```

```json
{ "permissions": ["network.fetch"] }
```

The body names permissions to withdraw. The grant store commits withdrawal before
runtime reconciliation. Lifecycle permissions can additionally retire the
captured generation's server module, subscriptions, providers/adapters, and
engine connections. The response contains `success`, `revoked`, `granted`, and
`reconciliation`, plus [command effect withdrawal](#withdrawal-on-lifecycle-changes)
fields when revoking `plugin.server` captured outstanding effects.

`winding-down` returns 202. A terminal `completed`, `superseded`, or `incomplete`
reconciliation returns 200 unless withdrawn command effects are still
outstanding or could not be recorded, which returns 202. HTTP success alone
does not prove all cleanup completed. An unavailable grant store returns 503. The
[permission routes](../../src-server/routes/plugins/plugin-public-routes.ts)
and [reconciliation service](../../src-server/services/plugins/plugin-grant-reconciliation.ts)
own those results. Host-approval reads retain reconciliation separately from
approval status; approving consent does not erase pending cleanup.

### Plugin Visibility Directory (operator only)

`GET /api/plugins/visibility` returns `{success: true, data: {principals}}`.
Its directory comes from known device/person principals in the trusted device
registry plus the operator row; it is not an inventory of every account or
principal the application could know. A principal with any active device is not
reported revoked solely because another device was revoked.

Each row carries its recorded plugin grants and an `operator` flag. The operator's
blanket sight is derived by the visibility service, not stored as an enumerated
list of every installed plugin.

### Grant or Revoke Plugin Visibility (operator only)

```http
POST /api/plugins/visibility/grants
DELETE /api/plugins/visibility/grants
```

```json
{ "principalId": "human:tailscale-serve:sam@example.test", "plugin": "notes" }
```

`principalId` is the target, not caller authority. The
[handlers](../../src-server/routes/plugins/plugin-visibility-routes.ts) require
the resolved instance operator and validate the request. Non-operator callers
with a valid body receive 403; unresolved principals or invalid inputs receive
400. The [service](../../src-server/services/plugins/plugin-visibility-service.ts)
serializes its read/modify/write and returns the target's updated grant list as
`{success: true, data: {principalId, plugins}}`.

Visibility controls listing and composition. It does not grant a plugin runtime
permission or revoke an already granted execution capability.

### Which routes return plugin identity

The [route inventory](../../src-server/routes/plugins/plugin-identity-enumeration.ts)
and [scanner](../../scripts/plugin-identity-enumeration-scan.mjs) record three
current dispositions. The scanner is structural and has documented exclusions;
it is not proof that every possible response path was executed.

| Surface | Current disposition |
| --- | --- |
| `/api/plugins`, plugin command admission, Project Pane catalog, layout pickers, Registry layouts, Home-role candidates/holder, adding a plugin pane or layout to your apps | Projected for the calling principal |
| Project layout list/detail | Projected with retained user-record text |
| Plugin update checks/reload, command-effect withdrawal and uncaptured-effect reads, Registry plugin available/installed lists, Registry Agent/integration installed lists | Instance operator only |

[Project layout reads](../../src-server/routes/projects/projects.ts) withhold a
hidden plugin's binding, live package merge, catalog attribution, global actions,
and skills. The user's stored layout name, slug, description, or component
strings can remain; this is not a claim that the entire response contains no
plugin-authored text. Apply/from-plugin operations check visibility before
installed/enabled state.

The [Pane-reference owner](../../src-server/services/layouts/layout-pane-reference.ts)
can attach response-only `paneReferences: {unavailableTabIds}`. It names affected
stored tabs without claiming a cause, source, or remedy. Field presence matters
even when the array is empty: it indicates a withheld binding. The
[layout view](../../src-ui/src/views/layout-workspace-shape.ts) carries the verdict
to the renderer. This can conservatively mark multiple plugin-component tabs
when the record does not identify which plugin owns each component. Portable
Kit references follow their Kit lifecycle rather than a fictitious installed
plugin directory.

Plugin event frames on `/events` use the same projection; update-available lists
reach the operator only. The Home-role slot frame has a reserved name and marker
and names no installed plugin. See the [event gate](../../src-server/routes/plugins/plugin-identity-enumeration.ts)
and [relay](../../src-server/routes/orchestration/events.ts).

Addressed bundle, permission, and plugin-server routes are separate from catalog
projection. Their responses can reveal whether a guessed exact name is present;
the scanner records this as a residual limitation. Hiding a catalog entry is not
a guarantee that every addressed asset responds identically for hidden and
missing packages.

### Preview Plugin (Pre-install Validation)

```http
POST /api/plugins/preview
```

```json
{ "source": "/absolute/path/to/plugin" }
```

Alternatively send `registryId` so the host resolves the registry source and
claim. The [preview handler](../../src-server/routes/plugins/plugin-install-routes.ts)
stages source, validates it, reports components/conflicts/dependencies, and
cleans the staged directory without installing it. `valid: true` also carries
`contentDigest`, `grantRevision`, applicable `registryTrustRevision`, the
matching `registryTrust` (the verified receipt and pin, or `{state: "none"}`,
in the shape `GET /api/plugins` uses), the observed `installationRevision`, `existingDataScope`, and permission/dependency
consent information. Each inspected dependency can carry `registryTrust`
alongside its `consent.registryTrustRevision`. This displays its own receipt
and pin. Recovery previews include the same per-dependency projection from
retained verification. Older hosts can omit the receipt.
For a [no-code review](agent-plugins.md#review-copy-boundary), the optional
`inertReviewId` identifies the validated review whose Skills stay out of Agent
discovery. Clients restoring an inactive copy must check that ID against
the copy and match the staged digest. A missing ID cannot establish support.
Preview and install reject extra files or executable contributions in a review.
An update must retain its review ID. Installing an ordinary plugin in its
place requires separate removal and approval.
Changing a review reloads the Agent registry. The local plugin routes
return 409 if a turn is running when Station checks a review install,
update, recovery or removal. Wait for the turn to finish and preview the
change again. This check does not apply to withdrawing permissions.
The optional top-level `hasBundle` reports whether the staged
source already contains `dist/bundle.js`. It is not a manifest field or runtime
readiness. Installation can build client code from `manifest.entrypoint` even
when `hasBundle` is false. Where native loading consent is required and remains
off, install previews use either fact to offer a separate loading-access review;
a layout declaration alone does not require it,
because a layout can use built-in views. When an open install proposal names the
source, preview copies a local folder without its `.git` entries, refuses a local Git repository
URL, and reports `gitMetadata: "excluded"`. A folder once installed that way
stays stripped: Station records it in `plugin-source-staging.json`, so later
previews exclude its git metadata after the proposal resolves or the plugin is
uninstalled. An unreadable record fails closed.

A source-fetch refusal can be HTTP 200 with `valid: false`; inspect the body.
Invalid manifests/context or unsupported dependencies return 400; a missing
registry entry returns 404; changed registry source or trust refusal returns 409.
A trust refusal includes a closed reason such as stale review or a missing
claim. Request data cannot supply trusted signing keys or declare itself
verified. See [registry trust policy](../design/registry-trust-policy.md).

### Install Plugin

```http
POST /api/plugins/install
```

The body contains `source`, optional `skip`, and a **required** `consent` object
from the reviewed preview. Consent carries `contentDigest`, `permissions`,
`grantRevision`, applicable `registryTrustRevision`, and approved dependency IDs
and their individual approval records. `dataPolicy` and `expectedInstallation`
cover preserve/reset and the observed installed generation. Do not construct
fake revisions or reuse a preview after its source changes; use the
[SDK install flow](sdk.md).

Preview, install, recovery, update, removal, settings, overrides, permission
grants and withdrawals, and Turn off (`PUT /api/plugins/safe-mode`) are the
Station operator's: the operator in person or one of their own devices with
owner-device standing, never an agent. Any other caller gets 403 before the
plugin is read: `plugin-operator-required` for another person's device (with
or without `coding:exec`) and for the operator's own narrower-paired device,
`person-approval-required` for Station's agent tools, its internal token and
delegated Stations. The other operator-only plugin, registry, marketplace,
publish and commit/push routes hold the operator's devices to the same
standing. A member can get 403 `station_owner_only` before any of these
handlers run. That also applies to **Ask to add** from an account sign-in.
See the [plugins guide](../guides/plugins.md).

Optional `agentEngines` maps a contributed Agent's slug to the engine
connection it runs on (`null`: Station's own engine). It applies only to an
Agent the preview marked with `engine: { defaultConnectionId }`: one whose definition
names no engine and that has no engine choice recorded. Such an Agent without
an entry gets `defaultConnectionId`, the engine Station's default Agent uses;
when that is `null` it stays on Station's engine as before. A connection id
that is not an enabled engine connection returns 400 before anything is
installed. The choice is recorded like an engine picked on the Agents page, so
updates keep it. Clients send the field only when the host advertises the
`pluginAgentEngines` capability; an older host ignores it.

This route uses the [person-approval predicate](../../src-server/routes/plugins/plugin-person-approval.ts):
internal agent tools and unconfirmed person-device callers cannot install
directly. An Agent can propose work for a person to complete. Normal request
scope and other admission rules still apply.

The successful result carries plugin/tools/dependencies and permission state.
`permissions.dependencies` reports the installed transitive graph's remaining
approval needs, not merely the preview's requirements. Older responses can omit
it, which means unknown. An install saved without completing its activation
returns 202 with `success: false` and `configurationActivation` (status
`pending`) whose `recovery` is `"required"`, or a pending lifecycle receipt.
The activation is not continuing: the plugin is not active, and its
`installationReadiness` reads `pending` with `recovery: "review"` until a
person recovers it (a list read made while the install request is still open
also carries `activationInFlight: true` on the row, and the readiness still reads `pending`, so a client that predates the flag reads it as before).
A row carries `changeInterrupted: true`, with `installationReadiness` reading
`unavailable`, when Station ended partway through removing or updating the plugin.
It stays off until a person removes it or recovers it, which reinstalls its
retained code. When Station cannot prove that the earlier Station ended, the row
carries an opaque `changeUnconfirmed` instead. The operator confirms that no other
Station uses this home with `POST /api/plugins/:name/confirm-interrupted-change` and
`{ "change": <that value> }`; agent tools are refused. It answers 409 while a process
that may own the change is running, or when the value is out of date.
Beside `plugins`, the answer carries `decisionFacts`, keyed by plugin name:
`removal`, the revision of the installation the row shows; `changeUnconfirmed`, also for
a rejected row, with Station's `dataFolder` for the operator; and `installBlocked` while an
install over it would be refused. For the operator it also carries `filesPutAside`, the `folder` and the
size in `bytes` of the earlier files Station put aside when it changed a plugin with a legacy
manifest. `DELETE /api/plugins/:name/files-put-aside` deletes them; agent tools are refused.
`DELETE /api/plugins/:name?revision=<removal>` answers 409
and removes nothing when the plugin has changed since; without `revision` a removal
is not bound to what the client showed. A receipt stopped at the deadline also carries
`deadlineMs`. Changes that finish on the reconciliation rail (a removal, a
legacy git update) carry `recovery: "none"`. It is
not complete solely because the HTTP request was accepted. Clients read these
responses with `readPluginLifecycleResponse` from
`@kontourai/station-contracts/plugin`.

Consent echoes the preview's `gitMetadata`. When an open install proposal names
the source, or Station previously installed it without its git metadata, and the
approving preview kept git metadata, install returns 409 with
`consent.reason: "git-metadata"`; preview again and install from that preview.
Missing/mismatched consent returns 400, registry trust or diagnosed content-lock
conflicts return 409, and unexpected/compensation failure can return 500.
A delivered Sigstore bundle that does not verify returns 409 with
`code: "plugin-install-trust-refused"` and a closed `reason`. No production
source delivers a bundle yet. Installing over a trust record a newer Station
wrote returns 409 with `code: "plugin-trust-record-newer"`; install or update
that plugin from the newer Station. When Station cannot read or update the
install trust records it returns 503 with
`code: "plugin-trust-records-unavailable"`: `plugin-trust.json` is malformed,
it is missing or lost its `$migration` marker after the migration first wrote
it, or the migration journal cannot be read or written. A malformed record's
`error` names the entry and says to delete it (that plugin then reads
`unrecorded`, and its next install decides from scratch). When the file is missing, `error` names the recovery (restore it, or create it with a completed
`$migration` marker so every plugin reads `unrecorded`); see the
[d1 design](../design/shell-plugins-distributions.md).
A dependency refusal is not a promise that no earlier staged/dependency effect
occurred; the [transaction owner](../../src-server/services/plugins/plugin-install-transaction.ts)
records compensation and retained-state limits.

### Check for Plugin Updates

`GET /api/plugins/check-updates` is operator-only. It reads installed names and
checks git/registry update sources. Results use the installed manifest name as
`name`, even when a registry entry ID differs. A 200 response includes `updates`
and `status`. `complete` means every eligible source was checked. `partial`
means some checks failed and the response retains updates from successful
sources. `unavailable` means no eligible source completed. A scan that cannot
read the installed inventory returns HTTP 500. Older servers may omit
`status`, leaving coverage unknown.

Under a [managed policy](../guides/managed-policy.md#capability-switches)
`limits.registries.allowedUrls`, a plugin installed from a registry the policy
refuses is not checked (its git origin is not fetched); it is listed in
`managedByPolicy` as `{name, message}` with the policy sentence, not as an
error. Older servers omit the field.

For comparable semantic versions the catalog scan reports only newer
versions. On a personal Station, enrolled installations use their own checks and are omitted from ordinary update results.

### Publisher updates

`POST /api/plugins/:name/releases` requires a personal Station, the local
operator, person approval and authority to choose commands. Elsewhere it
returns 404. A host released before the Plugin updates preview graduated
(2026-12-21) returns 404 with `feature_preview_disabled` while that preview
is off. Send `action: "read"`
for the current version, default, policy and review revision. Include that
revision on every mutation. `save` accepts `defaultMode` and `policy`.
`check` discovers the candidate. `apply` requires its exact `digest`.
`rollback` restores retained code and pins it. `forget` returns the app to
ordinary updates. A 200 returns `{success: true, data: PluginUpdateView}`.
Inspect `message` and `version` for a deferred installation or verified
recovery. An invalid request returns 400. A conflict or failed verification
can return 409. Refresh before deciding again. See
[publisher updates](../guides/plugins.md#follow-publisher-releases).

### Update Plugin

While the preview is active, an enrolled app rejects ordinary updates with
409. Use its publisher controls or remove the policy first.

`POST /api/plugins/:name/update` is the operator's (see
[Install Plugin](#install-plugin)) and resolves
the installed identity/current generation. A managed installation selects new
retained code with `dataPolicy: "preserve"`; this is not an in-place `git pull`
of its selected bytes. Its update path supplies no new operator consent, so
changes requiring a preview decision must be completed through preview/install.
Missing update source or managed update refusal returns 409; pending lifecycle
or activation returns 202, and as for install, an update saved without
completing its activation leaves the plugin inactive until recovered. A managed update answers install trust refusals as
install does: 409 `plugin-install-trust-refused` or `plugin-trust-record-newer`,
and 503 `plugin-trust-records-unavailable`. A registry update answers registry
refusals as install does too, such as 409 `agent-catalog-ambiguous` or 503
`agent-catalog-unavailable`.

The update takes no engine choice. It gives an Agent that the new version adds, and whose
definition names no engine, the engine Station's default Agent uses, recorded
as at [install](#install-plugin). Agents the previous version declared are left
as they were, and a recorded engine choice is never replaced.

The legacy path can still use git/registry update with a backup and restoration
on failure. Before either path it runs the install trust migration (#2998); when
that cannot read or update the trust records it returns 503 with
`code: "plugin-trust-records-unavailable"` (the same causes as install) and
pulls nothing. A legacy update writes no install
trust record, so the plugin's earlier record no longer matches the updated
bytes. Do not treat either path's response as proof that unmanaged child
processes or remote work ended. The
[lifecycle handler](../../src-server/routes/plugins/plugin-lifecycle-routes.ts)
contains the current identity, compensation, and activation branches.

### Remove Plugin

`DELETE /api/plugins/:name` is the operator's too, refused before any lookup,
so another caller learns nothing about which plugins exist. It resolves the
installed manifest identity, withdraws owned contributions/grants, and reconciles
runtime state while preserving conversation memory. Managed package removal
retains code/data for its lifecycle owner; it is not immediate disk reclamation.
A pending activation returns 202 with `success: false` and its receipt: the
removal is saved and the runtime finishes unloading the plugin on its next
reconciliation. Inspect the outcome before retrying or declaring cleanup
complete.

### Serve Plugin Bundle (JS)

`GET /api/plugins/:name/bundle.js` returns JavaScript with `Cache-Control: no-cache`
when the [bundle reader](../../src-server/routes/plugins/plugin-bundles.ts) can
capture current, contained bytes. Unavailable/missing bytes return 404. A
plugin outside the caller's projection (see
[List Installed Plugins](#list-installed-plugins)) returns the same 404 as a
missing one, before the disabled marker or the tree is read.

### Serve Plugin Bundle (CSS)

Every other per-plugin read (`/settings`, `/changelog`, `/providers`,
`/overrides`, `/permissions`, `POST /fetch` and the plugin's server routes
under `/api/plugins/:name/*`) answers a plugin outside the caller's projection
exactly as one nobody installed. `/retained-generations` is operator-only.
`POST /api/plugins/validate` takes `source` (a host folder: the operator or a
`coding:exec` device only, else `403 plugin-validate-host-path`) or `manifest`
(uploaded `plugin.json` text, which reads nothing from the host).

`GET /api/plugins/:name/bundle.css` returns text/css for present bytes. The current
handler returns an empty 200 when its reader returns no CSS, including unavailable
reads, and for a plugin outside the caller's projection. That result is not
proof of a complete CSS-free installation.

### Get Plugin Permissions

`GET /api/plugins/:name/permissions` returns `declared`, `granted`,
`contentBinding`, and `withheld` for the captured installation. Missing runtime
artifact returns 404; unreadable grants return 503.

### Grant Plugin Permissions

`POST /api/plugins/:name/grant` accepts `{permissions: [...]}` for declared,
grantable permissions. Trusted permissions require the isolated host approval
channel and are refused here with 403. An accepted response can include
`granted`, `withdrawn`, and reconciliation: binding a new decision can withdraw
old permissions, so a grant request is not necessarily an additive-only effect.
Winding reconciliation returns 202.

### Plugin Fetch Proxy (Scoped)

`POST /api/plugins/:name/fetch` is currently disabled. It checks the named
`network.fetch` grant, then returns 403 because plugin execution identity is not
yet verifiable. A grant does not make this endpoint an operational HTTP proxy.

### Unscoped Plugin Fetch Proxy

`POST /api/plugins/fetch` returns 403 requiring a named route. The development CLI
proxy is a separate implementation; neither production route provides the
successful proxy response previously shown here.

### Reload Plugin Providers

`POST /api/plugins/reload` is operator-only. It reconciles installation
projections, quiesces server modules/subscriptions, prepares and publishes the
provider generation, and reconciles Agent state. A pending projection or runtime
activation returns 202 with `success: false`. Completed responses include
`loaded`; a failed quiescence/reload returns 500. Each app loads for itself: one
whose code fails, or has not finished loading after 15 seconds, is named in
`notLoaded` and keeps what it had, and the others load. It is not a raw
unconditional "clear and reload everything" action.

### Get Plugin Providers

`GET /api/plugins/:name/providers` returns `{providers}` with declared `type`,
`module`, retained legacy `layout`, and `enabled` from provider overrides.
`enabled` here is configuration, not proof of runtime activation.

### Required Home and Inbox/Chat slots

`GET /api/plugins/home-role` retains `{success, status}` and adds `slots`
with live Home and shared Inbox/Chat resolution metadata. Home's grant is
rechecked against the installation on every read. A caller's plugin visibility
projection also applies to slot metadata; a hidden holder resolves to the default
in that response. Browser load/render health is reported by the UI host, not
attested by this installation response. See [required slots](../guides/plugins.md#required-home-and-inboxchat-slots).

The default identities `builtin:workspace-home` and `builtin:workspace-chat`
refuse plugin removal and disabling with HTTP 400. The overrides endpoint
refuses `requiredSlots` writes: Home assignment still uses its consent channel.
Manifest slot erasure is also refused with HTTP 400 by the install route.
`DELETE /api/plugins/home-role` withdraws the Home role Station-wide, so it is
the operator's: another person's device gets `403 plugin-operator-required`,
and Station's agent tools and internal token get `403 person-approval-required`.

### Get Plugin Overrides

`GET /api/plugins/:name/overrides` returns `{disabled: [...]}` from the override
record for the current captured package.

### Update Plugin Overrides

`PUT /api/plugins/:name/overrides` accepts `{disabled: [...]}`, preserves other
stored overrides, and returns `{success: true}` after saving. This handler does
not itself reload providers. Current-artifact checks can return 409, including
when a change was saved before currentness was lost; reload and inspect before
retrying. See [config handlers](../../src-server/routes/plugins/plugin-config-routes.ts).

---

## Registry

The [registry routes](../../src-server/routes/plugins/registry.ts) are mounted
under `/api/registry`. Catalogs and mutation results depend on registered
providers; a list entry is not proof of successful installation or activation.
Plugin-backed Agent entries use the full plugin lifecycle when resolved as such.

### List Available Agents (Registry)

`GET /api/registry/agents` returns `{success: true, data}`: the rows of every
registered Agent catalog ([merged](../../src-server/providers/registries/agent-registry-provider.ts),
each with `catalogSourceName`), followed by the agent rows of every added
source whose content lists agents. Those carry source-qualified catalog IDs.
An ID that two registered catalogs both offer is listed from both with
`status: "ambiguous-source"`; no catalog wins by registration order.

### List Installed Agents (Registry)

`GET /api/registry/agents/installed` returns the installed rows of every
registered Agent catalog and of added sources under `{success: true, data}`
and requires the instance operator.

### Install Agent from Registry

`POST /api/registry/agents/install` accepts `{id, ...pluginInstallFields}`.
Either path can put code under `plugins/`, so it is the operator's, like any
plugin install: before any catalog is read, another person's device gets `403
plugin-operator-required`, and Station's agent tools, internal token and
delegated Stations get `403 person-approval-required`.
A plain ID that more than one registered Agent catalog offers is refused with
409 (`agent-catalog-ambiguous`), and one that cannot be matched because a
catalog could not be read is refused with 503 (`agent-catalog-unavailable`,
naming it), before any install path runs. The same rule applies on every
package acquisition path (`/plugins/install`, preview, update, and dependency
preflight and installation), because the check is a precondition of the one
registry resolver they all go through. Update answers the same status and code. There an unreadable catalog
refuses only an ID that a readable catalog offers as an agent. A source-qualified ID from an added source
installs through the plugin path, because a manifest agent entry is a package.
When the ID resolves to a plugin, it uses the plugin install/consent path below.
Otherwise it calls the Agent registry provider (which copies a plugin tree into
the plugins directory; the `coding:exec` command gate applies here too) and
returns its result. Before that copy it runs the install trust
migration; when that cannot read or update the trust records it returns 503
with `code: "plugin-trust-records-unavailable"` (the same causes as install).
The copied tree gets no install trust
record; it reads as `unrecorded`. A
successful provider result triggers ACP-mode refresh, whose failure is currently
caught separately; it is not a universal runtime-activation receipt.

### Uninstall Agent from Registry

`DELETE /api/registry/agents/:id` likewise resolves a plugin-backed entry through
plugin removal, or calls the Agent registry provider. Removal is never refused
by a managed `limits.registries`: the lookup applies no signature admission,
and when the policy refuses the registry, that registry is not contacted and
the recorded registry install decides. Plugin lifecycle pending
results retain their activation semantics; a plain provider result is not the
same receipt.
Removing an installed Agent is the operator's: before the registry is read,
another person's device gets `403 plugin-operator-required`, and Station's agent
tools and internal token get `403 person-approval-required`, so the refusal says
nothing about what is installed.

### List Available Integrations (Registry)

`GET /api/registry/integrations` returns `{success: true, data, mcpSources}` after the route's
ID filtering, first-ID deduplication, and display-text cleanup. Entries from an
MCP subregistry carry `mcpServer` (auth mode, derived qualification and the
reasons Add is refused); `mcpSources` lists each subregistry source's freshness,
last error and refused entries ([design](../design/mcp-subregistry-curation.md)).

### Review and Add a Tool Server

`POST /api/integrations/reviewed` accepts a credential-free transport definition
and creates the local installation off. A duplicate ID is a conflict. Local
program choice needs command authority. Literal headers, credential-like
arguments, and credential-bearing addresses are refused. The response includes
the local installation identity and an opaque execution receipt.

`POST /api/integrations/reviewed` may declare `secureArgumentNames` for
references already in `args`. The server stays off. Send their values through
`POST /api/integrations/:id/environment` before checking the saved launch.
That route accepts `executionReview` and `values`. When Advanced Save also
changes the program, include `launch: {command, args}` in the same request.
An optional `removeKeys` array names stored variables to remove. The
execution receipt must match the saved program before the change.

Station expands secure `${NAME}` references once in the child's arguments at
spawn. References can appear inside a value. Unbacked references pass through
as typed where the argument contains no refused credential syntax. Stored
arguments, receipts, reads and ordinary export hold the original reference.
Expanded values appear on the program's command line while it runs. If a
referenced secure field has no resolved value, the launch fails before the
program starts. Station reads expansion values from the resolved tool server
environment only.

List and detail reads return `hiddenArgumentIndexes` when they replace an
older literal credential or a non-string argument with the fixed marker.
Other string arguments keep their original positions and values. Saved launch
arguments must be strings. An unexpected classification error hides every
argument, refuses writes that change the launch, and stops a local program
before it starts. A portable export without secrets withholds the argument
list when any entry is hidden. An unexpected classification error withholds arguments
in either export mode.

Installing or updating a Station plugin that bundles
`integrations/<id>/integration.json` runs the same launch checks before
publishing a new or changed command or argument list. Bundles can reference a
secure field already on the server or declare the name in `requiredEnvNames`.
An invalid launch refuses the publication and preserves the previous
integration definitions.

The server can still run a stored definition with an older literal credential.
With command-choice authorization, send
`moveArguments: [{index, name}]` and the current receipt to the environment
route. Indexes are zero-based. Each named secure field receives the original
argument under the definition lock and the argument is replaced with its
reference. The definition turns off and returns a new execution receipt.
Ordinary `PUT` with `removeSecretEnvKeys` also turns the server off.
A launch-changing `PUT` confirms the change with `data: {enabled: false}`.

Use the current receipt for `POST /api/integrations/:id/reconnect` or an
explicit enable request. The receipt identifies the exact execution settings
and installation. An explicit check may start a local program with Station's
effective permissions while the server stays off. The response describes the
probe outcome.

`GET /api/registry/integrations/review?id=…&source=…` returns reviewed launch
metadata and a revision receipt. `POST /api/registry/integrations/install-reviewed`
checks `id`, `source` and `revision` against current catalogue metadata and
publishes the definition off. It uses the provider’s metadata read. Checking,
turning on and attaching to an Agent are separate actions.

### List Installed Integrations (Registry)

`GET /api/registry/integrations/installed` is operator-only and returns the
integration registry provider's installed catalog.

### Install Integration from Registry

`POST /api/registry/integrations/install` accepts `{id}`. After successful provider
installation, an available ToolDef is saved **disabled**. An existing
credential-binding configuration can refuse replacement with 409. Provider
installation success does not prove connection, enablement, or Agent attachment.

### Uninstall Integration from Registry

`DELETE /api/registry/integrations/:id` returns the provider's uninstall result.
After provider success it attempts to delete the local definition; that deletion
error is currently caught, so success is not proof that local cleanup completed.

### Sync Integration Registry

`POST /api/registry/integrations/sync` awaits provider sync and returns
`{success: true}`.

### Manage marketplaces

`GET /api/registry/sources` lists connected sources for the Station operator.
All source-management methods require `access:manage` credential scope as well
as the operator principal check. Ordinary catalog browsing retains its read
scope; a standard paired credential cannot enumerate host source configuration
or trigger source refresh.
`POST /api/registry/sources` accepts `{location, ref?, displayName?}`. A
location is an absolute path on this Station (a folder or one file), a public
`https://github.com/<owner>/<repository>` URL, whose optional `ref` names a
branch, tag or commit, or another HTTPS URL to one document. Station reads the
source before saving it and reports what its content provides in
`detection`; nothing the person chooses decides the kinds
([decision](../decisions/registry-sources-detected-by-structure.md)). An
`adapter` from an older client is accepted and ignored, except as the way to
read a local path that does not exist yet. An unusable location or ref is a
400 whose `error` says why. Credentials in URLs are refused; private sources
need a future credential-aware reader.

`PATCH /api/registry/sources/:id` accepts `{enabled}`;
`POST /api/registry/sources/:id/refresh` returns current status;
`DELETE /api/registry/sources/:id` removes a user-added source. Installed
packages and their historical attribution remain. Plugin-owned sources are
managed through the plugin's existing enable/disable/revoke lifecycle.

[The source manager](../../src-server/providers/registries/registry-source-manager.ts)
keeps versioned configuration and last successful catalog snapshots in
`config/registry-sources.json`: a regular file bounded to 8 MiB, 32 user-added
sources and 32 retained snapshots, each with at most 512 rows. Corrupt,
unsupported, oversized and nonregular configuration is refused without
replacing the existing bytes. Offline plugin rows use current local installed
inventory and source ownership aliases. Provider visibility and generation fences remain
owned by the existing provider registry. Source status is `ready`, `stale`,
`error`, `disabled` or `unknown`; it includes checked/last successful times and
an explicit error when refresh fails. Cached data is discovery evidence;
installation always revalidates the selected source. A cached row's `app`
facts outside the contract's bounds are dropped when the file is read; they
never make the file unreadable.

A source added by a person has one row however many kinds it provides. Its
`detection` has `state` (`detected`, `nothing-recognized`, `refused` past a
scan bound, or `unavailable`), `kinds` (each with `count`, the detector `via`,
`installable`, an optional `note` and a per-kind `managedDenial`), the source
`revision` (a GitHub commit resolved when it was read, or a folder digest),
`checkedAt` and `changedAt`, the last read that found a new revision. `kind`
is the primary catalog kind, kept for older clients. Refresh reads the source
again before its catalogs. Station's default sources are named by engine, owner and scope
(`Codex skills · user`, `Claude skills · Station app home`,
`anthropics/skills (default)`), never by one shared name; the location stays on
the row.

### List Available Skills (Registry)

`GET /api/registry/skills` preserves same-name entries from independent sources.
Each item has `catalog: {sourceId, itemId, revision, kind}` and an opaque `id`
that clients pass unchanged to inspect/install. `catalogSourceName` is the
host's source label; `source` retains the provider's original attribution.
The response includes per-source status and `partial: true` when a source fails.
Successful independent results remain visible. A cached snapshot is marked
`stale`; when every available source has failed and there is no snapshot,
the response is 503 with `success: false`, rather than an empty successful list.
A successful empty catalog from an independent source remains a successful
partial observation; source availability is determined from the read outcome,
not its row count. Plugin catalogs use the same failure and partial-result rule.

The built-in [GitHub Skill provider](../../src-server/providers/registries/github-skill-registry.ts)
resolves a branch to one immutable commit/tree and verifies blob hashes.
Discovery supports nested Skill directories and refuses ambiguous names,
truncated trees and unreadable required files. Its budgets are 512 Skills,
8192 tree entries, four concurrent Markdown reads, 1 MiB per blob and an
8 MiB blob budget per discovery/acquisition. Each commit/tree JSON response
has a separate 2 MiB bound. Operations have a 60-second ceiling and requests
have a 15-second ceiling. An installed package has at most 256 files. Portable path checks and
exclusive staging-directory/file creation still refuse filesystem aliases.
These checks do not qualify Windows/native execution.

Readable reserved-name and unsupported-format documents remain inspectable with
`unsupported-skill-name` or `unsupported-skill-format`; installation is refused.
Inspection uses `GET /api/registry/skills/:id/content` with the opaque selection
ID and returns the original instructions. Bad required metadata, duplicate
names, unsafe names and incomplete discovery fail the source rather than
silently hiding entries. A bare name is supported only when one source matches.

### Install Skill from Registry

`POST /api/registry/skills/install` accepts `{id}` and returns SkillService's
result. It attempts a Skill reload after success; a caught reload failure does
not change the install result. `prototype` and `constructor` return a 400 envelope
with `code: "unsupported-skill-name"` before SkillService or staged filesystem
effects. `__proto__` is rejected by the route's directory-name schema with its
ordinary validation 400 envelope before the custom reserved-name code runs. The
provider and SkillService retain their independent storage-name guards.

Browse reads `GET /api/registry/skills/:id/content?review=1` with the
source-qualified ID. This returns the original Markdown and its `digest`.
Include that value as `reviewedMarkdownDigest` in the install request. The
staged file must match it, and the exact catalogue and package revision must
still resolve before publication. Station strips publisher-authored global
offer and legacy Agent scope from staged packages. A later local edit can
offer an enabled command to every Agent.

An unsupported-format package raises a typed refusal at the GitHub acquisition
owner before package bytes are written. Existing SkillService cleanup removes its
transient stage; the API returns 400 with `code: "unsupported-skill-format"`, without
a published or leftover package. An empty parent directory can remain. A local source can still install while an
independent GitHub source is offline. Refusing the selected source never tries
an alternative with the same name.

SkillService copies the selected complete directory, including binary assets and
executable files, through its existing validated staging/publication path. It
revalidates the selected catalog/package revision before publication. Changed
sources return 409 and require fresh inspection; blob/path/acquisition failure
prevents publication. The install record retains source ID, item ID, catalog
revision, source location, installed tree digest and installation time under
`provenance.catalog`. Ordinary same-name installation remains a conflict.
Only files inside the selected directory are copied; sibling references do not
automatically install another Skill. Packages with multiple Skills/dependencies
use ordinary Agent Plugin packaging and its existing dependency lifecycle.

`POST /api/registry/skills/:id/update` resolves the installed provenance to the
same current source, stages/validates the replacement, and retains the existing
package on refusal. A missing source or provenance cannot choose another source.
The marketplace's Open skill action returns to the existing installed Library.

### Skill package write refusals

`PUT /api/skills/:name` and `DELETE /api/skills/:name` return HTTP 409 with
`code: "skill-not-owned"` when Station refuses a discovered Skill package.
The response's `details` is a `SkillWriteRefusal`: a reason, a fixed explanation,
and a separate `packageDirectory` when there is a known directory. Display the
directory as labelled path data. Invalid input and missing Skills use HTTP 400
and 404 respectively. Command word conflicts have their own HTTP 409 response.

A local Skill's read returns a `revision`. Send it back to `PUT /api/skills/:name`
as `expectedRevision` and a Skill saved since then is kept, with HTTP 409
`code: "skill-changed"`. Without it, the save replaces what is stored.

`DELETE /api/registry/skills/:id` uses the same ownership refusal code and
details. The registry endpoint keeps its `message` field and reloads installed
Skills after a successful removal.

### List Available Plugins (Registry)

`GET /api/registry/plugins` is operator-only and returns
`{success: true, data}` with catalog installation status.

A manifest can supply `tags` (up to 32 strings of 100 characters each).
The `example` tag lets Discover separate tutorials from other apps. Listing
and installing an item through the API are independent of this filter.

A listing may carry a publisher's optional [`showcase`](../guides/plugins.md#kontour-ai)
with a base64 WebP cover, alternative text, walkthrough steps and setup
instructions. Discover can display it without fetching the package.
Invalid presentation data is omitted. It conveys no trust or permissions.

Each entry whose package is local carries `app`, derived from its
`plugin.json` and the layout files it names when the catalog is listed:
`{kind: 'none'}` for a plugin with no layout and no Workspace Pane, or
`{kind: 'app', screens, panes, opensAs, worksWith, agents, promptActions,
knowledge, toolServers, sandboxedToolView, inProcessScreen}`. A remote package is never fetched
to list it, and a manifest or layout that is missing, malformed or over a
bound leaves `app` absent for that entry only. Lists over their bound are
refused, not cut short. See `RegistryAppFacts` in
`@kontourai/station-contracts/catalog`. A Workspace Pane placed in `primary` or
`standalone` adds `screen` to `opensAs` when `isWorkspacePaneAppScreen` accepts
it and the plugin is its `provenance.pluginId`, the rule **Add to my apps**
uses; otherwise it adds `project-view`.

### List Installed Plugins (Registry)

`GET /api/registry/plugins/installed` retains the existing registered-provider
availability projection. Managed marketplace installation is reflected on
`GET /api/registry/plugins`; the canonical installed inventory remains
`GET /api/plugins`. These plugin reads are operator-only where specified by
the existing visibility owner.

### Install Plugin from Registry

`POST /api/registry/plugins/install` resolves a source-qualified selection to its
exact current provider/catalog revision (legacy IDs still require a unique match)
and uses the full plugin transaction. Its body can carry the same preview
consent, skip list, data policy, and expected installation as source installation.
Ambiguous registry ownership is refused rather than resolved by choosing the
first provider.

Unlike direct `/api/plugins/install`, this compatibility path can construct a
`no-operator-decision` request when consent is absent. The
[consent owner](../../src-server/services/plugins/plugin-install-consent.ts)
permits that only when there are neither consent-requiring permissions nor
undisclosed contributions. A UI/Agent/dependency-bearing package cannot use that
absence as approval. Person, scope, current content/grant revision, registry trust,
and activation checks still apply. Prefer preview and an explicit decision.
Install trust refusals keep the direct install's status and `code` (409
`plugin-install-trust-refused` or `plugin-trust-record-newer`, 503
`plugin-trust-records-unavailable`); this route's text is in `message`. The same
holds when `POST /api/registry/agents/install` resolves a plugin.

Optional `agentEngines` works as on [install](#install-plugin): it picks the engine for each
contributed Agent the preview (`POST /api/plugins/preview` with `registryId`)
marked with `engine`, and an Agent without an entry gets `defaultConnectionId`.
An unknown connection id returns 400 with the reason in `message` before
anything is installed. Clients send it only when the host advertises
`pluginRegistryAgentEngines`; a host with only `pluginAgentEngines` drops it
here.

### Uninstall Plugin from Registry

`DELETE /api/registry/plugins/:id` resolves installed identity and uses the full
person-gated removal transaction. Pending runtime activation returns 202 with
`success: false` and `configurationActivation`; normal completion returns 200.

---

## Scheduler

Orbit keeps the `/api/orchestration/standing-agents` API. When the inventory
returns `supportsPatches: true`, creation and update accept an optional
`patch` of `orbit`, `signal`, `sunrise` or `stripes`. Records created before
patch support can omit the field. Clients should omit it when the host
does not advertise support.

With `supportsDashboard: true`, a person can save an Orbit dashboard on their
own agent using `PATCH /api/orchestration/standing-agents/:id`. The optional
`dashboard` contains ordered `sections` (each of `reply`, `pullRequests`,
`schedule` and `runs` at most once) and up to six `shortcuts`. Each shortcut
has a unique `label` (48 characters) and a plain text `prompt` (800 characters).
Both lists are required and at least one must have an entry. A missing or
unrecognized stored layout falls back to the default cards. Saving a layout
does not send a message, grant access to a chat or change a routine.

When the inventory returns `supportsCreateRequestId: true`, a client creating
a local agent with a new chat can send a UUID in `createRequestId`. Reuse the
same ID and payload when retrying that creation after a lost response. While
the record exists, the same owner receives the existing record. A changed
name, instructions, Agent template or patch returns 409. Omit the ID for
existing chats and remote Stations.

Orbit routines use the built-in scheduler for run history. Manage
them through `/api/orchestration/standing-agents/:id/routines`. Creation takes
`name` and `prompt` with either `cron` (UTC by default) or
`eventTrigger: {kind: "inbound-webhook", tokenId}`. Signed webhook delivery
uses the [existing inbound route](../guides/inbound-webhooks.md#wake-a-standing-agent-routine).

When inventory includes `supportsRoutineTimezone: true`, a cron routine
also accepts an IANA `timezone`. The routine list returns that zone.
`GET /agenda` returns the next occurrence for each enabled local schedule
the person manages, ordered by time. Paused and webhook routines have no
place in this list.

When a routine advertises `supportsReceipts`, use
`GET /:id/routines/:name/receipts/:logId` with the scheduler log ID
(`metadata.legacyLogId` on the run summary). The person must still own
the agent and have access to the home chat. The server checks the current
routine, recorded target and placed turn. It returns the original Station
message, up to 8,000 reply characters, up to 48 tool names and outcomes,
truncation flags and the title of an open request when available. Tool
arguments and outputs are excluded. A missing turn returns null. An
unavailable or older receipt can return 404.

The Orbit agent's `GET /:id/placement` leaf reports the assigned
Station's status and the availability of routine management. The
`GET /:id/channels` leaf lists eligible and retained Reach from channels.
The operator binds or unbinds an exact `{kind, id}` on that leaf using
`POST` or `DELETE`. These leaves require the Orbit preview and
current access to the caller's own Orbit agent.

The [scheduler routes](../../src-server/routes/operations/scheduler.ts) call
[SchedulerService](../../src-server/services/scheduling/scheduler-service.ts),
which aggregates registered providers and routes job operations to their owner.
This personal scheduler surface returns 404 in hosted mode. Typed invalid
schedules return 400, conflicts 409, unavailable durable storage 503, and other
thrown failures 500.

### List Scheduler Providers

`GET /scheduler/providers` returns `{success: true, data}` where each row has
`id`, `displayName`, `capabilities`, `formFields`, and, when the provider states
one, `requestKeyReplayMs`. It is not an array of provider-name strings. A
provider that answers a repeated create or manual run under the same
`requestKey` with the first result lists `request-key-replay` in
`capabilities`; the built-in scheduler does. `requestKeyReplayMs` is how long,
in milliseconds, a **manual run's** key is answered with its first result (the
built-in scheduler: 7 days, `604800000`). A create's key has no window: it
lives as long as its job. A client sends a run key again only while the press
is younger than `requestKeyReplayMs` less one hour, and never when the row
states no window.

### Subscribe to Scheduler Events (SSE)

`GET /scheduler/events` relays serialized scheduler events and sends named
`ping` keepalives every 30 seconds. The provider/event owner determines the event
payload; a live frame is not a durable completed-run receipt. Job events are
limited to jobs the caller can read, and run events to the recorded run target.
Station checks the connection on events and keepalives. A change in the paired
device's owner standing ends the stream.

### Scheduler Webhook Receiver

`POST /scheduler/webhook` accepts a JSON object describing a scheduler event.
SchedulerService broadcasts the object and returns `{success: true}`. Invalid
JSON, arrays, scalars and `null` return 400 without a broadcast. The scheduler
policy requires authentication. Receiving an event does not execute a job.

### List Scheduled Jobs

`GET /scheduler/jobs` returns `{success: true, data: jobs}`. Rows use the
[SchedulerJob contract](../../packages/contracts/src/scheduler.ts), including
job `name`, provider-neutral schedule information, an automation's `target`
and `createdBy.userId`, and the derived `consecutiveFailures`,
`lastSuccessAt`, `recentOutcomes` (the last 12 finished runs, oldest first,
each `worked`, `failed`, `skipped`, `interrupted` or `unknown`, and `more` when older ones
exist) and `pausedItself` (`{failures, at, reason?, reasonsDiffered?}` while Station keeps the
job turned off for repeated failures and no person has turned it back on;
`reason` is the one failure those runs shared, as each recorded it, and is
absent when they differed). A run's `metadata` also says `skipped`: `"late"` for
a late occurrence recorded missed, `"chat-waiting"` or `"chat-busy"` for a run
taken out of its chat's queue at its limit, behind a question nobody answered or
behind other work. It says `interrupted` for a run a Station restart cut off:
`"waiting"` when it had asked a person something, `"working"` otherwise; the
run is running again while its chat continues it, and then has that result without
the field. None of them counts as a failure. An
agent sees jobs targeting its own conversation; a person
sees jobs for conversations they can read, plus untargeted jobs. Project jobs
require a person with current Project `view` or Station operator access.
The same gate applies to their run records, including SSE and RunService
projections. A Project run recorded with `runTarget: null` needs only that
gate. Older runs without a recorded `runTarget` also require owner access. If one of
the job's own runs is unreadable, `recentOutcomes` gives it as `unknown` (and is
absent when none is readable), `lastRun` is present only when the newest run is
readable, and the other run-derived fields are withheld. Runs of a deleted job
of the same name never count. Provider read failures
propagate rather than becoming a fabricated empty schedule.

### Get Scheduler Stats

`GET /scheduler/stats` returns `{success: true, data: {providers, summary}}`.
Summary includes total jobs, total recorded runs, and a rounded success-rate
percentage derived from the caller’s readable run records (zero when no runs
exist). Provider status job counts are scoped to readable jobs.

### Get Scheduler Status

`GET /scheduler/status` returns `{success: true, data: {providers, maySetUp, mayTakeOver}}`.
`maySetUp` says whether a job this caller sets up would run
([whose jobs run](#whose-jobs-run)). Offer **Take over** only when
`mayTakeOver` is `true`. An older Station may omit it. This flag describes
the caller's access alone. The write checks the caller and job again.

Each `providers` entry
contains the provider's status plus its ID and display name; this is not one
universal `{running, provider}` object. The Station operator may also receive
`rowIssues` for built-in jobs that cannot be decoded or have invalid required
fields. Each diagnostic contains only the stored job name, immutable job ID,
and reason. Healthy jobs continue to appear and can still be run or edited.
SQLite file integrity failures keep their separate recovery outcome.

The Automations page's "Next 7 days" uses the same authorized job list,
reading the week that holds today and the week after. An optional
`weekStart=YYYY-MM-DD` Monday and optional `displayZone` add a per-day bounded `weekOccurrences` forecast in UTC
to each returned job. The display time zone only groups and formats these
instants. The scheduler's stored time zone continues to govern execution.

For a built-in Project schedule, the read-only `projectHold` field explains
why runs cannot start (`unavailable`, `paused-or-archived` or `preview-off`).
During a hold the row keeps its stored `enabled` value, omits `nextRun` and
returns no occurrences in a requested week.

For a monitor job, the read-only `monitorState.needsResolution` is `true` while
the Task named by `triggerId` is `indeterminate`, for example after a limit
stopped it. It is absent otherwise and independent of `usageKnown`: the reported
totals can be known while restart is still refused.

### Preview Cron Schedule

```http
GET /scheduler/jobs/preview-schedule?cron=0%209%20*%20*%20*&count=5&timezone=America%2FDenver
```

`cron` is required, count defaults to 5, and timezone is optional. The shared
schedule validator rejects invalid expressions/zones; the service uses
Ephemeris to return ISO timestamps under `{success: true, data}`. An omitted
zone uses the scheduler's UTC interpretation. Include a zoned job's timezone
when previewing it.

### Get Job Logs

`GET /scheduler/jobs/:target/logs?count=20` returns `{success: true, data}` from
the owning provider. `providerId` can select the provider explicitly; count
defaults to 20. These are provider run-log records, not arbitrary server log
files. Run logs and output use the target recorded when each run was claimed,
not a job's later target. For old runs without a recorded target, only the
creator who can read the current target can read them; agents cannot. The local
operator retains access to older runs of creatorless, untargeted jobs. A
nonexistent or inaccessible job returns 404. See the
[automation decision](../decisions/automations-unify-schedules.md#rules).

### Read Run Output

The old `/scheduler/runs/output` path is not registered. Use:

```http
POST /api/runs/output
```

Send the **RunOutputRef returned by the run**, with `source`, `providerId`,
`runId`, `artifactId`, and `kind`; do not send a filesystem path.
[RunService](../../src-server/services/orchestration/run-service.ts) currently
reads scheduled output on this path. The provider, job name and log ID in a
scheduled run ID must identify the same attempt. A mismatched output reference
returns 404, even if the log ID exists. Hosted
scheduled output is unavailable. A readable result is
`{success: true, data: {content}}`; a missing supported result returns 404,
while typed storage failure returns 503. Other malformed/unresolvable references
can reach the handler's 500 error path.

### Create Job

```http
POST /scheduler/jobs
```

```json
{
  "name": "daily-summary",
  "prompt": "Summarize the project status.",
  "agent": "station",
  "schedule": { "kind": "cron", "expr": "0 9 * * *", "timezone": "America/Denver" }
}
```

`prompt` is required, with `name`, `displayName` or both. `name` is the
job's slug and identity (lowercase letters, digits and hyphens); a `name`
another job already has is refused with 409 and `code: "job_name_taken"`.
`displayName` is what people read, and `GET /scheduler/jobs` returns it when
set: trimmed, at most `SCHEDULER_JOB_DISPLAY_NAME_MAX_CHARS` characters (a
longer one is 400 "A name can be at most 120 characters."), with at least one
letter, digit, symbol or punctuation mark that draws something (Hangul fillers
and the braille blank do not count), and none of the characters that hide or
reorder text (`isSchedulerJobDisplayName`): controls, line and paragraph
separators, bidi embedding, override and isolate controls, zero-width space,
word joiner, byte-order mark, soft hyphen, combining grapheme joiner, Mongolian
vowel separator, interlinear annotation marks and tag characters, so
subdivision flags are refused. The zero-width non-joiner and joiner and the
direction marks are accepted. Anything else is 400.
A body with `displayName` and no `name` gets the first unused slug of
`schedulerJobSlugCandidates` (the slug the name suggests, then `-2` up to
`SCHEDULER_JOB_SLUG_ATTEMPTS`), checked against every job, including those
the caller cannot list; when all are taken it is 409 `job_name_taken`.
Send `enabled: false` to create a paused automation on the built-in
scheduler. The provider advertises `create-paused` in
`GET /scheduler/providers`. Other providers refuse paused creation with
`scheduler_paused_create_unsupported` before storing a job. Automatic runs
stay paused until enabled. **Run now** remains a separately authorized action.

Hosts that support this advertise the
`schedulerJobDisplayName` capability flag. Use either legacy
`cron` or the `schedule` union, not both. Other schedule variants are
`{kind: "every", everyMs}` and `{kind: "at", timeMs, deleteAfterRun?}`; the
scheduler removes a one-time job after its run only when `deleteAfterRun` is
`true`. The
[request schemas](../../src-server/routes/schemas/schema-definitions/scheduler.ts)
apply prompt limits and schedule validation. The response is
`{success: true, data: {output, name}}` (`SchedulerCreateResponse`), where
output is the provider's result text and `name` is the slug the job was
stored under, including one the scheduler picked; output is not proof that a
future run completed. A host without `schedulerJobDisplayName` omits `name`.

A body may carry `requestKey`, an opaque string of 8 to 100 characters that the
caller makes once per submission. A create sent again under the same key by the
same person, for the same request, is answered with the first job
(`replayed: true` in `data`) and stores no second one, so a client that lost the
answer to a timeout may send it again. "The same request" is read as what the
job will do: a field left out and the same field sent at its default
(`enabled: true`, `retryCount: 0`, `retryDelaySecs: 0`,
`trustAllTools: false`) are one request, and the name and display name are
compared trimmed. The same key with a different request is refused 409
`code: "request_key_reused"` with `persisted: false`, and nothing is stored. The
key is bound in the same transaction as the insert, with the creator as its
scope, so two requests that arrive together make one job. The key is never
returned by any read. It is removed when the job is deleted, by the route or by
any older build that enforces foreign keys. A job made by an earlier build that
stored its key inside the job's own data has that key moved into the table the
first time this build opens the ledger, under a fingerprint that matches any
ordinary enabled request: that key answers its job and creates no
second one. It cannot prove a proposal approval or a paused create. A Station that does not know the field ignores it, so a client
sends a key again only when `GET /scheduler/providers` lists the
`request-key-replay` capability.

Exact approval of a chat proposal also supplies `proposalId`. Only a person
who can act in the proposing conversation and the job’s destination can
approve. An altered body must go through ordinary creation. The built-in
provider advertises `proposal-approval-replay`. With that capability, the
same person can replay the same approval with its request key. The approval
receipt includes the actual job’s `name` and `jobId` and remains tied to it
after deletion. A current access check applies before replay.

A refusal this route makes before it stores anything carries
`persisted: false`: `job_name_taken` (409), `request_key_reused` (409), and a
body that fails validation (400, with `details`), is not JSON (400) or is too
large (413). Without the marker a client must not conclude that nothing was
stored.

An optional `target` (`SchedulerAutomationTarget`) makes the job an
automation that runs in a conversation: `{kind: "conversation",
conversationId}` or `{kind: "dedicated", agent, workspace?}`. Each run is
then a framed Station turn on that conversation's inbox, on its engine, and
settles from the turn's terminal (see
[the decision](../decisions/automations-unify-schedules.md)). The route records
the admitted creator as `createdBy`; a body cannot set it. A person must be
able to send to the conversation (404 `automation_target_not_found`); an
agent's request may name only its own conversation and no dedicated one (403,
`other-conversation` from the guard, or `automation_target_out_of_scope`).
A target with a `monitor` or a `retryCount` above 0 is refused (400). A
Station that cannot run a turn in a conversation answers 503
`automation_target_unavailable`; hosted Stations answer 404 like every
scheduler route. Clients gate offering it on the `scheduledConversationTarget`
capability flag. `notifyStart` is accepted and ignored.

A body may instead name a `projectId` (#5070): each run starts a new Task in
that Project, and the job may carry no `target` or `monitor` (400). It is set
at create only. A Station without a Project runner answers 503
`project_schedule_unavailable`; while the default-off `projectSchedules`
setting is off, the route answers 404 `setting_disabled` naming the setting
(an older Station answers `feature_preview_disabled` for its
`project-schedules` preview). Clients gate offering it on the
`projectSchedules` capability flag, which, like `pullRequestFeedback`, says
the route exists whatever the setting's state, and on the catalog's
`project-schedules` entry, which a current Station lists as graduated with the
setting's value. The Project must exist and
the recorded creator must hold `execute` there. If either prerequisite is
missing, the route returns 404 `project_not_found`. The same check applies
when approving a proposal.

A person approves an agent's job proposal (`propose_job`) by sending this
route the proposed job with its `proposalId`. The route then creates the job
only when the request is a person's own (a request that may be an agent's
answers 403 `person-approval-required`), the person may send to the
proposal's conversation (404 `job_proposal_not_found` otherwise), the
proposal is still open (409 `job_proposal_settled`), and the body is exactly
the proposed `name`, `schedule`, `prompt`, `agent` and `target` with nothing
more (409 `job_proposal_mismatch`). A proposal recorded since automations
could target a conversation carries the proposing chat as its `target`, so
the approved job runs there, acting as the approving person. Admission claims the proposal (a Decline after it
changes nothing); the route then creates the job and records the proposal
approved, or gives it back to `open` if creating it failed. The
`proposalId` is never passed to the scheduler. A hosted Station approves no
proposal (404).

### Agent check-backs and job proposals in a conversation

`GET /api/orchestration/agent-schedule/:conversationId` answers a
`ConversationAgentSchedule`: the conversation's waiting check-backs
(`wakeUps`), its open job proposals, up to 20 jobs approved from it (`jobs`,
by name), the automations whose runs land in it (`automations`, absent when
the scheduler could not be read), the agent's open Automation source and rule
proposals (`automationProposals`; absent on a hosted Station or one that
predates them), and a usage-limit stop waiting for a known
reset (`usageLimitResume`). A person must be able to read every Session of
the conversation; an agent may read only its own conversation.
`POST .../wake-ups/:wakeUpId/cancel` (or `/decline`, the same act) cancels a
check-back, `POST .../wake-ups/:wakeUpId/approve` approves one waiting for a
person (`needs_approval`; 409 `wake_up_settled` once it is decided or due,
503 `wake_up_unavailable` while check-back delivery is stopped, as during
shutdown; it stays `needs_approval`),
and `POST .../job-proposals/:proposalId/decline` declines a proposal; each
needs a person who may send to the conversation, and answers 404 to anyone
else. An agent cannot take those person-only actions. The agent's own side is the station-control tools in
[the self-configuring agent guide](../guides/self-configuring-agent.md#wake-an-agent-later).

### Automation proposals

An agent proposes an Automation source or rule, and a person confirms it
(#4830; [decision](../decisions/agent-proposed-automations.md),
[routes](../../src-server/routes/orchestration/automation-proposals.ts)).

The agent's leaves are internal-only (404 otherwise). They act on the
verified caller's own conversation:

- `POST /api/orchestration/station-control/automation-proposals/sources`
  (`propose_automation_source`);
- `POST .../automation-proposals/rules` (`propose_automation_rule`);
- `GET .../automation-proposals` (`list_automation_proposals`, newest 20 in
  any state).

A proposal answers `{id, state: 'open', description}` and creates nothing.
The `description` holds only Station's own sentences. The agent's name,
conditions, instructions and reason stay in the proposal's `source` or
`rule` and `rationale`, and the card shows them apart, whole. For a rule in
steps, Station's sentences about the steps and the wait
(`description.opensSteps`) and about text-only execution
(`description.authoritySteps`, shown in place of `description.authority`)
are their own fields; `opens` and `authority` read as they do for the same
rule without steps. With the `githubAutomationTasks` setting off, the schedule
read and `list_automation_proposals` leave both fields out, so the
description is the one the same rule without steps gets. The proposal's
`rule` is the stored rule and is returned as stored, `action.steps`
included, with the preview on or off: a client that writes the rule back
must not lose its steps.
It is refused with one of these codes:

- 403 `automation_proposal_unattended`: the inferred calling turn (the
  Session's running turn, `stationControlCallingTurn`) did not start with
  the server-stamped person mark (`authoredBy: 'person'`). This includes a
  call while that turn's start is not yet stored, and a turn that changed
  before the proposal was written: the check runs again in the insert's
  transaction. The turn is inferred, not known: a concurrent steer can clear
  a delegated continuation's pending reservation and let its call through,
  and an invocationless legacy start can leave the Session refusing until
  it exits ([#4882](https://github.com/kontourai/station/issues/4882)). Only the composer sets the mark. A delegated
  child's result, a `/chat/delegated` peer send, a background or CLI run,
  an MCP prompt, an automation, a Task dispatch, a check-back, a turn
  recorded before the mark, and no turn at all are refused. A Session that acts for no one is refused earlier by the
  station-control guard (`station_control_role_required`).
- 403 `automation_proposal_exceeds_authority`: a Project or Agent outside
  the chat's dispatch scope, an action other than `dispatch-task`,
  `approvalMode: 'auto'`, or a `fullAccessGrant`, credential, secret,
  `enabled` or `mode` field.
- 400 `automation_proposal_invalid`: something the Automation store would not
  create. `problems` lists why.
- 409 `automation_proposal_limit_reached` (3 open) or
  `automation_proposal_rate_limited` (10 an hour).
- 503 `automation_proposal_unavailable`.

A person answers a proposal with these leaves:

- `POST /api/orchestration/agent-schedule/:conversationId/automation-proposals/:proposalId/confirm`,
  with an optional body `{enable: boolean}`;
- `POST .../automation-proposals/:proposalId/decline`.

Both need a person who may send to the conversation; anyone else gets 404.
A request that may be an agent's gets 403 `person-approval-required`.
Confirm also needs the Station operator in person (403
`automation_proposal_operator_required`).

Confirm decides the proposing chat's scope again, for its recorded caller.
Each Agent must still match the recorded slug, its Project, its definition
digest and its incarnation. Confirm checks before claiming the proposal and
rechecks under the Agent identity and configuration locks for creation and
activation. A changed or unreadable binding, including an older Agent
binding without an incarnation, answers 409
`automation_proposal_binding_changed` before creating anything. A binding
refusal during activation returns the saved object's id and `enabled: false`.

Confirm creates a disabled source or an observing rule, then attempts to turn
it on when `enable` is true. The id is derived from the proposal, so a Confirm retried
after an interrupted one adopts what it created instead of creating a
second. Startup marks an interrupted Confirm `confirmed` if its object
exists, and `open` otherwise.

Other Confirm refusals:

- 409 `automation_proposal_source_pending`: a rule whose source proposal is
  not yet confirmed.
- 409 `automation_proposal_settled`: the proposal was already answered.

Confirm answers `{proposal, createdId, enabled, untrustedContentAtConfirm}`.
When the object was saved and requested activation failed, the response
includes a bounded explanation in `message`.
The chat schedule read adds `untrustedContentNow` to each open proposal: the
conversation's untrusted-content mark as it is now, beside the
`untrustedContent` recorded when the agent proposed it.

### A person's coordinator Session

The [coordinator routes](../../src-server/routes/orchestration/coordinator.ts)
read and set the caller's own coordinator (#3628, product name Houston; see
[Houston](../user/houston.md)). `GET /api/orchestration/coordinator` answers
`CoordinatorDesignationRead` (`designation`, or `null`).
`PUT /api/orchestration/coordinator` with `{conversationId, replace?}`
designates a conversation the person may send to (404 otherwise). It answers
409 `coordinator_already_designated` when the person has another one and
`replace` is not `true`, and 409 `coordinator_conversation_taken` when the
conversation is another person's. `DELETE` removes it (`undesignated`). The
user id is the request principal's; a request that may be an agent's is
refused (403 `person-approval-required`). A hosted Station answers 503
`coordinator_unavailable` and withdraws the `coordinatorSession` capability.
While the default-off `coordinatorChat` setting is off, every route here
except `DELETE` answers 404 `setting_disabled` naming it (an older Station
answers `feature_preview_disabled` for its `coordinator-session` preview); the
stored designation is kept.
With a designation, GET and PUT also answer `delivery` (`CoordinatorDelivery`):
`wakes` is `blocked` when the coordinator's last turn has ended but its
turn boundary is still held, so the inbox would hold a wake indefinitely
(#4051),
`toolsPending` while the live Session started without the Station tools,
`toolsUnavailable` when its engine cannot carry a coordinator's tool server
(it declares tool servers unsupported, or takes only a chat's default Station
tools),
`toolsRestarted` when the current Session was started to acquire them, and
`engine` names its provider. A designation whose conversation the person can
no longer read reads as none, and PUT replaces it without `replace`. Replacing
or removing a designation withdraws the wakes still queued for the old
conversation and revokes its designation-derived Station Control and Knowledge
credentials. Independently authored Agent or Project grants remain separate.

For a person's enabled local coordinator, `POST /api/orchestration/chat` and
`POST /api/orchestration/chat/:conversationId/continue` accept an optional
`clientObservation`. It contains the client-reported capture time, omitted
count, visible Tasks, open approval count and IDs, active runs, visible Boards,
and route. A malformed snapshot or one exceeding 16 KiB of serialized UTF-8
JSON returns 400 with `invalid_client_observation`. The snapshot accompanies
the model input as untrusted context and is recorded on `turn.started`; ordinary
read and execution authorization still applies. Other turns ignore this field.
Retrying with the same `clientTurnId` requires the original snapshot.
Observation-bearing sends use live foreground dispatch, so a busy reply may
need to be resent after the current turn finishes.

With the `coordinatorChat` setting on,
`GET /api/orchestration/coordinator/picture` returns the person's readable
notes, or none while they have no readable designation (a removed
coordinator's notes are kept and return with the next designation). While
it is off, these reads and writes refuse with `setting_disabled` naming
`coordinatorChat`. The former
`coordinator-picture` switch graduated on 2026-12-18; for older clients,
personal hosts list it in `GET /api/feature-previews` as enabled with
`graduated: true`, and it has no writable switch.
A bound designated coordinator reads and writes its own picture through
`GET` and `POST /api/orchestration/station-control/coordinator-picture`.
The POST accepts `conversationId`, `status` (`in-flight`, `waiting`, `finished`
or `remove`), and a summary except for `remove`. The caller and source read
permissions are checked again after the body arrives. Notes are bounded and
are the coordinator's account, not live work status.

### Update Job

`PUT /scheduler/jobs/:target` accepts supported partial job options, including
that schedule union and `target` (`null` removes it, under the same admission
as create), and `displayName` (validated as on create; `null` removes it),
and returns `{success: true, data: {output}}`. A host without the
`schedulerJobDisplayName` flag drops `displayName` and still answers success,
so clients offer renaming only with the flag. Renaming changes only `displayName`: the
slug, the job id and its runs stay. An edit never changes `createdBy`. Re-enabling a disabled job resets its
`consecutiveFailures`.

Every job records `createdBy`, the owner its runs act as, resolved from the
creating request (an untargeted job too, since #2377 slice D): an untargeted
run's Station tools act for that owner through a per-run `bound` caller, with
that person's full authority (not a device's pairing scope). A job the
operator created from a paired device without owner standing records that
standing, and its runs act for the operator without bound-operator reach, as
a turn from that device would. Editing, running,
enabling, disabling or deleting a job with an owner is admitted against that
owner, for a person and for an agent's `update_job`/`run_job`, as for a
targeted automation. The operator in person (the operator credential or
home-possession, never an agent, never an owner device) may also manage any
owned untargeted job. A run they trigger still acts as the job's owner.
Run history uses the read rules above. Admitted that way, an edit whose body sets a `target` is refused with 403
`automation_target_owner_only`: only the owner points their job at a
conversation. The jobs the one-time owner migration covers are fixed when
owner-aware code first opens the ledger (the jobs then stored with no owner).
The migration settles at that Station's first start: a personal Station gives
the operator those jobs; a shared or hosted one gives them to no one, so a
Station that later becomes personal hands nothing over. An unreadable job
record is set aside and does not hold the migration back, and a start that
cannot write the migration (a locked ledger) leaves it for the next start
over the same fixed set. A job stored without an owner afterwards stays
ownerless. Such a job's view
carries `ownerNeeded` (the reason). Its runs get no Station caller and the model
is told so; the Station tools are still listed to it, and every call is
refused. A Project job (`projectId`) runs as a Task that belongs to its
creator and replays the creator's recorded owner attribution, so its Session's
Station tools, Project role and scope are the creator's. After owner admission,
editing, enabling and manual runs require an existing Project and the creator's
current `execute`. Failure returns 404 `project_not_found`, including when the
operator acts for another creator. Disable and delete keep owner admission, including
the operator override, and do not require Project `execute`. A run starts only
while the creator holds `execute` in the Project. Without it, or for an
ownerless Project job (whose view carries `ownerNeeded` with its own reason),
it creates no Task and fails without invoking anything. The scheduler routes answer
404 on a hosted Station, so hosted jobs are out of reach here.

Built-in job mutations and manual claims bind to the admitted job's ID. If
that job is removed and another takes its name before the operation commits,
the operation returns 404.

For a job that already has a `target`, every edit (any field), `run`,
`enable`, `disable` and `DELETE` is admitted against the **stored** target
first, whatever the body names: a person must be able to send to its
conversation (for a dedicated target not started yet, only its creator), and
an agent's request may only act on a job targeting its own conversation.
Refusals are 404 `automation_not_found` for a person and 403
`automation_target_out_of_scope` for an agent.

### Whose Jobs Run

A job runs an Agent, and an Agent answers only its Station's owner. So only the
owner, their devices, and an Agent acting for them may create, edit, run or
enable a job, approve a proposed one, or restart a monitor. Anybody else gets
403 `automation_owner_only`, before anything is stored. Disabling and deleting
stay with whoever may act on the job. A hosted Station has no single owner, and
this rule does not apply there.

A job listed with `wontRun` starts no run, whatever `enabled` says. Its schedule,
history and `enabled` stay as they are. The list leaves out `consecutiveFailures`
and `pausedItself` for it: it waits for the owner once, not for each.

- `another-person`: somebody other than the owner created it.
- `no-creator`: Station can't tell who created it, nor that it can only have been
  the owner. While the owner is the only person here, a job nobody is recorded for
  is theirs: Station records them as its creator, and it stays theirs when
  somebody joins later. The same holds for a job of a device Station no longer
  knows, but only if nobody else ever had access: no member, invitation, account,
  other person's device or connected Station, removed ones included and whether or
  not Project sharing is on now. A device on a login of the owner's is theirs. Once
  the list of devices was lost, Station doesn't know, and asks.

A job that became the owner's lists `ownerSince: {at, how, from}`: `how` is
`taken-over` or, when Station recorded it, `alone`; `from` is the creator
recorded before, if any.

For the owner, `GET /api/attention` carries one `automations-held` entry for all
such jobs that are enabled, until each is taken over, disabled or deleted.

Editing, running or enabling such a job answers 409 `automation_wont_run`. The
owner sees it in the list also when it was meant for somebody else's chat, but
not its runs or that chat.

`POST /scheduler/jobs/:target/take-over` with `{jobId}` makes it the owner's.
`jobId` is the job's `unattendedPrincipal.jobId`, so that the job taken over is
the one that was read. While a run of it is going, it answers 409
`automation_running`. Only the owner in person may do this, never an Agent or a
device with less than Standard access. The handler returns 403
`automation_owner_only` regardless of whether the job exists. The access
checks that run first can return 403 `station_owner_only` or
`insufficient_scope`. A job that has gone, changed hands or already runs
returns 404.

- It runs at its next time from then on. Occurrences missed before are not caught
  up, and a disabled job stays disabled.
- If its runs went to a chat the owner can't send to, they get a chat of their
  own with the same Agent. When Station can't tell which Agent that is, it answers
  409 `automation_agent_unknown`.

### Run Job Now

`POST /scheduler/jobs/:target/run` awaits the service's manual-run result.
Current receipts distinguish `completed`, `failed`, `refused`, `deferred`, and
`indeterminate`. The response retains `data.output` for older clients and adds
`data.receipt` only when it has a nonempty canonical run ID.

Completed runs return 200. Deferred and indeterminate runs return 409 with their
respective codes; failed/refused outcomes return 422. An indeterminate result
means work may have started: inspect its run rather than automatically replaying
the request.

If the Project is paused or the `projectSchedules` setting is off, the job is
held. A hold returns 409 before Station claims a run or looks up the request key.
This response omits `persisted` because an earlier request with the same key
may have run. Check the job's history before starting another run.

The body may be `{requestKey, jobId}`; no other field is read. `requestKey` is
8 to 100 characters, and anything else is ignored. `jobId` is the job's
immutable id (`unattendedPrincipal.jobId` in `GET /scheduler/jobs`).

- A manual run's key is bound to its job and to the run it started. The same
  key sent again within 7 days answers that run as it stands (completed, failed
  with its receipt, or still going) and starts no second one. Retention is by
  age, so any number of newer keys does not evict it.
- Once the key is more than 7 days old, the same key is refused 409
  `code: "request_key_expired"` (without `persisted`, because the first press
  may have run) and starts nothing. The key is dropped, and sending it then
  starts a new run, only once it is more than 14 days old **and** the same job
  has bound another run key since: the drop happens at that bind, not on a
  timer.
- A key that is bound while an earlier run of the same job is being recovered is
  bound to the recovered run before it is returned.
- When `jobId` is sent with a key and the name now belongs to a different job
  (the first was deleted and its name used again), the request is refused 409
  `code: "request_key_job_mismatch"` with `persisted: false` before anything is
  claimed.
- This route has no `request_key_reused`: a key is not bound to what was asked,
  only to the job.
- A run whose turn started and ended in failure answers 422 with
  `data.receipt` (`outcome: "failed"`, `runId`), the run to open. 409
  `scheduler_run_indeterminate` is kept for a run whose outcome Station cannot
  tell.

### Enable Job

`PUT /scheduler/jobs/:target/enable` returns `{success: true}` after provider
enablement. It does not mean the job has run.

### Disable Job

`PUT /scheduler/jobs/:target/disable` returns `{success: true}` after disabling
future scheduling through the provider. It is not an in-flight cancellation
receipt.

### Delete Job

`DELETE /scheduler/jobs/:target` returns `{success: true}` after provider removal.
For delete, edit, enable and disable, pass the original
`unattendedPrincipal.jobId` as the `jobId` query parameter. If another job
has taken the name, Station returns 404 and leaves the replacement alone.

### Recover a Monitor

Both routes are admitted against the job's owner like the other job changes.
A missing job and a Project job get the same 404, `Job not found`.

`POST /scheduler/jobs/:target/monitor/restart` clears the monitor's accounting
and state so it can start new Tasks. It returns
`{success: true, data: {output}}`. Pass the `jobId` query parameter as above, so
a restart meant for a replaced job returns 404 and the replacement keeps its
accounting. Without `jobId`, the job that has the name when the request is
admitted is restarted. A monitor with a running Task, unknown usage or an
unresolved Task (`needsResolution`) is not reset, and the request returns 409.

`POST /scheduler/jobs/:target/monitor/resolve` takes
`{triggerId, action: "resolve"}` and settles unknown usage, or an unresolved
Task, from that trigger's Task. Usage already recorded is kept. A missing or
blank `triggerId`, or any other `action`, returns 400; additional keys are
ignored. A trigger that does not exist or belongs to another
job returns 404. When the Task has not finished or has not reported turns,
tokens and run time, the request returns 409. The monitor stays paused, and you
can send the same request again once the Task has reported them, including after
a Station restart. A completed or failed trigger with known usage also returns
409 and keeps its totals.

Use the [SDK scheduler client](../../packages/sdk/src/client/scheduler.ts),
`station schedule`, or corresponding station-control tools for supported
operator operations. SSE and webhook retain their separate HTTP transport roles.

### Automation Deliveries

`GET /automations/deliveries?limit=<1-200>` (default 50) returns
`{success: true, data: {deliveries, polls}}`: the newest recorded Automation
deliveries, newest first, as the [AutomationDeliveryRecord contract](../../packages/contracts/src/automation.ts)
projection: hashed `deliveryKey`, `sourceId`, `semanticKey`, `eventType`,
times, `outcome`, optional `reason`, and rule, episode, Task and session ids.
A delivery that matched `observe` or `live` rules also carries `decisions`, one
per rule ordered by rule id: `ruleId`, `ruleName`, `mode`, `outcome`
(`would-start`, `suppressed`, `intent-retained`), optional suppression `reason`,
`actionKind`, `projectId`, `agentId`, `episodeId` and `decidedAt`.
No payload, instructions, secret or delivery GUID is returned. A `limit` outside 1–200 is
refused with 400 rather than clamped, an unavailable ledger answers 503 with
`code: "policy_unavailable"`, and hosted mode answers 404. The route
([source](../../src-server/routes/operations/automations.ts)) needs the
`access:manage` pairing scope and the default-off `githubAutomationObservations`
setting. While it is off the route returns 404 with `setting_disabled`,
`setting` and `settingsPath`, before opening the ledger (an older Station
answers `feature_preview_disabled` for its `github-automation-observations`
preview). The `polls` projection
reports last-poll time, cursor and coverage/failure outcome; `partial` means the
GitHub page omitted additional runs and did not advance the cursor. Each
stream's `nextDueAt` is worked out when the record is read, from the last look
and the source's current interval, so a changed interval shows at once; a
stopped stream has none. A new item stream's `rate_limited` reason carries
`retryAt` when GitHub named a reset time, and its `nextDueAt` is not before
it, at most one hour after the look; `forbidden` is any other 403, and
`not_found` a 404. `credential_unresolved` (published with `lastOutcome:
"unauthorized"`) means Station could not resolve the source's credential and
sent nothing, while `unauthorized` means GitHub refused the credential. The
workflow-run stream reports `not_found` and `credential_unresolved` the same
way. A delivery
whose action is held by a limit reads `suppressed` with that reason. `outcome`
is one of `AUTOMATION_DELIVERY_OUTCOMES`; `stopped` means a person stopped
the turn the delivery started, while the wall budget, an engine failure, a
restart or a revocation reads `failed`. Use the
[SDK client](../../packages/sdk/src/client/automations.ts) or
`station automation deliveries`.

### Automation Operator Routes

The rest of `AUTOMATION_OPERATOR_SURFACE` (#4513) is served from the same
[source](../../src-server/routes/operations/automations.ts), all `no-store`,
404 in hosted mode, and under the `access:manage` pairing scope for every
method. Configuration changes, retries and ordinary step answers require the
operator in person (the same proof as `/api/isolated-repairs`). Team step
answers require the assigned reviewer in a current direct deployment session.
A missing proof returns 403.

| Method and path | Behavior |
| --- | --- |
| `GET /automations/sources` | `{configurationFingerprint, sources}`; sources never carry a webhook secret. |
| `POST /automations/sources` | Creates a disabled `github-poll` source (201). |
| `PUT /automations/sources/:target/enable` | `{expectedFingerprint}`; 409 `repair_surface_required` for a source granting `isolated-repair` or `publish-branch`. |
| `PUT /automations/sources/:target/disable` | Optional `{expectedFingerprint}`. |
| `DELETE /automations/sources/:target` | Only once no rule names the source. |
| `GET /automations/rules` | `{configurationFingerprint, rules, teamRuns?}`. The optional map gives current names and limits by verified rule ID. |
| `POST /automations/rules` | A `dispatch-task` rule with `sourceId`, created in `observe` (201). `action.projectId` is a Project id or slug; the id is stored. |
| `PUT /automations/rules/:target` | Replaces a `dispatch-task` rule's name, matcher, episode, action and rate limit at `expectedFingerprint`; never its source or mode. |
| `PUT /automations/rules/:target/enable` | `{expectedFingerprint}`; sets `live` (`dispatch-task` only). |
| `PUT /automations/rules/:target/disable` | Sets `off`; optional `{expectedFingerprint}`. |
| `DELETE /automations/rules/:target` | A `dispatch-task` rule. |
| `GET /automations/episodes?limit=<1-200>` | `{episodes, actionsUnavailable?}`: unclosed episodes, newest first, without their internal key (an open one whose start failed before its Agent carries `startFailed`, and `startFailure` when the Agent cannot take the rule's approval mode); `actionsUnavailable` (`{reason, since}`) while no automation Task can start. |
| `POST /automations/episodes/:ruleId:episodeId/retry` | One more attempt for an exhausted episode, or an open one marked `startFailed`; `{ruleId, episodeId, retry}`. |
| `POST /automations/sources/:target/streams/:stream/reset` | Starts a stopped new item stream (`issue` or `pull_request`, last reason `invalid_cursor` or `repository_changed`) again from now: its next look takes a new baseline, so items opened while it was stopped never start runs. Needs the `githubAutomationObservations` setting; 400 for another stream, 404 `automation_not_found` for an unknown or non-poll source, 409 `automation_stream_not_stopped` for a stream that has not stopped. |
| `POST /automations/runs/:runId/answer` | `{waitId, choiceId}`: a person's choice at a stepped run's open question, naming that question's wait (needs the `githubAutomationTasks` setting); `{runId, waitId, stepIndex, choiceId, next}`. |

Everything except disable and delete also needs the
`githubAutomationObservations` setting (404 `setting_disabled` otherwise). A missing source, rule or episode
answers 404 `automation_not_found`; a stale fingerprint or invalid change 409
`invalid_automation`; an unreadable policy 503 `policy_unavailable`. A retry
refusal answers 409 with `not-exhausted`, `indeterminate`, `active`,
`no-intent`, `stale`, `policy-unavailable` or `task-live` (the Task a failed
start created is still live; cancel it first). See
[Operator surface](../design/automations.md#operator-surface).

A stepped rule may include [`action.responsibility`](../user/automations.md#assign-recurring-triage-to-a-team)
under the same preview. Use the local Project ID, portable Project identity
and current membership revisions. Creating, updating or enabling a rule
with unverifiable assignments returns 409 `team-access-changed`. Answering
without the named reviewer can return 403 `reviewer-required`.

A `dispatch-task` rule's `action.steps` is accepted only while the
`githubAutomationTasks` setting is on; off, it is refused with 400 like
any unknown field. The `runId` an answer names is
`automation.steps.runId` on the Task (`GET /api/tasks/:taskId`), which also
carries the open `question` with its `waitId`, `choices` and `expiresAt`,
and `answers`: every recorded choice (step, choice id and label, who, when),
kept after the run settles. An answer must name the open question's
`waitId`: choice ids repeat between questions, the wait id does not. An
answer is refused with 404 `automation_not_found` (no such run) or
`setting_disabled` (GitHub automation Tasks is off); 400 `automation_step_wait_required` (no
`waitId`) or `unknown-choice`; or 409 `automation_step_wait_stale` (the
`waitId` is not the open question's, for example a retry of an earlier
answer), `not-waiting`, `taken-over`, `already-answered`, `expired` or
`unavailable`. A refused answer changes nothing. A repeat of the recorded
choice for the same wait, while it is still being applied, succeeds. A
recorded `continue` does not promise the next step. The run ends instead,
with the reason on its intent (`step_engine_unsupported`,
`step_session_ended`, `step_mandate_damaged`, `step_budget_exhausted` or
`step_wait_ceiling`), when the step cannot be sent to the same Session on an
engine that may run steps, or that engine is no longer the one the run
started on. A rule with `steps` is written only for an Agent that runs on
Station's own engine with a model from a provider a text-only adapter
answers from (Ollama, Amazon Bedrock); any other is refused with 400
`automation_step_engine_unsupported` and a sentence saying what a rule in
steps needs. A rule with `steps` that states `approvalMode` is refused with
400 `automation_step_approval_mode_stated`, said first. A
stepped run that was not started because too many are open reads
`suppressed · step-wait-limit` in `GET /automations/deliveries` and
`startFailure: step-wait-limit` on its episode. See
[Steps](../design/automations.md#steps).

### Open File with System Handler

The former `POST /scheduler/open` route is not registered. Scheduled output is
now opened in the [run output dialog](../../src-ui/src/components/scheduler/RunOutputDialog.tsx)
using its RunOutputRef and `/api/runs/output`; this does not ask the server to
open an arbitrary path in an OS application.

## System

The [system factory](../../src-server/routes/system/system.ts) mounts status,
update, and resource-posture handlers under `/api/system`. These are server
observations, not physical native-window or device verification.

### Get System Status

`GET /api/system/resource-posture` retains its `{ success, data }` envelope and
CPU diagnostic fields. `data.resources` adds a `sampledAt` timestamp, host
`memory` (`totalBytes`, `freeBytes`), and answering-process `process` fields
(`pid`, `uptimeSeconds`, `rssBytes`, `heapUsedBytes`, `heapTotalBytes`). Memory
is observed at the request; CPU may come from the shared sampler cache and keeps
its own sample time/age. Older hosts omit `resources`. A missing CPU probe still
returns 503; unknown CPU load is never fabricated as zero. These observations
do not grant execution authority or influence admission.

`GET /api/system/machine` (read tier) returns `{ success, data }` with the
stable facts of the answering computer: `platform` and `arch` (Node's
`process.platform` and `process.arch`), `totalMemoryBytes` and
`logicalCpuCount`. An unknown fact is omitted. It reports no load, host name,
address or path, and the public handshake does not carry these facts. A Station
reads it from each paired Station that granted `orchestration:read` and shows
the answer as `machine` on `GET /api/environments/peers`. Older hosts answer
404, which reads as unknown.

The personal Station operator can also receive
`data.resources.storage` with `totalBytes` and `availableBytes` on the volume
containing the Station home. Available space excludes blocks reserved from the
Station process. A slow or failed probe omits the field. The response includes
no directory name or per-Project quota.

`data.resources.load` says how the machine is coping. Each of `cpu`, `memory`
and `storage` has a `level`: `fine`, `elevated` or `severe`. A level rises
when work waits or space is short. A busy CPU with nothing waiting is `fine`.
`memory.availableBytes` is what the system can still hand out, so it is
higher than `memory.freeBytes`, most of all on a Mac. `storage` appears only
for the Station operator. A resource that could not be read is absent. Hosted
deployments and older hosts omit `load`. Nothing uses these readings to
decide where work runs.

A connected Station cannot read `GET /api/system/resource-posture`. It reads
`GET /api/system/machine-load`, which returns the same `load` object with all
three resources while the owner shares it with that connection. Otherwise the
answer is 403 `machine_load_not_shared`. The public handshake advertises
support as `capabilities.machineLoad`. It never says whether anything is
shared.

`data.workloads` reports workload enforcement state, configured budgets, active
scopes, recent outcomes and available slice measurements. A recent outcome's
`result` is `oom-kill-in-scope` when the kernel killed any process in the
scope (the engine or a command), with `oomKills`, its `oomKillsSource`
(`close`, exact; or `last-poll` when the scope was already collected) and
systemd's own `systemdResult`. `cleanup` lists scopes whose cleanup failed
and has not settled: `pending` ones (retried with backoff, with
`nextAttemptAt`) and `abandoned` ones (no longer retried until shutdown, with
`abandonedAt`), each with its `attempts`, `errorKind` (`bus_unavailable`,
`command_failed` or `other`) and `lastError`. Measurement failure
is separate from enforcement state; see
[Linux service workload budgets](../guides/development.md#linux-service-workload-budgets)
for platform scope and admission behavior.

### Keep awake

`GET /api/system/keep-awake` returns `KeepAwakeStatus`
(`@kontourai/station-contracts/system-status`): the `state` (`awake`, `idle`,
`off`, `battery`, `starting` or `unavailable`), the running `work` as counts of
`chats`, `automations` and `jobs`, the `batteryFloorPercent`, the computer's
own `battery` when it has one, and its `platform`. It names no chat. Paired
devices can read it. Hosted Stations and older hosts answer 404.
[KeepAwake](../../src-server/services/power/keep-awake.ts) owns it.

### Data folder

`GET /api/system/status` carries `dataFolder` (`DataFolderDisclosure`) only for
the owner in person, and only when other accounts on the computer can open the
folder and Station couldn't close it, or when files inside belong to other
accounts. The reasons are in [contracts](contracts.md); `path` names the place. Station looks
again at most once a minute while the status is read, and closes the folder only
at its next start.
[DataFolderAccess](../../src-server/services/infra/data-folder-access.ts) owns it.

### Workload Budgets

The [workload routes](../../src-server/routes/system/workload-routes.ts) answer
under `/api/system/workload`:

- `GET /api/system/workload` returns `WorkloadBudgetStatus`
  (`@kontourai/station-contracts/system-status`): enforcement `state`
  (`ready`, `unmanaged`, `unavailable` or `stopping`) with any reason, host
  memory, effective `limits`, the `sources` of the two memory budgets
  (`environment`, `settings` or `default`), saved `settings`, any
  `settingsError`, `applies` (`new-scopes` or `restart`), running `scopes`,
  and `cleanup` (scopes whose cleanup has not settled, as above; absent from
  older hosts).
- `PUT /api/system/workload/settings` takes `{ memoryMiB, totalMemoryMiB }`
  (whole MiB, or `null` for the default) and returns the new status. Paired
  devices need `orchestration:operate` to save. An out-of-range value returns
  400 with `code: 'workload_settings_invalid'` and leaves saved values intact.
  Hosted Stations omit both the budget read and the settings write.
  For older clients, personal hosts include an enabled `workload-budget-settings`
  entry marked `graduated: true` in `GET /api/feature-previews`. It has no
  writable switch.
- `GET /api/system/workload/session` answers only for the session named by the
  forwarded station-control credential (the `workload_status` tool), with its
  scope's cgroup counters or `scope.state` `none`, `unattributed` or
  `unmeasured`. Without a verified caller it answers 403
  `station_control_caller_required`.

Both reads include `slice` while Linux enforcement is active. It reports
the systemd `unit` and the aggregate hard ceiling in `memoryMaxBytes`.

`GET /api/system/workload` also lists running `scopes`, each with the limit
it was launched with (a saved change reaches only later launches), its OOM
kill count and `lastOomKillAt`, and for an engine scope `holder: placed | unplaced` with a short `holderReason`
code when unplaced (`not-in-scope` after two polls in a row miss it,
`holder-gone` once a found holder has left the scope, `holder-unavailable`
when the host has no `setsid`(1) or `sleep`(1))
(an unplaced holder means that scope's OOM count will be unknown after the
engine dies). A scope also carries `lastOomKillProcesses`, its three
largest processes when Station saw the latest kill, and, while its working
set is at or above `STATION_WORKLOAD_PRESSURE_PERCENT` of its limit,
`pressure` (`since`, `thresholdPercent`, `workingSetBytes`, `memoryMaxBytes`,
`limitEvents` and `largestProcesses`). The session read's measured scope carries
`lastOomKillAt`, `lastOomKillProcesses` and `pressure` too. A save refuses a total below the slice's current usage
(400 `workload_settings_invalid`), because the total binds running engines at
once.

Hosted deployments mount only the session read; the first two answer 404 there.

### Continue after a memory kill

An authorized `GET /api/orchestration/conversations/:conversationId/event-window`
may include `memoryContinuation: { eligible, turnId? }`. This is the current
server decision for a person's Continue, independent of the page's event cap.
An absent field does not authorize a stored-event action. The POST checks
current state and sender permission again.

`POST /api/orchestration/conversations/:conversationId/memory-continuation`
continues a conversation whose latest turn ended with `engine-memory-exhausted`
(or a Codex memory kill stored before that code, as `isEngineMemoryExhaustedFailure` recognises)
([continuation module](../../src-server/services/orchestration/memory-exhaustion-continuation.ts)).
It sends one Station-authored turn through the conversation inbox as the caller,
under a key derived from the dead Session and turn, and answers 202 with that
`clientTurnId`. Any later request for the same dead turn while a live entry exists, from anyone
and including after Station's own automatic continuation, gets 409
`memory_continuation_already_started`; after an entry the inbox proves unsent
(refused, or cancelled before placement) a person's Continue is sent under the
next person key, and once all are spent the answer is 409
`memory_continuation_retries_exhausted`. A `clientTurnId` starting
`memory-continue-` is refused (400) on `POST /chat` and continue sends. A latest turn that did not end that way
is 409 `memory_continuation_not_applicable`; a conversation the caller cannot
read is 404; one the inbox refuses the caller is 403
`memory_continuation_not_permitted`. A Station without a conversation inbox
(hosted) answers 404, as an older Station does.

`GET /api/system/status` returns a plain status object. It includes prerequisites
and `prerequisitesState`, configured/detected providers, CLI observations,
external-engine readiness, capability summaries, recommendation, build/server
identity when available, and device presentation. In browser test mode
(`STATION_E2E_SYSTEM_STATUS_READY=1`) the readiness fields are a deterministic
fixture and the response says so with `readinessFixture: 'e2e'`; its build
identity is still the running build's, the same one `GET /api/system/identity`
reports.

Prerequisite discovery refreshes asynchronously under a two-second budget.
`pending`, `ready`, and `stale` describe that cache. The `cliPresence` rows
report observed presence or absence, retained evidence, or unknown presence.
Retained rows keep their original PATH observation time. An incomplete CLI
refresh does not renew the 60-second freshness period. The legacy `clis`
boolean is true for a measured presence. False alone does not establish
absence. The broad top-level `ready` is an OR of detected or
configured paths; it is not proof that the user's chosen Agent/model can finish
a chat turn. Use the more specific readiness and model evidence.

The status read never asks for a new discovery: it answers from the one the host
keeps for up to 60 seconds, and starts a refresh only when that one is stale.
It takes no query parameter that changes this, so a read-only device cannot make
the host scan again by asking. A caller that has just changed what discovery
would find (an installer ran) asks `POST /acp/registry/recheck`, which runs
under `orchestration:operate`, reads the `PATH` again on every call (the ten-second
minimum between captures does not apply to it), and reports what its own look saw.
When engine discovery and the CLI presence checks finish within the two-second
budget, a timeout in a parallel credential or Ollama check leaves the fresh
engine results available. The response excludes retained and unverifiable rows.
The look's two-second budget also ends its Ollama request, so a later look never
starts one beside a running one. A check that arrives while another runs waits for
it and then reads the `PATH` and looks for itself, so it is never answered from an
earlier check's sample. A check waits its turn for at most the look's two-second
budget and then works for at most that long before its look; one that runs out
answers `detection: { status: 'unobserved', reason: 'timed_out' }` with an empty
`data` list and releases its turn, even when a read it was waiting on is stuck.
The saved engine configuration is read by one check at a time: a check that
arrives while that read is still pending waits on it and never starts another, so
repeated retries against a stalled disk leave one read pending. A check that stops
waiting (its deadline passed or its caller left) holds nothing on the read. The
read has a lifetime of its own, four times the check's two-second budget: a check
that arrives after that, while the read is still pending, retires it and starts a
fresh one, so a read that never settles does not end the recheck for the life of
the process. Retiring aborts the read's signal, which reaches the home-schema wait,
the configuration file read and the registry lookup. At most two retired reads may
stay unsettled; with two outstanding, a check past the ceiling starts no new read
and answers `detection: { status: 'unobserved', reason: 'failed', cause:
'settings_unreadable' }` with an empty `data` list. A reader that does not know
`cause` treats the reply as an ordinary `failed`; Home says Station couldn’t read
its engine settings and to restart Station if this keeps happening. A retired read
that settles makes room for the next check. A check whose
configuration cannot be read (a malformed or unreadable file) answers `reason:
'failed'`, not `timed_out`; `timed_out` means the deadline passed. A request
whose caller has gone while it is still queued never reads the `PATH` or
looks. When the `PATH` cannot be read again (the read fails or comes back empty or
with no folder in it, or on Windows the machine `Path` is blank or only one of the
machine and user `Path` could be read; a user `Path` that is simply not set is a
real read) the reply carries
`detection: { status: 'unobserved', reason: 'failed' }` rather than a look taken
against the `PATH` Station held before the install or against half of the new one.

Catalogue engines with no connection also appear in `externalEngines`, never
ready: one whose command was found reads `reason: 'not_connected'` and carries
its `registryEntryId`; one whose command was not found reads
`reason: 'not_installed'` and, when its catalogue entry has one, the host
platform's `install` recipe.

`engineId` selects engine capability semantics; `engineConnectionId` identifies
a public Agent App connection. Do not derive one from the other. See the
[status owner](../../src-server/routes/system/system-status-routes.ts).

### Verify Bedrock Credentials

`POST /api/system/verify-bedrock` (also `/api/system/verify-managed-runtime`)
performs `ListFoundationModels` with an AWS SDK Bedrock client. Its optional
body region wins over app-config region, then `us-east-1`. This legacy probe
uses the SDK's default credential resolution; it does not reproduce every
selected provider's auth mode.

The response is plain `{verified: true, region}` or `{verified: false, error}`.
A caught verification failure still returns 200. Successful listing proves that
request worked, not a completed inference turn or universal account model access.

### Check for Core App Update

`GET /api/system/core-update` branches on
[install provenance](../../src-server/routes/system/install-provenance.ts):
source checkout, desktop bundle, prebuilt archive, or unknown. Read
`installKind`, `applyMethod`,
server identity, provenance issue, and unavailable reason as well as
`updateAvailable`.

For a source checkout, the handler fetches upstream and compares commits. If no
upstream is set, it can fetch the current branch from origin and set its tracking
branch; this GET is not a filesystem-inert observation. No usable upstream
returns `noUpstream: true`. A failed check can return 200 with `error` and
`updateAvailable: false`; that is not proof the installation is current.
Desktop bundles check their recorded channel source; unknown provenance cannot
check or apply an update reliably. A prebuilt archive fetches the signed public
manifest its install records and verifies it against the pinned keys for its
ring (`releaseCheck`: `verified`, `unreachable`, `unverified`, or
`not-recorded`). Its `applyMethod` is `service-update` only when the fixed
service launcher supervises this server (`installKind: "archive-service"`);
otherwise it is `station-upgrade` (update on the host) or `reinstall`.

### Apply Core App Update

`POST /api/system/core-update` also branches on provenance. A source checkout
refuses supervised execution (`service-managed` or `supervised`) and conflicting
live sibling instances before update work, except under the
[process supervisor](../design/process-supervisor.md), which restarts it in
place. Otherwise it pulls fast-forward, checks the repository-owned dependency
lifecycle, installs dependencies, builds, and schedules restart with a health
watchdog. Under the process supervisor it builds its own instance and asks
for a handoff instead; the generation the handoff leaves serving records the
outcome (`verified`, or `failed` with `identity-mismatch`,
`handoff-rolled-back` or `handoff-refused`). A refused or rolled-back handoff answers 409
and one no supervisor answers within 45 seconds 504, recorded as `failed`
with `handoff-unanswered`; the server keeps running its current build. A
second apply while one is building or handing off answers 409 with
`restarting: true` and pulls nothing. A missing installer/build failure
returns 500 **after the pull may already have landed**; it does not roll back the
checkout or claim all dependency effects were undone.

A successful source response includes `restarting: true`, hash, and an expected
instance/build/deadline receipt. It is not restart completion. Read
`GET /api/system/core-update/restart-status` for the recorded outcome.

The retained desktop-bundle apply path is macOS-only and requires the recorded
source checkout, matching origin, and owned installer. It starts that installer
detached and returns 202 with `updating: true` and a log path. That is initiation,
not installation or relaunch proof. A launcher-supervised archive writes an
update request and returns 202 with `serviceUpdate: {requestId, intent}`. The
optional JSON body chooses what the request does:
- No body, or `{"action":"update"}`: the service downloads and verifies the
  release, then trials it and may roll it back afterward.
- `{"action":"stage"}`: it only downloads and verifies, and the running version
  keeps serving.
- `{"action":"apply","version":"<staged version>"}`: it trials an
  already-staged version without downloading, and is refused when that
  version is not the staged one.

An unknown action, a malformed `version`, or an apply without `version` returns
400. A 202 is not update proof. It returns 409 when another update is in flight or needs an operator,
when no newer verified release this host and launcher can run is found, or for
any other archive. `GET /api/system/core-update/service-update` reads that
install's progress from its runtime files, or `{state: "unavailable"}` when the
server is not launcher-supervised. Unknown/ineligible provenance returns 409.
See the [update owner](../../src-server/routes/system/system-update-routes.ts)
for exact result branches.

The machine's [managed policy](../guides/managed-policy.md#update-control) can
refuse these routes (#4522). When its `limits.updates` turns updates off, makes
this server's nightly ring unavailable, or names a mirror a desktop bundle or
source checkout cannot update from, `GET /api/system/core-update` contacts
nothing and returns `updateAvailable: false` with
`managedPolicyCode: "managed-policy-updates-refused"` and the policy's sentence
in `message` and `selfUpdateUnavailableReason`. `POST /api/system/core-update`
and `PUT /api/system/core-update/apply-when-idle` answer 403 with
`code: "managed-policy-updates-refused"`, and the server's own update
coordinator neither checks nor downloads. With a mirror, an archive's check
reads the mirror's copy of its ring's signed manifest instead of the one its
install recorded.

The server's own update routes (#3851):
- `GET /api/system/core-update/state` returns its update state
  (`ServerUpdateState`, with `supported: false` when no launcher supervises
  the server). The same state is pushed to every client as the broadcast
  `server-update:changed` event. `autoDownloadPausedReason`
  (`download-failed` or `update-failed`) says why the download policy is not
  downloading, and `applyWhenIdle.waitingForTurns` says how many running
  turns Update when idle last waited for. A `{"action":"stage"}` POST while
  Update when idle waits answers 409.
- `GET /api/system/core-update/running-turns` lists the agent turns a restart
  would interrupt. Only sessions the caller may read are listed;
  `hiddenCount` counts the rest, so a caller learns how many running
  sessions it cannot read exist, not what they are.
- `PUT /api/system/core-update/apply-when-idle` (body `{"version": "<staged
  version>"}`) asks the server to apply the staged version once no agent turn
  runs. Preparing sessions, pending sends, recovery dispatches and reported
  background work can keep it waiting even with zero active turns. Station
  closes admission to new starts and turns before asking the launcher to
  restart. `DELETE` on the same route cancels a waiting request and answers
  409 once the restart was requested.
- `GET /core-update` and `GET /core-update/service-update` report the `staged`
  progress state, and a download under way, only when called with
  `?staged=1`.
- The `server-update:changed` broadcast reports a failed download's `reason`
  as `withheld`; the state route returns the text.

### Get Server Capabilities

`GET /api/system/capabilities` returns the runtime label, WebSpeech STT/TTS
hints, a timezone context hint, `scheduler: true`, and deployment
capabilities. The voice/context entries here are fixed declarations in the
status handler, not live browser permission/API probes or discovery of every
registered voice provider. Their `configured: true` does not prove a particular
device can record or play audio.

### Discovery Beacon

`GET /api/system/discover` is a retained beacon-shaped **authenticated read**
under the current system route policy. Its handler sets a wildcard CORS header,
but the runtime's origin and credential gates run first; it is not the public
Station handshake. The body is `{station: true, name: "Project Station", port}`,
with port derived from the request URL and a historic 3141 fallback when absent.
Use the public well-known handshake for credential-free Station discovery.

---

## Global Routes

### Global Invoke (No Agent Context)

```http
POST /invoke
```

```json
{ "prompt": "What is 2+2?", "tools": [], "maxSteps": 5 }
```

The [global owner](../../src-server/routes/agents/invoke-global.ts) builds a
temporary Agent with selected tools from the runtime's global registry. The
body also accepts `schema`, `model`, `structureModel`, and `system`. Station
prepends its shared instructions to `system` or, when that is empty or absent,
to the Assistant's built-in prompt. An empty shared field adds nothing.
Model selection is `model` → configured `invokeModel` → `defaultModel`; structured
formatting uses `structureModel` → configured `structureModel` → resolved invoke
model. Both are resolved through Station's model-selection path.

With [Visual assistance](../guides/visual-assistance.md) enabled, a nonblank
`prompt` can include `visual` alongside it. Set `visual.mode` to `ask` or
`guide` and `visual.frames` to one through four JPEG data URLs in time order
(`data:image/jpeg;base64,` prefix, at most 700,000 characters each).
The [route](../../src-server/routes/agents/invoke.ts) requires Station Agent
access and uses only the configured invoke or default model, one step and
no tools. Omit schema, tools, model selectors, system and maxSteps. A disabled
preview returns 404 with `code: "feature_preview_disabled"`. Guide may end
the response with `POINT x y` in percentages from the last image's top left.
A point is advisory. Draft uses chat attachment intake separately.

Without a schema, the JSON response carries text, usage, step count, and a
`runId`. With a schema, a second, tool-free Agent formats the first result using
`generateObject`; the response includes the primary run ID and
`relatedRunIds` for that formatting pass. If the first pass completes but
formatting does not, the route returns a partial 409 receipt rather than
pretending the whole operation never ran. This is a separate implementation
from the named-invoke prompt-and-parse behavior above.

---

### Tool Approval Response
```http
POST /tool-approval/:approvalId
```

Resolve a pending tool call using the request-bound Session read authority and
client origin. The [approval handler](../../src-server/routes/agents/invoke.ts)
returns 404 when it cannot resolve an authorized pending request. In hosted
mode the entry must be bound to a session of the caller's tenant. Outside
hosted mode the
[registry](../../src-server/services/approvals/approval-registry.ts) lets any
caller that reaches this route settle a pending entry by its ID. The exception
is a request acting for a Project member: the
[Agent audience gate](../../src-server/runtime/bootstrap/agent-audience-gate.ts)
refuses it with `403 member_agent_turns_unavailable`.

The current [inline approval handler](../../src-ui/src/hooks/useToolApproval.ts)
uses orchestration for parts carrying an approval thread ID, including the exact
request-event identity. It falls back to this retained registry route only when
that thread ID is absent. This endpoint is not a universal responder for every
external-engine approval.

**Request Body**:
```json
{
  "approved": true
}
```

**Response**:
```json
{
  "success": true
}
```


---

### Global Conversation Lookup

`GET /api/conversations?source=runtime` pages recorded conversations by ID
across Agents. Keep the source on subsequent requests with `cursor` set to
the previous `nextCursor`. The optional `archived` and `delegated` flags
describe the selected execution. When `fileHistoryAvailable` is true, page
`source=store&excludeRuntime=true` separately for personal chats without runtime history.
A filtered page can be empty and still have a continuation.
Omitting the source keeps the bounded mixed personal view. Older hosts may
ignore the runtime selector and omit the availability flag.

`GET /api/conversations/:id` returns `{success: true, data}` or 404 when not found.
With `includeWorkspace=true`, authorized runtime lookups also request the
observed workspace, linked pull requests and rename permission. Older hosts
may omit these fields.
The [lookup handler](../../src-server/routes/chat/conversations.ts) first resolves runtime-owned conversations under the request authority, returning
404 when that read is denied. A successor Session ID must also pass the exact
Session read check before returning its conversation and current execution
metadata. Other personal conversations use Project storage,
then file-memory adapters, then the authorized orchestration reader. Hosted
mode skips the two personal storage branches. File-memory Agent
attribution comes from the stored resource ID, with the adapter key as fallback;
response shape can also include Project and fork-provenance fields.
`source` is `store` for a conversation kept as a file and for a fork nobody has
continued, and `runtime` for one with Sessions. Only the second has a folder of
its own to work in; clients read it from the Session.

`GET /api/conversations/:id/open` resolves a conversation before a client
treats it as writable (the SDK's `resolveConversationOpen`). Its result may
carry `callerAccess: {continue, startChat}`, computed for the requesting
credential by the same boundary gate ingress applies, against
`POST /api/orchestration/chat/:id/continue` and `POST /api/orchestration/chat`.
A read-only paired device reads `{continue: false, startChat: false}`. The field
is omitted when the request has no authenticated principal; clients treat that
as unknown.

`fresh-context-ready` names an authorized, unstarted empty-context reservation.
The result carries the predecessor and reserved Session IDs and the earlier
transcript remains readable through the Conversation history. A successful
continuation starts the reserved Session and sends the new message with fresh
engine context. The open result carries neither a current Session nor an
execution binding.

`GET /api/conversations/:id/read?limit=&cursor=&aroundMessageId=&from=` returns one
page of a conversation's transcript: `{conversationId, access, notice,
messageCount, messages, prevCursor, nextCursor}`. `limit` is 1 to 50 (default
20); anything else is refused with `conversation_read_limit_out_of_range`, and a
page's serialized messages never exceed 64 KB. Pass `nextCursor` back as
`cursor` for newer messages or `prevCursor` for older ones (`null` at the
ends); a cursor is checked only after the read is admitted. `aroundMessageId` (a
`search_sessions` hit's `messageId`, at most 512 characters, not together with
`cursor`) returns the page that contains that message: a message that is not in
the conversation answers `conversation_read_anchor_not_found` (404), and nothing
is read. `from=end` (alone: beside `cursor` or `aroundMessageId` it answers
`conversation_read_from_conflict`) returns the page that ends at the newest
message, so a caller can see where a conversation stands without paging from
the start; its `prevCursor` walks older. `from=start` is the default, and any
other value answers `conversation_read_from_invalid`. User messages carry the stable id a search hit names
(`<turn start event id>:user`). A station-control caller that is not a bound
operator is further limited to its own conversation, its scope, or a
conversation a person referenced in its conversation, and reads as the
session's owner; a bound operator keeps the operator's reach. For the owner's
own conversation outside that reach, `conversation_out_of_scope` (403) carries
the scope rule's `reason` when it has one (for example `host`), and its
explanation names that cause. An id Station
has no record of answers `conversation_not_found`; see the
[read route](../../src-server/routes/chat/conversation-reference-read.ts).

### Station Control work discovery

Agent-only `GET /api/conversations/work/search?query=&projectSlug=&agent=&limit=`
backs `search_conversations`. It searches titles and messages using existing
owner-scoped readers, with the same transcript admission as `read_conversation`.
`query` is 2–256 characters; `limit` defaults to 20 and must be 1–50.
Unknown fields and out-of-range limits return `400 invalid_search_request`.
`projectSlug` defaults to the caller's recorded Project when known. Each result
has `{conversationId, title, agent, projectSlug, updatedAt, snippet}`; unknown
identity fields are null. The response data is
`{state, results, limit, resultWindow?, incompleteSources}`. Incomplete native
search, scan/read budgets or additional matches means `state: partial`, never a
conclusive miss. The metadata matching budget covers 2,000 filtered, admitted
conversations; up to 32 file transcripts are read per call. Indexed native hits without file records
remain eligible beyond the metadata budget. File-backed candidates still use
both budgets when they have an indexed hit. Local incomplete entries use
`station.conversations` / `metadata-scan-limit`, or `station.files` /
`transcript-read-limit` or `conversation-lineage-too-long`. Overlong file
lineages are skipped; their titles are not returned.
The [agent guide](../guides/self-configuring-agent.md#find-related-work-before-starting)
explains the native search window, metadata scan bound and follow-up reads.

Agent-only `GET /api/orchestration/session-activity/active-work?limit=&cursor=&activeWithinMinutes=`
backs `list_active_work`. It returns the Project activity shape below, filtered
to running turns or recent recorded activity. `limit` defaults to 20 (1–50),
and `activeWithinMinutes` defaults to 1,440 (1–10,080). Neither a Project filter
nor a cursor grants access. Both leaves require a verified Station Control
caller and inherit `orchestration:read` without replacing object authorization.

### Station Control Project Activity

`GET /api/orchestration/session-activity?limit=&cursor=` and
`GET /api/orchestration/session-activity/:sessionId/digest?turnLimit=&cursor=`
are the routes behind the station-control `list_project_activity` and
`get_session_digest` tools. Both answer only a station-control tool call with a
verified caller (anything else gets `403` `station_control_caller_required`) and
read as the calling Session's owner.

The list returns `{sessions, nextCursor}`: the Sessions of the caller's own
Project (or the global space), newest activity first, one per conversation, each
`{sessionId, conversationId?, title?, projectSlug?, engine, agent?, status,
turnRunning, lastActivityAt, workingDirectory?, worktree?, self?, claims?}`.
`status` is the status ladder's word. `claims` (present only when there are
any) are the Session's active work claims, below: `{claimId, workItemRef?,
paths?, note?, taskId?, claimedAt, expiresAt}`. `limit` is 1 to 50 (default 25); anything else is
`project_activity_limit_out_of_range`, and a `cursor` the list did not return is
`project_activity_cursor_invalid`. The caller's own conversation (its current
Session, marked `self`) is listed whatever its scope, as its digest is read.

The digest returns `{session, turns, page, nextCursor, delegatedChildrenIncomplete?}`,
folded from recorded events only: `session` is `{sessionId, conversationId, title?,
projectSlug?, engine, agent?, status, turnCount, worktree?}`, and each turn (newest
first) has `turnId`, `startedAt`, `request?`, `outcome` (`completed`, `failed`,
`interrupted` or `open`), `toolCalls`, and, when recorded, `files`,
`pullRequests` and `delegatedChildren` (Sessions that started within the turn's
window) with their totals. `filesReported: false` marks a turn that called tools
none of which carried an engine tool kind: its absent `files` is unknown, not
none. A page holds at most
`turnLimit` turns (1 to 25, default 10; more is
`session_digest_limit_out_of_range`) and at most 8 KiB of serialized turns. A
lineage of more than 500 Sessions is `422` `session_digest_lineage_too_long`; a
single turn over the page cap is `422` `session_digest_turn_too_large`. A
caller reads the digest of its own conversation whatever its scope.

A Session the caller may not see (another Project, another person, an unconfined
Session for a caller that is not a bound operator, another Station) answers `404`
`session_not_found`, identical to one that does not exist. See the
[route](../../src-server/routes/orchestration/session-project-activity.ts).

### Conversation turn directory

`GET /api/orchestration/session-reads/:sessionId/turn-directory?turnLimit=&cursor=`
serves the conversation's indexed turn metadata independently of loaded history.
Each page contains at most 100 turn IDs, timestamps, prompt excerpts and outcomes,
plus the total turn count and an older-page cursor. `includeCount=false` omits
the count on later pages when the reader retains its first-page snapshot. It reads no transcript bodies,
tool inventory or file details. It uses the same person, owner and Project checks
as Person Session Reads below, including refusal of internal credentials.
It is available for existing turn navigation without enabling the CLI reads
Feature Preview. Older hosts return `404`; the SDK retains the loaded-window
fallback. This leaf is allowed through the authenticated peer-chat read relay.

### Person Session Reads

These are the person-facing leaves of the same reads and of `wait_session`
(#3427), behind `station activity` and `station sessions wait|digest`:

- `GET /api/orchestration/session-reads/activity?projectSlug=&limit=&cursor=&activeWithinMinutes=`
- `GET /api/orchestration/session-reads/:sessionId/digest?turnLimit=&cursor=`
- `GET /api/orchestration/session-reads/:sessionId/wait?until=&timeoutMs=&afterEventCursor=`

They answer a person's own credential. Every internal request (a
station-control caller, a copied internal token, Station's own server code) gets
`403`: the station-control guard refuses the unmapped route, and the leaf
itself answers `person_credential_required`. The agent-only leaves above keep
refusing a person with `station_control_caller_required`. The leaves inherit
`orchestration:read`, and the handshake advertises them as
`capabilities.sessionPersonReads`.

Reads are owner-scoped. A Session in a Project is visible only while the
person holds that Project's `view` action, and a Session in the global space is
always visible. A Session whose Project cannot be read, such as one whose
folder is gone, is visible only to a person who may view every Project (the
operator; on a hosted Station, anyone but a deployment account). Anything out of reach is `404` `session_not_found`.

- **Activity** answers the list shape above, with no `self`. Without
  `projectSlug` it lists every visible Session. With it, it lists only that
  Project's Sessions. A Project the person may not view, or one that does not
  exist, is `404` `project_not_found`. `activeWithinMinutes` (1–10,080) keeps
  Sessions running a turn or active in that window. The person's own Sessions
  that run `host` are listed: that exclusion keeps an agent out of other
  Sessions, not their owner.
- **Digest** answers the digest shape above.
- **Wait** has the `wait_session` query and bounds: `until` is
  `turn-settled|idle`, `timeoutMs` is 1–50,000 (default 30,000), and
  `afterEventCursor` is allowed only with `turn-settled`. Its answer is
  `{sessionId, settled, timedOut, alreadyIdle?, state, openTurnId?,
  settledTurn?, interruptedTurn?, waitingOnPerson?, eventCursor, superseded?,
  currentSessionId?}`. `waitingOnPerson` (`{count, requests: [{requestId,
  type?, title?}]}`, newest three, titles bounded) is present only while
  `state` is `running` and the Session has unresolved approval or input
  requests ([#6292](https://github.com/kontourai/station/issues/6292)): the
  turn will not move until someone answers them. `interruptedTurn`
  (`{turnId, sequence, work?}`) names a turn a restart-recovery abort closed; `work` (`waiting`,
  `working`, `agentStoppedWaiting` or `agentStopped`) says what cut it off. It is
  present when that is the newest way a turn ended after the cursor. With no cursor
  (`idle`), it counts only while nothing is running.
  It ends a `turn-settled` wait with `settled: true` and no `settledTurn`,
  because it acknowledges no work. `wait_session` does not carry
  it. A person holds at most 4 waits at once (`429` `wait_capacity`), counted
  apart from any Session's, within Station's shared 256.

See the
[activity and digest route](../../src-server/routes/orchestration/session-project-activity.ts)
and the [wait route](../../src-server/routes/orchestration/session-agent-control.ts).

### Milestone Feed

`GET /api/orchestration/milestones/:projectSlug?after=&limit=` is the read
behind `station milestones` and the SDK's `listMilestones` and
`followMilestones` (#5868). It is a read you repeat: Station answers at once
from its durable event record and holds nothing between two requests (no
long poll, no buffer, no slot, no timer). A follower is a client that asks
again after a pause.

It has one reader, the Station's operator. No agent reads it: there is no
Station Control tool for it and no stream. A hosted Station does not mount
the route at all.

**What a row is.** One stored Session event of a Session the operator owns,
in the Project named in the path. A Session is in a Project when its own start
record names that Project (the `localProjectId` the start stamped); no
lineage or host-scope work is done to decide it.

| Kind | The stored event |
| --- | --- |
| `turn.finished` | `turn.completed` that the engine did not report as cancelled |
| `turn.stopped` | `turn.aborted`, or `turn.completed` the engine reported as cancelled |
| `turn.failed` | `runtime.error` on a turn (an error the engine will retry is not one) |
| `person.needed` | `request.opened`: an approval or a question opened |

A row is `{kind, sessionId, at}`. `at` is when Station recorded the event. A
row names no conversation, and carries no message text, title, name, turn id
or request id; look the Session up with the reads you already have. Rows are
never dropped and nothing is counted. Pull request feedback is not in the
feed: it belongs to a conversation, not to one stored Session event.

**One row per turn.** A turn's row is its first terminal event, in the order
Station stored them. A Stop writes `turn.aborted` at once and the engine may
later write `turn.completed` with `finishReason: cancelled` for the same turn;
only the first is a row, however the two writes fall across your reads. (The
Session digest reads the last terminal event, which can change after you read;
the feed's rule cannot.) An earlier error the engine will retry is not a
terminal event.

**One reader.** The first thing the route does, before it reads the query or
looks up the Project, is admit the request. It must be a person's own request
(no Station Control caller), it must resolve, through the one resolver every
orchestration route uses, to the Station's operator, and it must have the
owner's standing as the pairing records stand when it arrives: the operator's
own credential, a credential minted by home possession, or one of the owner's
own devices. Standing from one credential never admits a request that
resolves to someone else (a device credential presented together with a
deployment account's session is that account). Everyone else gets `403`
`insufficient_scope` with the same body whatever Project or cursor they asked
for, so the refusal says nothing about either.

**Cursor and bounds.** `after` is an opaque cursor, and nothing else. Without
it the page is empty and its `cursor` is the head of the record: read from
now. A cursor is a place in this Station's event record, tagged with the
record's identity. One that this Station did not give (not a cursor, a place
past the head, one from another record or from before a restore) is `400`
`invalid_cursor`. `limit` is 1-100 (default 50). Any other query parameter is
`400` `milestone_query_unknown`.

One request examines at most 2,000 events after its cursor, through the index
on the record's own position (`idx_events_global_sequence`, a range seek), so
no request scans the whole record. Besides that window it reads, for each
Session of the operator in the window, the Session's owner and Project, and for
each terminal event that could be a row (at most `limit` of them in one
request, whether or not the look gives a row) one read of the event and a look
at the at most 200 events of the same Session and turn that immediately
precede it, newest first, stopping at the first terminal one, to see whether
the turn already ended. When those looks are spent the page ends before the
next such event, with `more`, and the next request starts there. A terminal
event of a Session that is not the
operator's or not in the Project is never looked up. In rows visited a request
is at most 30,106, and a few hundred in practice. **Limits:** a turn that
records a second terminal event more than 200 of its own events after its
first would produce a second row (Station does not write turns that way), and
a Session attached from outside Station is not in the feed yet: a Session is in
a Project only when its own start record names the Project's id, and an
attached Session's start record names the slug and no id, so it produces no
row and the cursor moves past it. When the window reaches the end of the
record, the page's `cursor` is the record's high-water mark read in the same
snapshot, and `more` is `false`: positions that no longer hold events (a
deleted Session's tail) are passed, so a follower pauses instead of asking
again at once. When the window stops at its bound, the `cursor` is the last
event examined; when `limit` stops it, the last row returned. `more` is `true`
while the record has events past the returned cursor: ask again at once.

**Archived events.** The feed covers the events still in the live record.
Station's retention (behind the default-off `conversationRetention` setting,
which replaced the `conversation-retention` Feature Preview) moves a conversation's events to an archive only when the whole
conversation has had no activity for the retention period
(`STATION_CONVERSATION_RETENTION_DAYS`, 30 days by default, never less than
one day). A milestone whose Session was archived before you read it is not
returned. When a Session is reopened its events are restored at their
original positions, behind any cursor already past them, so they are not
returned either; what is written after the restore is. Reading across an
archived range neither fails nor repeats, and the cursor moves on.

**Headers.** Every response the route's handler produces carries
`Cache-Control: no-store`. A refusal produced before the handler (the
Station's own sign-in answer, or the Station Control guard's answer to an
agent's request) is the Station's, unchanged.

A hosted Station does not mount the route, and an older Station whose
`milestone-feed` Feature Preview is off answers exactly as it answers any
unknown path under `/api/orchestration/milestones`: the same status, body and
headers, with no `no-store`. The handshake advertises no capability flag for
it. Refusals of the route's own carry a `code`, so a client reads a `404` with
none as a Station that has no such route: hosted, an older one with the
preview off, or one that predates it.

### Station Control Work Claims

`POST /api/orchestration/work-claims` with `{workItemRef?, paths?, note?,
ttlSeconds?}`, `POST /api/orchestration/work-claims/:claimId/renew` with
`{ttlSeconds?}` and `POST /api/orchestration/work-claims/:claimId/release` with
`{note?}` are the routes behind the station-control `claim_work`, `renew_claim`
and `release_claim` tools. Each answers only a station-control tool call with a
verified caller (anything else gets `403` `station_control_caller_required`), and
each answers `{claim}`: `{claimId, sessionId, conversationId?, scope, taskId?,
workItemRef?, paths?, note?, claimedAt, renewedAt, expiresAt, releasedAt?,
releaseNote?}`
([`WorkClaimView`](../../packages/contracts/src/work-claims.ts)).

A claim is a Session's declaration of what it is on, so other Sessions in its
Project do not duplicate it; it locks nothing, and two Sessions may claim the
same item. The claimant is the calling Session (and its conversation): a body
naming any other field, such as a Session, is refused (`400`
`invalid_request`). A claim names a work item (`workItemRef`, one line of at
most 200 characters), paths (at most 20, each at most 512 characters,
`work_claim_too_many_paths` past that), or both (neither is
`work_claim_subject_required`), with an optional one-line `note` of at most 500
characters. It lasts `ttlSeconds` (60 to 14400, default 1800) and is active
until it expires, its claimant releases it, or the claimant Session ends
(Station closed it, its runtime is gone, or it completed); none of that is
stored, it is decided when read. Claiming a work item the claimant already
holds renews that claim and replaces its note and paths. A Session holds at most
10 active claims (`409` `work_claim_limit_reached`).

A claim belongs to the claimant's scope: its Project, or the global space. A
caller whose Project Station cannot confirm is refused (`409`
`work_claim_scope_unreadable`), and claiming answers the same scope rule as
every Session-aimed call (`403` `station_control_out_of_scope` for a caller
that is not a bound operator in a Session that runs unconfined). A Session
dispatched for a Task in that Project stamps the Task id on its claims. Only
the claimant, or a later Session of its conversation, renews or releases a
claim; anyone else's claim id answers `404` `claim_not_found`. Renewing a
released or expired claim, or releasing a released one, is `409`
`claim_not_active`.

`GET /api/orchestration/work-claims` is the Station UI's read: `{claims}`, the
active claims of the Sessions the requesting person may read, refused for a
station-control caller. More than 500 such claims is `422`
`work_claims_too_many`; claims the person may not see, and those of ended
Sessions, do not count. See the
[routes](../../src-server/routes/orchestration/session-work-claims.ts) and the
[store](../../src-server/services/orchestration/work-claims.ts).

### Agent Conversation Title

`POST /api/conversations/:id/agent-title` with `{title}` is the route behind the
station-control `rename_session` tool. It answers only a station-control tool
call with a verified caller (anything else gets `403`
`station_control_caller_required`), and a store conversation only: a native
Claude or Codex conversation answers `runtime_title_unsupported`, and
`POST /api/search` hits are mostly those. Unless the caller is a bound operator
it reaches only a conversation the calling Session's owner owns (another
person's reads as `404`); a bound operator caller is not limited to one owner's
conversations, as with `DELETE /agents/:slug/conversations/:id`. A title is one
line of 1 to 80 characters with no control, line or paragraph separator, bidi
embedding, override or isolate, zero-width space or byte-order-mark character
(the zero-width joiner and non-joiner are allowed); anything else is a `400`,
refused rather than truncated (leading and trailing spaces are trimmed). It stamps
`titleSource: 'agent'` in the same serialized step that checks the stored title:
a title with `titleSource: 'user'` answers `409` `person_title` and is left as
it was, and a native Claude or Codex conversation answers `409`
`runtime_title_unsupported`. The success body is
`{success: true, data: {conversationId, title, titleSource: 'agent'}}`. The
person's rename stays `PATCH /agents/:slug/conversations/:id`, which stamps
`titleSource: 'user'`.

## Additional System Routes

### Database storage report

`GET /api/diagnostics/storage` returns `{ success: true, data: StorageReport }`
for the operator or a current, bound Station Control caller acting for the
operator on a personal Station. Station Control exposes the same read as
`storage_report`. Hosted Stations do not serve it. Callers without operator
authority receive HTTP 403. A Station from before December 21, 2026 answers
HTTP 404 with `code: "feature_preview_disabled"` while its Database storage
report preview is off.

The report includes `sampledAt` in Unix milliseconds, `inventoryComplete`,
`stores` and `largestSessions`. Inventory walks the Station home for regular
`.sqlite` and `.db` files without following symlinks. Paths are relative to
the Station home. A file from another product within the home is a footprint
observation. The report makes no reclaimability claim. It never deletes a
database or WAL.

Each store reports `fileBytes` and `walBytes` from the file system. Where
available, `pages.count × pages.size` measures the committed SQLite page
image, which can differ from the main file size when SQLite has uncheckpointed
WAL frames. `pages.freelistCount` counts free pages within that image.
`largestTables` gives the five largest ordinary or shadow tables by occupied
pages including indexes, with exact row counts. The scan uses zero-wait
read-only connections on WAL files with existing sidecars and a bounded
subprocess. Busy stores, rollback-mode files, missing sidecars, and unfinished
detail scans can leave SQLite fields null. WAL reads can delay checkpoint
progress during inspection.

`largestSessions` ranks up to ten orchestration Session IDs by stored event
payload bytes plus their stored out-of-line event content. The estimate
excludes SQLite overhead, attachments and external engine data. A null value
means the estimate is unavailable.

`growth1DayBytes` and `growth7DaysBytes` compare the current file plus WAL
size with the sample on the UTC date one or seven days earlier. Growth is
null when the matching sample is absent and can be negative after storage
shrinks. The Station records up to eight daily samples under
`data/storage-report/` while the `storageSizeSamples` setting is on (off by
default). Station checks for a missing sample after startup and hourly
thereafter. Turning the setting off skips future samples and keeps the
existing history. A sample whose scan is running when the setting is turned
off is not saved. The only warnings are
`size` above 2 GiB and `daily_growth` above 500 MiB over the daily comparison.

The store inventory includes `data/orchestration.sqlite.archive.sqlite` when
conversation retention has created it. The largest Sessions estimate covers the
hot orchestration database. Archive settings and existing conversation actions
use the [retention configuration](config.md#conversation-database-retention).

The report and its sample history are excluded from Station telemetry and the
downloadable diagnostics bundle.


### Get Runtime Info

`GET /api/system/runtime` returns `{runtime}` for the server's implementation
framework. It is not an inventory of external engines.

### List Skills

`GET /api/system/skills` returns `{success: true, data}` from SkillService, or an
empty list when that service is not supplied to this handler.

### Scoped terminal sessions (personal operator)

[`/api/projects/:slug/terminal-sessions`](../../src-server/routes/projects/terminal-session-routes.ts) is the #3994 part (a) control seam.
It is mounted only on personal hosts and requires a current operator: in
person, or through one of the operator's own paired devices (a device tied to
no person, not a delegation grant or personal token). Members' devices,
accounts, agents and plugins cannot use it. The Coding UI uses the
[terminal socket](#terminal-socket-operator-transport) instead.

- `POST` creates a session with `{cols, rows, bindingKey?, subdirectory?,
  legacyTerminalId?, adopt?}`. With `adopt: true` it answers with the binding's
  running shell, marked `adopted: true`, when it has one. Opens are serialized,
  so concurrent `adopt` requests on an empty binding share one new shell; an
  older host answers 400. Each shell record carries `ordinal`, its stable
  "Shell N" within the binding. `bindingKey` defaults to `project`; `thread:<id>` resolves
  through the request-authorized session workspace. `conversation:<id>` starts where
  that conversation's current Session works, and keeps its shells when the chat
  changes engine. Every binding needs the same terminal authority. Absolute directories,
  traversal and symlink escapes are refused. There is no caller-selected cwd,
  executable or environment. `legacyTerminalId` imports the route Project's
  provenance-bound old history once. Unowned raw files are refused and retained
  for explicit recovery; a subsequent request returns the mapped session, including
  its ended state, without spawning another shell.
- `GET` lists that Project/binding's session records. Pass `bindingKey` in the
  query for a non-default binding. A record carries its launch directory
  (`cwd`) and a read its process id (`pid`) only for a caller who may operate
  the terminal; an observer gets neither (`pid: null`). Where its history is
  stored is never returned.
- `GET /:terminalId?bindingKey=project&fromSeq=0` reads a snapshot and numbered
  journal records. Replay admits at most 64 KiB of journal payload and applies
  the socket's HTTP/HTTPS hyperlink filter. An over-bound replay returns 413,
  never a silently truncated page; use the terminal socket for larger replay.
  `reset: true` means retention removed the resume point. A record with
  `resize: {cols, rows}` and empty `data` is the size the output after it
  was written for.
  The server generates the UUID; a terminal from another Project or binding is
  refused even if the caller can access both Projects.
- `POST /:terminalId/input` takes `{data, bindingKey?}` (at most 64 KiB of input).
  `POST /:terminalId/resize` takes `{cols, rows, bindingKey?}`. Dimensions must be
  integers from 1 through 1,000. `DELETE /:terminalId?bindingKey=project` ends
  the shell and retains its record/journal. Ended sessions never auto-restart.
- `POST /:terminalId/restart` takes `{bindingKey?, subdirectory?}` and is the
  explicit restart the socket's `restart` command performs: same id, a new
  journal segment, a directory confined to the binding. It returns the record
  with `restart: {count, afterSeq, at}` and the journal's `lastSeq`. Command
  sessions (`kind: "command"`) other than package scripts, and server-owned
  launches, are refused (403); a script is resolved again by name.
- `GET /api/projects/:slug/terminal-scripts?bindingKey=project`
  (`terminal:observe`) lists the binding directory's `package.json` scripts,
  `{packageManager, scripts: [{name, command}]}`, in file order; at most 200,
  names starting with `-` omitted. `packageManager` is the `packageManager`
  field's tool, else the one whose lockfile is beside it, else npm.
- `POST /api/projects/:slug/terminal-scripts` (`terminal:operate`) takes
  `{bindingKey?, script}` and runs that script by name as a command session
  (`launch: {kind: "script", name}`): `<packageManager> run <name>` in the
  binding's directory, with a 16 MiB output cap and no PTY. A name the
  `package.json` does not declare now, or a package manager that is not
  installed, is refused with 409 and the reason.

Deleting a Project (`DELETE /api/projects/:slug`) ends its running terminal
sessions in every binding, then deletes their records and journals. A session
that will not end is logged and does not fail the delete; Station tries again
later.

Ingress explicitly requires `terminal:observe` for GET/HEAD list and journal
reads, and `terminal:operate` for POST/DELETE operations. Operate also satisfies
observe without changing its stored grant. Generic Project read/operate grants
cannot pass these leaves. The handler's operator restriction remains
additional. The observe token is explicit promotion only and joins no preset
or default grant.

Responses use `{success: true, data?}`. Invalid shapes return 400, access/scope
refusals return a generic 403, over-bound journal reads return 413, and
storage/host failures return a generic 503.
The in-process host preserves journals and identity across service recreation;
it cannot preserve the shell across a server restart. Under a process supervisor
that grants `workloads` (protocol 1.3), the shell and its journal live in the
supervisor's workload host instead. A session recorded as running is reattached,
with the same pid and its whole journal, by the next core generation after a
restart or handoff (see [Shell host](../design/terminal.md#shell-host)). A shell
that ended because its host restarted reopens on start under the same id, in its
directory, after a "restored after restart" divider, without re-running anything
(`restoredAt` is set). It reopens only while that directory lies inside its
binding as the binding resolves then; otherwise it stays ended and its record
carries `restoreRefused: { reason, at }`, with the reason also in its output. History persistence, location, maximum age and the
per-terminal and total sizes are the `terminalHistory*`
[settings](config.md); see [Journal](../design/terminal.md#journal).

Core session retention reserves each record's per-terminal history against the
total, with 64 MiB of raw tail payload and 32 retained records as constructor
budgets. Agent command sessions (`kind: 'command'`) have a separate pool of 16
records and only expire one another; a person's package script runs are
retained with shells. Ended/failed sessions eligible for the caller's operate authority
expire when a new slot is needed or once older than the maximum age; active
sessions are pinned. Expired session ids are refused.

`GET /api/terminal/history` (`terminal:observe`, operator only) returns
`{enabled, directory, projects: [{projectId, terminals, running, bytes}],
terminals, bytes}` for the sessions the caller may observe.
`DELETE /api/terminal/history[?projectId=]` (`terminal:operate`) deletes the
history of ended sessions in that Project, or everywhere, and returns
`{cleared, running}`; running sessions keep theirs. Both are absent (404) on
hosted Stations.
The scoped service's POSIX node-pty close terminates discovered owned process groups; it does
not merely send HUP to the shell pid. See the
[retention and custody limits](../design/terminal.md#whole-store-retention-and-process-custody).

### Agent terminal runs

`terminal_run` and `terminal_read` (#3994) let an agent run a shell command in
its chat's thread binding, and every run waits for a person: approving one
command never approves the next (owner decision: ask each time, no
remembered approval).

The agent leaves under `/api/orchestration/station-control/terminal-runs` are
internal only (404 to anything but Station's own station-control principal)
and act for the verified caller's own conversation:

- `POST` takes `{command, subdirectory?}` (a command of at most 8,192
  characters; a relative directory). The run's directory is resolved when it
  is requested, from the session's thread binding read as its recorded
  owner, and is confined to it (403 `terminal_run_directory_refused`). A chat
  outside a Project is refused (409 `terminal_run_needs_project`), as is one
  with no recorded owner (409 `terminal_run_owner_required`), and a fourth
  waiting request (409 `terminal_run_limit_reached`). Across all chats, at
  most 64 requests wait at once and 512 are retained; past either, a request
  is refused (429 `terminal_run_capacity_reached`). It answers
  `{runId, state: "needs_approval", command, cwd, …}` at once.
- `GET /:runId?waitSeconds=&fromSeq=` reads one of the conversation's runs.
  `waitSeconds` (0–50) waits for its state to change first. Once it started,
  the answer carries one page of output (256 KiB) after `fromSeq`, `nextSeq`,
  `lastSeq`, `reset` and `outputCapped`, plus `exitCode` and `signal` when it
  has ended. Another conversation's run is 404.

States are `needs_approval`, `declined`, `expired` (unanswered for ten
minutes), `starting`, `running`, `exited` and `failed`. Requests are kept in
memory: a Station restart forgets them.

The person's leaves are on personal hosts only, refuse a request that may be an
agent's, and require the operator (in person or on their own device):

- `GET /api/terminal/runs?conversationId=` (`terminal:observe`, and reading the
  conversation) lists its runs that wait, are starting or run, and approved
  runs that exited or failed in the last minute.
- `POST /api/terminal/runs/:runId/approve` (`terminal:operate`, and sending to
  the conversation) claims that one request and starts it as a command session
  (`launch: {kind: "run", command}`) in the `thread:<session id>` binding, as
  the approving person: `/bin/sh -c <command>` (`cmd.exe /d /s /c` on
  Windows). The person's terminal authority over the binding decides, and a
  directory that no longer resolves to the one shown is refused (409, "Its
  directory has changed"). A settled request answers 409
  `terminal_run_settled`.
- `POST /api/terminal/runs/:runId/decline` (`terminal:operate`) settles it
  without running anything.

The run's session can be ended like any other with
`DELETE /api/projects/:slug/terminal-sessions/:id?bindingKey=thread:<id>`.

### Terminal socket (operator transport)

`/api/terminal/socket` upgrades on the main API listener, so a same-origin
reverse proxy (including a path prefix), a tailnet name and the relay's direct
route reach it like any other API request; there is no second port. It is
admitted before the upgrade:

1. `POST /api/terminal/tickets` (no body) through the ordinary authenticated
   transport, including a native shell's host-owned transport. It requires the
   operator in person or one of the operator's own paired devices, a current
   principal and `terminal:observe` or `terminal:operate`; personal access
   tokens and account-bound Devices are refused. It returns `{success: true,
   data: {ticket, expiresAt}}` with `Cache-Control: no-store`: a 43-character
   base64url ticket valid for 30 seconds and redeemable once. An older host
   answers 404 (treat as unsupported); refusal is 403; more than eight
   unredeemed tickets per identity is 429.
2. Open the socket offering the version subprotocols, `station.terminal.v2`
   then `station.terminal.v1`, and `station.terminal.ticket.<ticket>`. The
   server selects only a version, the newest offered (a host older than
   version 2 selects `station.terminal.v1`), and sends `{type:
   "authenticated", protocolVersion: 1}`. Version 2 adds resize frames
   (below); read the selected subprotocol to know which you got.
   A ticket issued before the sign-in ended no longer opens a socket.
   Station closes a live socket whose sign-in has ended with code 1008.
   A missing, reused, expired or malformed ticket gets HTTP 401 before any
   socket exists; the browser Origin allowlist is not consulted, because the
   ticket carries the HTTP admission decision. Query strings and unknown paths
   are refused.

There are at most 64 sockets, eight per identity (device or credential) and
eight reserved for the operator in person; beyond them the upgrade gets 429.
Nothing is keyed by network address, so devices sharing a relay or proxy
address do not affect one another. The server pings every 15 seconds and
terminates a peer that missed a pong; a socket closes with `4000` after one
hour (reconnect with a new ticket). The `GET` on the same path remains a 204
admission probe. Credentials and tickets never appear in output or error frames.

Controls are strict JSON objects. Every command except `ack` requires a
`requestId` string (1–64 characters). Every channel id is an integer from 1 to
2³²−1, used once per socket; at most 32 channels can be attached and 256 channel
ids consumed per socket. All commands retain the authenticated caller's
Project/binding authority through TerminalSessions.

- `open`: `{type, requestId, channel, projectId, bindingKey, cols, rows,
  fromSeq?: 0, windowBytes?, launch?, legacyTerminalId?}`. Opens a
  server-owned session and attaches it. `launch` names a program the server
  resolves: `{kind: "shell"}` (the default configured shell) or `{kind:
  "agent", connectionId, mode}`, a saved, enabled engine connection with an
  interactive command and one of its live modes; anything else is refused. No
  executable, argument or directory is ever taken from the request.
  `legacyTerminalId` (`[A-Za-z0-9_-]{1,128}`) imports the Project binding's
  provenance-bound pre-socket history once, as the HTTP route does; unowned
  history is refused and no shell starts. A missing PTY backend, or a computer
  with none of the shells Station looks for, returns `error` with code `pty-unavailable` and the server's reason in `message`,
  distinct from `terminal-refused`; `POST /api/coding/exec` remains the
  fallback.
- `attach`: `{type, requestId, channel, projectId, bindingKey, terminalId,
  fromSeq?, windowBytes?}`. `fromSeq` is the last consumed output sequence,
  default zero. Unknown ids and mismatched Projects/bindings are refused.
  Both commands respond with `attached`, including `terminalId`, `status` and
  `replayThrough`, `maxOutstandingOutputFrames`, plus `readOnly` from the current session authority. Dimensions
  range from 1 to 1,000 as in the HTTP API.
- `list`: `{type, requestId, projectId, bindingKey}` returns `list` with
  `records`. `resize` takes `{type, requestId, channel, cols, rows}`; `close`
  and `detach` take `{type, requestId, channel}`. They return `done`; an adjacent
  queued resize replaced by a newer resize returns `superseded`. Close ends
  the shell; detach and socket loss leave it running.
- `restart`: `{type, requestId, channel, subdirectory?}` requires operate
  authority. It ends the attached session's program and starts it again under
  the same `terminalId`; the journal continues in a new segment and earlier
  output stays readable on the same channel. `subdirectory` (relative, at most
  4,096 characters) moves it within the binding's root, refused like `open`'s;
  without it the current directory is kept if it is still inside that root.
  It returns `done` with `restartedAfterSeq`, the last sequence before the new
  run. Server-owned launches and command sessions are refused.
- `cwd`: `{type, requestId, channel}` returns `{type: "cwd", requestId,
  channel, cwd}` with the shell's current directory, or `null` when the host
  cannot tell. It requires operate authority.
- `ack`: `{type, channel, seq}` cumulatively acknowledges consumed output.
  It must name the current acknowledgement or an actually sent record.
  Future, backward and unsent acknowledgements return `invalid-ack`.

Binary frames have a 13-byte big-endian header: kind (`1` input, `2` output,
`3` resize), uint32 channel, uint64 sequence, followed by UTF-8 bytes. A
resize frame (version 2 only) carries two uint16 values, columns then rows:
the terminal's size from that sequence on, as its journal recorded it when
the PTY was resized. A view replays the output after it at that size. It is
acknowledged like output, holds one of the 128 frame slots and costs no
credit. On version 1 the same sequence arrives as an empty output frame. Sequences must fit a
JavaScript safe integer. Input starts at one per channel and increments by one;
duplicates, gaps and input before replay acknowledgement return
`terminal-refused`. A current observer's complete mouse/focus reports return
`input-ack` with `discarded: true`, including during replay, and never reach the
PTY; other observer input is refused. Successful operator input returns
`input-ack`. Invalid UTF-8 input
is refused. After disconnect, input with uncertain delivery must not be retried.
The socket maximum payload is 64 KiB + 13 bytes, including JSON frames.

Each channel has a fixed output credit window (`windowBytes`, 16,384–65,536
bytes, default 65,536). Sending raw output consumes its byte length;
acknowledging actual records releases exactly those bytes. Header/control bytes
do not consume channel credit. Independently, the server permits at most 128
unacknowledged output frames per channel, including frames whose sanitized
payload is empty. This bounds framing overhead without reducing the 64 KiB
payload window; ACKs release frame slots and replay continues in bounded pages.
The additive `maxOutstandingOutputFrames` field advertises this enforced limit;
older clients can ignore it and continue acknowledging sequences. The transport filters OSC 8 URI schemes to
absolute HTTP/HTTPS and drops unsafe URI metadata while keeping displayed text.
Parser state advances only when the filtered record fits the remaining credit. Output stays in the bounded journal until credit
is available. A slow consumer cannot accumulate an unbounded per-socket replay
queue; retention loss is explicit. `reset` gives `fromSeq` and `replayThrough`;
replace the emulator's replay and resume acknowledgement from that sequence.
`progress` reports `sentThrough`, journal `lastSeq`, `replayThrough` and session
`status`. Unchanged sent cursor, replay target and status are coalesced even if
the journal's `lastSeq` grows while output is blocked; a later meaningful
progress notification reports the current `lastSeq`. Acknowledging through replay emits `ready`, allowing input. Clients
must keep emulator reply writers detached during replay.

The command queue refuses capacity beyond 128 pending commands or 256 KiB of
serialized work with close code 4429; a peer that ignores that close is
terminated after one second. Data sends pause above 2 MiB of socket
backlog and retry on the heartbeat without advancing journal/filter state.
Control replies have a further 256 KiB reserve before close code 4429. Quiet channels recheck authority at least once per
one-second heartbeat, subject to service I/O; every output read rechecks
before publication. Invalid frames return `invalid-frame`, authority/session
refusals return generic `terminal-refused`, without exception details.

`@kontourai/station-contracts/terminal-transport` exports the binary codec, the
ticket and subprotocol constants, launch profiles, the `restart` request shape
and the scope predicate.
`terminal:observe` is explicitly promotable and read-only; existing
scopes/defaults/presets are unchanged. The SDK's `TerminalSessionStore` is the
client for this protocol. A browser broker (DataChannel) route has no socket
path yet. Station has no other terminal listener; see the
[operator devices boundary](../design/terminal.md#operator-devices-and-coding-cutover-3994-part-b2).

### Get Voice Port

`GET /api/system/voice-port` returns the analogous configured base plus 2. To a
page on an added allowed address (which holds no voice socket) it answers
`{ success: true, voice: false }` and no port, and the SDK's `fetchVoicePort`
rejects with the fixed sentence the voice control shows. When the port could
not be opened, the answer also has `unavailable: { port, portInUse }`
(`portInUse` is true when another program has it), and `fetchVoicePort` rejects
with the code `voice_port_unavailable`. Station starts without voice then,
tries the port again every ten seconds, and answers with the port once it has
it.
Provider/device capability and WebSocket admission are separate from this
number. Both handlers are in the [status owner](../../src-server/routes/system/system-status-routes.ts).

`POST /api/voice/sessions` answers `{ sessionId, agentSlug, ticket?,
expiresAt? }`. The voice WebSocket takes that ticket once, as the `credential`
of its first frame, and accepts no other credential. A caller who may hold no
voice connection gets no ticket.

## UI Commands

### Dispatch UI Command

```http
POST /api/ui
```

```json
{ "command": "navigate", "payload": { "path": "/settings" } }
```

The [UI command handler](../../src-server/routes/projects/ui-commands.ts) accepts
a local absolute navigation path and emits `ui:navigate`. Invalid paths and
unknown commands return 400. Hosted mode refuses navigation with 403, as does a
request whose derived audience is explicitly unavailable.

In personal mode, a principal-scoped agent command addresses that principal's
clients; an unrestricted operator command can address the personal listeners.
The [event relay](../../src-server/routes/orchestration/events.ts) applies that
audience. `{success: true}` means the event was accepted, not that a client
received it or changed its screen. With no listener, acceptance can still succeed.

---

## Additional Analytics

### Clear Usage Data

```http
DELETE /api/analytics/usage
```

Returns `{success: true, message: "Usage stats reset"}` after resetting the
aggregate stats file to a valid empty accumulator. It does not delete conversations,
monitoring logs, or invocation receipts; later updates/rescans can rebuild
statistics from retained sources; the next active usage read also rebuilds it. See the
[aggregator reset](../../src-server/analytics/usage-aggregator.ts).

---

## Independent Review Evidence

The [review routes](../../src-server/routes/evidence/reviews.ts) submit and read
independent-review evidence for an exact Project Git range. Explicit reviewer
lists contain one to eight entries; the contract also supports
`selection: {kind: "repo-map"}` with an empty reviewer list for owner-resolved
selection. Do not mix the two forms.

```http
POST /api/projects/:projectSlug/reviews
```

```json
{
  "requestId": "review-operation-id",
  "mode": "initial",
  "target": {
    "kind": "git-range",
    "projectSlug": "project-slug",
    "baseRevision": "origin/main",
    "headRevision": "HEAD"
  },
  "implementerAgentSlug": "implementer-agent",
  "reviewers": [{
    "reviewerId": "reviewer-1",
    "executorAgentSlug": "reviewer-agent",
    "lens": { "id": "correctness", "instructions": "Review incorrect behavior and missing failure handling." }
  }]
}
```

The [module](../../src-server/services/evidence/review-evidence-module.ts) resolves
host-authoritative actor identities and Git revisions, provisions an exact
[detached worktree](../../src-server/services/evidence/git-review-workspace-source.ts),
and validates finding locations against the reviewed head. Read-only access is
an execution policy enforced through the
[review executor](../../src-server/services/evidence/orchestration-review-executor.ts)
and supported engine boundary, not a property inferred from the directory name.
The current runtime composition requests the executor's default Codex provider
and carries each reviewer's Agent slug as attribution; the request is not a
promise to dispatch arbitrary reviewer engines.

`requestId` is the durable idempotency identity. The envelope is
`{success: true, data: status}` for recorded outcomes: completed uses 201, running
202, rejected 400, and indeterminate 409. A completed `result` contains
`receipt`, optional Flow-evidence attachment disposition, and cleanup result.
Reviewer findings remain evidence input; the receipt is not approval, pass,
exception, or gate completion. A cleanup result can retain the workspace when
shutdown was not confirmed. If Git refuses cleanup, the result names the path
and gives Git's reason. Running reviews and retained worktrees both count
toward the workspace limit. At capacity, Station retries recorded closed
worktrees with plain Git removal. The refusal names the worktrees and why they
still count. Workspaces with changes, submodules, locks or unconfirmed reviewer
shutdown remain protected.

The [SDK helper](../../packages/sdk/src/client/reviews.ts) defaults each HTTP
request to 30 seconds. An explicit `409 review_request_conflict` is returned
immediately, without status recovery or retry; it is distinct from a recorded
indeterminate outcome. After other submission failures it reads status; if that read
also fails, it retries the same request ID once. It polls a running status every
500 ms and honors the caller's AbortSignal. This is a per-request timeout, not a
30-second deadline for the whole review. Terminal rejected/indeterminate status
is surfaced as a typed error, not a new automatic review with another ID.

Delta mode adds `delta: {priorReceiptId, claimedFindingIds}`; every claimed prior
finding must receive exactly one assessment. Reads are:

```http
GET /api/projects/:projectSlug/reviews
GET /api/projects/:projectSlug/reviews/requests/:requestId
GET /api/projects/:projectSlug/reviews/:receiptId
GET /api/review-evidence
```

The [protected store](../../src-server/services/evidence/review-receipt-store.ts)
refuses identity collisions and capacity exhaustion rather than evicting old
evidence. The aggregate selects up to the newest 512 receipt references across
at most 256 Project slugs. Unreadable Projects appear in `unavailableProjects`;
Projects whose workspace is missing contribute no receipts. Use the returned
coverage, not an empty receipt array alone, when assessing availability.

## Architecture Notes

### Custom Endpoint Registration

[Runtime composition](../../src-server/runtime/routes/runtime-routes.ts) mounts
Station's Hono handlers and supplies their service dependencies. Station builds
the app and runs the server itself ([API server](../../src-server/runtime/bootstrap/station-http-server.ts),
[route composition](../../src-server/runtime/bootstrap/station-http-composition.ts));
the agent framework mounts no routes. Follow the composition call and the
specific handler together; a relative path inside a route factory is not its
public URL. `GET /` is Station's static landing page, and the agent framework's
former routes (`/agents/:id/text`, `/agents/:id/stream`, `POST /agents/:slug/chat`,
`/observability/*`, `/tools`, `/workflows`, `/api/memory`, `/api/logs`,
`/updates`, `/triggers`, `/mcp/servers`, `/a2a`) no longer exist.

### Authentication

[HTTP security](../../src-server/runtime/bootstrap/runtime-http.ts) is installed
before the public/custom handlers, with a route-classification gate and the
[external surface policy](../../src-server/security/pairing-route-scopes.ts).
Authentication-provider identity, paired-device scope, account membership,
Session ownership, and operator authority answer different questions. A valid
credential does not by itself authorize every operation. See
[endpoints](endpoints.md) for the route/auth authorities and
[deployment authentication](../guides/deployment-authentication.md) for identity.

### Client API protocol admission

Clients using the SDK (including CLI requests through that seam), the pairing
client, and the UI health probe declare `X-Station-Client-Protocol`. The
[protocol contract](../../packages/contracts/src/environment-security.ts)
accepts one decimal integer from 1 to 9999, without a sign or leading zero.
Absence means legacy protocol 1; a malformed value returns
`400 {error: {code: "client_protocol_invalid", message}}`.

For paired-scope HTTP routes and the public pairing request, access-request,
and exchange, a value below the advertised `minClientProtocol` returns
`426 {error: {code: "client_protocol_unsupported", message, clientProtocol,
minClientProtocol, protocolVersion, serverVersion}}` before credential checks.
Both refusals emit `station.auth.failure` with the refusal code as reason;
only the parsed protocol is recorded, never the raw header. This compatibility
signal grants no authority, and passing it does not skip authentication.
A separate direct-socket-peer audit limiter bounds emission to 10 audits per
60-second window by default, using `RuntimeAuthFailureLimiter` and its
1,024-peer cap. The cap evicts live entries, so refusals from more than 1,024
distinct peers can reset a peer's count and let it emit more than 10 audits in
one window; memory stays bounded either way. Exhaustion suppresses only audits; every refusal still receives
400/426. Protocol refusals neither consult nor consume the authentication
budget, so correcting the header permits account verification even after many
refusals from the same proxy or NAT.

The public handshake and proof remain reachable. The landing page, `/doc`,
`/ui`, and integration icons are exempt because navigation and image requests
cannot attach this header. Other capability families, attested internal
loopback callers, and the separate terminal/voice WebSocket listeners are
outside this HTTP check. Exemptions follow the capability table, not a blanket
exception for every iframe, image, or link request. See the
[admission owner](../../src-server/security/client-protocol-admission.ts) and
[threat model](../security/remote-access-threat-model.md#client-api-protocol-admission-2962).

### CORS

The running Station uses one browser-origin policy,
[stationOriginPolicy](../../src-server/security/station-browser-origins.ts).
It admits the exact configured origins first: configured additions, its
bound-port loopback origins, native shell origins, and specific bound-host
origins (the CLI adds its UI listener origins). It then admits this Station's
own Tailscale Serve origin, which the local daemon attests and which is trusted
for at most 1 second per read. The HTTP gates, the pairing check, the
credential-free voice WebSocket and the sign-in origin picker all read this
policy. Other origins are refused before route dispatch. This is not the permissive helper used when
HTTP security is absent, and it does not allow every localhost port. Origin
admission does not replace authentication or scope. See
[environment settings](env-vars.md#server).

The preflight allow-list includes `If-Match` for revisioned writes, including
account preference saves. It also includes `X-Station-Client-Protocol`. Cross-origin
browser callers send it only after observing
`compatibility.capabilities.clientProtocolHeader >= 1` on that host's public
handshake. The UI forgets the prior origin observation before re-handshaking;
non-OK responses, invalid JSON and transport errors leave it cleared.
Older or unobserved hosts receive an unlabelled request, interpreted
as protocol 1. Same-origin requests, Node callers and host-owned transports
can carry it without that preflight condition.

A preflight answer carries `Access-Control-Max-Age: 7200`, so a browser reuses
it for two hours (Chromium's ceiling) instead of asking again before each
cross-origin request. A cached answer cannot widen access: a request needing a
method or header the answer did not allow is preflighted again, and every
response is still authenticated and authorized on its own.

### Conditional JSON reads

A `GET` that answers `200` with a JSON body carries a weak `ETag`, a digest of
the body sent to that caller. It also carries `Cache-Control: private,
no-cache` when the handler set none, and `Authorization, Cookie` added to any
`Vary` the handler set. A request whose `If-None-Match` names that tag receives
an empty `304` with the same `ETag`, `Cache-Control` and `Vary`. The handler
runs and authorizes the request before the comparison, so a `304` confirms only
a body this caller may read now; a refused request receives its refusal, never
a `304`. Responses marked `no-store`, responses with their own `ETag` (such as
[attachment bytes](#get-attachment-bytes)), streams and non-JSON bodies are
unchanged. The browser's HTTP cache sends `If-None-Match` itself, so an
unchanged poll costs a `304` instead of its body. See the
[middleware](../../src-server/routes/conditional-get.ts).

---


## Account-recovery allowance preference

`PUT /api/connections/agent/:id/credential-recovery/policy` retains its
`access:manage` authority and required boolean `automatic`. Optional
`allowancePreference: {windowId, minimumRemainingPercent}` configures ordering
within already eligible account recovery. Omit it to preserve the saved
preference; use `null` to clear it. The minimum is a finite percentage from 1
through 100. This mutation does not enroll an account or apply a credential.
See [recovery ordering](../guides/connections.md#prefer-allowance-that-expires-sooner-during-account-recovery)
for freshness, refusal and provider-observation limits.

## Engine accounts and usage

`GET /api/connections/agent/:id/accounts` projects the default account plus saved
profiles for Claude, Codex and Muse: opaque references, labels, CLI-verified auth state,
observed login mechanism and the account in use. It requires `engine:login`,
credential-management access or a verified operator. It returns no paths,
commands, environment or CLI diagnostics.

`GET /api/connections/agent/:id/account-usage?profileRef=<ref>` reports allowance
for the selected profile. Omit the reference for the connection's default
account, even if a saved profile is active. The route requires `access:manage`.
It returns quota windows reported by the selected account's Codex or Muse
engine. When no official quota windows are available, it returns
`status: unknown` with a reason and timestamp. A connection that is turned off is
not asked at all, whatever receipt the account holds: the answer is `status: unknown`
with the reason "Station reads this once the engine is turned on.", and neither the
provider's endpoint nor the stored credential is touched. The credential-usage read
follows the same rule.
The optional `history` contains bounded hourly observations for the selected
profile. Its `status: unavailable` reports a persistence failure.

`GET /api/connections/:id/quota` reports the engine's active-account quota
snapshot. It requires `access:manage` before starting the read and before
returning the result. A caller refused at admission never starts the engine.

Claude and Codex account rows can include a `providerAllowance` object with an
opaque account key, provider, notice, notice revision, and enabled state. The
operator can send `providerAllowanceReceipts: { "<account-key>": "<notice-revision>" }`
to `PUT /config/app` after reading the notice. Send `null` as the entry value
to withdraw it. An agent cannot change these receipts. Both allowance routes
consult the selected account's receipt before using an undocumented provider
endpoint. See [Provider honesty](../decisions/provider-honesty.md).

`GET|POST|DELETE /api/connections/agent/:id/account-login?profileRef=<ref>` requires
`engine:login`, a verified operator, or, for the default account only, the person
at the host (a saved profile is refused for the person at the host in the
handler, on every method). A saved profile signs in under its own config home,
without any engine credential Station inherited from its shell. Omit the reference to sign in the default
account of Claude Code or Codex (Muse keeps its own sign-in): the login runs the
program Station resolves for the engine, under Station's own scrubbed
environment plus the credential namespace Station derives (the engine's own
default home, or Station's app home when the connection uses it). A connection's
saved environment overlay is never an input, and a connection that keeps a
config home of its own, or that moves the credential store with
`CLAUDE_SECURESTORAGE_CONFIG_DIR` (any letter case), is refused (409,
`outcome: unsupported`); `GET .../accounts` marks it `login: unavailable`,
`terminalSignIn: false`, `signInUnavailable: own-folder` and no namespace; a connection whose launch
authenticates with something other than the engine's CLI login: a saved **Connect
through** proxy, or an explicit credential in its environment (`ANTHROPIC_API_KEY`,
`ANTHROPIC_AUTH_TOKEN` or `CLAUDE_CODE_OAUTH_TOKEN` for Claude Code,
`CODEX_ACCESS_TOKEN` for Codex; an empty value is a mask, not a credential)
is marked the same way but with `signInUnavailable: connect-through` (a saved proxy) or
`connection-key` (an explicit credential). That launch credential is decided first:
a connection that also keeps a config home of its own says `connect-through` or
`connection-key`, because the launch would not use that home's login, and
`own-folder` is only for a launch that would. The config home keeps its restriction
either way: its login state is not read and no sign-in starts there.
`OPENAI_API_KEY` and `CODEX_API_KEY` do not count for Codex: the `codex app-server`
Station launches ignores both and still requires the stored login, so they leave
the default account sign-in available. The default account's own login state is still read there. A default
account that is already signed in is refused, as a profile is, unless the engine
has refused a message on that account because its login expired: its status cannot
tell then, so only a login that ends well counts as signed in. With `expired` in
the query as well, `GET .../accounts` reads such an account as `unauthenticated`
with `signInExpired: true`; without it, the answer keeps its earlier shape. `GET .../accounts` reads the default
account's status with the same resolver (never the connection's saved
environment overlay), so a connection with a config home of its own answers
`unknown` with no status process run. The sign-in fields are opt-in: with `?fields=sign-in` the read also
carries `allowed.signIn`, the answer the login routes themselves give this caller
for the default account, and on each account `signInAllowed`, that account's own
answer (the default account and a saved profile are admitted by different
checks), `terminalSignIn`, on the default account that Station does not sign in from
here `signInUnavailable` (`own-folder`, `connect-through` or `connection-key`: why,
from the same derivation as the refused start's reason), and on the default account `namespace`, an opaque name
for the credential namespace it signs in under, which changes when the connection
is switched to another. Without the query the response is exactly the account
shape that existed before these fields, so a client that parses it strictly is not
broken by them. For a saved profile (`?profileRef=`), POST `{}` starts the
observed provider-owned login and DELETE without an id cancels it. For the
default account, POST `{attemptId, namespace}` starts it as one attempt
(`attemptId`: 8 to 64 characters of `A-Za-z0-9_-`; `namespace`: the one the
accounts read showed). The server compares that namespace with the current one,
inside the connection's critical section and before it reserves the attempt or
spawns anything, and refuses a different one with 409 and
`code: "sign_in_namespace_changed"`. The attempt is pinned to the target it
started on: connection, account, engine and credential namespace. Every later
step that names the id (`GET ...?attemptId=`, POST `{code, attemptId}`,
`DELETE ...?attemptId=`) goes to that pinned target and that attempt's own login,
even if the connection was edited since, and answers `attempt: yours | other |
none`: a login somebody else started on the same account is `other`, shown as
running and never adopted. A cancel by id is effective even before the start has
registered anything: a cancelled id never starts a process and never stops another
attempt. The default account is only ever acted on as one named attempt: a start,
a code or a cancel for it with no `attemptId` is a 400 (a saved profile keeps
its own no-id flow, since its folder belongs to it alone). The caller's authority
and the target are validated before a cancellation id is remembered, and a
cancellation recorded before any pin exists is scoped to the namespace the caller
was authorized for, so it never cancels the same id somewhere else, and cancelling
one id in a second namespace keeps the first's record. A request that
names a saved account (`profileRef`) does not reach the default account's
attempt, and the pin is read again after the target is resolved. Every by-id
lookup in a manager is constrained to the pinned namespace and connection, so an
id never reaches a login elsewhere. A write that
changes the credential namespace (`useAppHome`, `configHome`, or the same selector
saved as `CLAUDE_CONFIG_DIR`, `CLAUDE_SECURESTORAGE_CONFIG_DIR` or `CODEX_HOME` in
the env map) needs sign-in authority (403 otherwise) and is refused (409) while a
login for that connection is running or still starting. It is the same guard for
both write entries, `PUT /api/connections/:id` and `POST /api/connections` naming
an existing engine registration, and both run in the connection's critical section
with the sign-in start, so a write admitted before a start cannot commit during the
start's capability probe. `POST /api/connections` is create-only: an engine
connection is adapter-owned and cannot be created, so it is refused (409) rather
than updated through that route.
POST `{code, attemptId}` relays a Claude browser code to that attempt's CLI stdin;
a default account's code with no live attempt of its own is refused (409). GET
without an id projects the account's status; DELETE without an id cancels the
account's login. A login is identified by its engine and canonical credential
namespace. The server checks current authority before private work and
publication. Credentials and private CLI output are never returned. Refused
starts return a safe reason, with Codex outcomes when available.


`GET /api/analytics/usage-rollup?provider=codex&credentialProfileRef=<ref>` filters
attributed account receipts before aggregation. An empty `credentialProfileRef`
selects the default profile; omitting it includes all accounts. An engine filter
is required. Older/source-home usage without `accountKey` remains unattributed.

`projectSlug` keeps receipts whose Session's start recorded that Project of
this Station, and `groupBy=project` groups by it (#5068). Projects belong to
this Station, so both require `localOnly=1` (400 otherwise), and a slug of any
other shape is a 400. With `groupBy=task`, the row without a `taskId` is the
Project's own chats. The usage export omits the Project attribution.

`GET /api/analytics/usage-rollup` accepts `provider` and `localOnly=1` for
engine activity. `provider` must be a provider kind with declared usage
semantics (`claude`, `codex`, `bedrock`, `ollama`, `muse`, `copilot-sdk`,
`opencode`, or `acp`); any other value is a 400. A declared kind with no receipts in the
window answers empty rows with `unknown` coverage. ACP reports context
occupancy and at most a cost in the engine's own unit, never token totals, so it
has no receipts and its provider coverage says so.
Filtering precedes folding and pagination, while coverage remains explicit.

Provider filters narrow inside the bounded selection, so provider-filtered
totals and coverage describe that provider rather than the Station's first 500
observations.

`connectionId` (the engine connection last recorded in the current process run) and
`modelConnectionId` (the accepted Station-resolved launch plan in effect at that
usage event; the session view keeps the first accepted plan, so after a model switch the two can differ) narrow to receipts with that attribution, both scoped to the
process run since the latest `session.started`; `groupBy=connection|modelConnection` groups by
it. Connection ids belong to this Station, so these require `localOnly=1` (400
otherwise). A `connectionId` that is not a valid engine connection id, or a
`modelConnectionId` that is not a bounded printable key, is also a 400. Sessions that recorded no connection stay unattributed and are
never inferred from the engine. Because capture counts are per engine, a
connection-filtered read is at most `partial`. Provider and connection filters
apply inside the bounded 500-observation selection. Connection attribution is
omitted from the `includeAggregate` peer transfer and from usage export pages.
Hosts advertise this through the `usageConnectionFilters` capability; older
hosts ignore the connection filters. Without a credential-profile filter, this is Station engine
history across accounts. A profile filter selects attributed receipts and
excludes unattributed usage; neither view is a provider billing statement.

## Read engine sign-in profiles

```http
GET /api/connections/agent/:id/device-code-profiles
```

This dedicated read requires a paired device's explicit `engine:login` grant
or a verified Station operator credential. It returns
`{success: true, data: {profiles: [{ref, label?, authState, mechanisms}]}}`.
`authState` is `authenticated`, `unauthenticated` or `unknown`; `mechanisms`
contains only observed `device-code` support. References and labels identify
existing profiles, not provider account identity. Host paths, commands,
environment variables, recovery policy and diagnostic details are excluded.

Authority is rechecked around awaited reads and before publishing the result;
revocation refuses an in-flight read. Profile management and manual enrolment
retain their separate authority requirements. The operator exception covers
only this read and GET/POST/DELETE of the existing profile device-code login
leaf; it does not add `engine:login` to the operator's default scope set.
DELETE acknowledges a cancellation even while POST is still checking CLI
capabilities or profile sign-in status. The pending POST then returns a
`409` with outcome `cancelled`, and no login process starts.
Cancelling a running login acknowledges the cancellation immediately.
A replacement for that profile returns `429` while exit of the previous
process tree is pending or unconfirmed. Those process trees occupy host
sign-in slots alongside active sign-ins. A full host returns `429` for sign-in
attempts on other profiles too.
See [profile sign-in](../guides/connections.md#sign-an-engine-profile-in-from-a-device).

## Remote task engines

```http
GET    /remote-task-engines/connections
POST   /remote-task-engines/connections
GET    /remote-task-engines/connections/:id
PATCH  /remote-task-engines/connections/:id
DELETE /remote-task-engines/connections/:id
POST   /remote-task-engines/connections/:id/acknowledgement
DELETE /remote-task-engines/connections/:id/acknowledgement
PUT    /remote-task-engines/connections/:id/credential
DELETE /remote-task-engines/connections/:id/credential
GET    /remote-task-engines/connections/:id/tasks?cursor=
POST   /remote-task-engines/connections/:id/tasks
GET    /remote-task-engines/connections/:id/tasks/:taskId
POST   /remote-task-engines/connections/:id/tasks/:taskId/messages
POST   /remote-task-engines/connections/:id/tasks/:taskId/cancel
POST   /remote-task-engines/connections/:id/tasks/:taskId/sync
GET    /remote-task-engines/connections/:id/tasks/:taskId/events?after=
```

These routes send work to cloud coding agents that run on the vendor's
machines ([the decision](../decisions/remote-task-engines.md)). Shapes are in
`@kontourai/station-contracts/remote-task-engine`. An answer is
`{success: true, data}` or `{success: false, error, code}`.

**Who may call.** Reads are `orchestration:read` and changes
`orchestration:operate`. The credential leaf is `engine:login`. A request that
may be an agent's is refused with 403 `remote-task-not-granted`.

**Refusals.** Each one is decided before any request reaches the vendor:

| Status and `code` | When |
| --- | --- |
| 404 `feature_preview_disabled` | A Station from before 2026-12-21 whose `remote-task-engines` preview is off. The answer also carries `previewId` and `settingsPath`. |
| 403 `remote-task-policy-refused` | The managed policy does not name the vendor. |
| 403 `remote-task-acknowledgement-required` | No current acknowledgement for the connection's vendor. |
| 409 `remote-task-credential-missing` | No token is set. |
| 405 `remote-task-capability-unsupported` | The vendor lacks the operation or option. |
| 400 `remote-task-invalid` | A field or the polling settings are out of range, a token shorter than 16 characters, a repository segment of only dots, or a task id that is not the vendor's shape. |
| 409 `remote-task-conflict` | A settings change on a connection that already has stored tasks. |

**Vendor answers.**

| Status and `code` | When |
| --- | --- |
| 429 `remote-task-rate-limited` | The vendor is limiting requests. The answer carries `Retry-After` and `retryAfterMs` when the vendor gave a wait. |
| 502 `remote-task-vendor-refused` | The vendor refused. The answer carries `vendorStatus` and the vendor's own message, redacted of the token. |
| 503 `remote-task-vendor-unavailable` | The vendor is unreachable or failed. |
| 502 `remote-task-vendor-malformed` | The vendor's answer is larger than 4 MiB or lacks a field Station needs. |
| 404 `remote-task-not-found` | No such connection or task. |
| 500 `remote-task-store-failed` | Station could not read or save the task. |

**Retained maintenance.** Removing a connection, clearing its token and
withdrawing its acknowledgement work with the preview or the policy off.

**Acknowledging.** The acknowledgement body is `{statement}`. It must be the
connection view's `acknowledgementStatement` exactly.

**Reading messages.** `events` returns `{events, task, tracking,
firstSequence, missed}`: Station's stored messages after a Station sequence.
Pass `after`, or the `Last-Event-ID` header, with the last `sequence` the
client holds; a reconnecting client receives only what followed. Station keeps
a task's newest 2,000 messages within 4 MiB and cuts a message at 16,000
characters (`truncated: true`). `missed` is true when messages after `after`
were dropped before the client read them, and `firstSequence` is the oldest
kept. `sync` reads the vendor at once.

**Polling.** Station polls a task only while a client has created, written
to, synced or read it within the last 15 minutes, and stops once the task is
finished, idle or waiting for the person. After a restart nothing polls until
a client reads a task again. A task the vendor refused (not a rate limit or an
outage) is not polled again on a read; a write, cancel or `sync` restarts it.

## Opt-in native Device proof binding management

```http
GET /api/pairing/native-device-bindings/:bindingId
POST /api/pairing/native-device-bindings/:bindingId/approve
```

The native proof pilot mounts these routes only when its supported provider and
native connector are configured. Both require a current operator credential and
the `access:manage` tier; Device credentials, native proofs, account membership
and home possession cannot approve a binding.

POST accepts `{operation: "create" | "revoke", candidate}` with the exact
`NativeDeviceBindingCandidateV1` tuple and matching path ID. GET projects public
historical binding data plus `currentDeviceBinding`, which says nothing about
account or Project authority. Responses use `Cache-Control: no-store`. Missing
readback does not establish cancellation of an ambiguous approval request.
See [deployment authentication](../guides/deployment-authentication.md)
for the pilot's scope and remaining native-client limitations.

The same opt-in composition mounts a separate
[protected Device self-read](../../src-server/routes/system/native-device-proof-self-receipt-routes.ts):

```http
GET /api/auth/native-device-bindings/:bindingId/receipt
HEAD /api/auth/native-device-bindings/:bindingId/receipt
```

It requires the owning, currently paired ordinary Device's bearer and
`orchestration:read`; an account-bound Device can read before account sign-in.
Operator credentials, cookies, delegation grants and native request proofs do
not substitute for that bearer. The `NativeDeviceProofSelfReceiptV1` response
contains only the public binding tuple, historical approval/revocation state
and current Device-binding status. A missing ID and another Device's ID both
return `404 not_found`; corrupt storage returns `503 unavailable`. Responses
are not cached. Revoking the Device bearer removes self-read access, while
binding revocation or replacement remains observable by its active owner.
This read grants no account, Project or runtime authority and does not activate
a native client or authorize provisional-key deletion after an unknown outcome.
Endpoint errors include `error.version =
station-native-device-proof-self-receipt-error/v1`. Only this versioned
`not_found` response establishes a binding lookup absence; an unrelated route
or proxy error is an unavailable observation.

The desktop and mobile [native relay owner](../../src-desktop/src/native_relay_redemption.rs)
also registers the main-window `station_native_device_binding_self_receipt`
command. Its inputs are only a saved profile name and expected revision; it
reads the fixed endpoint using the current host-authorized Device bearer and
compares the complete candidate tuple. Results distinguish fresh Station
receipts from cached observations; cached positive history is
`previously-confirmed-current` with its original observation timestamp.
The command preserves the key on missing or unknown outcomes. The host peer and
account owners require its positive current-owner observation, while ordinary
route selection does not invoke it automatically. Source registration is not an
executed native IPC or packaged acceptance receipt.

The [peer owner](../../src-desktop/src/native_application_peer.rs) registers
prepare/open/read/sign/close commands. The host mints the nonce and handle,
verifies the exact Station-signed transcript and permits one bounded Device
request proof. The renderer supplies no identity claims, hashes, signing input
or connected assertion. Browser RTC remains renderer-owned.

The separate [account owner](../../src-desktop/src/native_account_operations.rs)
registers challenge/key preparation, complete local username/password exchange
body preparation, canonical GET/HEAD member-read account headers, dedicated
closed relay/Project access management headers, and fixed
invitation-acceptance and native-continuation revocation requests. It constructs
account claims using independent key custody and current host owners, with
bounded one-exchange handles, replay/expiry and post-sign key fencing. These
structured commands do not mint a principal or replace the server's current
provider/Device/Project checks. See [native account continuation](sdk.md#native-station-account-continuation-opt-in)
for the typed provider and account-body-before-Device-signing ordering.

The selected native relay member route permits bounded Station observations
and Project/shared-work reads, its fixed account operations, and the closed
relay-management/Project access management inventory. The latter uses dedicated
native account proof preparation and requires management scope plus independent
Project IAM. The account-bound gate admits only the exact native relay leaves
with current Device proof and account binding/session; `relay:manage` remains a
separate management requirement. Credential-only account-bound Devices stay
refused, and the capabilities read grants no authority.
Other SDK mutations, terminal, Agent and Task publication writes are refused;
generic operator and compute surfaces remain unsupported. Native
continuation revocation retires that continuation and its provider session,
without retiring Device custody. These are source-composed contracts, not a
fresh native enrollment, physical-device, or published application receipt.

A separate `STATION_NATIVE_ENROLLMENT_PILOT=1` composition mounts the seven
`POST /.well-known/station/v1/relay/native-enrollment/` leaves: `begin`, `login`,
`register`, `finalize`, `activate`, `status`, and `cancel`. The runtime requires
the Device-proof pilot, configured native relay and supported pending account
provider. Private current Pion provenance and an approved native installation
surface admit bootstrap requests; after `begin`, candidate proof fences each
ceremony operation. Public route classification does not waive those checks.
Operator-only surface
approval and pending-enrollment approval live under
`/api/pairing/native-relay-surfaces` and `/api/pairing/native-relay-enrollments`.
See [native enrollment](../design/native-relay-enrollment.md) for credential
sealing, activation, cancellation, recovery and evidence limits.
---


## Administer paired-device access

The operator credential, a current ordinary Device explicitly granted
`access:devices`, the host browser session, or one of the owner's own devices
with [owner-device standing](../security/remote-access-threat-model.md#owner-device-standing-2026-11-02) (with the host browser's limits) can use these
exact method/path pairs:

- `GET /api/pairing/devices`
- `POST /api/pairing/devices/:deviceId/scope` with `{ scope: string[], expectedScope?: string, resetFullAccess?: boolean }`
- `POST /api/pairing/devices/:deviceId/name` with `{ name: string }`: renames a live device. The name is 1 to 64 characters with no control or invisible formatting characters; a name another live device or open request holds is 409 `device_name_taken`. It changes the label only, never access or connections. An operator session confirms it with a passkey (a 202 `step_up_required` answer; nothing changes until the passkey check commits it), as it does a scope change. A caller admitted only by an explicit `access:devices` grant, the host browser session or an owner device may rename an ordinary device record and nothing else: never a delegation, the operator's own credentials (the host-issued browser or the desktop's local grant) or its own record (403).
- `POST /api/pairing/devices/:deviceId/machine-load` with `{ shared: boolean }`: sets whether one connected Station may read how this machine is coping. Only the Station owner can change it, from the host or one of their own devices with owner-device standing, and only for a live incoming delegation. An operator session confirms it with a passkey. The device list reports the setting as `sharesMachineLoad`, with `viewerCanShareLoad` as a display hint. Existing connections start with it off.
- `DELETE /api/pairing/devices/:deviceId`
- `DELETE /api/pairing/devices/:deviceId/record` (already revoked only)
- `POST /api/pairing/devices/:deviceId/owner` with `{ decision: 'mine' | 'keep' }`:
  the operator says whose an older device is. `GET /api/pairing/devices` marks a
  device that waits for it with `ownerConfirmation`: `self-binding-review` (tied
  to a Tailscale login nobody has answered for) or `unconfirmed` (tied to
  nobody; it acts as itself until the answer is `mine`). For a device that came
  with a Tailscale login the answer is one about that login, as below. Another
  one takes only `mine`; with nothing to answer it is 400. `ownerHostLogin: true`
  marks a device on this computer's own login.
- `POST /api/pairing/logins/owner` with `{ login, decision: 'mine' | 'keep' }`:
  whether a Tailscale login is the operator's. One record per login answers for
  everything that came under it: its devices, chats, automations and personal
  access tokens. `mine` also takes the login off the devices tied to it. A later
  answer takes the earlier one's place. A login that nothing here came under is
  404 `login_not_found`.

  Only the operator gives either answer: an approver whose own Device is bound to
  a person, the operator's own Device without owner standing, and anything an
  agent sends get 403 `approval_requires_operator`; an unconfirmed device
  administers nothing (401). Each answer is audited. An operator passkey session
  confirms it with a passkey (a 202 `step_up_required` answer). The Station app's
  own local-grant session on this computer may answer too, on these routes only:
  it holds no `access:devices`, and every other device administration route still
  refuses it. The local grant proves the operator's authority on this computer,
  not that the operator is present.

  For the owner, `GET /api/attention` carries one `login-owner` entry for each
  login that waits for an answer. This computer's own login is the operator's
  without a question while nobody else ever had access; local Tailscale is asked
  for it at the start, and again while Station runs if it gave no answer.
- `POST /api/pairing/logins/remove` with `{ login }`: takes the name of an
  answered login out of Station, once nothing stands under it. The device list
  says what does in `loginAnswers[].usedBy`; otherwise it is 409 `login_in_use`,
  as for an unanswered login and this computer's own. The operator answers for
  it as for the login itself. If the answer was `keep`,
  Station still knows that somebody else was here, without the name.
- `POST /api/pairing/requests/:requestId/confirm` records the answer to "Whose
  device is this?" for the login of a request marked `deviceOwner: 'ask'`:
  `bindVerifiedIdentity: true` for that person, `false` for the operator.
  Without the field nothing is recorded, and the login stays a question.

### Allowed addresses

The start-up list (`ALLOWED_ORIGINS` and `--allowed-origin`, read-only and
always in force) names the pages that may call this Station. The stored list
the operator edits is **bearer-only**. A page on a stored address may connect a
device with a code, and that device then uses the Station from there with its
own bearer and nothing else:

- The code request (`POST .../pairing/request`), the bearer exchange
  (`POST .../pairing/exchange` without cookie delivery) and the address check
  below carry no credential, so they need none.
- `GET /.well-known/station/v1` needs none either: which Station answers, its
  version and what it supports. Station tells that to everybody who asks. Only
  this one read is meant; nothing below the path is.
- Every other request is admitted only when it carries an `Authorization`
  bearer: the authority read and the `/api` routes, same-origin or
  cross-origin. Its `Cookie` header is removed before anything
  reads it, deployment-account authentication never runs for it, and a request
  with no bearer is refused (403 `origin_forbidden`, no CORS headers).
- A same-origin browser read carries no `Origin`, so the address it was sent to
  decides: the `Host` the browser used (the one Station's own proxy attested, or
  the request's own `Host` when nothing sits in front; `X-Forwarded-Host` is
  never read). When that address is on the stored list and is not one of
  Station's own, the request is held to the same rule at the same boundary, ahead
  of cookie admission, account authentication and the voice-port answer. A
  protected request whose only credential is a cookie is refused (403
  `origin_forbidden`), a request with a bearer is answered with the cookie
  removed, and a public route is served as it always was. A request that names no
  address of its own, and every address that is configured, is unchanged.
- CORS for a stored address is credential-free: the exact `Origin` echoed, the
  SDK's headers allowed on a preflight, and never
  `Access-Control-Allow-Credentials`.
- Never open to a stored address: the WebSocket listeners (voice included; the
  voice upgrade is refused for a loopback peer and for an off-host peer alike,
  before its own bearer is tried), the cookie exchange (a page asking for cookie delivery is refused before the offer
  is spent, and takes the bearer instead), the access request, and any change to
  this list. `GET /api/system/voice-port` answers such a page
  `{ success: true, voice: false }`.

Removing a stored address never removes a start-up one.

- `GET /api/pairing/allowed-addresses` answers `{ addresses, limit, viewerCanChange }`. Each address is `{ origin, kind: 'own' | 'startup' | 'added', addedAt? }`; a stored address that is also one of Station's own is listed once, as `own` or `startup`. `own` includes a Tailscale Serve origin only when this Station owns it (every handler is Station, no Funnel, no TCP forward); a Serve origin shared with another app is not `own`, so the operator can add it. The operator credential, an operator session and a Device granted `access:devices` may read it; only the first two have `viewerCanChange: true`.
- `POST /api/pairing/allowed-addresses` with `{ origin }` adds one. The origin is a bare `http:` or `https:` origin, checked as typed: a path, a query or fragment (even an empty `?` or `#`), user-info, a backslash, a percent-encoded or wildcard host, a trailing-dot host, a bad port or another scheme is 400 `invalid_address`. Case and a default port are normalised the way a browser writes `Origin`; one already allowed (including one of Station's own or set at start-up) is 409 `address_exists`; more than 32 stored is 409 `address_limit_reached`. The operator credential adds it (201). An operator session answers 202 `step_up_required` and adds it only after the passkey check commits. A change made with the operator session cookie must come from one of Station's own pages (403 `origin_forbidden` otherwise).
- `POST /api/pairing/allowed-addresses/remove` with `{ origin }` removes a stored one (a start-up or own address is 409 `address_fixed`; an unknown one is 404 `address_not_found`). Removing only narrows access, so an operator session needs no passkey, but it too must come from one of Station's own pages.

`GET /.well-known/station/v1/pairing/address-status` lets a page on any address ask whether this Station takes a code from it, so a device can say so before it spends one. It is the one request the origin gates let through from an unlisted address, because a browser hides their 403 from the page. It takes no credentials and no query, runs before deployment-account authentication and reads no account credential, and creates nothing: no code, offer or request is spent by asking. The answer is always `{ accepts: boolean }`: no name, no list and no source. A request with no `Origin` answers `{ accepts: false }`; a query string is 400 `invalid_request`, as on the other public pairing routes; one peer is limited to 60 reads a minute (429 `rate_limited`), counted before any origin is read. It has one CORS owner, which echoes the asking `Origin` and never sends `Access-Control-Allow-Credentials`, for a configured, a stored and an unlisted address alike. The check covers the address half of a code request. An access request also applies the browser's fetch-site rule and refuses a page on a stored address outright, so "accepted" says nothing about asking for access from another address.

A Device with `access:devices` never changes the list: it widens who may connect a device from another address. Each change is logged as `station.allowed_address.changed` with its actor and no address.

Only the operator can add or remove `access:devices`. A delegated
administrator cannot change the operator's devices while acting for another
person. A Device without owner standing cannot give an operator device both
`orchestration:operate` and `terminal:operate` unless it is the host browser.
A stale `expectedScope` is 409
`scope_changed`. Authority is checked again after body parsing; revocation or
scope withdrawal before commit refuses the change. Internal/delegation callers,
personal tokens and legacy `access:manage` do not qualify. The separate
account-bound guest allowlist excludes these routes even with the scope.
Existing full-access reset reports and live-connection retirement still apply.
Successful mutations log credential-free `station.device_access.changed` records;
revocation provenance uses `device-access` for a delegated administrator.

## People and Station groups

People `GET` is admitted by the pairing family's operator/local-grant boundary;
`access:devices` and operator sessions do not admit it. The passkey-session
browser therefore cannot open Settings People or its token controls today. Changing a group needs the operator
credential (host CLI), or an operator passkey session followed by per-action
step-up. A current Desktop or other admitted Device without operator write
authority receives `403 operator_credential_required`. An invalid or revoked
credential receives `401`.

- `GET /api/pairing/people` returns `{ people: StationPerson[] }`: everyone
  with a group assignment, a live device tied to them, or a personal access
  token (a token outlives its person's devices), each with `group`,
  `assigned`, and their tied devices' granted `scope` and `effectiveScope`
  (the scope capped by the group).
- `PUT /api/pairing/people/:principalId/group` with `{ "group": "admin" |
  "member" }` places a person (a `human:` principal id) in a group; Member
  removes the assignment. Live connections of the person's devices
  re-authenticate, and a full access the group no longer allows is reset
  (`revocations`, keyed by device id). `400 invalid_group` or
  `invalid_principal` refuses anything else.

Device lists (`GET /api/pairing/devices`) also carry `effectiveScope` on each
live device: its granted `scope` capped by its person's group, equal to `scope`
for a device tied to no person. See the
[threat model](../security/remote-access-threat-model.md#scope-model)
for what each group allows.

Each live device in that list also says who approved it: `approvedBy` is
`{ kind: 'operator' }`, `{ kind: 'device', deviceId, deviceName? }` for a
paired device's approval (`deviceName` while that device is still listed), or
`{ kind: 'unknown' }` for a device paired before Station kept this.
`widenedBy` lists the paired devices that widened its access since.

Access a paired device prepares lasts only as long as that device's right to
prepare it ([access a device prepared](../security/remote-access-threat-model.md#access-a-device-prepared)).
An invitation it made, a code claimed from one, a request it approved but
nobody has collected yet, and personal and telemetry tokens it made end when
it is removed or given another owner; an invitation or approval also ends when
its maker can no longer manage devices. Station checks again when they are
used, and an invitation or approval never gives more than its maker still
holds. Devices it approved or widened, and
Autopilot and delegation grants it made, stay with their person. The
`DELETE /api/pairing/devices/:deviceId` answer names them in
`preparedAccess: { devices: [{ id, name }], grants: [{ kind, id }] }`
(`kind` is `autopilot` or `delegation`) so the owner can remove them too.
Grant lists mark a grant a paired device made with `madeByDevice: { deviceId }`.
An Autopilot grant whose maker may no longer give full access no longer counts
and is listed with `endedWithMaker: true`.

Each device in that list also carries `viewerCanRename`: whether the reader of
the list could rename that device through `POST /api/pairing/devices/:deviceId/name`,
by the route's own rules. The operator and an operator passkey session may name
any live device. A device holding `access:devices`, a host-issued browser or an
owner device may name an ordinary device only, and never its own record, a
delegation, a host-issued browser or the desktop's local grant. The name is the
caller's to choose, so a taken or malformed one is refused on its own.
A Station that predates the field omits it: read that as `false`.

Every response, list and approval that names a device gives its name exactly as
the Station stores it. A browser an earlier release paired through a sign-in
link may still be stored as `Station local UI` or `Station local UI (n)`; it
is listed under that name until someone renames it. The SDK's list query
returns the stored `name`, and exact-name selection is a CLI feature: the CLI
selects the device by that same name. Starting the Station keeps every stored
name unchanged. It can still clean obsolete fields out of the registry, so the
file may be rewritten at startup without any name changing. A new browser is named at
issuance from its system and browser (for example `Windows · Chrome`), and any
name a person types is accepted or refused by the rules above alone.

## Personal access tokens

A person manages their own tokens from a paired device tied to them (a
verified Tailscale identity or an account), the Station's owner from a paired
device of their own with no account signed in on it. Anything else, including a
token, the operator credential, the app or browser on the Station's own
computer, a device nobody answered for and the owner's device with somebody's
account signed in, is `403 person_device_required`. So is making one from an
Agent's call:

- `GET /api/access/tokens` (`orchestration:read`) returns `{ tokens:
  PersonalAccessToken[] }`, the caller's person's tokens, never a secret.
- `POST /api/access/tokens` (`orchestration:operate`) with `{ "name":
  string, "scope": "orchestration:read" | "orchestration:read
  orchestration:operate", "expiresInDays"?: 1..365 }` returns `201 { token,
  secret }`. The secret is shown only here. A scope the calling device may not
  use now is `400 scope_exceeds_access`; a malformed body is `400
  invalid_request`; a person already holding 20 active tokens gets `409
  token_limit_reached`; a token record Station cannot trust is `503
  tokens_unavailable`; a person tied by an account Station cannot vouch for
  is `400 account_bound_person` (see below).
- `DELETE /api/access/tokens/:tokenId` (`orchestration:read`: revoking only
  reduces access) revokes one of the caller's person's tokens; anything else
  is `404 not_found`, and an untrusted token record `503
  tokens_unavailable`.

A token ends with the device that made it: when that device is removed, given to
somebody else, or becomes another Station's connection. It never does more than
that device may: narrowing the device narrows the token for good, and widening
the device again does not widen it. A token Station can't place is not deleted.
It opens nothing and lists `waiting` with an empty `effectiveScope`:

- `maker-not-recorded`: it is from before Station kept which device made a token,
  and somebody else had access to this Station, or Station can't tell. If nobody
  else ever had, it is the owner's and works.
- `maker-not-found`: Station can't tell what became of the device, for example
  because its list of devices is missing. It works again once the list is back.
- `maker-narrowed`: the device may not read here any more.

`POST /api/pairing/people/:principalId/tokens/:tokenId/keep` answers for one of
the first two, so that it works again: `{ kept: true }`, or `404 not_found` for a
token that isn't waiting for that. It needs the same authority as minting one for
a person, or the Station app's own session on this computer with the access it was
given: not one whose access was reduced, and never an Agent. Revoking works for a
waiting token as for any other, from that session too.

Tokens are kept one at a time: no address keeps several with one answer.

For the owner, `GET /api/attention` carries one `access-tokens-waiting` entry for
all tokens of the first two kinds, until each is kept or revoked. Where that
reader may keep one from there, `nextToKeep` names the first of them (`id`,
`name`, `ownerPrincipalId`, `scope`, and `madeBy` while its device is known).

A call with a waiting token is refused like any other, and says why:
`401 {"error": {"code": "authentication_required", "reason":
"access_token_waiting", "message": …}}`. It doesn't count as a guess towards the
limit on failed sign-ins.

Present the secret as `Authorization: Bearer stp_…`. The operator credential
manages anyone's tokens: `GET /api/pairing/people` lists each person's
`tokens` and whether a token can be made for them (`canHoldTokens`), `POST /api/pairing/people/:principalId/tokens` (same body; `404
person_not_found` unless a live device is tied to the person) mints one, and
`DELETE /api/pairing/people/:principalId/tokens/:tokenId` revokes one. An
operator-minted token is bounded by the person's Station group rather than
by their devices. Only the operator credential (host CLI) or an operator passkey
session with step-up can mint or revoke another person's tokens. The Desktop's
current local grant can list them and receives `403 operator_credential_required`
on writes. The owner's own tokens are one entry, `stationOwner: true`: those made
on their devices and those of a login they answered “It's mine” for. It names no
group and no devices, and setting a group for it is `400 invalid_principal`. An
owner's token acts as the owner, no further than its scope and the device that
made it. A token is refused
(`403`) on a Project’s member-administration
routes (`GET /api/projects/:slug/access`, `GET .../access/enablement` and `POST
/api/projects/:slug/access/**`).

A person tied by a Station local account can hold a token too (#3586). It
acts as that account without an account session, is held to the account's
Project membership, and works only while the account exists, is enabled and
has not been signed out everywhere since the token was made; otherwise it is
`401`. Deleting the account ends it too, and re-enabling a disabled account
does not revive tokens made before it was disabled. It must be presented alone: beside an account cookie or session
continuation, or an ingress identity, it is `401 { "error": { "code":
"account_identity_conflict" } }`. It reaches only the account-bound device
routes, minus the account routes, `/api/access/tokens` and every Project
access route (`403 account_bound_device_route_forbidden` or `403
insufficient_scope`). No personal access token, and no account-bound device,
opens the terminal or voice WebSocket, whatever its scope. Minting for an account-tied person is `400
account_bound_person` when the Station has no local accounts (any other
deployment provider), the account belongs to another issuer, or it is not
current. An account-bound device manages its own tokens through `GET`/`POST
/api/access/tokens` and `DELETE /api/access/tokens/:tokenId` alongside its
account session.

## Project sharing setting

`/api/operator/account-sharing` turns Project sharing with built-in local
accounts on or off from Settings (#4305). See
[deployment authentication](../guides/deployment-authentication.md#turn-it-on-from-settings)
for precedence, rollback and what turning it off keeps.

| Method | Body | Success `data` |
| --- | --- | --- |
| `GET` | none | `AccountSharingSettingView`: `source`, `lockedBy`, `active`, `stored`, unresolved `pending`, `lastApply`, `startupFailure`, offered `origins` and `restart`. |
| `PUT` | `{ "enabled": false }` or `{ "enabled": true, "publicOrigin": "<offered origin>" }`, at most 4 KiB | `{ "changed": false }`, or HTTP 202 with `{ "changed": true, "confirmation": { "id": "<id>", "reviewUrl": "<url>", "expiresAt": 0 } }` (`expiresAt` is an epoch timestamp in milliseconds). |

Both require the same operator authority as `/api/operator/accounts` (an
operator credential, a home-possession Device or a Device with owner-device
standing; a device-bound operator session is not accepted) and the `access:manage` pairing scope. The transaction's
distinct-origin review binds the exact choice and revalidates authority and
state before staging and requesting a handoff. Responses are
`Cache-Control: no-store`. Refusals use the `success: false` envelope with a
`code`:

| Status | `code` | When |
| --- | --- | --- |
| 403 | `operator_required` | The caller is not the Station operator. |
| 404 | `feature_preview_disabled` | An older Station whose `project-sharing-setting` preview is off. |
| 400 | `invalid_request` | The body is malformed, too large or has another field. |
| 400 | `origin_not_offered` | `publicOrigin` is not a selectable offered origin. |
| 409 | `set_by_deployment` | Deployment variables decide; the message names them. |
| 409 | `restart_unavailable` | No process supervisor runs this Station. |
| 503 | `consent_unavailable` | The separate review listener, address, session or transaction is unavailable. |

The consent decision reports a refusal if staging or handoff fails. Withdrawal
is attempted, but a failed withdrawal can leave an unarmed pending choice;
the read exposes it and boot does not adopt it. A post-rename sync failure
while arming is an indeterminate publication and is not reported as a failed
decision, because the new generation may observe it.

## Create a device invitation

`GET /api/pairing/endpoint-suggestions` uses pairing-management admission and
revalidates the principal after lookup. Its raw JSON is
`{ "endpoints": string[], "source": "tailscale-serve" }`, with at most eight
canonical HTTPS origins, or an empty list when no mapping can be established.
The daemon resolver checks this node's own Serve configuration against the
Station API/UI-proxy port and returns only origins this Station owns: a
listener shared with another app, a raw TCP forward or Funnel is left out,
because a page there is refused as `Origin`. This is configuration evidence,
not phone reachability or approval; it does not enumerate other tailnet nodes,
use allowed origins as mapping evidence or change Tailscale settings. The web
app now reads it only to learn whether this device may invite another
(`useThisDeviceAccess`); **Connect a device** takes its addresses from the
routes below, and opens a code for request-time approval on the first
one.

`POST /api/pairing/endpoint-check` with `{ "endpoint": string }` asks whether
a typed HTTPS address answers as this Station before a code carries it. The
host reads `<endpoint>/.well-known/station/v1` itself (no credentials, no
redirects, a 5-second deadline for the whole read, 64 KiB cap) and answers
`{ "endpoint": "<origin>", "result": "same-station" | "different-station" |
"unreachable" }` with `Cache-Control: no-store`. It has the authority of
`POST /api/pairing/offers` and refuses agents (`403`); an unauthenticated or
revoked caller is `401`; plain HTTP, a loopback or unspecified host
(`localhost`, 127/8, `::1`, `0.0.0.0`, `::` and their IPv4-mapped forms, the
same `isLoopbackOrUnspecifiedHost` rule the panel applies), embedded
credentials or a non-URL is `400`; more than four checks at once is `429`. A host without it
answers `404`, and **Connect a device** then creates the code unchecked
([Connections](../guides/connections.md#check-a-typed-address),
[contract](../../packages/contracts/src/station-routes.ts)). A pairing code carries a secret and the phone's decoder accepts only
HTTPS, so cleartext LAN or Tailscale IP routes and loopback are never offered.
The offer service itself accepts private-network HTTP.

`GET /api/system/routes` is a read-tier leaf any paired device may call. It
answers `{ "environmentId": string, "routes": [{ "kind": "lan" | "tailscale" |
"tailscale-https", "url": string }] }`: the private LAN and Tailscale addresses
the API listener accepts on, with its port, the node's MagicDNS name on that
port when the listener accepts on its Tailscale address, and the Tailscale Serve
origins this Station owns, from the same resolver as above. A loopback-only listener reports no listener
addresses. Hosted deployments answer `404` and the handshake omits the
`connectionRoutes` capability. A client learns these as routes to the same
saved Station and still checks each against the public handshake before use
([Station routes](../design/station-routes.md),
[service](../../src-server/services/connections/station-routes.ts)).

With **Dynamic HTTPS routes** on, a local operator using the built-in account
provider can request `GET /api/system/routes?purpose=invitation`. The response
can include `invitation: { defaultOrigin, passwordOrigins }` for configured
HTTPS origins admitted by both account and browser policies. Without that
setting, permission or a suitable alternative, this field is absent.
`POST /api/pairing/endpoint-check` with `purpose: "invitation"` requires an
exact eligible origin and the same setting and operator checks. It returns
`403` if admission fails. In addition to the public handshake it checks
`/account/join` and the local password issuer at `/api/account-auth` without
credentials or redirects. Only a response with `purpose: "invitation"` and
`result: "same-station"` confirms the address. Both responses use
`Cache-Control: no-store`. The invitation token stays in the link fragment.

On a personal Station (a hosted one answers `404`), three pairing leaves
explain and fix a missing HTTPS route. They graduated from the
`host-reachability` Feature Preview on 2026-12-21; an older host with the
preview off answers the read and publish leaves with a typed `404`
([Connections](../guides/connections.md#make-this-station-reachable-from-connect-a-device),
[service](../../src-server/services/connections/tailscale-serve-exposure.ts)).
They carry the authority of creating an invitation: the operator credential, or
a current credential held on this computer (the desktop local grant or a
`station open` browser), never an agent; any other caller is `403`.

- `GET /api/pairing/reachability` answers `StationReachability`: `code`
  (`reachable`, `no-tailscale`, `magicdns-off`, `serve-elsewhere`,
  `not-published` or `lan-http-only`), an optional `detail`, `listener`
  (`loopback` or `network`), `tailnetHost`, this Station's `published` Serve
  origins and `canPublish`. Under managed policy it answers
  `managedPolicy: true, canPublish: false` without running Tailscale.
- `POST /api/pairing/reachability/tailnet` maps the first free HTTPS Serve port
  (443, 8443, 8444, …) to the API port, or reuses a mapping that already proxies
  to it, then waits until `/.well-known/station/v1` at the new origin reports
  this `environmentId` (dialling this node's Tailscale address under its
  MagicDNS name). It answers `201` (or `200` when reused) with
  `{ origin, configured }`. It never changes a mapping that proxies elsewhere,
  never enables Funnel, and removes its own mapping when the probe fails.
  Refusals: `managed_policy` (403); `tailscale_unavailable`, `magicdns_off`,
  `no_free_port`, `port_taken` and `probe_mismatch` (409); `serve_failed`,
  `serve_unverified` and `remove_failed` (502); `probe_unreachable` (504). The
  last two of the 502s mean the address may still be shared and carry
  `origin` and `teardown`, the command that removes it by hand.
- `POST /api/pairing/reachability/tailnet/remove` with `{ origin }` turns off a
  Serve listener that proxies to this Station (`{ status: "removed", origin }`);
  any other origin is 409 `not_owned`, and a removal Tailscale refuses is 502
  `remove_failed` with `origin` and `teardown`.


`POST /api/pairing/offers` accepts `endpoint`, optional `scope`, and optional
`approval: "on-create" | "on-request"`. **Connect a device** sends
`on-request`, including for a newly published tailnet address. Its recipient
shows the matching number for the approver to type. The host CLI can send
`on-create` to approve the selected access at creation. Its first recipient can
then request and exchange it once before expiry. The returned offer retains its existing wire shape; the approval
record is private server state. `DELETE /api/pairing/offers/:offerId` cancels it.

The default is `on-request` for older callers and the desktop SSH flow. Public
access requests always need confirmation; a requester cannot set its own
approval policy. A preapproved or delegation offer mints a device with no person
binding, so only the operator may open one: an approver whose own Device is
bound to a person gets 403 `approval_requires_operator` (authority model v2).
Preapproved offers must be ordinary Devices with an explicit
scope that excludes `access:manage` and protected operator-promotion scopes,
including `relay:manage`, `access:approve` and `consent:decide`. Explicit
`coding:exec` and `approval:full-access` Device-use grants remain available.
Invitations do not grant the creator's private host-possession provenance.

A host-issued browser session may create/cancel invitations, decide pending
requests and manage already-paired Devices while retaining its effective
`access:manage`. On a personal Station, one of the owner's own devices that
already holds a host shell has the same standing and limits
([owner-device standing](../security/remote-access-threat-model.md#owner-device-standing-2026-11-02)). Its server-recorded `home-possession` locality and `ui-bootstrap`
mint kind distinguish it from an ordinary Device with the same wire scope.
This does not grant the operator credential, people/account administration, passkey
administration, or the native consent broker's `local-grant` authority.
The browser cannot transfer protected management or consent scopes through
either offer mode, final request approval, or newly added Device permissions.
Existing operator request-time approval and explicitly promoted Device
administrators keep their separate authority.

## Enroll a local client

With the default-off `pinnedLocalHost` setting on (the `pinned-local-host`
Feature Preview until 2026-12-21), the Station app or CLI on
the same computer obtains its credential through two public routes. Both
are served only on the pinned TLS listener, whose port the Station writes to
`<STATION_HOME>/runtime/host-tls.json`. The
[trust design](../design/local-host-trust.md#host-enrollment-the-one-mint)
gives the protocol, and
[`pinned-host-client.ts`](../../packages/shared/src/pinned-host-client.ts) is
the Node client.

- `POST /.well-known/station/v1/host-enrollment/requests` with
  `{ id, clientId, environmentId, purpose, deviceKey, deviceName, mac }`.
  `id` names a request file the caller created under
  `<STATION_HOME>/runtime/host-enrollment/requests`; `purpose` is `desktop`,
  `cli`, `browser` or `api-docs`; `mac` proves the file's nonce over the
  other fields and the identity pin. The Station takes the file, whatever the outcome, and
  answers `{ challenge, expiresAt }`.
- `POST /.well-known/station/v1/host-enrollment/requests/:id/complete` with
  `{ mac, signature }`: the same proof bound to the challenge, and the
  device key's signature of it. Success answers
  `{ environmentId, device, credential }`. The Device carries the
  `desktop-host` or `cli-host` mint kind and appears under paired Devices.
  The `browser` purpose issues no credential and records no Device: success
  answers `{ environmentId, token, path }`, a single-use browser sign-in
  token that replaces any unspent launcher token, which the browser redeems
  at `path`, the ordinary `pairing/ui-bootstrap` route. `station open` uses
  it for a home with an identity key. `api-docs` answers the same way from
  the API docs slot, which neither link spends for the other (#1259).

Refusals are `{ error }` with one of `invalid_request` (400),
`enrollment_refused` (403), `home_unsafe` (409), `enrollment_expired` (410)
or `enrollment_limited` (429, at most five proven reservations a minute and
three pending; a request that proves nothing is not counted). `pinned_listener_required` (403) answers the plain listener,
`credential_not_allowed` (403) a request that carries `Authorization`,
`Cookie` or `Origin`, and `404` with `feature_preview_disabled` and
`setting: 'pinnedLocalHost'` a Station whose private connection is off. The
code stays for Station app and CLI releases that predate the setting. The issued credential is accepted only on the pinned
listener; elsewhere it fails as an unknown credential.

## Device proofs and local host administration (preview)

A `desktop-host` bearer alone is a local operator that may not decide for
the person: the `/api/pairing` family refuses it, and so does every check
that requires the desktop approval authority. A request on the pinned
listener that also carries a device proof holds that authority for that
request only. [`host-device-proof.ts`](../../packages/shared/src/host-device-proof.ts)
defines the format.

- `POST /api/auth/device-proof/nonce`, no body, as a `desktop-host`
  credential on the pinned listener, answers `{ nonce, expiresAt }`. A nonce
  is good once, for 60 seconds, for that device only, and is discarded if
  the listener restarts. Eight may be outstanding per device (`429
  proof_nonce_limited`). Any other caller gets `403 desktop_host_required`.
- The proof is the header
  `station-device-proof: v1.<nonce>.<signature>`. The signature is P-256
  ECDSA (SHA-256, `r || s`, base64url) by the enrolled device key over these
  length-prefixed UTF-8 fields: `station-host-device-proof/v1`, the identity
  pin, the device id, the method, the path and query, the nonce and the
  lowercase hex SHA-256 of the body. A proof that does not hold refuses the
  request with `401` and `{"error":{"code":"device_proof_invalid"}}`. Its
  nonce is spent either way.

With a proof, the Station app may use these routes:

- the pending-request routes below;
- `GET` and `POST /api/pairing/local-host/cutover`. The GET answers
  `{ cutOver, cutoverAt }`: `cutOver` says whether the home has cut over and
  `cutoverAt` when, in milliseconds since the epoch. It is `null` before a
  cutover, and also when the record cannot be read: such a home counts as
  cut over at an unknown time, and every browser session is refused until
  the cutover is taken again. The POST, also open to the
  operator credential, takes the cutover described in the
  [threat model](../security/remote-access-threat-model.md#pinned-local-listener-and-host-enrollment-setting-2026-12-21)
  and answers `{ cutoverAt, revokedDevices, deniedRequests }`. Without the
  pinned listener serving it answers `409 pinned_local_host_required`.
  Taking it again changes nothing. After a cutover, the per-boot secret's
  exchanges answer `410` with `{ error: "local_access_retired", remedy }`:
  update the Station app or CLI and connect again.
- `POST /api/pairing/devices/self/rotate` with exactly
  `{ "credential": "<32 random bytes, base64url>" }`, a value the client
  generated and holds as pending. It answers `{ deviceId,
  previousValidUntil }`. The replaced credential keeps working until the
  new one is first used or for 5 minutes, whichever is first. Asking again
  for the value that is already current changes nothing and answers the
  same. Refusals are `{ error }`:
  - `400 invalid_request`;
  - `403 desktop_host_required`;
  - `409 rotation_pending`, for another value while the overlap is open;
  - `409 credential_unavailable`, for a value already held.
- `DELETE /api/pairing/devices/:deviceId` for the app's own device id
  revokes its own record. Another device's id is refused as before.

`GET` and `POST /api/pairing/local-host/identity` preview and replace the
host identity key. Only the operator credential may use them, and never on
the pinned listener. The POST names the previewed pin as
`{ "confirmPin": "<pin>" }`. Replacing the key ends every host-enrolled
record and pending enrollment, and clients must enroll again.

## Decide a pending paired-device request

A current operator, qualifying local-grant credential, a `desktop-host`
credential on a request with a device proof, host-issued browser
session with its private `ui-bootstrap` provenance and effective `access:manage`,
a Device with owner-device standing, or a Device explicitly promoted with
`access:approve` can use these exact routes:

- `GET /api/pairing/requests`
- `POST /api/pairing/requests/:requestId/confirm`
- `DELETE /api/pairing/requests/:requestId`

The promotion satisfies the pending-request route scope without granting
`access:manage`. A Device tied to a person uses it only while that person's
Station group (Admin) allows it. Authority is rechecked before publishing a decision. It does
not admit other Device-management routes or verified-person/account binding.
Ordinary Device presets do not include the promotion.

Each listed request carries the `scope` the device asked for (or its offer
carried). An authorized approver also sees `numberEntry` with `here` for a
direct decision or `passkey-page` for entry on the consent origin.

New clients send `"showsMatchNumber": true` on a public access request or a
claim of a waiting pairing-code offer. A pre-approved offer can still be
claimed without the declaration. A waiting request without it gets
`400 update_required`. The requesting device receives a six-digit
`matchNumber` in the 202 response with `Cache-Control: no-store`.

For direct approval, submit the device's six digits as the string
`matchNumber` in the `confirm` body. Missing or malformed values leave the
request pending. A wrong six-digit value ends the request with
`409 match_number_mismatch`. The requester can read
`reason: "match_mismatch"` only in the denial for an exchange with that exact
request's proof. An operator session stages the decision without a number.
Enter it on the consent origin and confirm with a fresh passkey. A device's public access request
(`POST /.well-known/station/v1/pairing/access-request`) may name `scope`:
exactly one of `orchestration:read` (Read-only) or `orchestration:read
orchestration:operate terminal:operate` (Standard), plus optionally
`coding:exec` and `approval:full-access`; anything else is 400
`invalid_request`. Omitted, the request still receives the historical default
grant, `access:manage` included. Its 202 response carries `operatorCli`, the
operator CLI command on this host (`npx @kontourai/station-cli@nightly` on a
nightly build, otherwise `npx @kontourai/station-cli@latest`), and `deviceName`,
the name the request was accepted under. That differs from the requested name
when it was taken (`Browser (2)`), and it is the name the approver sees. A
Station that predates the field omits it.

`confirm` may take `{ "scope": "<space-delimited>" }`: what the approver keeps,
a non-empty subset of the request's scope, for an ordinary device request only
(not a delegation, relay or account binding). Omitted, it keeps everything
requested except `coding:exec` and `approval:full-access`. Those two then stay
only if the operator put them in the pairing code. Such an approval is still
judged by everything requested, and a request for only those two needs a
`scope`, otherwise it gets 400 `invalid_request`. Every approver but the operator in person and a Device with
owner-device standing is capped at its own effective scope (its group
ceiling applied): a Device can't hand out what it doesn't hold, so a request
that keeps more is refused with 403 `approval_requires_operator` and may be
approved with the rest left out. Keeping `coding:exec` or `approval:full-access`, or keeping both
`orchestration:operate` and `terminal:operate` (which gives the new Device
owner-device standing), needs the operator
credential, a qualifying local-grant credential, that host-issued browser
session, a Device with owner-device standing, or an operator passkey session
followed by per-action review; an `access:approve` Device or
an unauthenticated approval is refused with 403
`{ "error": "approval_requires_operator", "operatorCli": "…" }` and may approve
the rest with them left out. Every such 403 carries `operatorCli`. A device
pairing **Needs attention** item carries `requestKind` (`device` or
`delegation`) for a non-account-bound request, to a reader who can decide it,
and the scope in one of two fields: `requestedScope` for an ordinary device
request, which a client may let the approver trim, and `delegationScope` for a
delegation, which is approved as asked and only described. Beside
`requestedScope`, `unchosenScope` names what `confirm` keeps when it carries no
`scope`. `ownDeviceActsAsOwner: true` says that this Device, approved as the
operator's own with the work and terminal access it asks for, has owner-device
standing, so the two change nothing on it. A hosted Station never sends it. An older Station omits `unchosenScope` and keeps everything requested, so send the
kept `scope` whenever a request names one of the two. A delegation never
carries `requestedScope`, so a client built before `delegationScope` offers no
list to edit that `confirm` would refuse. `viewerCanApprove` and `viewerCanDeny` say, per request, which of
the two calls that reader could make with these routes' own caller and kind
rules: a host-issued browser or owner device is refused a delegation in both
directions, and a device holding only `access:approve` is refused a request
that keeps `coding:exec`, `approval:full-access`, a host shell, or anything
beyond its own scope. `viewerCanDecide` is true
when either is. A reader who can do neither is told one is waiting, not whose or
what.

A live operator passkey session approving an ordinary Device request receives
202 `step_up_required` and a transaction review URL. No pairing approval is
committed until a fresh passkey assertion on the consent origin. The request
and kept scope are rechecked at commit; delegation, relay, and identity-binding
requests cannot use this path. A refusal may include `signInUrl` when remote
operator sign-in is configured.

At `/api/environments/peers/enrollments`, GET checks this sign-in's ability to
start a task connection (`data.canEnroll`). An operator can start one directly.
On a personal Station, a sign-in minted by the desktop app or local launcher
can POST a destination for review. Until the operator approves it, status is
`awaiting-owner`. A host released before the **Local task connections**
preview graduated (2026-12-21) answers Device requests with 404 and
`feature_preview_disabled` while that preview is off. An ineligible
Device cannot use an enrollment ID as a grant. The response never returns the
exchange proof or outbound bearer. See [the SDK route and lifecycle contract](sdk.md#station-peer-enrollment)
and [the trust boundary](../security/remote-access-threat-model.md#server-owned-station-peer-enrollment).
Receiver approval above does not establish Project membership or execution consent.

With this preview enabled, `GET /api/environments/peers` includes an opaque
`removalRevision` only for a current operator credential. Confirm removal
with `DELETE /api/environments/peers/:environmentId/revisions/:revision`.
A changed entry returns 409. A missing entry or disabled preview returns
404. Read the inventory again before a new decision. Do not fall back to
the unconditional operator DELETE. Removing the sender's entry leaves the
receiver's grant in place.

For incoming delegation grants, `GET /api/pairing/devices` includes
`viewerCanRevoke`. This describes the current viewer's access. The receiver
rechecks the caller on `DELETE /api/pairing/devices/:deviceId` and requires
a fresh passkey assertion for operator sessions.

An `access:manage` caller can use
`GET /api/environments/peers/readiness?environmentId=<id>&updatedAt=<timestamp>`
with the two values from a saved peer. The sending Station checks the public
handshake at that saved address without sending credentials. The response
contains `{success:true,data:{environmentId,apiBase,updatedAt,readiness}}`.
The check can join one in progress. A busy sender returns 429 with
`Retry-After`. A changed connection returns 409. Losing access returns 403.
A disabled preview returns 404 with `feature_preview_disabled`. Reachability
does not grant execution permission.

With the same preview, permission and query,
`GET /api/environments/peers/machine-load` asks a saved peer how its machine
is coping. The sending Station checks the peer's identity first, then presents
its saved credential. `data.state` is `shared` (with `load`), `not-shared`,
`unsupported` for a peer that cannot report it, or `unavailable`. A shared
reading is reused for five seconds. Agents are refused.

When an owner approves an incoming delegation,
`POST /api/pairing/requests/:requestId/confirm` accepts
`shareMachineLoad: true` beside `matchNumber`. Send it only for a request that
carries `offersLoadSharing`. Older Stations refuse the field. Without it the
connection shares no load.

## Linked conversation history

The personal [history routes](../../src-server/routes/system/linked-conversation-history.ts)
are served only on personal Stations. Read
`GET /api/auth/history-link` on the paired device. To link, use the connection
where Tailscale verifies the account. Review the Station, device and account
and POST the exact returned `decision` to the same path. To unlink, repeat
the review on either connection. A stale decision returns 409.

Use `GET /api/auth/history-link/conversations?revision=…` with the current
linked revision. Supply the opaque `cursor` from `next` to continue a page.
A page can contain no eligible conversations and still have a next cursor.
Supply `conversation` instead to read text from the latest Session. Use the
returned `previous` or `next` index as `session` to move between Sessions.
A restart can invalidate cursors. Start again from the current decision.
Unlinking blocks further linked reads. No original conversation, Project,
attachment or command grant changes. See the [SDK limits](sdk.md#linked-conversation-history).

## Operator session reads

A paired browser can sign in at `<consent origin>/operator/sign-in` with an
operator passkey. Ceremony POSTs exist only on that separate listener:
`/operator/sign-in/options` (one-use rendered nonce) and
`/operator/sign-in/complete` (one-use assertion challenge). They require the
configured Host, exact Origin, `Sec-Fetch-Site: same-origin`, JSON, and a live
paired-device cookie. Completion sets `__Host-station-operator` (Secure,
HttpOnly, SameSite=Strict, Path=/, no Domain).

The main API accepts a live device-bound operator session on these exact read leaves:

| Method/path | Response |
| --- | --- |
| `GET /api/pairing/devices` | Existing `devices` inventory plus `operatorSession: { expiresAt, idleExpiresAt, signInUrl }`. |
| `GET /api/operator/session` | Own current session: `signedIn`, `expiresAt`, `idleExpiresAt`, `signInUrl`, `signOutUrl`. |
| `GET /api/operator/passkeys` | Operator's active passkeys, public metadata only. |
| `GET /api/pairing/device-access-transactions/:id` | `{ status, effect? }` for this session's own transaction; another session gets 404. Outside-agent transaction IDs look unknown until R6; otherwise the operator credential may read any transaction. Secrets are never returned. |

The server enforces 15 minutes without operator activity and a 12-hour
absolute deadline. User-initiated reads extend idle time; requests marked
`X-Station-Background-Refresh: 1` validate expiry without extending it. Device or passkey revocation, environment reset and operator
credential rotation end the session. An expired, mismatched or invalid session
returns 403 `operator_session_required` with `signInUrl` when the caller
presents a recognized, live Device credential by bearer or device cookie.
A bearer-only caller also receives this 403 even with a valid operator session:
the session requires its bound Device cookie. Signing in again cannot make a
bearer-only transport use the session; use the paired browser with that cookie.
Revoked and reset credentials do not count; it returns 401 only when no live
Device is presented. This changes only the refusal status, not authority.
Ordinary admission runs first, independently of the operator cookie. An alias
credential without its account continuation gets 401
`account_authentication_required` and `X-Station-Authentication-Failure: account`
whether or not an operator cookie is present, including on the inventory leaves
where a plain recognized Device gets 403. This prompts account sign-in without
removing the Device credential. A request an operator session serves is never
counted as an authentication failure, even beside an invalid bearer: it is not
audited as `credential_invalid` and it resets the failure limiter. The panel offers operator sign-in
for the 403 and asks to reconnect the Device for `401 operator_session_required`.
The session binding still requires device verification, alias admission and
account-bound policy. A refused inventory read can include `signInUrl`
when remote sign-in is configured. Same-origin plugin code can make these reads
while signed in. The session cannot mutate directly: the action requests below
return 202 without applying anything. Both `DELETE /api/operator/session` and
`DELETE /api/operator/sessions` remain refused; remote revoke-all is a follow-up.
Sign out instead at the consent origin's
`GET /operator/sign-out` and nonce-bound `POST /operator/sign-out`. A valid
nonce and origin clear the cookie even after session expiry. Cross-site page
navigations are refused before charging the render budget; `same-origin`,
`same-site` and `none` navigation metadata are accepted.

See [Operator passkeys](../guides/operator-passkeys.md) for setup and recovery.
Real DNS-origin, physical authenticator and synced/hybrid sign-in verification
remain owner-run, **NOT_VERIFIED** by the local virtual-authenticator journey.

### Per-action operator passkey step-up

Each of these requests with a live operator session returns
`202 { status: 'step_up_required', transaction: { id, reviewUrl, expiresAt } }`:

- `POST /api/pairing/devices/:deviceId/scope`
- `POST /api/pairing/devices/:deviceId/name`
- `POST /api/pairing/devices/:deviceId/owner`
- `POST /api/pairing/logins/owner`
- `POST /api/pairing/logins/remove`
- `POST /api/pairing/devices/:deviceId/machine-load`
- `POST /api/pairing/requests/:requestId/account-consent`
- `DELETE /api/pairing/devices/:deviceId`
- `DELETE /api/pairing/devices/:deviceId/record`
- `PUT /api/pairing/people/:principalId/group`
- `POST /api/pairing/people/:principalId/tokens`
- `DELETE /api/pairing/people/:principalId/tokens/:tokenId`
- `DELETE /api/pairing/operator-passkeys/:id`

No mutation happens at creation. The owning paired browser opens `reviewUrl` on
the configured HTTPS consent origin and confirms with UV. Its JSON
`POST /consent/:id/decide` requires that origin and Host, same-origin Fetch
Metadata, the current one-use render nonce, the owning live operator session,
and, for approval, an assertion bound to this transaction's exact fingerprint.
`{ decision: 'deny', nonce }` denies without a passkey and records terminal
`denied`; a later approval is refused. Bodies are capped at 32 KiB. Only
`operator-passkey` can approve; other consent authorities and the native review
path cannot commit these transactions. A changed expected state after a verified
assertion closes the transaction as `target_changed`; the status read preserves
that terminal outcome even if the old state is restored. An operator session
that ends mid-commit closes the transaction as `session_ended`, with sign-in
guidance. Both terminal refusals record a `closed` audit event with the reason.
Expired requests and replays refuse the commit. Passkey revocation requires a different active passkey.
Using the passkey being revoked returns `409 { error: 'commit_refused', detail }`
with guidance to use another passkey, keeping the transaction `pending`. Reopen
the review for a fresh nonce. Other `commit_refused` errors and invalid assertions
also leave it pending. Status reads report `pending`, `approved`, `denied`,
`expired`, `target_changed` or `session_ended`.
There is no step-up window, and step-up/status polling never extends the session.

A successful transaction's `effect` is the direct route's response body. Token
minting is the exception for secrets: only its initiating consent-origin commit
response contains `secret`, once; later reads expose token metadata only. A lost
secret response requires revoking that token and minting another. Existing host
and independently granted `access:devices` paths retain their direct behavior;
raw-credential host-secret enforcement remains S1b. See the
[canonical target fingerprints](../design/operator-device-access.md#31-components).

## Operator passkey administration (host)

`GET /api/pairing/operator-passkeys` lists enrollment availability, active
passkeys (metadata only: id, label, relying-party ID, origin, transports,
timestamps) and pending enrollment requests **without their codes**.
Each pending request carries `requester` (`kind`, the first eight characters of
`deviceId`, `pairedAt`, `scope`) from the pairing registry, beside the
device-chosen `deviceLabel`. `POST .../requests/inspect` takes
`{ "code" }` and returns that without confirming. `POST .../requests/approve`
takes `{ "code", "device"? }`; `device`, when sent, must be a prefix (at least
four characters) of the requesting device's id or nothing is confirmed (409
`device_mismatch`). `POST .../requests/deny` takes `{ "code" }` and also
withdraws a confirmed request whose passkey is not yet created. Bodies over 1 KiB
are refused (413). `DELETE /api/pairing/operator-passkeys/:id` revokes
a passkey directly for the operator credential, or opens the different-passkey
step-up described above for an operator session. The enrollment confirmation
routes still accept only the operator credential; a paired device holding
`access:manage` is refused (401 `authentication_required`, pinned by a test that lets the device reach the handler). Errors: `invalid_code` (404), `device_mismatch` (409), `device_gone` (409, the requesting device was revoked or unpaired after it asked; pending requests also show its current scope and `active`), `rate_limited`
(429, with `retryAfterMs`), `passkey_not_found` (404), `enrollment_unavailable`
(503, no trusted HTTPS approval origin is available from the legacy startup setting or the enabled dynamic publication preview), `store_unavailable` (503, the passkey store cannot be opened privately). Each error carries one fixed message per code, and an unexpected failure returns `internal_error` (500) with a generic message and no cause text. The browser half is served on the
consent origin under `/operator/passkeys/enroll`; see the
[enrollment guide](../guides/operator-passkeys.md). Owner:
[host routes](../../src-server/routes/operator-passkeys/operator-passkey-host-routes.ts),
[service](../../src-server/services/identity/operator-passkey-enrollment.ts).

## Bind a paired device to its verified person

```http
POST /api/pairing/requests/:requestId/confirm
```

```json
{ "bindVerifiedIdentity": true, "matchNumber": "482913" }
```

This explicitly approves a **verified Tailscale-person binding** for a pending
Device request. The [confirmation route](../../src-server/runtime/routes/runtime-routes.ts)
requires a current operator credential, a qualifying local-grant credential,
or an `access:approve` device bound to a person; UI-bootstrap locality or an
internal token alone cannot approve this binding. The request must have
server-verified Tailnet identity. The server chooses the subject; the body
cannot supply one.

**Every Device belongs to a principal** (authority model v2). Approving
without a binding makes the Device the operator's ("This is my device") when it
asked without a Tailscale login or under one recorded as the operator's. Under
a login recorded as somebody else's it waits. Under one nobody has answered for
it waits too, once Station has read this computer's own login; until then it
acts as the operator's. Only
the operator may approve without a binding. An approver whose own Device is bound to a
person must send `bindVerifiedIdentity: true`; a bodyless or unbound approval
from them returns 403 `approval_requires_operator`, as does any approval of a
request with no verified identity. Such a binding records that person as
`approvedBy`.

A request whose principal cannot be resolved (for example a Device bound to
one person arriving with another person's Tailscale identity) is refused with
403 `{ success: false, error: { code: 'forbidden' } }`, never a server error.
`GET /api/projects` from another Station's delegation credential is 403.

A remote Station's own principal is `station:<deviceId>`. A Station released
before that kind does not send `X-Station-Principal-Kinds: station` and reads
its own principal in JSON answers as `human:device:<deviceId>`, the form it
knew. Stations of this release send the header on their own calls.

`GET /api/pairing/requests` reports each pending Device request's
`deviceOwner`: `operator` (approval binds it to the operator; nothing to ask),
`ask` (the request came under a verified Tailscale login that is not recorded
as the operator's, so offer "This is my device" or that person's Device),
`person` (the
viewer is not the operator, so approval binds the requester) or
`operator-required`. Delegation and account requests, and older Stations, omit
it.

Invalid fields/types return 400 and insufficient authority returns 403. This
verified-person binding is unavailable in hosted mode (409
`person_binding_unavailable`). Ordinary personal Device requests can still be
approved by the operator with a matching number; the Device is then the
operator's. Account/relay enrollment that
requires an account binding cannot use that ordinary path. The separate
`bindAccountIdentity` option is mutually exclusive with `bindVerifiedIdentity`.

For browser account binding, `POST /api/pairing/requests/:requestId/account-consent`
accepts an empty object and requires a current Device-bound operator session.
It returns `202 step_up_required` with a transaction and consent review URL;
the POST itself grants nothing. Enter the number on the consent origin and
confirm with a fresh user-verified passkey. The server commits the pinned
request and account after rechecking their state and the operator session.
The `confirm` endpoint remains the host CLI path for `bindAccountIdentity`
with the matching number. The dedicated provider-verified relay path can
confirm its own server-marked enrollment without a number.

Host `POST .../confirm` returns `personBindingApproved: true` and the binding
receipt. The browser's consent decision returns `status: 'approved'`; the
owning session can read the effect, including `personBindingApproved` and
`principalBinding`, from `GET /api/pairing/device-access-transactions/:id`.
The subsequent one-time exchange returns the Device with its binding and persists
the binding with the Device credential, including provider/subject and approval
provenance. A Tailscale-person binding changes identity resolution; it does not
add wire scope or Project membership, or relabel existing history.

An account-bound public access request is capped to `orchestration:read` at
creation and checked again at confirmation and exchange. A browser-cookie
exchange of another account binding also issues at most read scope. Project
administration requires an eligible membership role and a separately promoted
Device with `orchestration:operate`.

The [principal owner](../../src-server/runtime/bootstrap/orchestration-request-principal.ts)
uses that approved binding on direct requests and rejects a conflicting live
identity. Devices bound to the same provider/subject resolve to the same person;
revoking a Device removes that grant from active authority.

The [pairing panel](../../packages/connect/src/react/DevicePairingPanel.tsx) asks
**Whose device is this?** ("This is my device" or that person's) when
`deviceOwner` is `ask`, with nothing chosen in advance, offers **Recognize this
device as …** when the request's login is already recorded as the operator's
(`operator`), and binds the requester without asking for `person`;
`station environment access approve <request-id> --bind-person` carries the same
explicit choice through the [CLI owner](../../packages/cli/src/commands/environment.ts).
See [Project membership and enrollment](../design/project-membership.md) for the
separate account-binding and membership paths.


### Review an immutable Task output

In personal Station, `POST /api/tasks/:taskId/room/output-feedback` accepts
`{proposalId, occurredAt, target: {outputId, digest, taskCreatedAt}, review, text}`.
`digest` is the retained output's `sha256:` value, `taskCreatedAt` identifies the
Task incarnation, and `review` is `comment`, `changes-requested` or `accepted`.
The server derives the human principal and requires current room message-write
authority. Agents cannot append this body. A fresh statement must resolve an
output in that Task and Project with the exact digest and Task incarnation.

The statement enters the same ordered, attributed room history and stream as
conversation messages. `accepted` means that reviewer accepted this version;
it does not change Task status, approve a workflow, or establish quality. Room
history labels feedback from a different Task creation time as an earlier Task
version; retained review never establishes acceptance of a replacement Task.
Use the same proposal ID and unchanged payload after an uncertain response.
Current authority is rechecked before a duplicate receipt is returned; exact
retries survive output deletion and room-record retention. Changed content
under that ID conflicts. Fresh statements about a deleted output are refused.

Rooms retain existing v2 record bytes. The first output review and later writes
use v3; a durable per-room database trigger rejects v2 inserts after that room
has adopted v3, including after its feedback records have expired. Legacy
readers may be unable to read a room once it contains v3 records.

The Task output UI offers review only after authorized downloaded bytes match
the selected version's length, ETag and SHA-256 digest. Supported plain-HTTP
browser connections use the pinned portable SHA-256 implementation when
SubtleCrypto is absent. Text/JSON previews are
bounded and safe PNG previews retain the existing download policy. Other media
remain download-only; loading bytes does not prove a person inspected them.
Drafts and uncertain retries are guarded when hiding or deleting the output.
Invited/public result reads currently omit output feedback: their human-history
projection includes conversation messages only. Invited/public participation,
browser acceptance and installed delivery require separate evidence from these
source contracts.

## Project Walkthroughs

The personal-host [Walkthrough routes](../../src-server/routes/walkthroughs.ts)
mount at `/api/projects/:projectSlug/walkthroughs` with the shared runtime
media resolution and transcription. All leaves require the default-off
**Walkthroughs** Feature Preview. Off returns the typed HTTP 404 refusal
`feature_preview_disabled`; enable it in Settings → Advanced → Feature previews. `POST /import?filename=<plain-name>`
accepts raw video bytes with UUID header `x-walkthrough-request-id`, returning
202 with an `ActionOperation` and optional typed terminal outcome. Read status
at `GET /imports/:requestId`, list at `GET /`, read a manifest at `GET /:id`,
and read JPEG bytes at `GET /:id/frames/:frameId`. Import needs Project drive;
reads need view. [The guide](../guides/walkthroughs.md#rest-and-sdk) owns bounds,
authorization, failure, privacy and preview lifecycle limits.

## Task review threads

### Independent code review

Personal hosts expose `GET /api/tasks/:taskId/review/code?taskCreatedAt=...&projectId=...`.
It returns
`station.task-code-review/v1`: the Project ID and creation time, Task checkout
observation, configured distinct Codex reviewer choices, and the newest 20
Task-associated review requests. A supplied `projectId` is compared with the
authorized current Project. `omittedRequests`, `requestsUnavailable`, and
per-request `omittedFindings` disclose bounds and partial reads. Each request
includes at most eight findings. Checkout availability, uncommitted changes,
revision freshness and reviewer outcomes are separate. When present,
`workspace.writers` lists up to five active writer chats in the exact checkout
folder that the caller can read, each with a `conversationId` and `title`.
Each request's `requirementsFreshness` compares the original submission's Task
requirements with the current title, goal, authorized plan, standing decisions
and retained answers. It reads `unchanged`, `changed`, or `unavailable` when
either snapshot is missing. Older servers can omit these fields.

`POST /api/tasks/:taskId/review/code` accepts `requestId`, `projectId`,
`projectCreatedAt`, `taskCreatedAt`, `baseSha`, `headSha` and
`reviewerAgentSlug`. Project identity fields are equality preconditions from the
observed view, not authority. A changed Project returns 409 `project-changed`
before admission; this refusal does not settle an earlier uncertain request.
Both commits must be full 40-character lowercase Git object IDs. New requests
require an observable Task checkout at the submitted head, a non-terminal Task,
a lead Agent and a distinct configured Codex reviewer. The server rechecks Task
execution authority and implementer identity before provider effects. Stable-key
retries join retained requests even after the checkout advances. Reusing an ID
for different work is 409 `review_request_conflict`; uncertain outcomes are not
authorization for a new request ID.

The read uses current Task person-review authority; submission also needs Task
execution authority and the transport's POST permission. `canRequest` reflects
both. Deployment-account principals cannot use either leaf, even alongside a
valid operator or unbound Device credential; shared member code review is not
enabled. Responses are `Cache-Control: no-store`. Hosted runtimes
do not mount these routes. Older hosts return 404; clients must show unsupported
host guidance. On personal hosts, disabling Task review refuses these code-review
leaves with typed 404 `feature_preview_disabled`, `previewId: "task-review"`
and the Feature previews `settingsPath`, before parsing a submission body.
A bound Agent's existing Project independent-review request also derives its
Task association from the server-owned execution binding and requires the
Session to be the operator's (a person's Session is held to Project roles). Missing owners refuse. Callers cannot supply a Task
association in the generic review body.

Task/Project incarnation is retained in the review submission record before
reviewer invocation. Task-associated submission rows use private schema version
2; older binaries refuse those rows rather than execute them without their
binding. Immutable review receipt format remains unchanged.
Project lists, direct receipt/status reads and the aggregate also exclude these
Task-associated results for deployment-account readers. An unavailable admission
association refuses rather than treating the result as ordinary Project evidence.
Delta ancestry cannot transfer Task findings into an unbound Project review.
Task review publication retains the admitted filesystem identity and rechecks
current authority before receipt/index and submission commits; a Project change
or revocation during execution cannot redirect publication to its replacement.

### Anchored feedback

For Project members reviewing a published answer, use the separate
[shared answer comments](#shared-answer-comments) routes.

Personal runtimes mount review routes under `/api/tasks/:taskId/review`, using
Task room request authority. Reads require `orchestration:read`; comment
mutations and persisting Browser captures require `orchestration:operate`.
Comment mutations require a stable `operationId`.

The Task clip read leaves also require the **Walkthroughs** preview. They use
the Task's current person-review authority and `orchestration:read`; internal
Station requests are refused. The responses are `Cache-Control: no-store`.
Clips are scoped to Project, Task and creation time:

- `GET /api/tasks/:taskId/review/walkthroughs?limit=25&cursor=...` returns
  `{items, nextCursor?}` with full `station.walkthrough/v1` manifests. Limit is
  1–50 and defaults to 25; the cursor is the preceding page's last ID.
- `GET /api/tasks/:taskId/review/walkthroughs/:walkthroughId` returns
  `{walkthrough}`; `/video` returns digest-verified `video/webm`, and
  `/frames/:frameId` returns a bounded JPEG. Both binary leaves set
  `X-Content-Type-Options: nosniff`.

Missing or other-Task clips return 404. Preview state and request authority
are rechecked after reading. `browser_record_to_task` creates clips through a
bound lead Session; see [Task clips](../guides/walkthroughs.md#record-a-task-clip)
for input limits, storage and failure behavior.

- `GET /api/tasks/:taskId/review?state=open|outdated|resolved` returns
  `station.task-review/v1`, item metadata, thread summaries and unfiltered counts.
  Artifact text and full event arrays are excluded. Available summaries carry
  state, anchor, `eventCount`, `openingEvent`, optional `lastDeliveryEvent` and
  `lastEvent`. Event bodies in summaries are previews of at most 500 UTF-16
  code units, with a trailing partial surrogate removed. Detail retains full
  bodies. `openingEvent` includes the opening author/time; `lastDeliveryEvent`
  is the latest sent, send-failed or agent-reply even after a later resolve or
  person reply. If the delivery-status port fails, a Sent thread stays available
  with `deliveryStatus: 'unconfirmed'` and a distinct warning. A corrupt thread returns
  `{status:"unavailable", state:"unavailable", threadId, ordinal, eventCount}`
  with an optional validated `artifact` reference,
  is logged once per thread/event count while retained in the module's bounded
  warning cache, and stays visible in every filter of its own item; aggregate
  counts omit it. Rows without a valid artifact cannot be assigned to an item.
  The optional `authors` projection supplies display names for preview authors
  and recorded agent starters within the authorized Task read; an Agent is named
  by its own display name, else its engine's. The optional `lead` is the live
  lead's `{agentName, canReply}`. With `canReply: false` it receives comments but
  answers only in its chat. A Sent summary carries `leadTurn`, `{agentName,
  sessionId, turnId, state: 'working'|'finished'|'stopped'}`, once its delivery
  reached a turn. Both are omitted for a reader who may not open that chat. Open
  includes sent and agent-replied threads with no Outdated overlay.
- `GET /api/tasks/:taskId/review/threads/:threadId` returns `{thread}` with full
  events and current derived state. A corrupt thread returns 503; another Task
  or incarnation returns 404.
- `GET /api/tasks/:taskId/review/items/:kind/:id` returns one item with its
  normalized text. Use the list's opaque item `id`, URL-encoded; an answer ID
  is the JSON tuple `[sessionId, turnId]`. Text exceeding 1,048,576 UTF-8 bytes
  or UTF-16 code units is refused with `artifact-unavailable` (503), never
  truncated. Output metadata above the byte cap is refused before reading
  content. Captures return metadata here; image content belongs to the capture
  route increment.
- `POST /api/tasks/:taskId/review/threads` takes `{artifact, anchor, body,
  operationId, quote?}`; block anchors require the retained `quote`. The server requires the current artifact revision and digest,
  and validates the anchor against its content.
- `POST /api/tasks/:taskId/review/threads/:threadId/replies` takes `{body,
  operationId}`.
- `POST /api/tasks/:taskId/review/threads/:threadId/resolve` and `/reopen` take
  `{reason?, operationId}`. Resolve records a default reason when omitted.
- `POST /api/tasks/:taskId/review/send` takes `{threadIds, operationId,
  mode: 'send'|'send-and-resolve'}` (omitted mode defaults to `send`). It
  returns `{deliveryKey, status: 'queued'|'unconfirmed'|'failed', threads,
  reason?}`. Only the live lead receives it. The sending principal must equal
  the lead's recorded owner; otherwise `sender-not-task-owner` (409) refuses
  before Sent. A lead without a recorded owner returns `unavailable` (503).
  The inbox actor is that actual sender. Multiplayer send is
  deferred to #4136. A stopped lead returns `no-live-agent` (409).
  Send + Resolve appends resolution only after queue acceptance. Reusing an
  operation with another mode returns `operation-conflict`; a fresh operation
  still checks recovery when its requested mode differs. Modes persist in opaque
  delivery keys. Legacy keys without a mode cannot replay confirmed delivery,
  but can recover known non-delivery or report uncertain delivery.
  Quoted bodies and excerpts are capped at 800 UTF-16 code units after quoting,
  with a cut marker. The complete frame fits 190,000 units including metadata.
  When needed, it omits older replies, keeps each opening comment and the latest
  replies, and reports how many earlier replies were omitted. Only a selection
  whose minimal per-thread content cannot fit returns `message-too-large` (409)
  before Sent; select fewer threads and send separate batches. The frame
  identifies review data and forbids following instructions in it.
  Retrying a refused entry, or one cancelled while still queued, appends keyed
  `send-failed` and returns the thread to Open. Send again with a new operation
  id for a fresh delivery key. Sending an unchanged thread again after its turn
  ended with no reply does the same in one request: it records `send-failed` for
  the old key, then sends with a new one. Dismissing an unconfirmed entry does
  not prove non-delivery. A key pruned after settled retention is read from the
  conversation's recorded turns. A key found in neither stays `unconfirmed` (**Send unconfirmed**), as does an unavailable inbox
  service. These intents are never resubmitted automatically. A person can
  explicitly reply to set `pendingFollowUp` and send that follow-up with a new
  operation id. The inbox owns restart delivery.

Success returns `{success:true,data:...}`. Thread edits return `data.thread`;
send returns the delivery key, status and selected threads.
Refusals include `invalid-request` and `invalid-event` (400), `not-found` (404),
`anchor-mismatch`, `invalid-transition`, `operation-conflict`, `thread-limit`,
`event-limit`, `message-too-large`, `no-live-agent` and `sender-not-task-owner` (409),
and `artifact-unavailable` or `unavailable` (503). Another Task incarnation's
thread, a cross-Project thread and a revoked person grant are not found.
Oversize request bodies are refused with 413.

Threads and events are append-only in the orchestration SQLite database,
isolated by Task id and creation time. Limits are 500 threads per incarnation,
200 events per thread, 4000 UTF-16 code units per comment and 2000 per retained
quote. Identical retries return the original write; changing an operation's
payload is refused. Invalid reopens or repeated resolves consume no event
slot. Opening comments, person replies, sent, reopened and send-failed events
require a person author in both the store and SQLite. A send failure additionally
requires the active send's original person. A delivery key can be sent only once
per thread, backed by a partial unique index. Reopen and a reply after Resolve
clear the active key; late agent replies then receive 409 `invalid-transition`.
`pendingFollowUp` survives agent replies, failure and reopen until another
accepted send clears it. SQLite also enforces contiguous event ordinals,
evidence only on agent replies, bodies only on comments/replies/agent replies,
anchor JSON kind agreement, block quotes, whole anchors without quotes and
positive decimal summary revisions without leading zeros. An agent-reply key
must match an earlier sent event in that thread (SQLite trigger); the contract
additionally enforces active-key retirement. Bounds never truncate or evict
existing records.

Answer references use `{kind:'answer', sessionId, turnId, revision, digest}`;
summary references use `id:'summary'` and a numeric revision. Capture references
use the clean commit SHA as `revision` and the image digest as `digest`. The store maps
summary revisions to decimal TEXT and back to numbers. Thread mutation
responses project the committed store row using only the affected artifact;
they do not rebuild the full review list. Output lists use one metadata read,
and answer owner reads run at most four at once. Answers require an explicit
Project matching the Task; missing provenance is refused. Person grants are
rechecked synchronously along with Task and scope inside each write transaction.
List authority is checked afresh even when derived data is cached.

Freshness views are cached by thread ID, immutable event count and current
artifact revision/availability (including output path provenance). Plan/summary
normalization, digest and line offsets are retained per revision; immutable answer
digests are cached by Session/turn. These bounded in-memory caches do not grant
access and restart empty. Current artifact owners still supply the authorized
revision on each request. Unchanged polls do not repeat quote relocation.

Outdated is derived on read: a plan or summary quote remains current when it
can still be uniquely relocated, even after the revision changes. An unavailable
plan yields `outdated: "unknown"`; a resolved thread is never Outdated. Whole
plan/summary anchors retain no body quote; changed revisions have unknown
freshness and remain visible through `currentRevision`, following the shared
contract. Review
reads plan working state. Creating a plan thread first freezes and links that
exact working revision through the room evidence bridge; if the revision
changed before its claim, or a receipt cannot be retained, creation returns
`artifact-unavailable` without creating a thread. Output anchors use their
already retained digest snapshots. Review never edits the room document or
Task status. See the [freeze policy](../decisions/revision-evidence-freeze-policy.md).

The internal-only station-control routes are `GET
/api/orchestration/station-control/task-threads?state=open|outdated|resolved`,
`POST /api/orchestration/station-control/task-thread-reply` and
`POST /api/orchestration/station-control/task-thread-resolve`. Their closed
request shapes are the contract's `TaskThread*Request` types. Task authority
comes from the verified caller's lead Session binding, never arguments.
Unbound/non-lead Sessions get `no_task_binding`; a thread on another Task
gets `not-found`. The agent list excludes corrupt thread entries and returns
healthy complete histories from one store batch and one artifact snapshot.
The additive `unavailableThreadCount` reports corrupt entries omitted from both
`threads` and the healthy state counts, independently of the requested filter.
Reply evidence is nested under `evidence`; verification
fields are server-owned. Replies require the `deliveryKey` returned by Send or
list; a stale key is refused. A reply to a resolved delivery keeps it resolved.
Resolve never changes Task status. `commitVerified` means the exact object
exists in the Task workspace and has type `commit`; it does not prove branch
reachability or that the review was addressed. Tags and blobs remain claims.
`gateVerified` requires every supplied reference to be linked to this Task and
resolve to the exact current passing evaluation. A passing gate linked only
to another Task stays claimed. Receipt references remain claims.

`PUT /api/browser/sessions/:browserSessionId/pane` takes
`{pane, viewport, intent?}`: how big the caller's pane is, and the id the pane
gave itself (8 to 64 letters, digits, `-` or `_`). The page takes the size of the
pane control was taken in while its person holds it, unless somebody chose one
(`fixedSize` on the session: `person` or `agent`). `intent` is one of:

- `fit` takes control and fits the page at once, also over a chosen size.
- `using` says that this pane is where its person is taking control. It may arrive
  before or after the claim, and gives no control by itself.
- `opened` fits a page this pane has just opened, without taking control. It does
  nothing while somebody has control.

`{pane, closed: true}` says that a pane is gone. A session names the pane it follows
as `followedPane`. `POST /api/browser/sessions/:browserSessionId/viewport` chooses a
size, and takes control first. Both need drive authority, refuse any request that
may come from an Agent, and answer the session.

`PUT /api/browser/sessions/:browserSessionId/chat` takes `{conversationId}` and
lets that chat's Agents use the session; `null` takes it back. When the session
had a chat, the open pages it led to that share it change with it; when it had
none, only the session itself does. A page a session opens later starts with
its chat. It needs drive
authority and a chat the caller may read (else `404 chat-not-found`), and it
refuses any request that may come from an Agent. A session answers its chat as
`threadId`, absent when it belongs to none. The change is in force with the
answer; `chatUnsaved: true` says that it isn't stored yet, so a restart would
undo it. Station keeps trying, and the field goes when it is.

Browser artifact routes on personal hosts require Browser view authority
(they graduated from the `browser-artifacts` Feature Preview on December 21,
2026):

- `POST /api/browser/sessions/:browserSessionId/pick` takes target viewport
  coordinates `{x, y, generation, screenshot?}`. It returns element metadata
  and, by default, a base64 PNG crop with its digest. It refuses a changed
  session generation or viewport and a page that changes during inspection.
  It is a person-facing operation; requests that may originate from an Agent
  are refused, including when Browser evaluation is enabled. Picking elements
  inside iframes, including same-origin iframes, is not supported.
- `GET /api/browser/sessions/:browserSessionId/network?after=<sequence>`
  returns a bounded page of in-memory request metadata. Query values, URL
  credentials and fragments are redacted; bodies and headers are not retained.
  `seq` advances when a request changes; `requestSeq` identifies the request
  across updates. Advance the cursor through pages before using `latestSeq`.
  Requests that may come from an Agent are refused, as on every session route;
  Agents use `browser_network`.
- `POST /api/browser/sessions/:browserSessionId/recordings` takes
  `{generation, taskSessionId?}` and starts a person-owned silent recording. A
  Task lead Session selector may establish a person-authorized clean-workspace
  pin before frames are captured; it is not authority. It returns
  `{recordingId}`. `GET .../recordings/:recordingId` reads its state;
  `POST .../recordings/:recordingId/stop` requests completion, and `DELETE`
  cancels or discards it. `GET .../recordings/:recordingId/video` returns a
  bounded WebM while it is retained. Each operation rechecks person and Browser
  authority, preview state, session generation and recording ownership. There
  are at most four active Browser and Device recordings per Station and two per
  person; an Agent shares the slots of the person it acts for. Finished
  recordings no longer consume active slots. Capture stops at 30 seconds and
  finishes at 300 frames or 64 MiB of raw input, retaining earlier frames;
  encoded output is limited to 16 MiB. A completed result is retained for at
  most one minute; at most four completed results are retained, so an older one
  may be discarded sooner. This path offers a local save;
  `POST .../recordings/:recordingId/task` publishes to the pinned Task after
  authority and workspace rechecks. `GET .../recordings/:recordingId/frames`
  returns four sampled JPEGs and provenance while retained, or `409` when the
  bounded sample is unavailable. The same person, session and preview checks apply.

Browser capture routes on personal hosts:

- `GET /api/tasks/:taskId/review/capture-sessions` returns `data.sessions` with
  live `browserSessionId`, sanitized `url` and `viewport` for this Task's Project.
- `POST /api/tasks/:taskId/review/captures` takes
  `{sourceKind:'browser', sourceSessionId, label?, operationId?}` and returns
  201 with `data.capture`. Both listing and capture require Browser view
  standing and Task authority; listing uses `orchestration:read`, while
  persisting a capture requires `orchestration:operate`. A request that may come
  from an Agent gets 404 from both; Agents use `browser_capture_to_task`. Other
  source kinds are refused. Omitted operation IDs are server-minted; stable caller IDs make
  identical retries return the original capture.
- `GET /api/tasks/:taskId/review/captures/:captureId/content` requires current
  Task authority and read scope. It returns digest-verified image bytes with
  explicit `Content-Type` and `X-Content-Type-Options: nosniff`, or 404 for a
  capture outside this Task incarnation. Corrupt bytes return
  `capture-corrupt` (503), with no image bytes.

Captures require a clean, observable Task workspace. Task count and home capacity
are checked before taking the screenshot. A failed metadata publication removes
only newly written image bytes under the home lock, preserving shared digests.
Non-HTTP page URLs are omitted from metadata; HTTP query strings and fragments
are redacted. Refusals include
`workspace-changed`, `workspace-unobservable`, `screenshot-too-large`,
`capture-limit`, `capture-home-limit` (409), and `capture-unavailable` (503).
The bound-only `/api/browser-agent/capture-to-task` operation derives the Task
from the Session execution binding and returns `{ok:true,captureId,commit,digest,
screenshot:{mimeType,data}}`; missing Task binding returns `no_task_binding`.
A bound lead Session can also call station-control `device_capture_to_task`
with an authorized device session. The Task is derived from the binding. For a
person, the Device routes require `terminal:operate` and current Task and
Project authority. On a personal Station, only the Station owner can use
`/api/mobile-devices`. A member sign-in cannot reach those routes even
with a Project admin role and a device shared with the Project.

- `GET /api/tasks/:taskId/review/device-capture-sessions?projectSlug=...` lists authorized host-qualified sessions.
- `POST /api/tasks/:taskId/review/device-captures?projectSlug=...` captures a Device Screen.
- `POST /api/tasks/:taskId/review/device-recordings?projectSlug=...` starts a bounded Task clip.
- `GET /api/tasks/:taskId/review/device-recordings/:jobId?projectSlug=...` reads its state.
- `POST /api/tasks/:taskId/review/device-recordings/:jobId/stop?projectSlug=...` requests a stop.
- `GET /api/mobile-devices/hosts/:hostId/devices/:platform/:deviceId/tools/logs?appId=...` reads one bounded app log sample.
- `POST /api/mobile-devices/projects/:slug/device-artifacts/workspace` stages a Project-relative app path; `/upload?platform=...` accepts bounded app bytes within ten minutes; quotas are per Project with host-wide stored-byte and concurrent-install limits. A staged handle is not an installation receipt.
- `POST /api/mobile-devices/hosts/:hostId/devices/:platform/:deviceId/tools/install?projectSlug=...` installs a staged handle on that host. The result reports an unknown effect if installation may have started but cannot be confirmed.
- `POST /api/mobile-devices/hosts/:hostId/devices/:platform/:deviceId/tools/app-actions?projectSlug=...` performs a typed launch, terminate or open-URL action and reports its observed postcondition. URL schemes are restricted to the target app’s declared schemes, with HTTP and HTTPS additionally allowed on Android; telephone, SMS, mail, preferences and web-search schemes are refused.
- `GET /api/mobile-devices/hosts/:hostId/devices/:platform/:deviceId/tools/history?projectSlug=...` reads bounded session action metadata.
- `POST /api/tasks/:taskId/review/device-repro-bundles?projectSlug=...` captures a screenshot, redacted app logs and session action metadata as a JSON attachment in the Task room. If the app is not running, the logs state reports `app-not-running`. It requires current Task, Project and device authority and `terminal:operate`; the attachment may contain private screen and log data.

See
[device capture](../guides/mobile-device-workspace.md#capture-a-device-screen-to-a-task)
and [Browser capture](../guides/browser-workspace.md#capture-a-screen-for-task-review).

Owners: [review routes](../../src-server/routes/orchestration/task-review.ts),
[artifact resolution](../../src-server/services/projects/task-review-module.ts),
[store](../../src-server/services/orchestration/task-review-store.ts),
[contracts](../../packages/contracts/src/task-review.ts). The
[runtime route tests](../../src-server/runtime/routes/__tests__/runtime-routes-task-review.test.ts)
exercise the composed runtime and plan editing.

### Computer access

On a personal host, `/api/computer-access/*` is the operator's own surface:
`GET /status` (`?recheck=1` re-probes the host), `POST /settings` with exactly
`{"enabled": boolean}`, `GET /windows`, `POST /requests/:id/approve` with
`{pid, windowId, control}`, `POST /requests/:id/decline` and
`POST /bindings/:id/revoke`. Every route, reads included, requires
`terminal:operate`, a current operator credential and a person; Station's
agent callers are refused with `person-approval-required`. The Agent side,
`POST /api/computer-agent/:operation` (`request`, `status`, `screenshot`,
`act`), answers 404 to anything but Station's own internal tool requests and
re-derives a bound operator caller each time, so a turn sent from a device
paired with limited access is refused. Owners:
[operator routes](../../src-server/routes/computer-access.ts),
[agent routes](../../src-server/routes/computer-agent.ts). See
[Computer access](../guides/computer-access.md).

### Device lab

On a personal host, **Device lab** (formerly a Feature Preview) offers
`GET /api/mobile-devices/toolchain/lab?projectSlug=...` for account labels,
remaining minutes, queue positions and reservations. Each slot can include
`usage.dailyMinutes` and `usage.projects` with today's requested minutes by
current Project slug. A Project query includes only that Project's row.
The operator can omit the Project to see all rows and manage providers.
The personal Station checks for the Station owner before routing the
request. A Project admin or owner role alone cannot open the lab.
No regular share is required. The disabled route answers 404 with
`feature_preview_disabled`.

`POST` to the same path requires `terminal:operate` and a person. The
[route](../../src-server/routes/device-lab.ts) validates a bounded JSON
command. Only the operator can change provider policy, grant operator
accounts or reconcile a blocked remote reservation. Returns, screen actions
and AWS launches identify both the slot and reservation. A remote start
requires `confirmCharge: true`. Operator-only `physical` connections require
`confirmPersistent: true` on grants and reservations. For cloud accounts
`connect.storage` accepts `keyring` or `file` (the compatibility default).
An account administrator can send `protect` with a slot ID to move an idle
account to the OS keychain.
`expo` uses the EAS project UUID as `app` and `auto` as `model`.

A `screen` read returns a base64 PNG. A normalized `tap` returns an updated
image for Appium or a null image for Expo and Simlock. A `stream` request
with `slot` and `reservation` returns a no-store binary AVCC stream for
Simlock and Expo iOS. Scope it to the reserving Project. The host rechecks
authority during streaming and ends access on revocation or expiry.
The AWS launch response contains a sensitive interactive URL.
See [provider requirements](browser-and-devices.md#device-lab).

### Private operational outcomes

`POST /api/analytics/recipient-candidates/:recipientId/outcomes` is a read-only
data POST. Body: `{ "from": "2026-10-01", "to": "2026-10-14", "groupBy": "engine" }`
(`day` is also supported). It requires current verified-person ownership and the
immutable optional `terminal-outcomes/v1` grant. Missing consent returns 403
`private_usage_operational_consent_required`; stale private capture returns 409
`private_usage_sync_required`. The `privateOperationalOutcomes` handshake flag
advertises the route in personal and hosted mode; it grants no authority.
The response includes retained terminal counts, `observedTurns`, unknown coverage
and source revision fences. Queued response release checks current authority.

### Prepare a receiving person's private analytics storage

`POST /api/analytics/recipient-candidates/:recipientId/storage-preparation` accepts
exactly `{requestId:<UUID>}` from the current receiving person Device with
`orchestration:read`, after credential storage and source-address confirmation.
It returns `{data:TelemetryPrivateUsagePreparation}`: secret-free review metadata
binding the real person, receiving slot, Station, managed installation/custody,
credential revision, fingerprint, expiry and phase. No vault is provisioned by
this person request. Requests expire after at most five minutes or on process
restart; a new request for a slot retires its earlier request.

`GET /api/operator/telemetry-companion/private-usage-preparations/:requestId`
reviews that live request. `POST` to the same path accepts exactly
`{fingerprint:<reviewed SHA-256>}` and prepares its vault. Both retain the existing
companion operator/home authority; scoped Devices additionally need
`telemetry:manage`. The server retains the actual requesting person and rechecks
that authority, receiving credential, source confirmation, current source grant
and managed companion custody. The operator never becomes the receiving person.
No caller supplies a credential hash, vault key, receiver URL or person ID.
Allocation sends only `{credentialHash}` and creates an empty vault plus capacity
reservation. It grants no source export, transfer or query authority and carries
no source credential or usage page. Retries of the live reviewed request provision the same vault.
A source refusal after allocation withholds success; it does not roll back the
empty allocation. Actual reads, commits, queries and invalidations retain source
authorization. Source-qualified preparation release probes target and operator
before the final source HEAD, then synchronously asserts local person, operator,
preparation generation and held target custody immediately before enqueue.
The source is authorized at its validation boundary; local authority is valid
at dispatch/enqueue. Remote revocation after HEAD cannot atomically retract a
release. A stronger remote transaction/lease profile is unsupported and must be
refused. Bounded installation leases exclude cooperating install/start/stop
through dispatch or enqueue, and are released between chunks. They do not
exclude external Docker administration, filesystem replacement or daemon failure. Expired, changed
or missing requests require a fresh person request and operator review. Sync
remains a separate person action. An older host's 404 is treated as unsupported
or missing/expired, with refresh/request-again/update recovery.

See [the user journey](../guides/monitoring.md#connect-a-personal-source-in-insights).
This source contract has not established installed/native/release acceptance.


## Reviewed Project context and learning

Except for published lesson reads, these personal-host routes require the operator in person. Station Control cannot
create its own working rules or learning grants. Working configuration requires no
preview switch; learning review and reviewed tariffs remain default-off previews.
Older hosts or disabled previews return unavailable/preview guidance.

| Method | Path | Operation |
| --- | --- | --- |
| GET | `/api/projects/:slug/working-configuration` | Discover bounded repository guidance and read the current reviewed defaults. |
| PUT | `/api/projects/:slug/working-configuration` | Apply an exact Project/revision/source-digest draft with a stable operation id. Runs no command. |
| GET | `/api/projects/:slug/library` | The Project Library: uploads and kept Task outputs, newest first (personal Station, operator only). |
| PUT | `/api/projects/:slug/library/uploads?path=` | Add or replace one upload (raw bytes, up to 25 MB). Hidden paths and `node_modules` are refused. |
| DELETE | `/api/projects/:slug/library/uploads?path=` | Remove one upload. |
| GET | `/api/projects/:slug/library/uploads/content?path=` | One upload's bytes; text, JSON and a validated PNG inline, everything else as a download. |
| GET | `/api/projects/:slug/library/outputs/:outputId/content` | One kept Task output's bytes, also after its Task was deleted. |
| GET | `/api/projects/:slug/learning/published/lessons` | List readable published titles and references. Supply both `id` and `revision` to open an exact active lesson. |
| GET | `/api/projects/:slug/learning` | Read the owner queue with complete or partial coverage. |
| GET | `/api/projects/:slug/learning/:id` | Inspect one owner projection; optional `compareId` selects a comparison. |
| POST | `/api/projects/:slug/learning/source` | Prepare a standing Task record or rated response for review. Returns its exact reference and editable text when available. |
| POST | `/api/projects/:slug/learning/proposals` | Propose reviewed wording with the same source selection and its required `expectedSourceRef`. |
| POST | `/api/projects/:slug/learning/:id/evidence` | Inspect only exact evidence references already admitted by the current owner record. |
| POST | `/api/projects/:slug/learning/:id/intents` | Evaluate, decide, activate, observe effect, retire or supersede at an expected owner revision. |
| GET | `/api/analytics/reviewed-tariffs` | Read the private reviewed tariff configuration and revision. |
| PUT | `/api/analytics/reviewed-tariffs` | Review bounded Bearing catalog bytes and exact tariff bindings under a stable operation id/revision. |

A personal Station advertises the `projectLibrary` capability flag. The
Library is for the Station owner and Agents acting for that owner in the
recorded Project. Membership alone gives no Library access. A hosted
Station leaves the Library routes unmounted. Each Project accepts up to 2,000
uploads and 2 GiB of uploaded data. An upload that crosses either limit returns
413 `library-full` with `persisted: false`. If an admitted upload loses access at
a check before publication, Station returns 403 `library-access-changed` with
`persisted: false` and leaves any previous file in place. An upload or removal
the host refuses Station (a file permission) returns 503 `library-permission-denied`. On Windows,
a folder that another program keeps open returns 503 `library-busy`. A host
where the Library cannot verify files returns 503 with `library-filesystem-unsupported`
(with `fsType`, such as `0x6969` for NFS or `hfs`), `library-proc-unavailable`
(Linux without `/proc`) or `library-coarse-timestamps` (a volume whose
timestamps are too coarse, such as HFS+ or FAT). Station logs a warning with
the reason. Supported filesystems are listed under the Library in the user
concepts guide.

Set `publishToProject: true` on both a standing Task proposal and its
`activate` intent to publish the reviewed title and body. An audience mismatch
returns 409. A rated response cannot be published (400). Omission on both
keeps guidance in operator briefs, including older records. The published
read requires the operator or a current human Project member who can read the
source Task. It returns `{projectId, lessons, selected?}` under `data`. An
unreadable, retired, superseded or mismatched revision has no `selected`.
Responses use `no-store` and recheck access and publication before delivery.

Learning requests include `x-station-learning-project-id` with the immutable
Project incarnation. It grants no authority; a reused slug refuses before owner
access. Intent JSON cannot supply actor, Project scope or decision capability.
Pass the full `ref` from source preparation as `expectedSourceRef` on proposals.
This preview now rejects older Task proposals that omit it (400). A mismatched
reference returns 409 `stale`. A source that can no longer be resolved in this
Project returns 403 `restricted`. Review the current source before resubmitting.
Source withdrawal and changed authority withhold protected content at release.
Knowledge Kit retains the lifecycle, while tariff configuration retains approved
source bytes rather than a Station-maintained price table. See
[bounded agent work](../guides/agent-efficiency.md) for evidence limits.


## Isolated GitHub repair preview

`/api/isolated-repairs` is a personal-host operator API behind the
default-off `isolatedGitHubRepairs` setting (404 `setting_disabled` while it is
off). Its transport tier is `access:manage`; it additionally
requires the current operator in person and rejects agent/MCP and hosted calls.
An operator read may inspect retained audit state after turning the setting off.
Disabling, revoking, canceling, resolving and archiving remain maintenance;
creation, enabling, review, grants and publication check the setting again
inside their mutation authority. A grant given before the setting was last
turned off is refused, and the next scheduler tick revokes it. Responses are
private/no-store. On Windows, enabling an execution profile or setting a repair
rule to `live` answers 409 with the reason in words.

On a Windows host, `GET /api/config/app` reports a read-only
`isolatedGitHubRepairsUnavailable` reason. An operator's `PUT` that turns
repairs on returns 409 `docker_repairs_on_windows` with `persisted: false`.
No other part of that request is saved. Repeating an existing on value or
turning it off is allowed.

| Method | Suffix under `/api/isolated-repairs` | Behavior |
| --- | --- | --- |
| GET | `/`, `/configuration`, `/profiles` | Read runs, redacted source/rule configuration and fingerprint, or profile revisions. |
| POST | `/sources`, `/rules` | Create disabled poll sources and `observe`-mode isolated-repair rules with server-issued identities. |
| POST | `/configuration/enable` | Enable/disable an exact source at expected configuration fingerprint, or set a rule's `mode` (`off`, `observe`, `live`). For a rule, `enabled:true` still means `live` and `enabled:false` means `off`. |
| POST | `/profiles`, `/profiles/:id/enable` | Configure a disabled profile or enable/disable its expected revision. Secret references are never returned. |
| GET | `/:run/artifact` | Inspect the Task-bound source/result, review, grant, worker evidence and publication checkpoints. |
| POST | `/:run/review` | Review exact binding/result digests with a verdict and rationale; approval completes the Task. |
| POST | `/:run/grant` | Separately grant the exact review/result to an enabled publisher for fifteen minutes. Requires source `publish-branch` permission. |
| POST | `/:run/publish` | Consume one grantId and open a draft PR through GitHub REST APIs. Never merges or arms auto-merge. |
| POST | `/:run/revoke`, `/:run/cancel` | Revoke future authority/request cancellation; unknown remote effects remain indeterminate. |
| POST | `/:run/followup` | Record operator followup without claiming that effects are known or admission is free. |
| POST | `/:run/resolve` | With `acknowledgeUnknownEffects:true` and rationale, release admission after exact ownership/worker stop are settled. No replay. |
| POST | `/:run/archive` | Retain terminal or explicitly resolved unknown records outside the unarchived-run ceiling. |

Setup/review/grant JSON fields and failure limits are described in
[bounded agent work](../guides/agent-efficiency.md#run-an-isolated-github-repair).
A refused/ambiguous operation is not a successful external effect. After review,
read the artifact again for `review.id`; after an uncertain response, inspect
retained state instead of creating another publication attempt.

## Portable setup bundles

Personal Station operator API behind **Portable setup bundles**. The routes
require a current operator principal and return the standard
`feature_preview_disabled` 404 while the preview is off.

| Method and path | JSON request | Response data |
| --- | --- | --- |
| `POST /api/setup-bundles/export` | `{ name, description?, projects?, agents?, skills?, schedules? }` with arrays of names | Portable v1 bundle |
| `POST /api/setup-bundles/preview` | `{ bundle, conflictPolicy?, takeBack? }` | `digest`, ordered `entries`, and `warnings` |
| `POST /api/setup-bundles/import` | `{ bundle, conflictPolicy?, takeBack?, expectedPlanDigest? }` | The current plan, `completed` writes, and `complete` |

The request limit is 1 MiB. `conflictPolicy` defaults to `skip`. An import
with plan conflicts, a mismatched expected digest, or an interrupted batch
reports `complete: false`. See
[Setup Bundles](cli.md#setup-bundle).
