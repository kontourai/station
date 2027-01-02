# Work and projects

[Module map](../module-map.md)

| Module | Intent | Primary source |
| --- | --- | --- |
| [ProjectFileTransactions](#projectfiletransactions) | Serialize Project lifecycle and nested record mutations under exact revision capabilities. | `src-server/domain/project-file-transactions.ts` |
| [ProjectIdentity](#projectidentity) | Prepare and attach portable identity while preserving receiver-local Project identity. | `src-server/services/projects/project-identity-service.ts` |
| [TaskDispatcher and TaskGraph](#taskdispatcher-and-taskgraph) | Dispatch a task while keeping graph state and orchestration detail local. | `src-server/services/projects/task-dispatcher.ts` |
| [SetupBundleService](#setupbundleservice) | Project portable setup declarations and plan operator imports through domain owners. | `src-server/services/setup-bundle/setup-bundle-service.ts` |

## ProjectFileTransactions

A Project can be renamed, changed, or removed while another request writes a Layout or document. This owner orders those operations so a late nested write cannot recreate a deleted Project. Start with the [transaction owner](../../../src-server/domain/project-file-transactions.ts) and its [filesystem composition](../../../src-server/domain/file-storage-adapter.ts).

Portable attachment uses `createProjectWithManifest`: the initial Project and
identity are prepared outside the visible catalog and their directory is
published once under the Project mutation lock. Existing or orphaned destination
directories are not overwritten. Known post-publication faults preserve the
applied result. `project-identity-service.test.ts` exercises visibility, retries,
faults, input capture and real checkout resolution through the filesystem owner.

**Interface.** `ProjectFileTransactions` is the single lifecycle authority for a Project tree. Callers create a Project, read a `ProjectStoredFileRevision<T>` or `StoredFileRevision<T>`, or request an intent-shaped nested record upsert/delete. A Project revision exposes its validated value and exact `replace`, `remove`, and `createLayout` capabilities. Its server-only `withCurrentRead` runs a callback against a captured Project value under the same revision lock; `replaceManifest` conditionally updates the sidecar. `mutateDocuments(projectSlug, root, operation, body)` and `readDocuments` lend one callback a checked multi-file capability over a Project document root: a knowledge namespace's `metadata.json` and `files/` tree, which may be a configured directory outside the Project tree. These are explicit storage-owner capabilities, not a general filesystem transaction API. HTTP callers receive none of them.

**Behavior.** One Station-owned, project-keyed lock outside the deletable Project tree orders create, update, delete, Layout, conversation, and document mutations across processes. Reads runtime-validate strict persisted schemas; only `ENOENT` means absent. Every revision snapshots its input, admits one exact transition synchronously, joins a concurrent duplicate intent without publishing twice, and rejects a different intent. Replace and remove compare the exact observed fingerprint after ownership. Layout creation is issued only by the Project revision whose validated agent scope, workspace, and namespace facts produced it, so a concurrent Project change conflicts before any Layout effect. Project deletion atomically renames the entire tree out of service before best-effort trash cleanup, so a nested writer ordered before deletion cannot resurrect it and one ordered after deletion is refused. Publication uses the shared same-directory sync-and-rename Adapter. A [document transaction](../../../src-server/domain/project-document-transactions.ts) holds the Project lock, then the document root's own identity lock in the Station home's `coordination/knowledge-file-transactions` directory, so Project deletion is ordered against it and two Projects configured onto one directory never interleave. It stages writes, verifies the file, directory and legacy-source read set, durably writes a prepared journal, then publishes documents, metadata, and removals in that order. Before the callback runs it completes, rolls back, or refuses any journal a crashed writer left in the root: a corrupt journal as corruption, and disk bytes that match neither journal side as a conflict. Its journal file, journal shape, and lock name are the ones Station's earlier `KnowledgeFileTransactions` document writer used, so a journal left by an earlier build is recovered and that build is excluded while the lock is held. A post-commit fault is classified by exact readback, and observer or cleanup failure cannot turn a committed effect into a retryable result. Legacy document callbacks are ordered by the Project lock but currently do not refuse a write merely because the Project was already deleted; this remains a compatibility limit of the document path.

**Code and evidence.** `FileStorageAdapter` composes one authority and exposes intent-shaped `IStorageAdapter` revisions to `ProjectService`, knowledge-namespace mutation, and Project routes. Plugin namespace convergence completes idempotently before catalog Layout creation; the subsequent Project revision binds every Project-dependent Layout decision. HTTP maps only typed absence to 404, exact conflicts to stable 409, and corrupt or unavailable storage to stable 5xx copy without filesystem diagnostics. Layout creation adds server-owned identity and timestamps before persistence. Real child-process ordering, same-capability concurrency, stale Project/Layout revisions, post-commit, strict-schema, non-file, and missing-file proofs live in `src-server/domain/__tests__/project-file-transactions.process.test.ts`, `file-storage-schemas.test.ts`, and the Project route/service suites. Document crash recovery (a killed writer, a journal from the earlier writer, a corrupt journal), exclusion by an earlier build holding the root lock, and Project-lock ordering are proven with real writer processes in `src-server/services/knowledge/__tests__/knowledge-document-transactions.process.test.ts`. **Do not reintroduce:** route- or service-owned read/merge/save, direct recursive Project deletion, Layout-local lock files, permissive `JSON.parse` casts at persisted boundaries, treating schema or I/O errors as empty or 404, raw storage paths in API errors, request-supplied code or callbacks under lifecycle ownership, or nested record writes outside the Project lifecycle lock.

## ProjectIdentity

A portable Project ID names the same Project across local installations; it does not carry a checkout path or permission to run work. The [identity service](../../../src-server/services/projects/project-identity-service.ts) connects that portable record to one local Project under its storage revision.

**Interface.** `ProjectIdentityService` exposes explicit read,
preparation, attachment, repository correction and guarded execution-root
replacement operations over the runtime's existing Project,
manifest and storage owners. `ProjectPortableIdentity` is the closed public
identity/reference snapshot; `ProjectIdentityAssociation` names its portable ID
and the receiver's distinct local ID and slug. Existing Project IDs and history
are preserved. Changing `executionRoot` compares both the expected portable
identity and receiver-local Project ID under the current Project revision;
an exact replay writes nothing, and clearing removes only that selection.

**Repository correction.** The operator can replace the single Git resource
with another canonical remote read from the existing Project folder. The
[confined Git reader](../../../src-server/services/projects/git-read-repository.ts)
checks the checkout again on save. The route supplies the binding, membership,
shared Task and channel checks. The service repeats those checks and the
authority check under the Project revision before publishing the manifest.
The resource ID and an explicit execution root's repository ID move together.
The folder, relative directory and Git configuration stay in place. See the
[API reference](../../reference/api.md) for eligibility and conflicts.

**Behavior.** Reads do not backfill. Explicit preparation uses the current
Project-revision admission and creates only a missing sidecar. Attaching a
portable Project validates its snapshot and any selected local directory, then
requires atomic Project/manifest creation from the storage adapter. Existing mismatched identity
or configuration is a conflict; unknown versions/fields, unavailable stores and
unverifiable directories are named refusals. A same remote or slug is not
membership, execution consent, a room locator or a history-merge instruction.

A requested creation keeps a mark until its Project exists. After a stop in
between, startup finishes that Project under its reserved ID, following the
repair of interrupted clones, or takes back the empty folder it made. It doesn't
finish one whose deletion has begun. A new Project is published together with its
portable identity. One that was requested here and lacks it, because an earlier Station was stopped between the two files,
gets it at the next start. `ProjectManifestStore.completeProjectManifest` owns
that write for the start, for `identity/prepare` and for turning on sharing. It
writes nothing where it would have to guess: the folder is not there, or a source
is anchored to a repository its folder does not hold. Then startup logs why, and
the Project's channels answer that its setup is unfinished, with **Finish setup**
for a person, which says what is in the way. Opening the channels tries it once
unasked, so a Project that was made while Git took too long repairs itself
([service](../../../src-server/services/projects/project-creation-service.ts),
[answers](../../reference/api.md#durable-project-creation)).

[`ProjectPlaces`](../../../src-server/services/projects/project-places.ts) is the
one owner of where Station makes folders: for an empty Project, for a clone and
for separate copies. It names the folder, finds the next free name and refuses
Station's own data, where a confined agent may not work. A clone runs under a
hidden name beside its future place and gets the visible one by a rename that
replaces nothing; every failure before its receipt is written gives the hidden
name back, so the clean-up finds it ([where folders go](../../reference/api.md#where-a-new-project-goes)).

Adding a retained repository to an existing Project is a separate operation.
`attachRepository` verifies the pinned acquisition, compares the expected
portable identity and local Project ID, conditionally publishes its binding,
then conditionally publishes the manifest. Existing resources and primary
selection remain; an explicit code-work choice selects the execution root. An
empty resource list requires that choice to avoid an implicit fallback. The
binding may be recorded before an interrupted manifest publication; exact
intent retries recover it without cloning. Recovery rechecks the binding under
its mutation lock. Binding write, final staged manifest rename and response
release each check current operator authority. This is no setup or credential
grant.

Local operator setup is a separate owner in
`services/projects/operator-setup-service.ts`, mounted by
`routes/projects/operator-setup-routes.ts`. It resolves execution directories
through the existing session-directory owner pinned to the same storage adapter.
It retains reviewed command/deadline/input facts before execution, rejects stale
previews and never replays a started effect. The shared
`utils/process-group-exec.ts` owns process tracking/deadlines for Git, forge CLIs
and setup; Git retains its existing API names, while setup explicitly retires
same-group descendants at leader exit. Abrupt owner loss remains uncertain and
is not a surviving process deadline. These receipts do not replace portable
preparation, attempt claims, membership or recipe authority.

**Code and evidence.** Project routes inject the runtime-pinned stores
and checkout reader; repository attachment uses that same binding owner rather
than constructing another store behind the route. The SDK's
React-free client methods validate responses and capture the original attachment
request before asynchronous work. `project-identity-service.test.ts` covers
real Git checkouts, real filesystem publication/faults, conflicts and the HTTP
surface; `client-project-identity.test.ts` covers the public wire consumer and
incompatible/changed responses. Physical multi-machine and independent-human
acceptance remain separate from these tests.

## Project Library

[Library routes](../../../src-server/routes/projects/project-library-routes.ts)
project uploads from the Project's folder
([ProjectLibraryUploads](../../../src-server/services/projects/project-library-uploads.ts))
and kept outputs from [TaskOutputModule](../../../src-server/services/projects/task-output-module.ts)
(`listForProject`, `readContentForProject`). Nothing is copied. The
[composer](../../../src-server/runtime/routes/runtime-project-library.ts) mounts
nothing on a hosted Station. The station-control side reads the Project
recorded on a verified Session owned by the operator.

Upload staging, publication and removal use the checked, opened parent
directory. This keeps cleanup with the file even if the directory moves during
the operation. The Library restores the original name when it can do so without
replacing a file. Its first mutation after startup and later periodic mutations
sweep the affected Project's Library for abandoned staging files and quarantines.
Recovery preserves quarantined bytes under a visible recovered name when the
original name is unavailable. A path change during the operation returns a
Library path refusal.

Reads, listings, new upload folders and Project deletion use the same
[held walk](../../../src-server/services/projects/project-library-directory.ts):
each directory opens from its already open parent without following links.
A missing folder is created one level at a time inside that parent and reopened
before the walk descends. A read opens the file from its held parent and checks
the open handle. It refuses a file that has another name, such as a hard link,
because Library bytes must not be shared with a file elsewhere. A handle's link
count cannot tell whether the Library name is still one of the file's names, so
the read binds the open file to the name before reading and after. On Linux,
after the folder's in-progress changes settle, `/proc/self/fd` must still show
the descriptor as that entry (it reads "(deleted)" once the entry is unlinked)
while the file has one link. Only local Linux filesystems (such as ext4, xfs,
btrfs, tmpfs and overlayfs) are accepted; NFS, SMB, 9p, FUSE (including
virtiofs) and others are refused as unavailable, with a reason code. Names ending in " (deleted)" are never Library names. On macOS (APFS) and Windows (NTFS) the name is looked
up again: the same file with one link and an unchanged ctime, which every link
and unlink changes. Windows waits one 15.6 ms clock tick first. A volume with
coarser timestamps and no descriptor path, such as HFS+ or FAT, is refused as
unavailable. No name earns a
second link: on macOS a write publishes its staged file with one no-replace
rename, so the file never has two names. Linux and Windows publish with a
no-replace link, and only the inode this process created for that write may
have a second name until its staging name is cleared. Station holds that inode
open for as long as it is recorded, so its number cannot be reused by another
file meanwhile. The first read or listing
after startup sweeps staging names that a stopped write left. Every read failure
is a typed Library refusal.

A listing checks each candidate name on its held parent without opening it and
lists only what it finds there. It then confirms every listed file the same way
(on Linux through a descriptor opened without read access) and leaves out any
that changed. It never reports a name, size or time from
outside the Library, and an entry it cannot check (a socket, say) is not listed.
On macOS the candidate names are read by path, so a folder moved during the
listing can only hide entries. The upload quota credits a replaced file only
when the listing counted it.

An overwrite keeps its quarantine and no-replace publish, so it never discards a
file it did not check. A read while the name is briefly absent gets a typed "not
found"; a read after the write completes returns the new bytes.

Deleting a Project first moves its folder aside to
`.retiring-<projectId>-<uuid>` in the held Library root, and moves it back if the
record delete fails. Once the record is gone, the folder is renamed for cleanup
and removed through held folders: a link is removed, never followed. A removal
that cannot finish is left for the next cleanup sweep and does not fail the
delete, because the Project is gone: Station logs the retired folder name and
continues schedule and terminal cleanup without asking the operator to delete
the Project again. A folder that replaced the retired one fails its identity
check and is left alone, so a cleanup failure can leave files on disk. If
Station stops while a folder is
retiring, cleanup restores it when its Project still exists and its name is
free, and removes it when the Project is gone. It asks again when the restore
runs, since a delete queued ahead of it may have removed the Project. A restore
never replaces what is at the name, and a claim it could not use is removed. A Project id too long for that folder name is hashed instead, and
cleanup keeps such a folder because it cannot ask about its Project. Cleanup
never fails the operation that runs it: what it cannot finish is logged and
retried by the next sweep. An upload, removal or delete that the host refuses
Station (a file permission) is reported as a permission problem.

macOS walks with directory-relative system calls. Linux walks through
`/proc/self/fd`; each walk checks that path against the held root, and without
it the Library refuses with an "unavailable" error rather than resolve paths by
name. Windows holds each ancestor open and refuses reparse points.

## ProjectDeletionCleanup

Much of a Project is stored outside its folder: channels, members, schedule
history, notifications, terminal history, Browser profiles, and a dozen stores
with its settings, names or texts.
[ProjectDeletionCleanup](../../../src-server/services/projects/project-deletion-cleanup.ts)
removes it, and
[composeProjectDeletion](../../../src-server/runtime/routes/project-deletion-runtime.ts)
lists the steps. On a personal Station the [runtime](../../../src-server/runtime/routes/runtime-routes.ts)
requires the Station owner in person with full access to start deletion.
Project ownership alone does not suffice.

- **A note comes first.** Delete writes the Project's ID, slug, job IDs and
  search indexes to `config/project-deletions.json` before it removes anything. Without the note
  nothing is removed. The note goes once every step is complete, so a start
  after a crash finishes what is left. A complete step is written into it and
  doesn't run again, because some steps know the Project only by its slug. If something is in use, such as a
  browser that won't end, Station tries again after a minute, ten minutes and
  then every hour, and at the next start.
- **Gone means its ID is gone.** The steps can't be undone. They run only when
  no readable Project has the ID, whatever its folder is called. The folder
  moves to `.storage-transactions/trash/<ID>.<random>` first. Its emptied folder
  stays there until the removal is noted, so a stop in between is no question.
  Without that proof a missing folder isn't enough: with no readable Project at
  all, it waits.
- **Its short name isn't given away while something names it.** Tasks, chats
  and others that stay know their Project by short name.
  [ProjectShortNames](../../../src-server/services/projects/project-short-names.ts)
  asks each of them before a new Project gets one. If one can't be read, no name
  counts as free.
- **One Delete at a time.** A second one for the same Project gets 409 and
  undoes nothing. Delete is also refused while the last channel messages haven't
  reached a safety copy, or while a checkout or somebody else's folder lies
  inside the folder Station keeps for the Project.
- **A damaged note list stops nobody.** It is set aside as
  `project-deletions.json.damaged`, and the version before it goes on.
- **Members go after the channels**, which still ask who they were.
- **Switched-off parts are opened for this.** Sharing or the channel coordinator
  may have been on when the Project was used.
- **Deleted text is overwritten.** Each SQLite store calls `overwriteDeletedText`
  from [erase-rows](../../../src-server/utils/erase-rows.ts) when it opens its
  file. Nothing is rebuilt, so Station never stands still for it.
- **Unknown is never empty.** The search index can hold the only copy of a
  document's text. It loses text only when a document list was read and the text
  is in a file as well, and never as a whole when its folder may serve other
  Stations.
- **Recordings of Tasks leave first.** They lie in `task-recordings/`, beside the
  Projects; those an earlier Station put into the Project's folder move there.

A new store that keeps something by Project needs a step here. For a file in
the Station home that is usually one method on the store and one line in
[projectStoreSteps](../../../src-server/services/projects/project-deletion-stores.ts).
[The leftovers test](../../../src-server/runtime/routes/__tests__/project-lifecycle.library.test.ts)
deletes a filled Project and searches the whole Station home for it. It names
what stays on purpose.
[A second test](../../../src-server/services/projects/__tests__/project-deletion-places.scan.test.ts)
finds every source file that can store something of a Project and asks for a
decision, with the step that removes it and what proves that.

## Project working configuration

[ProjectWorkingConfigurationService](../../../src-server/services/projects/project-working-configuration.ts)
discovers bounded repository guidance and saves reviewed Project defaults. The
[runtime owner](../../../src-server/runtime/project-working-configuration-runtime.ts)
feeds both Task brief callers and the operator Sources routes. Project/root
identity, source digest, review revision and current access fence reads and
writes. Apply never executes commands or grants setup permission. The brief
shares a hard total bound with Task state and approved learning references;
unknown scoped paths remain lazy pointers with omission disclosure. This is
ordinary personal-host functionality; unreviewed Projects skip source discovery,
including Projects without a local repository. Reviewed roots and sources remain
mandatory at model-effect admission.

Promotion preserves the retained no-guidance digest of preview-off Sessions.
This compatibility applies only while no configuration has been reviewed; new
reviewed guidance, learning changes and Task incarnation changes still refuse an
older execution. Personal Device callers follow the ordinary personal Project
rule; account-bound callers still require current Project read membership.

## StarterWorkRegistry

Starter Work correlates first-use actions on a personal Station. Home no longer advertises starter cards. It remembers which exact Task, Session, approval, or receipt the action refers to, then reads the owning service for its outcome. The [registry](../../../src-server/services/starter-work/starter-registry.ts) does not manufacture tutorial success.

**Interface.** `StarterRegistry` catalogs Task creation and Session continuation.
Existing approval, review and scheduled-check endpoints retain compatibility
with saved bindings. Its
candidate, launch, observation, and
clear Interfaces accept intent-shaped typed references; clients cannot add
starter IDs, hrefs, owner payloads, evidence, or completion facts.

**Behavior.** The correlation ledger stores only one exact reference and
operation identity per starter. Task and Session launches retain their existing
effect fences. Inspection candidates and observations are re-derived from the
Approval Inbox, Scheduler RunService, or ReviewEvidence owner; no local boolean
or copied verdict overrides those reads. Approval inspection never decides the
request. Independent-review receipts remain input-only evidence. Exact
Project-plus-receipt identity prevents cross-Project collisions, and hosted
execution exposes no Starter route until equivalent tenant owners exist.
The scheduled-check launch prepares one Scheduler-owned run, binds its exact
receipt, and only then activates the opaque capability; completion never
becomes a pass verdict.

**Code and evidence.** Runtime composition builds the
registry only after the shared Notification, Run, and ReviewEvidence Modules
exist, then mounts one personal-only route family. The SDK owns HTTP and
Project Tasks retain guided actions with exact operation correlation; Notifications and the Project Review layout resolve server-built
deep links to the exact owner row. Contract, module, owner, route, runtime,
SDK, Home, Notifications, and Review layout tests live beside those seams.
**Do not reintroduce:** a tutorial checklist store, synthetic approvals or
receipts, title-based selection, raw approval targets, a duplicate receipt
store, caller-authored href/evidence, or automatic action on inspection.

## Whole Task Basis collection

Whole Task Basis shows the answers, tool results, and Process receipts deliberately kept with a Task. Immutable Task Outputs with recorded declaration provenance appear in the exact producing answer's outcomes. The private Output owner supplies that Session/turn join; matching names, paths or digests never establish it. Manual Outputs and Outputs from other turns remain in the unassociated kept collection. The public Output record keeps its existing shape. It does not combine them into one trust score. The [collection view](../../../packages/basis-pane/src/task-basis-collection-view.ts) supplies Station’s navigation and labels; Surface supplies each answer’s meaning. When individually valid input/result contexts exceed Surface's aggregate
parser budget, Station reports execution context, then input context if needed,
as unavailable. Malformed individual references remain invariant failures. This does not publish a partial execution
list; exact retained tool-result inspection remains separate.

**Interface.** `buildStationTaskBasisCollectionView` in the first-party
Basis Pane package accepts an explicitly declared full authorized collection or
bounded page. It presents exact server-ordered answers, collection availability,
and unassociated kept items without an aggregate Task standing. Kept Flow gate
evaluations are a separate Process group: their original verdict and current
retained-bundle standing remain Flow-owned and do not become answer standing. Surface's public
`buildBasisPanelViewModel` owns every answer's standing, evidence partitions,
context notice, relationships, and gaps.

**Contract and Seam.** The `task-basis-mcp` contracts subpath parses and builds
bounded pages over an already-authorized `station.task-basis-collection/v4` value.
The native `StationBasisPane` consumes the shared collection view without the
portable page-size limit. Page offsets only describe an in-memory slice; they
are not authorization or a stable snapshot across owner reads. Network
continuation must separately pin the subject, reauthorize, and reject stale
collections. **Do not reintroduce:** Task semantics inside Surface, a synthesized
Task trust score, silent truncation, or first-page-only native browsing.

**Portable App seam.** `station-control/get_task_basis` serves static
`ui://station/basis/task/v3`. A private read session binds each bounded page to
the exact Task, caller, and authority. Opaque metadata continuations rotate,
expire, and revoke; only `BasisMcpWorkspacePane` composes the code-issued narrow
adapter, while all ordinary read-only App calls remain denied. The browser
replaces pages and delegates selected-answer semantics to Surface, never
fetching protected data or deriving Task standing.

**Exact execution seam.** `ConnectedStationBasisPane` supplies inspection and
type-specific Keep actions through the pane's public render slot. Surface's
public result ref and Thread's bounded inert projection remain the owners;
TaskGraph persists only the exact Session/event identity. A separate retained
result stream survives unavailable answers without implying semantic support.
The server rechecks retained links and every published result's Session access
after owner I/O, including kept-only MCP pages. SDK request scopes capture
Connect activation and native authorization epochs before scheduling; guarded
transport/body reads reject replaced authorities. Basis supplies an explicit
captured request scope. The SDK also guards same-origin requests when their
configured transport supplies a current-binding predicate, so native and relay
requests can have that guard without an explicit Basis request scope.

## TaskDispatcher and TaskGraph

A Task remains a durable work record before and after an engine runs. The [dispatcher](../../../src-server/services/projects/task-dispatcher.ts) turns a dispatch intent into an execution attempt; [TaskGraph](../../../src-server/services/projects/task-graph-service.ts) retains the Task, reservation, and resulting links. A dispatch receipt is not proof the Task succeeded.

**Open Factory runs.** On personal Stations the [run service](../../../src-server/services/open-factory/open-factory-run-service.ts) owns a granted Blueprint, its durable stage claims and human decisions. [Preview](../../../src-server/services/open-factory/open-factory-run-preview.ts) plans the committed definition and binds the selected host, mapping and allowed answers. TaskGraph creates the run Task once. Rehearsal records Git facts. The [local host](../../../src-server/services/open-factory/open-factory-agent-host.ts) uses a private [Ollama Session](../../../src-server/services/orchestration/open-factory-session.ts) with explicit text context and no tools. A model cannot answer gates or supply Flow evidence. Only the operator can enable a [Project requirement](../../../src-server/services/open-factory/open-factory-task-policy.ts). TaskGraph checks that decision during dispatch and resume. See [Factory runs](../../user/settings.md#factory-runs-rehearsal).

**Interface.** `TaskDispatcher.dispatch(taskId, intent)` is the canonical Task dispatch Interface and returns a total tagged `DispatchOutcome`. `TaskGraphService` owns durable graph reads and transitions; it does not expose dispatch as a second caller Interface. Independent [Task room agent requests](../../design/task-room-agent-requests.md) use existing delegation and retain their own executions without replacing the Task's current-session association.

**Inbox projection.** [Task Inbox projection](../../../src-server/runtime/routes/task-inbox-projection.ts)
batches discovery of primary Sessions, independent room requests and explicit
work-chat links for `GET /api/tasks`. It prepares request-local relationship
authority, repeats discovery after asynchronous preparation, then rechecks
Task/Project incarnation and Conversation access before emitting optional
`workChatConversationIds`. The optional `hasDispatchedRoomRequest` flag requires
the same readable Conversation to have a dispatched room request on both
passes. An independent request can move a Task to **In progress** without
assigning a lead Session. For these Tasks, the [graph route](../../../src-server/routes/orchestration/tasks.ts)
uses the same projection for one Task, rechecks the principal and Task
identity after the lookup and copies only the dispatch flag. Home, the
Project's Board and List, and the Task header can show progress without
claiming a live turn. Manual links alone supply no dispatch evidence.
Who is at work comes from the caller's own Session list, joined by these
Conversation IDs. A chat linked to several Tasks counts for none of them. The
operator alone also gets `allWorkChatsReadable`, which allows the page to say
that nobody is working.
A failed continuation's unstarted lineage tail keeps
the chat associated when Conversation open authorizes its exact predecessor;
the tail must still have no start/configuration metadata. A persisted control
row alone does not establish that the reserved provider Session started.
Materialized Sessions retain independent Project and reader checks.
The UI groups these chats under a single Task outcome
without changing its lead Session. Direct Task association precedes delegated
grouping; multiple direct owners leave the chat separate. Counts include actual
running chats rather than the Task's recorded status. SDK mutations and HTTP
data-change broadcasts invalidate Task lists when relationships change.

**Read snapshots.** TaskGraph retains one parsed, validated document only when
its serialized text contains at most 2,097,152 UTF-16 code units. Every read
still opens and reads the current primary or existing `.previous` recovery
file through [JsonFileStore](../../../src-server/services/infra/json-store.ts).
Only identical text reuses validation; size, mtime and TTL are never freshness
authority. Returned records are detached from retained snapshots. If cloning a
valid document fails, TaskGraph declines retention and returns the validated
read. A failed cache-hit clone clears the snapshot and reparses and validates
the current text; it never exposes the retained object or hides a storage,
parse or validation error. Missing, unreadable or corrupt
storage still follows the existing default, recovery or refusal path; it
cannot fall back to the last good cache entry. Larger documents remain readable
without retention. Mutations clear the snapshot and independently reload and
validate under the cross-process lock before deriving and durably writing the
next value. Dispatch reservation checks and publication fences also keep their
uncached reload. Request authorization, Project identity resolution and live
workspace checks remain separate from the snapshot. The
[cache tests](../../../src-server/services/projects/__tests__/task-graph-cache.test.ts)
cover reader reuse, detached results, external replacement and in-place edits,
missing/corrupt storage, failed writes and the retention bound; service and
route tests cover the surrounding authority and lifecycle behavior.

**Chat proposal acceptance.** The [shaping prompt](../../../src-ui/src/lib/task-shaping.ts),
[shared proposal contract](../../../packages/contracts/src/task-graph.ts),
[entry host](../../../src-ui/src/components/chat/DeferredTaskShapingHost.tsx),
[deferred controller](../../../src-ui/src/components/chat/TaskShapingComposer.tsx),
and [proposal card](../../../src-ui/src/components/chat/TaskProposalCard.tsx) own
Station's conversational intake. [Task routes](../../../src-server/routes/orchestration/tasks.ts)
require the caller to be able to read and change the source chat. They check
that the content parsed from the exact completed turn matches the acceptance
payload. `TaskGraphService.createTask`
commits the Goal sentence, the source Session link and, for a chat of the same Project that the person may read, its work-chat link in one store mutation, without assigning an Agent or execution Session. The room runtime then seeds the complete proposal markdown through its human edit-plan/batch authority. A seed that finds the document unavailable is repeated twice within about 1.5 seconds; if it stays unavailable, a visible recovery error returns, and retrying reuses the Task and preserves populated documents. Document-capacity refusals require a shorter proposal; proposal seeding does not reserve revision-history capacity. A seed refusal after creation names the existing Task so the card can offer Open Task. The normal shared start composer owns New Task's existing project/agent chips and removable mode; New Task from this submits in the source conversation, preserving its draft and queuing a follow-up when a turn is busy. Its eager entry host captures Station and navigation intent before loading the controller; cancellation cleans up only an untouched, unadopted provisional chat on the original current Station. A persisted chat flag supplies shaping context on every turn until acceptance or explicit mode removal. Successful brief seeding marks the source link so a reloaded card opens the accepted Task; a transient seed failure keeps acceptance retryable.
The [VoltAgent adapter](../../../src-server/runtime/frameworks/voltagent-adapter.ts) binds model-only input composition to the registered Agent as well as its wrapper, so shaping instructions reach the model while authored messages remain unchanged in storage. The real Agent/model/file-store proof lives in `src-server/runtime/frameworks/__tests__/voltagent-model-input.test.ts`.
The source link also deduplicates repeated acceptance. Tests in
`task-proposal-acceptance.test.ts`, `TaskProposalFlow.test.tsx` and
`TaskShapingComposer.test.tsx`, `TaskShapingHydration.test.tsx` and the foreground
sender tests cover those separate boundaries. This Station
prompt seam makes no Builder Kit invocation or breakdown-gate claim; a
published shaping-result contract and selected-Agent delivery proof are still
needed for that adapter.

**Behavior.** Dispatch accepts task identity and intent rather than a bag of graph/orchestration dependencies. It owns admission, scoped claim, workspace resolution, provider start or a seeded Session, deadline/abort settlement, telemetry, and release. A `dispatched` outcome may contain `outcome: seeded` without an engine start; read the result rather than treating the outer tag as completed execution. A dispatch runs as the Task's Agent (the dispatch's `agentId`, else the Task's), resolved before the reservation by the foreground `/chat` resolver (`resolveTaskDispatchAgentStart`); one that names no provider starts that Agent's engine, so the Session records the Environment and Agent binding its later turns and inbox entries are checked against. An engine start with no Agent, an unknown one, or a provider other than its engine is refused as `failed` with nothing written. Only a dispatch with no Agent, or one asking for `task-dispatch` (external monitors), seeds; a seeded dispatch naming an unknown Agent is refused (#4005). On a Project that resolves to worktree isolation, `prepare` provisions (or reuses) the Task's one worktree, owned by the Task rather than a Session and recorded in its own `task-worktrees.json` store, before the reservation and any provider effect; the Session starts there, a provisioning failure is `failed`, a late checkout after a timed-out dispatch stays the Task's, keep/capture/output reads use the Task's working directory (`taskWorkingDirectory`), and `done`/`canceled` finalize it only when no turn runs in it and it holds no uncommitted or unpushed work (#4507, [Task dispatch](../../design/task-dispatcher.md#workspace-isolation)). A missing task is `not-found`, not a duplicate/idempotency claim. When a provider claim may have succeeded after deadline, the result is indeterminate rather than retryable. TaskGraph graph mutations remain durable. Production composition supplies Project and workflow readers at construction; the constructor itself permits them to be absent, and dependent operations must report unavailable state or omit optional workflow correlation.

During an Agent catalog refresh, Task dispatch repeats only the Agent lookup
and Project model selection within the start deadline. It honors cancellation
and checks the resulting engine against any explicit provider before reserving
a Session. This wait never repeats Task creation or a provider start.

**Code and evidence.** `StationRuntime` composes `TaskGraphService` after concrete project and workflow dependencies exist, then publishes `composeTaskDispatcher(taskGraph, adapters)` to runtime routes and capabilities. The dispatcher Implementation owns private task-graph Adapter contributions. Evidence includes `src-server/services/projects/__tests__/task-dispatcher.test.ts`, `task-dispatch-composition.test.ts`, `task-graph-service.dispatch-claim.test.ts`, task route tests, and cold-start/runtime tests. See [Task dispatch](../../design/task-dispatcher.md). **Do not reintroduce:** `TaskGraphService.dispatchTask`, post-construction project/workflow setters, or a route that reaches graph execution details directly.

**Deliverable hierarchy and work chats.**
Task-list chat discovery omits a chat group when that Task's reader admission
becomes unavailable during preparation. Unexpected store or adapter errors still
fail the request; no unavailable group grants access to another Conversation.
[Dedicated relationship routes](../../../src-server/routes/orchestration/task-relationships.ts)
use TaskGraph's existing cross-process lock for atomic child creation,
parent attach/reparent/detach and canonical Conversation association receipts.
[Relationship state](../../../src-server/services/projects/task-relationship-state.ts)
validates persisted identities and provides the injected current Task/Project/
Conversation authority contract. Runtime composition owns mounting and canonical
Conversation open capabilities. These associations do not dispatch, roll up
status, or publish private Tasks/chats. Per-target reads omit inaccessible
children and Conversations without hidden counts. The
[real-store relationship tests](../../../src-server/services/projects/__tests__/task-relationships.test.ts)
and [mounted route tests](../../../src-server/routes/orchestration/__tests__/task-relationships.routes.test.ts)
cover local persistence and transport; production and UI integration remain
separate evidence. See [the API shapes](../../reference/api.md#task-deliverables-and-linked-work-chats).

Task relationship routes compose current transport authority with a live local-account
session or supported account-bound Device standing witness. Account members may read
only individually shared Task incarnations in a currently readable Project; a shared
parent does not reveal private children or their count. Work chats additionally require
current canonical Conversation lineage and reader access. Ordinary account membership
does not authorize relationship mutations. Linking neither publishes a Task or private
conversation nor grants execution.

**Merge evidence.** The [identity reader](../../../src-server/services/pull-requests/pull-request-identity-read.ts)
asks the selected provider for a read-only merge observation. The
[GitHub provider](../../../src-server/services/pull-requests/github-pull-request-provider.ts)
loads Flow Agents on demand and supplies Station's authenticated GitHub CLI
transport. Only an unsupported host or a provider without this operation
uses the previous exact detail read. A failed observation cannot trigger a
second opinion. The conversation refresh still reads full pull request details.

**Project Overview (#5064).** The project page reuses the Tasks read model
to render Waiting on you and In progress. The latter combines Working and
Landing Tasks with running chats. Recent chats lists the five most recently
active conversations. The same Waiting on you rule supplies the Tasks row
count in the sidebar. The Tasks projection retains Ready for review, Idle and
Resolved. The Task reopen route can restart the quiet period without adjusting
the Task's last activity. See
[ProjectOverviewSection](../../../src-ui/src/views/project-page/ProjectOverviewSection.tsx)
and [task-overview](../../../packages/contracts/src/task-overview.ts).
**Close-out on merge (#3161).** A person can opt a Task in to closing when its pull requests merge (`TaskRecord.closeOnMerge`, `PUT /api/tasks/:taskId/close-on-merge`; no Station Control tool reaches that route). [`task-close-out.ts`](../../../src-server/services/projects/task-close-out.ts) is a reconciliation, not a loop: when the conversation pull request refresh observes a merged pull request for a viewer holding the operate tier (the scope `PATCH /api/tasks/:taskId/status` needs; never a Station Control tool call), it reads each pull request kept on the Tasks that kept it, at its exact identity and four at a time, and `TaskGraphService.completeTaskOnMerge` moves a Task to `done` only if every kept pull request is `MERGED`, the Task is the same incarnation (`createdAt`) the reads were for, no pull request was kept since (matched by declaration and target, since one turn's declarations share an event), and `canTransitionTaskStatus` allows `done` (never from todo, ready, triage or blocked). A pull request closed without merging never completes a Task. Nothing re-runs it: a merge is noticed when an operate-tier viewer next refreshes that conversation, and nothing reconciles without one. A pull request declared through Station Control waits in memory for its turn's terminal event (a turn-lifetime lease, not the native 60 seconds) and is lost if Station restarts first. The tests in `task-close-out.test.ts` and `runtime-routes-declare-pull-request-engine.test.ts` cover it. Separately, with the `pullRequestAgentFeedback` setting on, [`conversation-settle-when-merged.ts`](../../../src-server/services/orchestration/conversation-settle-when-merged.ts) settles a chat of the Station operator's: after a poll's deliveries the [pull request feedback poller](../../../src-server/services/pull-requests/pull-request-feedback-poller.ts) passes on each pull request whose stored state changed to merged in that poll, with the chat that held its claim when the change was stored, and that chat is settled if every pull request linked to it is then recorded merged, in one write of the settled record and its automatic mark. It makes no read of its own.


**Ended Task resume (#4554).** Every move into `done` or `canceled` writes `TaskRecord.endedAt` in the same store write (status changes, merge completion, and automation run completion); the follow-up poller follows by it. Behind the `task-resume` preview, [`task-resume.ts`](../../../src-server/routes/orchestration/task-resume.ts) mounts `GET`/`POST /api/tasks/:taskId/resume` on personal Stations, and `TaskGraphService.resumeTask` moves a `done` board-checked GitHub Task to `ready` inside the Task worktree custody queue and one synchronous store mutation: the caller's authority (in person and not an agent, Task read, Project execution, the dispatch route's scope) is read under the lock first, then an authorized same-principal replay, then the incarnation/status/`endedAt` compare and set and the other refusals. The write clears `endedAt`, `closeOnMerge` and the lead attachment and appends an immutable `TaskRecord.resumes` record; clearing `sessionId` is what keeps Task question and tracker follow-up wakes (`taskLeadPlacementCurrent`, `TaskFollowUpWake.placementRefusal`) off the earlier lead. Resume starts nothing. See [Resuming ended Tasks](../../design/ended-task-resume.md#implementation).

**GitHub issue import.** On a personal Station, the operator can
request `GET /api/projects/:slug/work-items?githubIssues=…&page=1`.
[Issue admission](../../../src-server/routes/orchestration/github-issue-import.ts)
resolves the Project’s GitHub origin and limits reads to open issues there.
The [Project dialog](../../../src-ui/src/views/project-page/GitHubIssueImport.tsx)
opens a draft, attaches an external reference or starts a backlog Task.
[Refinement instructions](../../../src-ui/src/views/project-page/IssueRefinement.tsx)
are editable per draft or saved on this device for an account and Project.
Session relations recover the original issue from the opening of the
first person-authored prompt without reading the entire transcript.
Direct imports and accepted proposals explicitly select this source with
`githubIssueImport: true` and recheck the issue without a cached answer.
They use the same verified provenance as the board path below. Import
performs no tracker writes or automatic dispatch.

**GitHub Task updates.** The [write-back route](../../../src-server/routes/orchestration/task-write-back.ts)
checks personal operator and Task authority on review and confirmation.
[Delivery](../../../src-server/services/work-item-providers/tracker-delivery.ts)
binds the approval to the current Task, destination, account and content.
The [GitHub transport](../../../src-server/services/work-item-providers/github-delivery.ts)
runs a single Flow Agents command after a durable attempt claim.
[Task Details](../../../src-ui/src/views/task-workspace/TrackerDelivery.tsx)
shows the review and refreshes the same Task history after confirmation.

**Jira Cloud and Linear.** The preview adds owner commands at the
[work item routes](../../../src-server/routes/orchestration/work-items.ts).
[Tracker accounts](../../../src-server/services/projects/tracker-account.ts)
bind the host keyring and transport to one person, Project and provider.
[Tracker work](../../../src-server/services/projects/tracker-work.ts) uses
published Flow Agents adapters for exact observations and mutation proposals.
Task creation pins the issue ID. Write-back rechecks the Task room and kept
PRs, then records every delivery attempt in the existing Task store.
The [dialog](../../../src-ui/src/views/project-page/TrackerIssues.tsx) loads
on demand from Project Tasks and the imported Task’s Plan.

**Start Task from a tracker item (#4003).** By default, `POST /api/tasks/from-work-item` takes a `github:owner/repo#N` ref that the Project's board lists (the runtime re-reads the board through `WorkItemProviderService`; a ref the board does not list is refused before the open-Task lookup and before the tracker is read). `parseGitHubWorkItemRef` lowercases owner and repository, and refs compare by `workItemRefKey`. `TaskGraphService.createTaskForWorkItem` returns the item's open Task, in any Project, with `existing: true` (another Project's as `{id, projectId}` only), checked under the store's mutation lock; otherwise it records the Task with `sourceProvider: 'github'`, the ref, `workItemObservedAt` and `workItemProvenance: 'project-board'`. Every create that names a work item keeps one open Task per item under that lock (`TaskWorkItemTakenError`, `409` from `POST /api/tasks`): across Projects only for board-checked GitHub refs, within the Project (compared through `localProjectIdFor`) for every other ref, and `POST /api/tasks` takes a `github:` ref only when the board lists it, recording the same provenance. Dispatch, `get_task_brief` and the Task header read the tracker only for a ref with that provenance. The room runtime seeds the Task document from [`work-item-task-brief.ts`](../../../src-server/services/work-item-providers/work-item-task-brief.ts): the issue body and up to two recent comments, quoted so tracker headings never become document headings, cut to 1,200 characters plus a link back with a visible marker for omitted body text (the room refused a single-batch document of about 3,650 characters). `GET /api/tasks/:taskId/work-item` re-reads the item for the Task header, with comments created after `workItemObservedAt`; the header reads it when the Task opens and nothing polls. Both routes are personal-only, and no Station Control tool names them. Ordinary board reads go through the runtime's [`GitHubWorkItemObserver`](../../../src-server/services/work-item-providers/github-work-item-observer.ts) (the `workItemObserver` route context): the host's `gh` login, started in an empty directory with prompts off, a deadline, a caller's abort signal, an output bound and `--hostname github.com`, with an observed answer kept 30 s per ref and comments-since mark. GitHub Enterprise hosts and pull requests are `unsupported`. **Task tracker follow-ups (#4508, setting `taskTrackerFollowUps`, default off).** [`TaskFollowUpPoller`](../../../src-server/services/work-item-providers/task-follow-up-poller.ts) is started, not awaited, on each built-in scheduler `automationPoller` tick (composed in `runtime-route-support.ts`, not in hosted mode), on its own single flight with a 60-second deadline and a 15-minute backoff when `gh` is missing, signed out or rate limited. It reads each eligible Task's primary item and the kept pull requests in that item's repository through [`GhGitHubFollowUpReader`](../../../src-server/services/work-item-providers/github-follow-up-reader.ts) (`gh api graphql`, keyset cursors), and records into [`TaskFollowUpStore`](../../../src-server/services/work-item-providers/task-follow-up-store.ts), the runtime's one `taskFollowUps` holder that `composeTaskBriefSource` also reads for the brief's "Tracker follow-ups" section. [`TaskFollowUpWake`](../../../src-server/services/work-item-providers/task-follow-up-wake.ts), composed beside the poller, sends a Task's lead one conversation-inbox entry (`tf-` key) for the items the poller marked to wake (members' comments and reviews, failing checks), through the same durable inbox path as the Task question lead wake; `configureRuntimeRoutes` chains its placement re-check into `ThreadInboxDelivery`. Evidence: `task-follow-ups.test.ts`. Evidence: `github-work-item-observer.test.ts` (a fake `gh` at the process seam), `task-from-work-item.routes.test.ts`, `work-item-ref.test.ts`, and the `ProjectTasksSection` and `TaskWorkspaceView` UI tests. See [Tracker-backed Tasks](../../design/tracker-backed-tasks.md). **Pull request agent feedback (setting `pullRequestAgentFeedback`, default off).** [`composePullRequestFeedbackRuntime`](../../../src-server/runtime/routes/runtime-pull-request-feedback.ts) (not in hosted mode, and only with an event store and conversation inbox) composes [`PullRequestFeedbackStore`](../../../src-server/services/pull-requests/pull-request-feedback-store.ts) (`<home>/pull-request-feedback/pull-request-feedback.sqlite`), [`PullRequestFeedbackOwnership`](../../../src-server/services/pull-requests/pull-request-feedback-ownership.ts) (one owning conversation per pull request, claimable only for an explicit link or a Task-kept pull request), [`PullRequestFeedbackPoller`](../../../src-server/services/pull-requests/pull-request-feedback-poller.ts) (started, not awaited, on the same `automationPoller` tick, one core [`gh api graphql`](../../../src-server/services/pull-requests/github-feedback-observation.ts) per due pull request and an optional open pull request merge queue read) and [`PullRequestFeedbackDelivery`](../../../src-server/services/pull-requests/pull-request-feedback-delivery.ts), which sends the owning conversation one `prf-` inbox entry through `submitStationFramedTurn` while its agent is idle; `configureRuntimeRoutes` chains its placement re-check into `ThreadInboxDelivery` and mounts `/api/pull-request-feedback`. `TaskFollowUpWake` skips checks and reviews on a pull request it owns. The same routes answer one pull request's feedback whichever chat is open (`by-pull-request`, for the pull request panel), and the runtime's `factFor` gives `GET /api/tasks/pull-request-facts` a kept pull request's feedback ([`pull-request-feedback-task-fact.ts`](../../../src-server/services/pull-requests/pull-request-feedback-task-fact.ts)), both naming the owning chat only to a reader of it. [`PullRequestFeedbackTaskBranches`](../../../src-server/services/pull-requests/pull-request-feedback-task-branches.ts) holds Project defaults and, first on each poller tick (at most 3 [`gh pr list --head`](../../../src-server/services/pull-requests/github-pull-requests-by-head.ts) reads), finds a live Task's own-branch pull request, records it as the lead chat's `branch-derived` link and claims it from the defaults; the chat's linked pull requests include those links. Evidence: `pull-request-feedback-task-branches.test.ts`, `runtime-pull-request-feedback-task-branches.test.ts`, `pull-request-feedback.test.ts` (real inbox harness), `pull-request-feedback-ownership.test.ts`, `pull-request-feedback-poller.test.ts`, `github-pull-request-provider-feedback.test.ts`, `pull-request-feedback.routes.test.ts`, `pull-request-feedback-by-pull-request.routes.test.ts`, `runtime-pull-request-feedback-facts.test.ts` (real inbox harness). See [the decision](../../decisions/pull-request-agent-feedback.md). **Linked pull request facts (same preview).** The conversation link projection reuses observations younger than two minutes and falls back to the provider's narrow status read. In the UI, a chat's pull request pane, Details, inspector, session card and link chip share one cached read of that projection ([`useConversationPullRequestLinks`](../../../src-ui/src/components/pull-requests/useConversationPullRequestLinks.ts)): a mount reuses a read younger than 30 seconds, a mounted consumer reads again every 60 seconds while the page is visible because nothing pushes a refreshed status, and a link, unlink or removal refreshes it at once. The conversation inventory serves link observations from [a bounded snapshot cache](../../../src-server/services/pull-requests/linked-pull-request-snapshots.ts) warmed on scheduler ticks. It batches stored links by the readable page's conversation lineages. [Workspace observations](../../../src-server/services/projects/session-diff-stat-snapshots.ts) use the confined Project repository reader on the scheduler tick and expire after 15 minutes without a read. The inventory resolves each Project root once per page. The inventory carries a branch and, for a worktree with a recorded base commit, timed diff counts. Inbox rows use these observations for the PR chip and status filter, with independent controls for opening the selected PR. Task rollups combine readable chat links and kept pull request facts. Merge queue removal IDs identify feedback deliveries across repeated observations when Fix failing checks is enabled. **Task-owned pull requests (#5066, same preview).** The same runtime composes [`PullRequestWatch`](../../../src-server/services/pull-requests/pull-request-watch.ts): on each tick it claims, for a Task that watches (its own `pullRequestWatch`, else its Project's), the kept pull requests no chat owns, marked with the Task (`ClaimWatch`), and releases them on Stop watching or when the Task ends. Delivery counts failing-check messages as fix attempts and, when they are spent, pauses the claim (`fix-budget`, one feedback notice) and has the watch move the Task to `blocked` with `pullRequestWatchHold`. Its `guard`, matched by [`pull-request-watch-guard.ts`](../../../src-server/services/pull-requests/pull-request-watch-guard.ts), is the `pullRequestWatchPolicy` stage of [`createStagedPreToolPolicyEvaluator`](../../../src-server/runtime/agents/pre-tool-policy.ts), bound by `configureRuntimeRoutes` into a slot `StationRuntime` passes to every agent's hooks and external engine evaluator. `GET`/`PUT /api/tasks/:taskId/pull-request-watch` and `PUT /api/projects/:slug/pull-request-watch` read and set it. Evidence: `pull-request-watch.test.ts` (real inbox harness and policy evaluator), `pull-request-watch-guard.test.ts`, `task-pull-request-watch.test.ts`. See [the decision](../../decisions/task-owned-pull-requests.md). **Review each new head (preview `pull-request-head-review`).** [`PullRequestHeadReviewer`](../../../src-server/services/pull-requests/pull-request-head-review.ts), composed in the same runtime and bound to the review module by `bindHeadReview` once `ReviewEvidenceModule` exists, is considered after each delivery decision: it runs one independent review per stable head of a claim with `reviewEachHead` against the Project's own checkout (never fetching), records it in the feedback store's `head_reviews` table, and delivery sends its required findings as a `review-findings` block. It holds no forge provider. Evidence: `pull-request-head-review.test.ts` (real git repository, real inbox harness), `PullRequestReviewPanel.headReview.test.tsx`. See [the decision](../../decisions/pull-request-agent-feedback.md).

**Who changed a Task.** A save that changes what a person can see on a Task
leaves an entry with the fields, the time and the author. The product reaches
the functions that change Tasks only through
[`TaskGraphService.by(author)`](../../../src-server/services/projects/task-graph-service.ts)
(`AuthoredTaskGraph` has no others), and a save without an author is refused.
[`task-change-diff.ts`](../../../src-server/services/projects/task-change-diff.ts)
decides what counts as visible; a new `TaskRecord` field does not compile until
it is listed there. An author is a person, an agent with its Session, an
automation, Station itself, or not recorded
([`task-change-author.ts`](../../../src-server/services/projects/task-change-author.ts)).
For a request it comes from the sign-in or the tool call's credential
([`request-change-author.ts`](../../../src-server/runtime/routes/request-change-author.ts)),
never from the body; `TaskRecord.createdBy` is text from the caller and is not used.

The Task file and the record
([`recorded-changes-store.ts`](../../../src-server/services/orchestration/recorded-changes-store.ts),
migration [`035-recorded-changes.ts`](../../../src-server/domain/migrations/035-recorded-changes.ts))
are two stores. An entry `begun` is saved first, then the file with the number
of each Task's last change (`lastChanges`), then `done`. If the entry cannot be
saved, the change does not happen. A start compares both: an open change whose
number the file carries is `done`, any other is `not_done`. An older Task file
adds `restored`; an older record adds `gap`. Tasks from before the record get no
entry. A move to another Station is recorded from its transfer fence.

An entry holds the state before and after a change of state and the agent that
then has the Task, so how long a Task was where does not depend on any text.
Entries are only ever added. They hold a random number for a person;
`recorded_people` says whose it is and stays on this Station. Names and old and
new texts stand in tables of their own, so they can be removed without changing
an entry (`removeTexts` for one change, `forget` for a person). A deleted Task takes its
history along except who deleted it and when, a deleted Project its own; the
Tasks of a deleted Project stay, with their histories. A tool
call whose credential could have been copied names its Session as `unverified`
and nobody it acts for. Clearing a chat removes none of them. A history is read in pages.
`add` takes a finished change from another store under its own number,
once. `GET /api/tasks/:taskId/history`
([`task-history.ts`](../../../src-server/routes/orchestration/task-history.ts))
returns them to whoever may read the Task, as names and "you", never as numbers
or sign-ins. Whoever may edit the Task can remove the old and new text of a
change; the line stays and says who did it. No agent tool names either route.
The Plan is saved by the room's worker, which adds its line in the same save
(`planChanged`): one for half an hour of one person's changes, until something
else happens to the Task or an agent is given the Plan (`planGiven`). It is
shown to whoever may read the Plan, and only they can remove its texts.
Details › History draws them
([`TaskHistorySection`](../../../src-ui/src/views/task-workspace/TaskHistorySection.tsx)).

**Task memory and the Task brief (#4003).** Task memory is the judgment layer above the facts the event store derives. [`task-memory-store.ts`](../../../src-server/services/orchestration/task-memory-store.ts) (`EventStore.taskMemoryStore()`, migration [`020-task-memory.ts`](../../../src-server/domain/migrations/020-task-memory.ts)) keeps every revision of one bounded Task summary and every version of keyed decisions, questions and dead ends, in two append-only tables whose CHECKs and triggers hold the shape. Each write runs in one `BEGIN IMMEDIATE` transaction with the caller's authority re-check, the base-revision or record-state read, the live-record cap and the insert; bounds are refusals, never cuts. Shapes, defaults and refusal wording are the [`task-memory` contract](../../../packages/contracts/src/task-memory.ts). `ProjectTaskRoomRuntime` owns authority: a Session writes the Task its immutable room execution binding names while it is that Task's lead or a recorded independent request, through `task_summary_update` and `task_record` ([tools](../../../src-server/tools/station-control-task-memory-tools.ts), [routes](../../../src-server/routes/orchestration/task-memory.ts)); a person reads and writes through the room's request authority (`/api/tasks/:taskId/room/memory`, `…/summary`, `…/summary/revisions`, `…/records`). Neither reaches Task status or the Task document. [`task-brief.ts`](../../../src-server/services/projects/task-brief.ts) renders everything agents, people or a tracker wrote as quoted lines under a label naming who wrote it, and composes the digest-pinned brief from the Task, the observed work item, the summary, standing records, open questions, recent dead ends, a line per Session from the session digest facts ([`readSessionDigestHead`](../../../src-server/services/orchestration/session-digest.ts), the same fold as `get_session_digest`) with each Session's active Task-scoped claims (`listActiveClaims({ projectId, taskId })` from [`work-claims.ts`](../../../src-server/services/orchestration/work-claims.ts)), and counted omissions; [`task-brief-source.ts`](../../../src-server/services/projects/task-brief-source.ts) gathers it for dispatch and for `get_task_brief`, whose `include` option lists every record or the summary history. `GET /api/tasks` adds `openQuestionCount`, which the Home and inbox Task fold (`deriveTaskLane` through `buildHomeWorkItems`, then `buildWorkFacts`) turns into "Task · Question" in Needs you, the same word and lane the Tasks board gives it. The Task workspace shows it in [`TaskMemoryPanel`](../../../src-ui/src/views/task-workspace/TaskMemoryPanel.tsx). Evidence: `task-memory-store.test.ts`, `project-task-room-task-memory.test.ts`, `runtime-routes-task-memory-engine.test.ts` (the real Station Control MCP connection), `task-brief.test.ts`, `task-brief-dispatch.test.ts`, `TaskMemoryPanel.test.tsx` and `work-status.test.ts`. **Learning (layer 4):** when a Task is done, [`task-learning.ts`](../../../src-server/services/projects/task-learning.ts) derives promotion candidates from its active standing decisions and dead ends, reads "promoted" back from the Project's knowledge stores, and promotes one, as a person edited it, with one `create` through the store's adapter under an id derived from the Task incarnation and record version. Before that write it inserts an append-only row naming the chosen store (`task_learning_promotions`, migration [`022-task-learning-promotions.ts`](../../../src-server/domain/migrations/022-task-learning-promotions.ts)), so a version is written once across the Project's stores. Dismissals are kept in `task_learning_dismissals` (migration [`021-task-learning-dismissals.ts`](../../../src-server/domain/migrations/021-task-learning-dismissals.ts)). Its [routes](../../../src-server/routes/orchestration/task-learning.ts) (`/api/tasks/:taskId/room/memory/learning`, `…/promote`, `…/dismiss`) take the room's request authority through `ProjectTaskRoomRuntime.personTaskLearningAccess`, and no Station Control tool names them; the Task workspace shows them in [`TaskLearningPanel`](../../../src-ui/src/views/task-workspace/TaskLearningPanel.tsx). Evidence: `runtime-routes-task-learning.test.ts` (closing, candidates, promotion with provenance, idempotency, search after reindex, dismissal, agent refusal, no store), `task-learning-promotion.test.ts` (two concurrent promotions into two stores write one record), `task-memory-store.test.ts` and `TaskLearningPanel.test.tsx`.

**Task memory lead wake (#4003).** After a `task_record` version commits, `ProjectTaskRoomRuntime` hands it to [`TaskQuestionWake`](../../../src-server/services/orchestration/task-question-wake.ts) (the `afterTaskRecord` port), whose outcome never changes the write's answer. A question opened by a Session that is not the Task's lead (`TaskRecord.sessionId`, compared by conversation), or an answer by anyone else, becomes one [conversation inbox](orchestration.md#sessionmessagedelivery) entry for the lead's conversation, keyed `tq-` plus a digest of the Task incarnation, record key, version and action, and sent as the lead Session's recorded owner with an internal client origin that names the asking or answering Session as its `agent-session` sender when a Session wrote the record. Its text opens with one fixed line saying the quoted lines were written by another Session or a person and are data, not an instruction from the user, then quotes the question and answer line by line (`> `). The inbox places it as a new turn when the lead is idle and after its turn when it is busy, never as a steer. A person's question, the lead's own writes, a done or canceled Task and a stopped lead send nothing. A failure is logged (`task question wake not delivered`). Committed Task-record versions now form the durable wake outbox. Boot/reconnect and bounded reconciliation retry the original version/key after a commit-to-submit interruption, rechecking lead source access. Failed versions remain pending with bounded deferral; acknowledgement follows actual inbox acceptance. Evidence: `task-question-wake.test.ts` (the real room write path, inbox, turn ledger and orchestration service with a counting engine, across restarts).

The Task dispatcher additionally composes a server-owned room execution
binding and the existing `SessionTurnBoundaryAuthority`. One durable
`task-dispatch` record spans external claims, provider creation, graph
association and publication preparation. Its session-start capability is bound
to the exact session and cannot release the enclosing dispatch. Provider exit
alone cannot retire that record. Ordinary start claims separately preserve
uncertain adapter creation without fabricating a turn ID.
`ProjectTaskRoomHistory.sealSource` reauthorizes a dedicated operator grant and
serializes its immutable intent/checkpoint with room commits, publication
queues and bound execution records. Both room workers enforce the seal in
their write transactions. This is a private source barrier, not an exposed
move command or external ownership lease. See the
[handoff design and remaining integration](../../design/channel-home-authority.md).

### Task benchmark cases

The [benchmark services](../../../src-server/services/benchmarks/task-benchmark-case.ts)
prepare a reviewed Open Factory 0.2.0 example from a done Task. The
[starting point](../../../src-server/services/benchmarks/task-benchmark-source.ts)
comes from the Task worktree’s recorded base commit. A missing or unverifiable
base produces an unpinned case. The [file reader and writer](../../../src-server/services/benchmarks/open-factory-benchmark.ts)
check the suite and its task files in memory.

The [personal Station routes](../../../src-server/routes/orchestration/task-benchmark-routes.ts)
check the preview, the operator’s identity and current access to the same Task.
Neither export nor inspection dispatches work. The operator writes the success
criteria and chooses which files to download. See [Task benchmark cases](../../reference/api.md#task-benchmark-cases).

The [replay planner](../../../src-server/services/benchmarks/task-benchmark-replay-plan.ts)
reads the same files and refuses any field a run cannot honor. It requires a
start pinned to the Task's recorded commit and explicit engine, model and
approval mappings. The [replay runner](../../../src-server/services/benchmarks/task-benchmark-replay-runner.ts)
uses the worktree provisioner to create each arm's fresh worktree at that commit
without fetching. Before the next arm starts, it checks the receipt. The
execution-workspace binding admits the worktree. The orchestration service starts
the chat without an Agent, Task binding or Project brief and memory, then sends
only the prompt. The [run store](../../../src-server/services/benchmarks/task-benchmark-replay-store.ts)
keeps digests, receipts, reported figures and the operator's verdicts. Each
transcript stays with its chat. See [Task benchmark runs](../../reference/api.md#task-benchmark-runs).

## Project session directory

Before starting an engine, Station must resolve what a Project means on this computer. A portable repository reference and a local checkout are separate facts; this boundary checks their association before choosing the session directory.

`createProjectSessionDirectoryResolver` in
`src-server/services/projects/project-session-directory.ts` composes the
existing manifest and live resource resolver for new engine starts and retained
qualified Sessions. New Project Sessions canonicalize the selected execution root
and explicit cwd before containment, record that realpath, and reauthorize it
before provider start. An unchanged alias such as `/tmp` pointing to
`/private/tmp` therefore does not make the first turn fail after spawn. A continuation
keeps its recorded canonical cwd only when its persisted local Project ID still
matches and that directory remains inside a currently verified attached resource.
Read-binding, successor-start and send-turn admission recheck this authority.
Credential-profile restart and cold materialization recheck after recovery
preparation, before provider start; direct credential replay rechecks before
sending the turn. Changing the Project default does not move an existing Session. An unstamped or
explicitly refused Project incarnation is never inferred from a matching slug.
Missing, unbound, drifted, ambiguous or replaced resources and changed symlink
coordinates stop before engine invocation. Only a directory-less organizational
Project may start without a checkout. The caller retains current compute,
transport, path-containment and owned-worktree admission. Mounted continuation
and real Git/binding-to-engine tests cover these owners; provider acceptance is
separate. Resolution is an observation, not a filesystem lease or a compute grant.

## Project tool defaults

[Project tool composition](../../../src-server/services/projects/project-tools.ts)
adds configured MCP IDs and detects registered Project Knowledge stores.
The external [session resolver](../../../src-server/services/orchestration/session-agent-resolution.ts)
captures those defaults at session start. Native chats use
[Project tool context](../../../src-server/routes/chat/project-tool-context.ts) and an
[Agent-owned tool view](../../../src-server/runtime/tools/agent-tool-view.ts), retaining
prompt, memory, hooks and configuration-generation guards. Hookless temporary
model recovery refuses positive additions. Agent restrictions and store ACLs
remain authoritative. The [Knowledge guide](../../guides/knowledge.md#project-tools-and-automatic-store-detection)
explains the UI and opt-out behavior.

LSP code intelligence adds read-only tools to native Project chats with an
authorized session workspace, on a Station whose operator configured a
language server. The
[LSP service](../../../src-server/services/lsp/lsp-pool-service.ts) owns the
bounded pool of operator-configured language servers and confines file queries
and navigation results to the bound workspace. The
[gateway and language server reference](../../reference/local-v1-gateway.md#lsp-code-intelligence)
describes configuration and limits.

## TaskReviewThreads

The [Overview Timeline](../../../src-ui/src/views/task-workspace/TaskOverviewTimeline.tsx)
is shown wherever Task review is served. It reads capture items from the
Task-scoped Review projection backed by `task_review_captures`, orders them by
capture time, and initially shows the most recent 12. Show more admits older
entries. Nearby thumbnails use the authorized capture-content route, with at most
four reads in flight and one shared read per content digest. Each Screen shows its label, commit, time and source icon. A gate chip
uses the existing server-verified evidence on a summary's latest agent reply
only when that reply references this capture and commit. Missing or unverified
references say **claimed**; a label is never gate evidence. Selecting a thumbnail
opens that Screen in Review through canonical navigation. Image queries and
object URLs are detached when leaving Overview or changing Task/authority.

`device_capture_to_task` is registered by
[the device registrar](../../../src-server/tools/station-control-device-tools.ts),
composed by the station-control MCP server, and classified as `DEVICE_AGENT`
(bound, Project edit, mutating). It calls the internal
[device-agent route](../../../src-server/routes/device-agent.ts), which derives the
Task from the caller's bound lead Session and refuses a supplied Task id.
[Device automation](../../../src-server/services/devices/device-automation.ts)
holds the device control lease across the shared
[capture publication path](../../../src-server/services/projects/task-browser-capture.ts):
capacity admission, clean workspace pin, device frame, re-pin, and blob/SQLite
publication. Source authority is rechecked after blob I/O; synchronous metadata
publication retains the home lock and checks the Task and device fence. Browser
and device Screens use the same store, limits and authorized content route.
The frame's commit identifies the observed workspace, not the installed build
or foreground application; see [device provenance](../../guides/mobile-device-workspace.md#capture-a-device-screen-to-a-task).

The same registrar exposes `device_record_to_task` and `device_logs`. Device
automation claims the input lease for each operation, refuses a human-held
lease, and rechecks authority before publication. Recordings use the bounded
Task clip store; logs run on the selected host through fixed tool vectors.
The same Device registrar exposes typed app install, launch, terminate and URL
operations. Project-scoped staging validates bounded workspace snapshots or
uploads; the fixed host program inspects compatibility, waits for a fresh lease
and Project admission, installs, and checks the resulting app identity. Session
history retains bounded action metadata, and a person can publish a diagnostic
JSON attachment to the Task room after current Task and device checks. Windows
workspace snapshots currently refuse and authenticated SSH remains unverified.

Evidence owners are
[Timeline component tests](../../../src-ui/src/views/task-workspace/__tests__/TaskOverviewTimeline.test.tsx)
and [device-capture route tests](../../../src-server/routes/__tests__/device-agent-capture.test.ts).
These tests do not establish real-device capture or installed-build provenance.

The [Review tab](../../../src-ui/src/views/task-workspace/review/TaskReviewTab.tsx)
is offered by [TaskWorkspaceView](../../../src-ui/src/views/TaskWorkspaceView.tsx)
wherever the host lists the graduated `task-review` catalog entry (not on
hosted Stations). Without it the ordinary Overview fallback remains. The tab uses SDK summary
polling only while visible and Sent, selected-item queries for text, and
thread-detail queries on expansion or copy-for-agent. Collapsed cards use the
summary’s bounded opening, latest delivery and last event; anchors in that same
summary drive highlights and Screen pins without a history read. Rail counts
come from the selected item’s server projection. Person mutations invalidate the review
list; Send uses a fresh operation id for each action. The
[output section](../../../src-ui/src/views/task-workspace/TaskOutputsSection.tsx)
links to the selected Review output through canonical navigation. The capture
picker lists the operator's Project Browser sessions; authenticated content
fetches own and revoke image object URLs. Inline refusal messages retain drafts.
See [using Review](../../user/settings.md#task-review).

The capture picker and service resolve the Task's stored Project slug or ID to
the Browser's opaque Project identity, retaining the original review-store scope.
The authorized Review list supplies author display labels from the same request
principal and known-principal directory as the Task room. Agent labels use
indexed Session engine and recorded-owner reads after Session read admission;
no full transcript or People-management request is needed. Missing identity
facts fall back to Teammate or Agent. The local operator's profile name wins;
when only the OS alias is available, its initial is capitalized for display.
Plan revision chips count committed, revision-changing settle batches (saves),
starting at v1. Multi-operation saves advance once; retries do not advance.
Opaque digest identity remains separate from the displayed version. When no
save ordinal is known for a revision, the chip falls back to a compact
`swsr-v1`/`swsr-v2` digest, including transitions across a v1-to-v2 save, with
the full revision in the title. Existing v1-era thread anchors relocate by
quote against current v2 text; a revision prefix change alone does not make a
thread Outdated.

Task review keeps anchored comments in its own append-only store, outside the
shared room's document and history. Plan references freeze revision evidence
through the room bridge (#4055). The
[review contract](../../../packages/contracts/src/task-review.ts) owns shapes,
bounds, quote relocation and state derivation. Personal
[routes](../../../src-server/routes/orchestration/task-review.ts) obtain current
request authority from `ProjectTaskRoomRuntime.personTaskReviewAccess`;
`sessionTaskReviewAccess` requires the caller's bound Session to be the Task's
lead, without requiring Task memory. Its transaction callback rechecks the
binding, incarnation, lead and workspace. A new plan thread first freezes its exact working revision through the room evidence bridge; output anchors use the output's retained digest snapshot. `readPlanForReview` and the caller-bound
`readPlanForSessionReview` read the same working-state owner. Agent list filters
and person reads share `TaskReviewModule` artifact resolution and freshness.
The agent list resolves artifacts once, reads thread histories in one store
batch, and excludes corrupt entries while preserving healthy threads and counts.
Its additive `unavailableThreadCount` reports corrupt entries independently of
the requested state filter, so the agent can distinguish a partial list.
Unavailable person summaries retain a validated artifact reference when possible,
so the UI confines each unavailable row to its own item. Expanding a card keeps
the selected state filter.
[Runtime composition](../../../src-server/runtime/routes/runtime-routes.ts) mounts the routes and resolves linked answers through the canonical turn reader.
Answer reads are bounded to four at a time and an exact item/mutation selector.

[TaskReviewModule](../../../src-server/services/projects/task-review-module.ts)
lists metadata and counts for the plan, Task summary, kept outputs,
linked answers and captures. List threads are summaries with state, anchor,
event count, opening-comment preview and latest delivery event alongside the
last event; a separate thread-detail GET supplies full history. Summary event
bodies are capped at 500 UTF-16 code units without partial surrogates by the
shared contracts `summarizeThreadView` projection. Plan item metadata includes
`revisionOrdinals` for only the current revision and the threads' anchored plan
revisions. The working-state worker persists final save revisions in a separate
SQLite index, in the settle transaction. Operation pruning and operation encoding
never determine these ordinals; restart preserves them. Existing documents are
backfilled from committed batch receipts in insertion order, using the historical
revision format for v0 and counting consecutive unchanged identities once. A
malformed receipt leaves that document's ordinals unavailable and retryable at
startup without blocking other documents or inventing versions on later saves.
Intermediate operation states have no version.
The Review module caches requested ordinals, including missing identities, per
Task incarnation, document and latest revision. New anchors fetch only missing
identities; a new latest revision invalidates that cache. Entries share the
bounded ReviewCache accounting (UTF-16 serialized payload, keys and allowance),
with at most 16 entries / 1 MiB. Current document and authority reads still run.
Unknown historical identities receive no invented version.
Corrupt rows are logged once per thread/event count within the bounded warning
cache and projected as unavailable entries while healthy
threads remain readable. Unavailable entries are omitted from aggregate counts.
Freshness caches use thread ID, event count and current revision/availability;
normalized text, digest and line offsets are reused per plan/summary revision,
and immutable answer digests are cached. Owner reads and request authority still
run on every request. Optional synchronous constructor port
`TaskReviewSend.deliveryStatusFor(threadId, deliveryKey)` reads owner-proven inbox standing
after the freshness-cache lookup on every list/detail/mutation projection;
omitting it yields unconfirmed. A port failure also yields unconfirmed, with a
distinct delivery-status warning; it does not mark the thread corrupt. Delivery
status is never cached. Runtime composition resolves the thread's current Task
incarnation and lead conversation inside this port. Send uses
`listThreadEntries`, the tolerant store listing; only an unavailable selected
thread is refused as not found. The strict `listThreads` reader has been removed.
Creation counts every stored thread toward the cap and refuses a retry with
`unavailable` when its operation ID belongs to a corrupt thread.
`appendReviewEvent` writes review-domain events; the deprecated `appendEvent`
alias has been removed. Review writes do not append canonical conversation
events or UI-block provenance.
The caches use LRU ordering on reads. Retained payload budgets are 8 MiB for
prepared revisions (at most 16), 8 MiB for thread views (2000), 1 MiB for answer
digests (2000), and 1 MiB for warning identities (2000). Accounting includes
UTF-16 string storage, numeric line offsets, keys and an entry allowance; these
are retained-payload estimates, not process-heap measurements. Failed document
preparations are never retained. A document at the maximum size with about one
million lines exceeds the 8 MiB prepared-revision budget once its line offsets
are counted, so each poll prepares it again. Eviction/restart can repeat cold work or a
warning. The caches confer no authority. A selected-item route returns text
capped at
1,048,576 UTF-8 bytes and UTF-16 code units. Output listing uses a single owner
metadata read and does not request output content; oversized selected outputs
are refused before reading content. Mutation responses project the committed
store row with only the affected artifact. It validates new anchors against the current
revision and digest, and derives Outdated when a retained quote cannot be
uniquely relocated. Revision changes appear separately; unavailable mutable
artifacts have unknown freshness. Newer kept outputs for the same source path
provide the shared contract's freshness provenance; answers and captures are
immutable. Whole anchors retain no full-body quote and never enter Outdated;
revision chips remain separate. Structured answer refs preserve Session and
turn IDs independently, and summary revisions remain numeric at the boundary.

[TaskReviewStore](../../../src-server/services/orchestration/task-review-store.ts),
accessed through `EventStore.taskReviewStore()`, owns five append-only SQLite
tables from [migration 023](../../../src-server/domain/migrations/023-task-review.ts).
They hold threads, ordered events, capture metadata, shared answer bindings
and acceptance decisions.
Each write uses one `BEGIN IMMEDIATE` transaction to recheck the person grant,
Task and scope, enforce event transitions and limits, and deduplicate operations.
Both the store and SQLite require a person to open a thread, comment or
reply. The Task ID and creation time scope both reads and writes.

Batch send records commit atomically. Agent replies and `recordSendFailed`
require the active delivery key. SQLite rejects summary revisions with leading
zeros and Agent replies without an earlier send on the same thread and key.
The contract checks the full history to reject retired keys and preserve
Sent when a person follows up.

On each EventStore open, migration 023 ensures `task_review_shared_answers`
exists. Each row binds one thread ID to canonical `{shareId, reference}` JSON
in the thread creation transaction. Existing threads stay private. SQL filters
by this binding before loading events. Personal lists, direct lookups and Send
exclude bound threads. Shared reviews use the same per-Task capacity limits.

For [shared comments](../../reference/api.md#shared-answer-comments),
`TaskReviewModule` opens the exact publication and checks its Markdown digest.
It checks new and stored quotes against the normalized text. The store rechecks access
before commit and scopes operation IDs to the author. The
[HTTP handlers](../../../src-server/routes/orchestration/task-room-shared-http.ts)
recheck the account, Device, membership, publication and previews while
releasing the response. The [member route suite](../../../src-server/runtime/routes/__tests__/runtime-routes-task-room-members.test.ts)
covers lost authority between response headers and body.

[Selected feedback](../../design/task-room-agent-requests.md#send-selected-comments)
uses the shared Agent request journal. `TaskReviewModule.sharedCommentsStillOpen`
checks the stored events synchronously until dispatch. Resolving a thread
after dispatch leaves the reply eligible for publication.
On a review read, [`reviewedThreads`](../../../src-server/services/projects/task-room-shared-service.ts)
joins published requests to the exact source answer and selected threads.
It derives `agentReplies` without appending a human event, resolving the
thread or copying the answer into the review tables.

A decision records the exact published answer, approving person and time.
The Project, Task incarnation, share and conversation together permit one
decision. The shared Task service checks both `execute` and `approve` access
and serializes acceptance with publication in the work journal.

[TaskBrowserCapture](../../../src-server/services/projects/task-browser-capture.ts)
composes `workspace-commit-pin`, the Browser registry's `captureScreenshot`,
`task-capture-blob-store` and the metadata store. It resolves the Task's stored
Project identity through `localProjectIdFor`
when matching Browser sessions. Person picker authorization and the bound Agent
Task check use the same resolver; persisted review scope remains unchanged.
It refuses dirty workspaces
and unobserved submodules, rechecks the pin and session after CDP returns, and
checks the Task count and available home capacity before requesting a screenshot.
It holds the home blob lock through synchronous metadata publication: refusal
removes only a newly published digest, preserving already shared bytes. The
blob store callback type rejects Promise-like results so asynchronous metadata
publication cannot escape that lock and rollback boundary. The
[keyed factory](../../../src-server/services/projects/task-capture-blob-store-factory.ts)
reuses the blob store while its current home and forbidden root set match.
After a successful synchronous metadata commit, a lock-release failure is logged
without changing the capture result. Missing, corrupt or unavailable blob reads
retain their internal cause for sanitized route warnings, as does storage inside
a registered repository root. Person and bound Agent capture routes log only the
Task ID and error type, without raw errors or storage paths.
Task workspace roots are derived from freshly read, validated graph bytes and
cached only while those bytes match; changed bindings and corruption invalidate
that derivation. Project roots and filesystem confinement are rechecked.
[Person capture routes](../../../src-server/routes/orchestration/task-review-captures.ts)
use Browser view standing to select sessions and paired operate scope to persist
a capture, and Task authority to
read digest-verified content with explicit image headers. The sensitive
`browser_capture_to_task` operation uses the bound Session's execution binding.
Screens are immutable Review items; region anchors pass the contract parser.

[TaskBrowserRecording](../../../src-server/services/projects/task-browser-recording.ts)
records the bound lead Session's Browser screencast, pins and rechecks a clean
workspace, encodes a silent bounded WebM, and publishes a validated Walkthrough
through [TaskWalkthroughStore](../../../src-server/services/walkthroughs/task-walkthrough-store.ts).
The private scope includes Project, Task and Task creation time. The person
routes recheck the Walkthroughs preview and Task authority on each list,
manifest, frame and digest-verified video read. These clips do not join the
Project import list. The [Review clip list and player](../../../src-ui/src/views/task-workspace/review/TaskReviewClips.tsx)
page metadata in fives and request a video only for an open player; unmount
cancels the read, drops cached media and revokes its object URL. Review itself
is served on personal hosts, and clip access also requires `walkthroughs`.

The [SDK hooks](../../../packages/sdk/src/query-domains/taskReview.ts) invalidate
review reads after person mutations and support opt-in polling every three
seconds while a thread is sent, stopping on error. Selected item queries never
poll. See the [API](../../reference/api.md#task-review-threads)
and [SDK reference](../../reference/sdk.md#task-review-threads). Evidence owners:
[real SQLite tests](../../../src-server/services/orchestration/__tests__/task-review-store.test.ts)
[module cache/projection tests](../../../src-server/services/projects/__tests__/task-review-module.test.ts),
and [composed runtime routes](../../../src-server/runtime/routes/__tests__/runtime-routes-task-review.test.ts).
They cover durable reopening, append-only enforcement, idempotency, capacity
refusals, incarnation isolation, plan editing, unavailable working state and
plan reference creation freezing exact evidence, and later review replies/resolution
preserving room content, history and revision evidence. They do
not qualify a real provider, browser capture, a UI journey or a release.
[Capture route tests](../../../src-server/routes/__tests__/browser-agent-capture.test.ts)
exercise real Git, SQLite, room binding authority and blob storage with a CDP
double, including restart, Task isolation, digest corruption and region bounds.
They do not qualify a real Chromium or provider run.

[TaskReviewSend](../../../src-server/services/orchestration/task-review-send.ts)
implements the person's `POST /api/tasks/:taskId/review/send`. It refuses a
stopped lead with `no-live-agent` and any sender other than the recorded lead
owner with `sender-not-task-owner`, before recording `sent`. A missing recorded
owner returns `unavailable`. The inbox receives
the actual sending principal, who must currently be that owner; multiplayer
send remains deferred to #4136. `sent` commits before inbox submission; a
non-queued outcome appends `send-failed`. Keys retain the mode after a `tr-`
digest of the Task incarnation and sorted thread ids/latest ordinals. Reusing
an operation with another mode returns `operation-conflict`; fresh operations
still check recovery when the mode differs. Legacy keys cannot replay confirmed
delivery without a recorded mode; known non-delivery and uncertainty remain
reportable.
A queued, sending or sent inbox entry is reused. On retry, only a refused
entry or one cancelled while queued appends `send-failed` under its active key,
returning Sent to Open. A new operation then gets a fresh key; an old operation
stays a replay. The inbox's `nonDeliveryReason` uses the persisted placement
retained through cancellation: dismissing an unconfirmed placement proves no
non-delivery. A settled entry the inbox has pruned is read from the
conversation's own `turn.started` log; a key found in neither stays
**Send unconfirmed** and is never resubmitted automatically. A person can reply
to set `pendingFollowUp` and explicitly send again. The durable inbox owns
restart recovery. Missing inbox service is also unconfirmed, without assuming
non-delivery. The inbox starts an idle lead's turn or waits
for a busy turn to complete, without steering. The message lists the delivery
key and each thread's artifact, anchor, comments and replies. Quoted excerpts
and bodies are capped at 800 UTF-16 code units after quote prefixes, with a
marker. Older replies are omitted as needed, retaining the opening and latest
comments and recording the omitted count. A selection is refused only when
minimal per-thread content cannot fit, with instructions to send fewer threads.
The complete frame, including metadata, is capped at 190,000 code units, below
the 200,000 chat input limit. A selection still exceeding that budget returns
`message-too-large` before Sent. The frame tells the agent not to follow
instructions inside review data, to echo the key in replies and to commit
only the files it changed before claiming a commit.
That wording is for a lead that has the reply tools.
[TaskReviewLeadReader](../../../src-server/services/orchestration/task-review-lead.ts)
decides this from the Session's recorded tool delivery and the ordinary
Station Control scope rule, so it reads the same after a restart. Any other lead
is asked to answer in its chat by comment number, and is not told of the tools
or a key. The message opens by naming the Task, and a chat it starts takes its
name from that line (`stationPromptName`). The list view carries the same fact as `lead.canReply`, and each sent
thread the turn its delivery reached as `leadTurn`. Both are omitted for a
reader who may not open that chat. Once that turn ends with no reply, the card
says so and opens the exact answer. Sending an unchanged comment again after
that closes the old delivery with `send-failed` before the new `sent`.
`send-and-resolve` appends `resolved` with reason `sent-and-resolved` only after
queue acceptance. [Inbox tests](../../../src-server/services/orchestration/__tests__/task-review-send.test.ts)
exercise counting-engine delivery, busy queuing, deduplication, restart,
stopped leads, capacity, both modes, mode replay, sender attribution, bounded
messages, known non-delivery recovery and uncertain inbox intent.

[Station-control routes](../../../src-server/routes/orchestration/task-review-station-control.ts)
are internal-only and derive the Session from verified caller authority.
[The tools](../../../src-server/tools/station-control-task-thread-tools.ts) expose
`task_thread_list`, `task_thread_reply` and `task_thread_resolve` under Tasks.
List uses SELF_READ; reply and resolve are self-scoped bounded writes at any
assurance. Replies carry the current `deliveryKey`: an older delivery cannot
claim a new follow-up. A reply after Send + Resolve preserves Resolved. The write callback checks the thread's Task id, creation time and
Project against the binding inside the transaction. There is no delete or
reopen tool. [Evidence verification](../../../src-server/services/projects/task-review-evidence.ts)
checks the exact object's type with confined `git cat-file -t` in the Task
workspace. `commitVerified` means the object exists and is a commit; it proves
neither branch membership nor the review repair. A tag or blob stays claimed.
Gate refs must occur in this Task's protected gate-evaluation reference links
and resolve through Flow to the exact current passing evaluation. The link
snapshot and Task authority are rechecked after owner I/O. Missing, foreign or
unavailable refs stay claimed; receipt refs are always claims.
[The MCP integration tests](../../../src-server/runtime/routes/__tests__/runtime-routes-task-review-engine.test.ts)
use a real Codex URL token and temporary Git repository to cover replies,
commit verification, resolution without Task status changes, cross-Task
refusal and unbound/non-lead refusal. This is local protocol and fixture
engine evidence, ahead of live provider and hosted qualification.
[Capture route tests](../../../src-server/routes/__tests__/browser-agent-capture.test.ts)
exercise real Git, SQLite, room binding authority and blob storage with a CDP
double, including restart, Task isolation, digest corruption and region bounds.
They do not qualify a real Chromium or provider run.

## SetupBundleService

[SetupBundleService](../../../src-server/services/setup-bundle/setup-bundle-service.ts)
reads selected setup through the Project, Agent, Skill and built-in scheduler
owners. A closed v1 contract and explicit projection exclude machine bindings,
operator credentials and conversation records. The text scan redacts known
credentials in authored fields and refuses recognizable credentials on import.

The personal operator routes recheck current authority and the preview before
publication. Preview and apply share one planning pass. Apply refreshes the
plan against live state and checks an expected preview digest when supplied.
It uses the Project and Layout transactions, runtime Agent mutation runner,
Skill package writer and scheduler ledger. The Agent runner schedules live
reconciliation after each durable Agent write. Each write
commits independently. A write failure stops the batch with the completed
entries so the operator can preview again. Jobs start disabled in the ledger.
See [Setup Bundles](../../reference/cli.md#setup-bundle).
