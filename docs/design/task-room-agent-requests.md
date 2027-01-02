# Task room agent requests

The personal [shared channel](shared-task-channels.md) and the **Shared Task
agents** Feature Preview have separate request paths. The preview lets an
eligible person ask a Project Agent about a published Brief. Another eligible
person can open that answer and refine it in the same thread. Ordinary replies
stay in discussion. See the [pilot](../plans/multiplayer-validation.md)
for the evidence required before wider release.

The Task view records its selected view in the URL's `taskView` parameter;
missing or unsupported values open **Overview**. The URL can survive authority
re-verification, but it grants no access. The protected Room subtree remounts
when the API base, request authority, Task ID or Task creation time changes.
That remount does not restore Task data, drafts or editor mode from the view
choice. **Plan** starts in preview; editing remains an explicit action.

## Shared work negotiation

The [personal host](../../src-server/services/projects/task-room-shared-host.ts)
binds the preview to the [shared routes](../reference/api.md#shared-task-agent-requests).
The guest composer offers **Ask agent** only after a successful capability
check for this publication. With no eligible model, a current reader who has
published answers available can open **Past answers**. That view omits
request and editing controls. The host checks the original publication
and current access on reads, including [discussion links](../guides/deployment-authentication.md).
An absent or disabled host leaves **Reply** alone.
In **Ask agent**, Enter adds a line. Only the send button submits an
agent request. **Refine** attaches the selected answer to the draft.
The [SDK](../reference/sdk.md#shared-task-agent-request-negotiation) keeps
the same publication ID on every call.

| Step | What Station checks or records |
| --- | --- |
| Open | A direct local account session, its approved participating browser, current Project membership with execute permission, the published Task and its creation time. Native continuation grants and personal credentials cannot stand in for that session. |
| Choose | An eligible Project Agent and an installed local model from its [approved selection](../guides/agent-configuration.md#inspect-shared-task-models). The guest keeps the selected definition fingerprint. Acceptance binds both saved configuration generations to the EventStore epoch. Reverting a saved change does not revive the old generation. |
| Ask | The requester, operation ID, exact Brief and selected answer references. A new thread gets opaque IDs that cannot open a personal Run. Only the original account session and Device can look up or withdraw their request. |
| Refine | The next person opens the published answer under their own authority. The [request service](../../src-server/services/projects/task-room-shared-service.ts) checks the thread and reads the exact publication. Earlier private prompts stay out of shared history. |
| Dispatch | The [inbox](../../src-server/services/projects/task-room-shared-inbox.ts) claims the expected row. The [local adapter](../../src-server/runtime/frameworks/shared-ollama.ts) checks authority again after SDK preparation, before a single provider request. It sends the authored instructions and bounded text without tools, hooks, private memory, redirects, credentials or automatic retries. |
| Publish | Station rechecks the original authority and records the final answer in the room. The reader needs current access to the same publication. The result reference binds Session, turn, sequence, proposal and content digests. Only published text enters later history. |

With **Task review** also enabled, the person accepting an answer needs
Project approve access. Station verifies the exact published Markdown and
holds the journal lock while it checks for successors and records the
[decision](../../src-server/services/orchestration/task-review-store.ts).
A later answer cannot inherit or replace that decision. A new share of the
same Task has its own history of decisions.

The [generation store](../../src-server/services/orchestration/shared-compute-generations.ts)
marks Agent and provider writes in progress before the file changes. Unfinished
or missing generations make the selection unavailable. Changes made outside
these storage owners have no such guarantee. On restart Station rechecks
the original sign-in, Device grant, membership revision and saved selections.
A replacement sign-in cannot resume the old work.

### Review a published answer

**Task review** adds [comments](../guides/agent-configuration.md#comment-on-a-shared-answer)
to **Shared Task agents**. Turning off **Task review** leaves discussion and
ordinary Agent requests available. Reading, posting or selecting comments
requires both previews and Project execute permission on a participating browser.

| Action | Scope |
| --- | --- |
| **Reply** in discussion | A human message in the shared Task |
| **Comments** on an answer | Threads on this publication and answer version only. The count includes resolved threads. |
| **Quote** | A unique literal passage of the Markdown source, or the exact occurrence selected in **Plain text** |
| **Refine** | A new Agent request without comments |
| **Select feedback** | Preview individual comments or replies from open threads on one answer. Only **Send feedback** submits the selection. |
| **View answer** | Open a published revision from its source thread. Each revision has its own review. |

Changing threads or answers with an unsaved note requires a discard decision.
After an unconfirmed write, check the thread before choosing **Start fresh**.
A new publication cannot inherit earlier comments. The [review routes](../reference/api.md#shared-answer-comments)
give members no access to private Runs, Plans, summaries, captures or personal
review delivery.

### Send selected comments

The [picker](../../src-ui/src/views/account/GuestReviewSelection.tsx) starts
empty for new feedback. It shows the original Agent and model, selected text,
Brief and answer. A Contributor can include another person's feedback. The
picker refreshes the threads before sending and clears stale selections.
If the Brief changes, preview it again. When a retry confirms the request
was never sent, the picker restores the instructions and still-valid selection
on the same answer. A separate question draft stays intact.

The journal checks for an accepted request before Station
[checks the selection](../../src-server/services/projects/shared-answer-review-selection.ts)
for a new reservation. Resolving a selected thread blocks a new send and
preserves the receipt for an accepted request. Station checks the selection
again after placement. One mismatch blocks the whole set.

The [model request](../../src-server/services/projects/task-room-shared-inference.ts)
includes the Brief, the selected answer once, new instructions and
`selectedComments`. Earlier assistant messages stay out of this request.
The comment field contains only numbered, JSON-quoted bodies
in selection order. Author IDs, anchors, thread IDs, resolution reasons and
unselected replies stay out of that field.

Station checks open threads and exact events until the provider call starts.
A resolution that prevents dispatch releases the request without an answer.
A later resolution leaves the request in progress. Original access and both
previews must remain valid through publication. A lost grant can leave the
outcome unconfirmed.

The [restart test](../../src-server/services/identity/__tests__/local-account-provider.test.ts)
discards the acknowledgement while feedback is queued, stops the shared
Task host and reopens the same Station home. It checks the saved selection,
one model request for the revision and one reply credited to the requester
on the selected comment. Retrying the original operation returns the placed
record. The test recreates the services in one process with controlled
inbox scheduling and simulated Ollama responses.

### Private shared reservation

The [request journal](../../src-server/services/projects/task-room-work-module.ts)
can reserve one shared operation for its original actor and Task. It requires
the server's closed admission validator, a synchronous check of the original standing and an
authorized reader of published content. The journal does not grant access.

The first reservation promotes the same file to `station.task-room-work-store/v5`.
It holds shared rows outside personal lists,
reply admissions and publication lookups. Older readers reject v5. Under the
file lock, the [reservation owner](../../src-server/services/projects/task-room-shared-reservation.ts)
looks up the submitted request digest first. For new work it compares the
selected definition fingerprint with the live Agent, checks that the thread
still matches the original Agent and provider generations, and saves the
selected Brief and ordered published answers. The private intent retains
each selected comment's thread, ordinal and body under the input digest.
Neither the inbox entry nor the request status record includes that list.
The journal checks each published byte digest and retains a separate digest
of the combined context. Retry uses the stored binding and bytes without
refreshing an edited Brief or substituting a newer answer. Changed intent
conflicts. Lost authority after publication or while returning a replay
leaves the outcome unconfirmed.

A shared original fits in 64 KiB of compact JSON. Each reservation also sets
aside 192 KiB for later inference input and 4 KiB for its terminal outcome.
All rows and padding count toward the 4 MiB and 256-row limits of
`task-room-work.json`, which holds shared requests only. New ones can use up to
half of what is left. One Project can use at most 1 MiB and 64 rows. With an
empty journal, at most five requests per Project and ten across Projects can
wait at a time. A Station's own requests take none of this space.

Placement and settlement replace reserved space with actual bytes. Withdrawal
or refusal before placement releases unused inference space. The journal
retains the original request and outcome for replay even at capacity.
There is no automatic retirement. The [journal tests](../../src-server/services/projects/__tests__/task-room-shared-reservation.test.ts)
use real files and controlled authority and publication sources. They do not
establish live access, inbox placement, shared history settlement or inference.

The [placement owner](../../src-server/services/projects/task-room-shared-placement.ts)
uses the same lock for withdrawal, placement, dispatch and settlement. The
requester can withdraw a waiting operation until placement commits. A thread
keeps its share, Agent and provider generations and selected model. A different
approval needs a different thread. Earlier unsettled work in the same thread
holds placement, while other threads can advance independently.

Once those earlier operations have settled, placement reads each published
answer by its exact reference. It retains the ordered bytes with a separate
inference digest bound to the original reservation. A missing publication
holds the next turn. There is no implicit human transcript or private Session
history. A verified cancellation or failure contributes no answer. Oversize
history records a refusal without trimming. A trusted receiver can attest a
terminal disposition even after the original requester loses access, without
receiving any prompt or answer in return.

Only the caller that commits the dispatch marker can receive a one-time
receipt for the matching attempt. The receipt itself grants no authority. The marker is durable before the lock is
released. A lost acknowledgement leaves dispatch unconfirmed and blocks
another attempt. An authoritative settlement can release the next turn.
The [placement tests](../../src-server/services/projects/__tests__/task-room-shared-placement.test.ts)
exercise these transitions with controlled server checks. The bridge resumes
queued work on startup and when the preview is enabled.
An uncertain dispatch holds later work in that thread and blocks transfer
until settlement. Turning off the preview cannot recall an effect already sent.

## Owners and transport

The [work module](../../src-server/services/projects/task-room-work-module.ts)
records a request before the existing delegation owner can start an agent.
It does not replace TaskGraph, TaskDispatcher, Session commands or delegation.
Multiple requests retain independent execution identities without overwriting
the durable Task's current-session association.

The [delegation route](../../src-server/routes/orchestration/orchestration.ts)
accepts an explicit `taskRoomRequest` with `taskId`, `taskCreatedAt` and
`operationId`, alongside
the existing prompt and execution target. Initial targets are current-Station
agents in the exact Task Project. Normal dispatch scope, caller attribution,
full-access admission, readiness and workspace resolution remain in their
existing owners. Remote target support remains unfinished; no parity is claimed.

`GET /api/tasks/:taskId/room/agent-requests` reads the authorized request view.
Its `station.task-room-work/v1` version is the negotiation prerequisite for a
client: an older server can strip unknown delegation fields, so a client
must not assume durable request support without this versioned response.
This path is mounted in the personal runtime. GET retains the existing
orchestration read grant and POST the existing operate/admission gates. The
composer refreshes the journal before a fresh request and after its
acknowledgement. Room SSE refreshes history and Task status. When the
request settles, the SDK also refreshes the open Task graph. For an
In progress Task without a lead Session, a readable confirmed dispatch
records progress. The status control in the header says who is at work, from
the chats this reader may see. Reconciliation is coalesced. Completed-answer
reconciliation is scheduled after request responses and runs from canonical turn
events. Human message/status recording
retains its confirmed write boundary, with failures isolated from dispatch
acknowledgement; duplicate proposals make no history writes or history
notifications. A private publication hold preserves human prompt before answer
order even when a completion arrives before the human history write. Refusal and
failure release the hold. A hold expires after 30 seconds so an abandoned request
cannot block later publication indefinitely; it does not confer execution authority. A bounded
in-memory set avoids repeated lookups, and durable proposal lookup covers restart
and cache eviction.
Existing document/history updates continue using SSE and HTTP.

## Images and files

The main Task room composer and agent-thread reply composer accept file drops,
clipboard screenshots and picker selections. Image previews and removal controls
appear before sending; image-only messages are allowed. Intake reuses the chat
limits: five attachments, 5 MiB per file and 15 MiB combined, with the same image
conversion and resizing rules. Clipboard paste depends on the browser exposing
files; native keyboard image insertion is not qualified by these tests. On a
phone the Task composer also shows **Paste image** beside Attach, which reads
the clipboard's images into the same intake (see
[chat composer attachments](chat-composer.md#32-attachments)).

The [Task asset store](../../src-server/services/projects/task-room-attachments.ts)
saves bytes separately from room history. Upload and reference resolution require
current message-write authority. Upload rechecks that authority and the Task's
binding while holding the store-wide lock through publication. Byte reads
require current history-read authority.
Bindings include the canonical Project, Task ID and Task creation time. Knowing an
attachment ID grants no access. An image's bytes must start with its declared image
type's signature (a prefix check, not a full decode). Room history and durable
agent requests store only `TaskRoomAttachment` descriptors. Each binding protects
its content-addressed bytes from age and size reclamation. Upload can reclaim
bytes only when a complete binding scan proves they are unbound. If the operator
set a size limit and the batch's new unique bytes would exceed it, or the disk is
almost full, upload returns 409.
Earlier eviction can still leave a history descriptor with unavailable bytes.
See [attachment storage settings](../reference/config.md#chat-attachments).

An approved [Task copy](../guides/home-transfer-controller.md#copy-a-sealed-task-room)
also carries the bytes linked from retained messages. The target checks the
Task incarnation and current room access before serving a copied attachment
or accepting it in a new message. Draft uploads stay on the source.

The [room routes](../../src-server/routes/orchestration/project-task-rooms.ts)
expose upload and authenticated byte reads under `/api/tasks/:taskId/room/attachments`.
Initial requests and replies resolve references under Task authority and pass the
bytes through the neutral provider attachment contract. The provider/model still
owns image capability; a reference in room history does not establish that an
actual model understood it. Ordinary room messages share images without starting
an agent.

A new agent request validates attachment availability before reserving its
operation. Unavailable references return an explicit not-sent refusal, preserving
the draft. Existing request identities replay without requiring retained bytes;
ordinary messages likewise check permanent proposal identity before validating
bytes for a fresh append. Exact committed retries therefore survive byte eviction.

Uncertain main-composer sends preserve attachment references with the original
operation/proposal for explicit retries, including after reload. Unsent local
files are guarded as dirty state but are not restored after reload. An upload
failure keeps the draft and prevents dispatch. Attachment-bearing room records advance to at least v4 with a permanent old-writer fence; member records advance the room to v5. The private request
journal advances to `station.task-room-work-store/v4`. Older binaries reject
these formats; use matching server/client
versions when introducing attachment-bearing room records.

Local tests cover screenshot intake, recovery, SDK/HTTP storage across restart,
Task authority and neutral provider-adapter delivery. Browser, native shell and
actual-provider image understanding remain unverified.

## Independent room contributions

The contribution follow-up extends the existing room lifecycle owner to requests
whose session has the immutable SQLite room binding. The private lookup checks
the canonical Project, exact stored room Project identity and Task incarnation
before and after journal I/O. Publication authority derives the agent and
requesting owner from this binding and the journal rather than a browser-supplied
agent principal. The Task's lead agent and current session remain unchanged.

Startup recovery and an authorized request-list read reconcile start/finish facts
from the canonical Session projection. A journal row without the durable execution
binding publishes nothing. The request view rechecks its original Project, Task
incarnation and requester after its context read and before delivery; its
best-effort reconciliation is scheduled after the response. Session exit also
uses the immutable room binding to find independently requested work. Recovery
reconciles lifecycle history and agent presence; it never retries provider execution.

Local persistence tests at `9f8b407fa` exercised the real journal, SQLite binding
and room history; the old lifecycle implementation failed the independent-agent
case and the restored implementation passed. Scope-check repairs at `5a3d5b4e5`
have independent source review. Mounted controls at `97a988b2e` cover credential
revocation, Task replacement and same-slug Project replacement at final publication
authority. The pre-fix route leaked the request view in all three cases; removing
only the final canonical Project check committed a stale agent record. Restoring
the checks passed all 11 mounted principal-suite tests. These are local
implementation receipts, not shipped, browser or actual-provider proof.

Only the initial room-request turn and in-thread reply turns publish their answer text;
private dock follow-ups on a room-bound Session stay private. Their origin survives
restart through the canonical turn client identity and the private journal's admitted
reply operation IDs. Each admission stores a server-generated client turn ID scoped
to the request's Session; a client-supplied `room-reply:` prefix alone grants no
publication. The bounded admission list is omitted from browser request views. Each request holds at most 1,000 reply admissions; once it is full,
further replies in that thread are refused.
Older binaries reject journal rows carrying this additive private field. These completed turns publish
their answer text through the existing agent-publish append path. The private principal binds the exact Session; the
envelope retains the turn ID. Browser history exposes that tuple and the
canonical run identity when available. Answer text over the room body limit is
shortened at a code-point boundary to the largest prefix fitting the UTF-8 string
and serialized body limits, with an explicit notice and an Open full run action.
One publication pass opens history at most once for all its pending answers. Publication
rechecks the immutable request binding, Task incarnation, Project and owner;
reconciliation repeats publication idempotently, never provider execution.
When an answer append returns unavailable, the room checks the exact proposal
in authorized history. A recorded answer refreshes connected readers on the
same pass. Without confirmation the published Agent stays blocked with
**Open full run**. The room uses the Agent’s blocked state for that action.
A subscriber refresh failure does not change the publication outcome.
If a later reconciliation cannot read a completed turn from the work chat,
the same receipt check keeps a delivered answer from showing as blocked.
Station can still publish subsequent replies in that thread. Without a receipt,
the unreadable turn stays blocked until reconciliation can confirm it.

Chat hides brief revision links and presence events. Details retains the raw
history. Owner history rebuilds display names and run identities from durable
principal, agent and Session sources. In both the Project's shared Task view
and direct Task-room history, signed members see only what people wrote.
Agent activity, status, thread replies, files and chat, turn and run IDs stay
out of that history. Members read [published answers](../reference/api.md#shared-task-agent-requests)
separately. Opening a private Session still needs its own authority.
Long answers fold under **Show more**. A closing question mark opens a long
answer by default until the reader chooses otherwise. This affects layout only.
**Keep** stays disabled after confirmation. Overview previews the end of the
saved turn because it can start with progress notes. **Inspect evidence** on
Overview and in Answer details opens Basis with the same Task and answer
reference. The claim status comes from the authorized answer card.
The Chat tab groups replies to an agent answer by its Session. The thread replaces
the desktop rail and fills the room on narrow screens. A reply uses
`POST /api/orchestration/delegations/:sessionId/continue` with `taskRoomReply`
(Task identity, creation time and operation ID). The server verifies the exact
journal and execution binding before invoking the continuation. Once others
can read the Task, a Session started in private cannot continue there. Ask
again to start a fresh Session without private memory. The human reply is
appended only after a successful continuation. Existing continuation authority
owns provider effects.

The thread's box settles a reply as the room's box does its messages: without an
answer it sends exactly the same reply again, under the same operation ID, for
ten minutes. Station recognises it, so one turn starts and one line is posted; the
same holds for a reply the agent has and the room could not post yet. The route
names an attempt that is still under way (`client_turn_in_flight`,
`provider_session_starting`, `turn_start_busy`), and the box keeps trying. It names
an operation that was taken in with another text (`client_turn_input_conflict`):
the original input must be kept for a retry. A new reply needs a new key, so the text
stays in the box and only the person decides. A refused reply returns to the box as
Not delivered. A thread can be closed once Station has not answered for six
seconds; closing asks first and ends the tries. What the box knows about the reply stands
on its last line ([sendDoubt](../../src-ui/src/components/room/sendDoubt.ts)), so nothing moves.
The thread starts with the original request’s context choice. If that request
is unavailable, the reply starts in message-only mode. Switching the document
icon changes the next reply without sending one.

The shared Task document is the canonical brief. The Overview summary parses the saved
document, or the Task description when the document is empty. Goal uses its named
section or prose before the first heading; later sections never become Goal.
Done when accepts plain bullets and numbered items as neutral criteria, alongside
checked and unchecked Markdown checkboxes. The Plan display renders Markdown and explicitly enters the same
live editor; edits autosave through the existing CRDT plan/batch protocol.

Current canonical lifecycle ends an agent's live presence after each completed
turn, including a follow-up on a Session with an older finish receipt. Terminal
turn errors also trigger room publication, so a failed stream produces a failure
line without another request. Codex's deferred retry errors remain in flight. The
private agent answer retains the exact Session, turn and canonical run identity.

The first recorded room request starts a todo/ready Task through an atomic
TaskGraph transition. Header and slash-command status changes use the existing
status route and its allowed transitions. Confirmed changes append quiet room
lines. Engine completion does not mark the Task done.

These publications are conversation contributions, not accepted results. Agent
document edits still use the lead Task/session association. Task memory is the exception: a recorded independent-request Session may also write its Task's summary and records through `task_summary_update` and `task_record`, authorized by the same immutable binding and re-checked in the write transaction (see [Tracker-backed Tasks](tracker-backed-tasks.md#write-authority)); it still cannot edit the document or Task status. Explicit shared brief context is implemented locally as described below. Personal
output previews and human review statements are implemented in the
[Task-room history contract](project-task-room-history.md); these local slices do
not complete agent result attribution, invited/public review or the accepted-work
journey. The
existing private room agent principal includes its requesting owner identity;
this history is not a public publication projection.

## Selected Task brief

This request snapshot is distinct from the dispatch Task brief of [Tracker-backed Tasks](tracker-backed-tasks.md), which a dispatched Session receives with its first turn and re-reads with `get_task_brief`.

Room dispatch captures the person's message separately from the composed model input.
Session and conversation headers, history lists, and new durable title indexes
use that captured label; the Station-agent chat store receives the same label.
Canonical prompts and the full Brief sent to the model remain intact. Existing
conversation reads prefer captured labels when available without rewriting history.

The request-list response advertises `station.task-room-context/v1` and returns
an authorized snapshot or `null` when a complete brief cannot be obtained.
The snapshot contains the Task title/description and shared document text/revision.
Its digest binds those values to canonical Project identity, Task identity and
Task incarnation. Capture rechecks authority, scope and Task metadata after
worker I/O; incomplete projections and metadata changes do not become a brief.

For a new request, the [Task composer](../../src-ui/src/workspace-panes/TaskRoomComposer.tsx)
refreshes the saved Task at Send. The document icon opens **Task context**.
The [dialog](../../src-ui/src/workspace-panes/TaskRoomBriefPreview.tsx) shows the
bounded saved Task, identifies the chat contribution and offers **Message only**.
Tab recovery stores the reviewed fingerprint. A changed fingerprint pauses
Send before file upload or delegation. Accepting the change or choosing
message only leaves the request in the composer until its author sends it.

For a private Task, the [room reader](../../src-server/services/orchestration/project-task-room-runtime.ts)
checks the history grant and Task incarnation before reading up to 50 recent
records. The [formatter](../../src-server/services/projects/conversation-for-agent.ts)
quotes messages with names and times, mentions file names without file bytes
and limits the excerpt to 16 KiB. Presence, system and status records stay out.
The requester must still have access at invocation. A shared Task, a member
read, a message-only request or an unavailable history page contributes no excerpt.
The existing Project workspace and Session binding continue to govern tools
and access to the saved Task through `get_task_brief`.

Each reply uses its original Session. Only messages after the delivered
position and outside that Session’s own thread qualify. A save with the same
rendered text does not repeat the Task. A changed title or visible plan sends
the current bounded Task again. A reply accepted by the provider advances
the saved position even when posting the room line later fails. A refused
attempt leaves the previous position in place. The per-Task file retains
the prepared addition and server turn key for replay. Reusing a chat excerpt
requires current private history access. Request listings omit
these private fields. Existing records without them remain readable. An older
reader can reject the new fields, so check the journal before downgrading.

Connection or recipient changes retire an in-flight read. Unknown acknowledgements
retain the exact saved operation and context for retry. The agent receives
readable Markdown. The Plan tab autosaves through the existing
server edit-plan/batch protocol, keeps its draft mounted across tabs and retains
new typing while an older commit settles. In-app navigation flushes pending autosaves before committing its destination.
Failed or uncertain saves retain the draft in place. Co-editing plan rejection
refreshes and retries automatically at most three times; explicit retry remains
available after that bound. Browser close/reload retains beforeunload protection.

A context-bearing create sends only `{ version, digest }` beside its operation.
The server resolves that reference under the journal's mutation lock before
reserving a new execution, persists the bounded snapshot and passes its saved
bytes to delegation. It does not trust browser-supplied brief text. Stale or
unavailable context returns a pre-invocation context refusal. An existing
operation with matching intent replays its saved snapshot without rereading an
edited brief or invoking the provider. Context is part of intent and settlement
identity; a substituted valid snapshot cannot receive a successful settlement.

The public request/record protocol remains v1. The private journal promotes to
`station.task-room-work-store/v2` when the first snapshot is saved; newer servers
continue reading context-free v1 journals. Older servers fail closed on the new
private format, so downgrading after context use needs an explicit migration.
Requests with explicit engine, model, options or definition-fingerprint intent
promote the private journal to `station.task-room-work-store/v3`. The public
protocol remains v1. These fields join operation identity: a changed binding,
model or canonical options digest conflicts rather than reusing an old result.
Options are represented by their digest, not persisted raw values. New servers
read prior v1/v2 journals; old readers refuse v3 rather than dropping its intent.

A document over 16,000 characters produces a shortened snapshot with an explicit
notice in its markdown and context dialog. Room answers honor the existing
8,192-code-unit string bound and 16 KiB encoded-body bound, with a shortening
notice and a full-run action when needed. The personal journal has an 8 MiB limit per Task and allows up to 1,000 requests. Context is not provider authority or an accepted result.

Controlled transport, storage and mounted/UI tests cover retained context,
stale references, substituted snapshots, metadata edits and late refreshes.
Missing-check controls failed before their fixes. These transport checks do not
qualify browser geometry, a live model consuming the brief or the complete
invited/public journey. The local #3704 diagnostics below are a separate,
explicitly bounded evidence layer.

## Durable identity and uncertainty

The private key is `(Task, requesting principal, operation)`. Reusing it with a
different prompt or agent refuses. File-mutation authority serializes independent
module instances before any provider invocation. A stable execution identity is
reserved and passed to delegation; it remains in the work record after restart.

`starting` means the request is durable but execution is not confirmed. It does
not prove a process is alive. After a restart of Station, a request that was
still starting reads as `indeterminate`, because it may have begun. `dispatched` records the delegation return against
the reserved identity; it is not Task completion or customer acceptance.
`indeterminate` means the message may have reached the agent: delegation gave no
trustworthy acknowledgement and Station's own records cannot rule it out.
`refused` means it surely did not. Either the post-reservation authority check
refused before entering delegation, or the start failed while the Session has
no open or unclear turn start and no recorded turn. The response then carries
`folder-busy`, `own-copy` or `not-started` instead of a record. The log names
the failure's class, code and functions, never its message, prompt or paths.
No stored row automatically
starts another execution. A settlement write failure remains an error rather
than a successful receipt, and lookup/replay does not invoke the provider.

Scope and requesting identity are rechecked after reservation and before result
delivery, and through a server-only admission beside the actual provider start
and initial-turn effect inside OrchestrationService. Task and Project incarnation
are included so a replacement cannot inherit a
prior request. The private admission also supplies the existing durable room
execution binding using the Task room's exact stored Project identity. This
preserves source-seal provider refusal and pending-execution joins without
changing the Task's current-session association. Lists distinguish refused access from an empty authorized history.
Corruption, excessive bytes, duplicate identities and capacity pressure fail
closed. Each Task keeps its requests in a file of its own under `task-room-work/`
([store](../../src-server/services/projects/task-room-request-store.ts)): up to
1,000 requests or 8 MiB, with each Brief stored once per revision. Nothing is
evicted, because the Task's chat and its threads show every one of them, and a
full Task holds up no other. Requests that an earlier Station kept for all Tasks
in `task-room-work.json` move there by themselves before the first use. A move
that is cut off is repeated without losing or doubling one. This is
not an exactly-once guarantee against destroyed storage or archive rollback.

## Shared data

The private principal used for deduplication remains in the server store. The
authorized response projection (not anonymous publication) contains a Task-scoped display identity, requested agent, prompt, request
state and execution reference. The prompt is shared Task work; private engine
transcripts, credentials and account identifiers are not part of this view.
Execution references do not themselves grant another member Session access.
Curated results, approval routing and membership-aware contribution access must
be delivered before claiming the complete team journey.

## Composer

Typing `@` filters Project-scoped delegation choices by name, identifier and
role description. Arrow keys, Enter, Escape, pointer selection and IME
composition are supported. An **Ask an agent** action provides the same picker.
Whoever can answer comes first and is preselected. One that can't stays in the
list after them with the reason; choosing it says that reason.
Selection creates one exact removable recipient and removes the typed lookup
fragment; entering text or picking a recipient starts no execution. Each
request currently names one agent; multiple agent requests retain independent
identities. Multi-recipient assignment remains unfinished.

Send refreshes readiness and negotiates the versioned journal route before
creating work. The composer binds draft ownership to connection authority and
Task incarnation. A changed connection cannot receive the old draft. A failed
preflight retains an editable draft; a lost create acknowledgement freezes the
intent and reuses its operation for every later try. A later retry preflight
failure preserves the original uncertainty and operation. Ordinary message
writes use captured request authority and send the expected Task creation time;
the history grant rereads that incarnation and scope after principal resolution,
immediately before returning commit admission. A late response
cannot clear the draft after its captured authority expires. Unsaved navigation and
close guards protect local drafts. The composer saves bounded drafts and exact
uncertain operations in this browser tab's session storage, under the confirmed
person who wrote them. Until the Station confirms who is there, both stay in the
page's memory; then they move to that person's saved draft, and an earlier draft
of theirs is kept. A reload offers explicit restoration; it never sends or
retries, and one missing receipt is no
proof of failure. Agent retries preserve the original operation ID, recipient,
prompt and context digest. Room-message retries preserve proposal ID, text and
occurrence time; a new server-default timestamp would conflict with the original
proposal. Saved operations are written before dispatch, and storage refusal
prevents a new attempt. A refused retry leaves the original unknown operation
locked and saved; refusal of a new attempt does not establish that an earlier
attempt failed. The exceptions are `folder-busy`, `own-copy`, `not-started`,
`capacity` and `input`: Station looks for the operation before it can answer
with one of them, so the original never ran. The composer keeps the
text and the files, also of a request restored after a reload, and the next
send is a new request. A retry that finds the first try still `starting` changes
nothing: the composer keeps both and asks again by itself until the state is known.
A request gets its number at the press on Send, and the draft is saved with it.
Sent again unchanged, also after a reload or from a duplicated tab, it keeps the
number, so whatever may still arrive runs once. Send works from the first moment:
lists that are not loaded yet are read then, for at most fifteen seconds each.
Without an answer the text is back and nothing goes out later by itself. A
sending ends ten minutes after the press at the latest.

From the press on, opening another page asks nothing and does not stop the
request, also while its files upload. The window remembers by number what it is
still sending, until the sending itself has ended. Once its page was left, it goes
out only for the confirmed person who pressed Send; for anybody else it isn't
sent, and its writer finds the text again. A box that opens for the same
draft looks its request up: sent clears the saved copy; refused gives text and
files back, with who has the folder when this window heard it; an unclear end
(`indeterminate`) clears the copy and says so. Station lists every request it
has, so one that this window no longer sends and that is missing in six looks
over about fifteen seconds was dropped with its page; text and uploaded files
come back. After thirty seconds the person can restore or discard the copy, also
while no reading ends, so no box stays locked. Either choice also stops what the
page that was left still prepares or waits with, for example for the connection,
so nothing goes out later by itself. One case is left: a request that was
already handed over and arrives after that, when the person has changed the text
meanwhile, runs beside the new one. Concurrent views compare their last saved
snapshot before a write or removal, so a stale composer cannot overwrite newer
uncertain intent. Discard says that a request already sent may still run: it
removes the local copy and ends the sending, not work Station has. Cancel keeps
the saved copy.

Recovery partitions include the saved Station connection, API origin, current
authorization generation, Project, Task ID and Task creation time, plus applicable
native/relay binding identities. The runtime-local page activation epoch is
excluded from that storage partition, but every send still uses current live
request authority. A restored recipient must still be available. Changed owners
cannot load or send another owner's draft. A late response from an unmounted or
retired owner cannot clear restored intent. Records are validated before restore;
malformed, unsupported or unavailable storage refuses recovery. The per-tab store
is bounded to 20 entries and 512,000 characters without evicting uncertain work.
Closing the tab ends that recovery lifetime. This is browser-local recovery;
real-model, shared/public and native-shell acceptance remain separate.

The room shows one inline status for each published running agent, with Watch
and Stop through the existing dock and interruption commands. Completed answers
and same-session thread replies remain in the room; no tool-step progress is
inferred from narration.

## Current evidence and remaining proof

The module tests use real file storage and two module instances. They cover
concurrent duplication/restart, conflicting intent, lost acknowledgement,
corruption and revocation before/after invocation. The HTTP test reaches the
actual delegation route and durable module, with a controlled dispatch adapter;
it checks Project mismatch refusal, one invocation, exact parent association,
replay and absence of account IDs in the response. A second HTTP test uses real
delegation and OrchestrationService with SQLite and a session-tracking controlled
provider: its positive control starts a session and sends a turn, then revocation
during target resolution blocks another start and revocation after start blocks
the initial turn. The current revocation fixture observes the exact durable
turn boundary in `reserved` state, before immutable intent capture and provider
invocation. Revocation there blocks the provider, retires the never-invoked
boundary and permits an explicit continuation once authority returns. Only a known authority change uses the
clean-refusal classification; storage failures retain their uncertainty.
It does not run a live model.

Local focused module/HTTP tests passed seven cases at `5d2d120e3`, with
independent execution and review. Removing clean refusal classification made
the real turn boundary remain active and failed the regression; restoring it
passed. The composer/client/route and existing Task view suite passed 58 cases
while the UI slice was in progress; SDK and UI typechecks passed after adding
the contract's real package export. These are controlled diagnostic receipts,
not final browser or release proof. Direct query-hook/HTTP tests and the real
room-runtime/history-worker suite passed 62 cases after covering readiness,
credential rotation, late acknowledgements and stale Task messages. A stronger
runtime control replaces the Task while the actual history write transaction
awaits principal resolution: it committed before the final reread fix and is
refused afterward, with the prior history unchanged. The full 58-case runtime
suite also preserves the existing not-found classification for moved transfer
rooms. The real
delegation test now verifies the persisted room-execution binding, pending-work
join and provider refusal after a real source seal. These remain controlled
principal/provider fixtures, not hosted or live-model acceptance.

Still required: final mutation controls and independent UI/SDK review;
runtime-composition authorization and browser proof; durable draft recovery;
actual-provider consumption of the selected brief and broader thread/reference context;
result artifacts and acceptance; multiple human principals, workspace conflict handling, remote
execution, public publication and actual provider/device acceptance.

## Local #3704 diagnostics (2026-10-15)

The room/session integration fixture uses the real EventStore, Session writer,
Task graph, room append path and delegation/continue commands. Its controlled
adapter advances Session timestamps like the real writer. The checks cover
canonical answer attribution to an exact Session/turn/run, bounded summaries,
same-Session continuation, thread records, status transition and revocation
before effects. Source mutations that remove those behaviors fail; restoring
the committed bytes restores green. These are local diagnostic checks.

The isolated `cd0080e2ac8` browser build used an explicitly labeled local ACP
process because the empty home had no authenticated live provider. Initial
answers, cold run opening in the dock, latest-brief attachment, Keep/Results,
Brief autosave, cancellation, title/status edits and dark/light/narrow layouts
were exercised. Cancellation produced a canonical `turn.aborted` event, a
`cancelled` room record and removal of the live agent. A prior `d894c593ddd`
walk returned a follow-up into the same thread.

The repeated latest-build follow-up completed its canonical turn but did not
publish the second answer: an approximately 5.2-second event-loop stall was
followed by HTTP 503 `Room unavailable` from history. A fresh home did not
eliminate this write-time failure. Latest-build end-to-end thread publication
is therefore **NOT_VERIFIED** pending investigation/integration with #3701's
storage lane. No history storage or worker internals were changed here. Live
provider, complete invited/public and native acceptance remain unverified.

## Fix-round implementation boundaries

Authorized history resolves human labels from the durable pairing registry and
Agent names and run identities from the Agent/Session owners. Shared guest history
keeps the pre-room anonymized Participant labels and excludes standalone status
and thread-reply fragments. A returning guest can withdraw a waiting
shared request from **Ask agent** without restoring its prompt. Each row
shows the original Agent and model. A short code distinguishes requests
but only the full operation and checked selection authorize withdrawal.
A follow-up names a numbered answer only when its entire reference matches
a visible publication. Once Station reports an uncertain dispatch, even
an empty refresh keeps retry unavailable for that operation.

Shared answers are available through the checked publication reader. Losing
execute access removes them from the member view, including room history.
Publication side-effect failures are logged and do
not turn an acknowledged dispatch or saved status into a client error. An answer
that cannot be published retains a blocked room line with Open full run. These
are local implementation contracts; rendered, live-provider and hosted evidence
remain separate receipts.

Details keeps identity and workspace fields in a disclosure. Basis opens on demand
from the kept-answer controls; it does not fetch or show a whole-Task error pane
before that action. Chromeless Basis omits the portable MCP App control. Keeping
a local file confirms it in Details; the Results count updates without changing
the active tab.

## Room polish behavior

The room and thread share Enter-to-send behavior with Shift+Enter for newlines
and IME composition preserved.

The room and thread boxes stay open while a message is sent. Text written
meanwhile waits: Enter puts it in line, and each message goes once the one
before was taken in, so none overtakes another. Pressing Send keeps the focus in
the box, so a phone's keyboard stays open. If Station answers that it did not
take a room message in (a 4xx other than 408), the text returns in front of what
was written since, with the reason.

Without an answer the composer settles the send itself
([untilAnswered](../../src-ui/src/workspace-panes/until-answered.ts)): it sends
the same proposal or operation again after 1, 3, 8, 20 and then every 30 seconds,
and at once when the connection returns. The server recognises the repeat, so
nothing is posted or started twice. After six seconds one line above the box says
that Station isn't answering yet, with **Discard**. Later messages wait behind it.
After ten minutes, or a refusal of a later try, nothing goes out by itself any
more: the box holds that exact message until it is sent again or discarded, and
later text returns after that. The clock is read before every try, so a device
that wakes up hours later sends nothing old. Offline, no try is made. A reload
still only offers the saved message. Text written since is saved in the tab as
well. It returns to the box, once and in order, when that message is settled or
discarded; what was in line is not sent by itself after a reload.

After an uncertain message settles, the composer restores typing focus only if
the original textarea, connection authority and Task incarnation remain current
and the input has unlocked. Focus deliberately moved to another connected
control takes precedence.

Only the message scroller follows new messages;
readers above the newest message can jump back. Hidden presence facts do not
suppress the empty state. Failed run facts retain the original request and
same-Session retry, with the server's normal admission checks. Joining and
announcing are serialized with departure, including StrictMode remounts. The
server refreshes a viewer who is already published instead of refusing a repeat
announcement. Room dispatch carries the person's message as its display title;
the appended brief remains provider context. Guest history uses bounded pages
and continuation cursors instead of treating a second page as unavailable.
These are implementation claims; local checks, rendered fixtures, live-provider
acceptance and hosted qualification remain distinct evidence.

Expired viewer renewal settles the prior departure before minting replacement
presence handles. A legacy checkpoint with a retired departure handle may be
repaired only when an existing captured principal matches the original
announcement's retained history receipt, actor, Session and policy. Missing
history or a mismatched policy remains unavailable. Failed recovery is retryable
after its backing state changes; recovery never infers authority from a label.

## Draft acceptance diagnostics (2026-10-16)

The `eaabb0c266b` isolated production build fixes caller attribution on a room
follow-up: `continueDelegatedTask` retains the route's authenticated principal
and client origin. The existing route-to-runtime fixture fails without that
handoff. A rendered same-process follow-up on the Station-agent path now records
its admitted `room-reply` client turn ID and principal, then publishes the
subsequent agent answer into the same room thread. The deterministic upstream
is a local scripted model, not a real-provider qualification.

The acceptance run reproduced two blockers; green CI did not close them:

- Multi-chunk streaming can lose durable deltas during SQLite contention. A
  1,356-character response emitted in 32-character chunks produced only 1,292
  characters in canonical deltas and the room answer, alongside `Content delta
  could not be published: database is locked`. The terminal event retained all
  1,356 characters. An earlier complete run does not qualify this failure. The
  timer flush in `DeltaCoalescer` currently warns and drops failed text; unlike
  synchronous offer flushes, it does not retain retryable uncommitted content.
- Continuing the existing Session after a server restart is still refused with
  `Portable execution authority changed before forwarding.` The reply draft
  remains visible as Not delivered and no new turn is observed. The refusal came from shutdown closing the raw Session and continuation
  reserving a successor; the room correctly rejects that replacement.

These are local runtime observations, with raw event/history and build receipts
retained by the owning acceptance run. They establish neither native-device nor
public-sharing/provider acceptance. These observations kept the redesign in
draft until the corrections below were exercised through the rendered room.


## Acceptance corrections (2026-10-17)

`DeltaCoalescer` now retains timer-flushed text only when the runtime confirms a
retryable, uncommitted publication failure. It retries with the same event identity
and delivers that text before later events. Final disposal cancels all timers and
reports any remaining unpublished text as a shutdown failure; committed events
are not replayed. The regression suite covers timer recovery and turn-boundary
ordering, and a deliberate loss of rearming fails the timer case.

Shutdown parks idle, resumable room-bound Sessions through the existing lifecycle
lock before stopping their engines. Private native-output authority is revoked
first. Binding-read and recovery-disposal failures are collected while provider
cleanup and final delta disposal still run. A parked Session remains the exact
Session admitted by the room; active work, ended/replaced Sessions and engines
without a resume cursor keep their existing semantics. The restart regression
also refuses a reply when authority is revoked.

History paging waits for an in-progress query refresh to settle and never cancels
it to fetch the next page. This lets a reloaded room reach its newest checkpoint
before older messages are revealed locally.

The isolated production fixture used a local scripted model emitting 1,356
characters in 32-character chunks. A synchronized 6.3-second SQLite write lock
exceeded the five-second busy bound and produced the expected publication
warning. After recovery, canonical deltas and terminal output retained identical
text (SHA-256 `6f9c55a052401a16999a8a54a8c22a71deceaefb6a3893a7f868e388d81a9897`).
A real server shutdown and restart preserved the same raw room Session; its
rendered follow-up retained the same complete answer, authenticated principal,
and admitted client-turn identity. The final shutdown-review corrections are
verified separately against their new regression controls.

Desktop and 390px phone layouts were inspected in both themes, including Chat,
thread reply, Brief and kept Results. The fixture home uses its canonical path:
its earlier symlinked path correctly failed the answer-support ownership guard.
These results qualify the controlled local room journey. They do not establish
real-provider, native-device, public-sharing or installed-release behavior.


## Room action hierarchy and draft ownership

Overview is the default Task view. It shows kept work as what came of the Task
and separately authorized conversations in Chats. Chat holds the shared discussion,
Plan holds the shared document, and Details holds identity and execution
inspection. Opening an
agent thread replaces its navigation button with answer-local Keep and run
inspection actions. Every answer in that thread can be kept, including its first
answer. The composer keeps one visible message prompt and an accessible label.

A selected person mention remains an ordinary room message, including full names,
agent-name collisions and newlines after the mention. Selecting an agent remains
an explicit execution request. Removing or editing the selected human prefix
returns subsequent input to the ordinary typed-mention rules.

Cancel preserves a thread draft. Confirmed Discard clears its text, operation
identity and delivery notice before another thread can open. A pending reply
holds its thread until acknowledgement settles, so its result cannot clear or
report status in another agent's thread. Results exposes Retry for failed reads
without removing results that are still available.

Focused regressions cover these boundaries with the real discard guard and
controlled request settlement; reverting the owners reproduces the failures.
Browser verification uses the isolated local scripted-provider fixture. These
claims do not extend provider, native-device or release qualification.
