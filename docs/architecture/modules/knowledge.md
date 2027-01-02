# Knowledge

[Module map](../module-map.md)

| Module | Intent | Primary source |
| --- | --- | --- |
| [StationKnowledgeMcpServer](#stationknowledgemcpserver) | Serve scoped read/capture tools separately from platform controls. | `src-server/tools/station-knowledge-mcp-server.ts` |
| [KnowledgeStoreProvider](#knowledgestoreprovider) | Register canonical roots and resolve their record adapters. | `src-server/knowledge-store/knowledge-store-provider.ts` |
| [SqliteVecIndexProvider](#sqlitevecindexprovider) | Rebuild and query derived root partitions, scoped to one embedding generation. | `src-server/knowledge-index/sqlite-vec-index-provider.ts` |
| [KnowledgeFileTransactions](#knowledgefiletransactions) | Publish one multi-file knowledge mutation with durable rollback and exact conflict detection. | `src-server/knowledge-store/adapters/shared/file-transactions.ts` |
| [KnowledgeSourceObservation](#knowledgesourceobservation) | Observe one registered canonical record without bootstrap, repair, or learning authority. | `src-server/knowledge-store/knowledge-store-provider.ts` |
| [LearningReviewProjection](#learningreviewprojection) | Present an owner-issued learning lifecycle without adopting learning authority. | `packages/contracts/src/learning-review.ts` |
| [WalkthroughService](#walkthroughservice) | Import a local recording into an immutable validated manifest and selected frames. | `src-server/services/walkthroughs/walkthrough-service.ts` |

## StationKnowledgeMcpServer

The [Knowledge MCP factory](../../../src-server/tools/station-knowledge-mcp-server.ts)
registers five read/capture tools through the shared caller-policy wrapper.
Station Control retains index rebuild, migration, and its compatibility search.
[Runtime routes](../../../src-server/runtime/routes/runtime-routes.ts) admit only
loopback MCP requests with a credential for this server and enforce the Session
owner’s store access before reading or writing records.

Claude uses a session-bound in-process server. Native agents use the
[custodied HTTP bridge](../../../src-server/runtime/mcp/station-knowledge-native-tools.ts)
inside the accepted authorized turn, while Codex and ACP use their existing
wire delivery channels with separate Knowledge credentials. SDK cleanup and
cancellation bound local waiting; they do not undo a write already admitted by
the store. See the [Knowledge guide](../../guides/knowledge.md#agent-tools) and
[mounted owner/access evidence](../../../src-server/runtime/routes/__tests__/runtime-routes-station-control-read-scope.test.ts).

## KnowledgeStoreProvider

Experimental S3 sources use the separate
[ProjectS3Sources service](../../../src-server/services/projects/project-s3-sources.ts),
not a fabricated file-store root. It owns immutable Project-bound registrations,
bounded read-only AWS calls and object provenance. The runtime binds current
Project/principal authority; the AWS HTTP handler checks it after credential
resolution and the response guard checks it at release. Project tool detection
adds Knowledge tools when an enabled S3 source exists, preserving Agent tool
restrictions. S3 data tools are omitted when the default-off server flag is
unset. [Routes](../../../src-server/routes/projects/project-s3-source-routes.ts)
and [S3 prefixes panel](../../../src-ui/src/views/project-settings/ProjectS3Sources.tsx)
own selection and live object reads. Local SDK fixtures do not qualify AWS.

The [document import service](../../../src-server/services/knowledge/knowledge-document-import-service.ts)
uses the provider's optional registration lease for bounded canonical imports.
It retains exact originals and intent before publication, observes stable record
identities after lost acknowledgements, and requires explicit uncertain retry.
The [routes](../../../src-server/routes/knowledge/knowledge-document-import-routes.ts)
bind current operator authority; shared file transactions recheck that scope
after lock waits and before publication, including receipt-read repairs. The
[Knowledge libraries panel](../../../src-ui/src/views/project-settings/ProjectDocumentImport.tsx)
previews files and retains per-request browser recovery pointers scoped to the
endpoint, account and Project. No import implicitly rebuilds the retrieval index.

**Purpose and interface.** `KnowledgeStoreProvider` registers roots and their adapters,
resolves a root by ID, and exposes the adapter that owns its records. It also publishes
notifications after mutations through its wrapped adapters. There is currently no
production subscriber that turns `onRecordsChanged` into index updates. It does not own
semantic retrieval or watch arbitrary external file edits; the separate index requires
its own write/rebuild path.

**Current behavior.** Roots are persisted through the injected storage adapter. The
built-in default-file and Obsidian adapters implement the checked-in Kit record
contract; the conversation adapter is a read-only projection of Session history.
Personal and Project are scope tags, not a universal uniqueness or authorization proof:
the registry can allocate suffixed personal IDs, and the conversation root also has
personal scope. Settings shows the first writable personal store alongside connected
[Markdown folders](../../../src-server/knowledge-store/adapters/markdown-folder.ts).
The folder adapter checks the selected directory identity at registration
and each read. It projects ordinary text files into read-only records.
[Scoped recall](../../../src-server/services/knowledge/local-recall.ts) can
search them without sending their contents to a vector or graph index.
The [search route](../../../src-server/routes/knowledge/knowledge-index-routes.ts)
validates each root and registration pair before retrieval. The
[ranker](../../../src-server/services/knowledge/recall-ranking.ts) limits link
signals to matching records in the same registration. For eligible queries it
combines local and indexed ranks by root and record ID. Folder reads use up to
eight handles per batch, reserving bytes in scan order.
[CLI snapshots](../../../packages/cli/src/commands/knowledge-snapshot.ts)
produce ordinary local text. The registry has no remote credentials or
upstream permission signal for those files.
Settings keeps private memory and conversation history separate. The Settings catalog calls this row `personal`; it uses the
operator-owned root registry through the Knowledge API. Root removal clears
the cached adapter. File storage registers newly allocated root IDs
with create-only conflict checks; concurrent providers cannot overwrite a registered
root. Exact disconnect compares the observed root inside the registry mutation and
refuses a changed incarnation. Neither removal form deletes source files. There is
no atomic replacement operation exposed by this interface. The Project Files tab
composes repository repair and knowledge registration through scoped SDK requests. New Project
roots carry the server-resolved Project ID; member reads and automatic tool
delivery match that ID. Legacy unbound roots require an explicit operator
attachment, guarded by exact registry comparison, before joining that Project.
New managed paths use Project IDs so a replacement slug cannot reuse its
predecessor's default storage. The Knowledge section owns legacy upload and migration.
Knowledge libraries owns creation, registration, attachment, registry recovery and
document import.
The Rules & Steering editor reads the body of `project-rules.md` in the rules
namespace by ID and updates that document in place. It creates the file only
when absent and leaves other rules documents intact.

An internally registered author-private root carries its owner in the registry
and root identity. In personal mode, root and record reads admit that owner or
an approved personal-account device; delegation peers and unknown callers are
refused. Search rechecks the root and request authority at response delivery.
Hosted access and the local source-observation path refuse this classification.
Only an operator credential or home-possession authority, never an agent, may
mutate the root through the Knowledge routes.
Project Task learning and automatic Project tool discovery exclude it.
Existing roots without the policy retain their prior access rules.

The default-off Private memory setting (`privateMemory`) registers a per-owner `corpus-private-memory`
root through the same registry. Its adapter validates the exact private
registration on each access and exposes ordinary record reads only. Owners
can propose a memory or correction through the memory route.
[`prepareChatMemoryCapture`](../../../src-server/knowledge-store/chat-memory-capture.ts)
also handles explicit single-line requests from fresh foreground Normal
chats. It verifies the recorded owner and direct chat again after provider
acceptance, then checks the pending proposal before returning a receipt.
[Intent recognition](../../../src-server/knowledge-store/chat-memory-intent.ts)
handles a bounded set of personal statements. [Draft resolution](../../../src-server/knowledge-store/memory-draft.ts)
checks a correction against one current personal fact under the decision lock.
A repeated approved routine is tied to its review decision. The
[skill editor](../../../src-ui/src/views/settings/MemorySkillDraft.tsx)
checks eligibility again before exporting the local file.
[`ChatMemoryPolicy`](../../../src-server/knowledge-store/chat-memory-policy.ts)
binds settings to owner and conversation across engine changes. When older
devices of the same owner saved different choices, the strictest applies
(Temporary, then Read-only, then Normal). A restricted
first send saves its choice before dispatch. Attributed proposals require
Normal mode for every source session. A Task room binding overrides the
private choice and restricts registered sources to the recorded Project.

The registry and adapter reject paths
that alias another author-private root, with authorization and path identity
rechecked at response delivery. Corpus receives Station's coordination lock and
home-identity check. Pending proposals are not records and do not enter the
index. Only the owner's `deleteMemory` purges. Corpus's lasting mark on what was
deleted is the journal: [`MemoryDeletionCleanup`](../../../src-server/knowledge-store/memory-deletion-cleanup.ts)
reads it after a deletion, at every start and on retries, and removes the index
rows and the words in the review records. This does not provide distillation.
[Memory tests](../../../src-server/knowledge-store/__tests__/memory-root.test.ts)
and [route tests](../../../src-server/routes/knowledge/__tests__/memory.routes.test.ts)
exercise local fixtures; they do not qualify a live model provider.

[`MemoryReviewService`](../../../src-server/knowledge-store/memory-review.ts) reads
the root's distilled claims (the Knowledge Kit's envelope, decoded by
[`memory-envelope.ts`](../../../src-server/knowledge-store/memory-envelope.ts)), routes
them with the Kit, labels them with the Kit's `presentMemoryClaims`, and keeps the
person's Survey decisions and review-time events in
[`MemoryReviewStore`](../../../src-server/knowledge-store/memory-review-store.ts), one
atomic file per owner beside the Corpus store. The reviewer kind comes only from
[`memoryReviewerKindForRequest`](../../../src-server/security/memory-reviewer-kind.ts).
For a new chat,
[`createMemoryBriefProvider`](../../../src-server/knowledge-store/memory-brief-provider.ts)
reserves the owner's confirmed brief. Before dispatch it reopens the private root,
checks access again and compares the reviewed text with the reservation.
For Project-qualified claims and file anchors, the runtime matches the
Project ID saved at confirmation to the Session record and current Project.
The owner’s explicit brief can include entries from multiple Projects.
[Station chat](../../../src-server/routes/chat/chat-primary-stream.ts) and
[external engine dispatch](../../../src-server/services/orchestration/orchestration-service.ts)
check the current owner, private memory setting and chat policy at invocation. Station's
[chat preparation](../../../src-server/routes/chat/chat-request-preparation.ts)
leaves private memory, personal answers and feedback guidelines out of replies
that others can read. For Claude Code,
Codex and ACP, only the owner's first typed turn in a fresh local session qualifies.
Station keeps the brief out of the authored message and replay metadata. Engines
may keep it in their own conversation history.

For delegated work on this Station,
[`delegatedKnowledge`](../../../src-server/services/knowledge/delegated-knowledge.ts)
records hashes of the Project source registrations read by a child. Automatic
delivery and Task status and event reads recheck both conversations, their
recorded owner, Project identity, access and registrations. Nested parents
inherit these checks. This covers Station's registered sources. Shell reads
and other providers' own tools have separate access controls.

The SDK client is `createPrivateMemoryClient`.
[Review route tests](../../../src-server/routes/knowledge/__tests__/memory-review.routes.test.ts)
cover reviewer authority.
[Station chat tests](../../../src-server/routes/chat/__tests__/chat-primary-stream.memory-brief.test.ts)
check the composed input and receipt.
[Project session tests](../../../src-server/services/projects/__tests__/project-session-context-seam.test.ts)
inspect what Station sends to recording adapters for the external engines.

The separate [Neo4j graph routes](../../../src-server/routes/knowledge/neo4j-graph-routes.ts)
require current access to the exact registered root. Graph and shortest-path
reads require view access. Sync requires edit access for writable roots;
non-Project conversation roots require current view access and the operator.
The routes recheck registration identity and authority after driver setup before
sync, and guard graph, path and sync-stat responses at transport release.
Conversation graph reads retain per-caller node and path filtering. Sync is not
atomic with later revocation, and delivered bytes cannot be recalled.

**Follow the code.** [The
provider](../../../src-server/knowledge-store/knowledge-store-provider.ts) is constructed
by [service bootstrap](../../../src-server/runtime/bootstrap/runtime-service-bootstrap.ts)
and passed into the store/record routes. [The guide](../../guides/knowledge.md) explains
disk formats, setup, migration, and the separate index. [Provider
tests](../../../src-server/knowledge-store/__tests__/knowledge-store-provider.test.ts),
[store-route
tests](../../../src-server/routes/knowledge/__tests__/knowledge-store.routes.test.ts), and
[Settings tests](../../../src-ui/src/__tests__/KnowledgeStoreSection.test.tsx) cover those
interfaces; they do not establish live external-provider behavior.

## SqliteVecIndexProvider

**Purpose and interface.** `SqliteVecIndexProvider` owns a derived vector index:
upsert/remove, scoped search, explicit root rebuild, per-generation chunk counts
(`generations`), and statistics. Callers supply the
store and embedder for a rebuild. Runtime composition selects this built-in index for
the store/index routes; the older `KnowledgeService` has a different,
configured-provider interface.

On personal Stations, [AutomaticIndex](../../../src-server/knowledge-index/automatic-index.ts)
updates the read-only conversation root separately from manual rebuilds.
A saved refusal blocks even local Knowledge search of past chats. Otherwise
word search needs no model, and an outside model needs the owner’s agreement
for the current [destination](../../../src-server/knowledge-index/search-destination.ts).
A change of permission invalidates pending chat searches even if permission
returns before delivery. The [conversation index tests](../../../src-server/knowledge-index/__tests__/conversation-root-index.test.ts)
cover refusal, withdrawal and renewed access.

**Current behavior and limits.** One SQLite table contains partitions keyed by root ID.
A rebuild reads and embeds source records before deleting that root's rows. Embedding
failure therefore leaves the old partition intact, but a later write failure can leave
an incomplete rebuild: the replacement is not one atomic transaction. Changing vector
width recreates the whole table and clears all roots' rebuild timestamps. Each chunk
records its embedding generation (provider kind, model and width, from
[embedding-identity](../../../src-server/knowledge-index/embedding-identity.ts)); an
identity-scoped search admits only that generation, and a table from before generations
is reported as unknown and replaced on its next write. The search route checks root
access, re-reads each record, returns an excerpt only while the record's current body
still contains it, refills withheld hits from further down the ranking (up to 1,000), and
reports readable stale roots and withheld records beside the results.
`removeByRecord` overwrites what it removes and answers `false` while the text can still
be in the file; a record removed during a rebuild does not return with it.
[`forgetChatsInIndex`](../../../src-server/knowledge-index/forget-chats.ts) does this for
deleted chats.
[`ChatsLeftInIndex`](../../../src-server/services/orchestration/chats-left-in-index.ts) keeps
their ids in the event store until the index has answered, and asks again on a
timer and at every start.
Both direct and indexed searches exclude retired and expired records.
The index route checks the current record again before including a hit.

**Follow the code.** [Index
implementation](../../../src-server/knowledge-index/sqlite-vec-index-provider.ts), [HTTP
callers](../../../src-server/routes/knowledge/knowledge-index-routes.ts), and [runtime
composition](../../../src-server/runtime/routes/runtime-routes.ts) show the ownership and
access checks. [Provider
tests](../../../src-server/knowledge-index/__tests__/sqlite-vec-index-provider.test.ts),
[partition tests](../../../src-server/knowledge-index/__tests__/partition-scoping.test.ts),
[lossless-rebuild
tests](../../../src-server/knowledge-index/__tests__/lossless-rebuild.test.ts), and the
[route tests](../../../src-server/routes/knowledge/__tests__/knowledge-index.routes.test.ts)
for generations, excerpt currency and refill use controlled records and embeddings. They do not guarantee equal ranking after a
model/source change or prove live embedding-service availability.

## KnowledgeFileTransactions

[KnowledgeFileTransactions](../../../src-server/knowledge-store/adapters/shared/file-transactions.ts)
keeps Station file writers and recovery on one protocol. Ordinary locked reads can
repair pending work; the separate source-observation path deliberately cannot.

**Intent and Interface.** `KnowledgeFileTransactions.mutate(operation, body)` gives one
writable knowledge root a serialized publication capability. The callback uses the
coordinator’s checked read/write methods within its owned transaction context; it
receives no lock token, journal path or raw commit operation. `read` supplies the same
recovery gate to read-only work. The built-in Kit default and Obsidian adapters use this
one shared Implementation. Project knowledge documents (`KnowledgeDocumentFileTransaction`)
moved to [ProjectFileTransactions](work-and-projects.md#projectfiletransactions)' document capability, which
keeps this journal and lock protocol so either writer recovers the other's crash.

**Contract.** A Station-owned coordination directory under `STATION_HOME` holds
process-identity file locks keyed by each root's real path, device, and inode. This
serializes Station writers across processes without requiring write authority over the
root's parent or reserving a sibling pathname. Every acquired capability enters a
release-owned `finally`. A mutation stages every change, verifies its file, directory,
and observed legacy-source read set, then durably records one prepared rollback journal
before publishing authoritative record or document files first, metadata and derived
graph/alias/path indexes second, and removals last. The composed root's device, inode,
and real path are revalidated before lock acquisition and immediately before every
rename or unlink. Every replacement uses a same-directory temp write, file sync and
rename. The parent directory is synced on non-Windows systems; on Windows the helper
opens and checks it but skips directory fsync, so equivalent power-loss durability is
not established. A callback rejection publishes none of its staged changes; a partial
publication failure rolls back exact bytes. On the next locked read or mutation,
recovery preserves a prepared journal whose complete after-image already matches disk;
otherwise it attempts exact rollback. A committed journal needs cleanup only. A rollback
conflict or storage failure can leave the obligation for a later attempt rather than
proving cleanup succeeded. Recovery never overwrites bytes that match neither the
recorded before nor after hash; it fails closed as a conflict. Only `ENOENT` means
absent. Authoritative records, nested provenance and mutation logs, requested record
identity, document metadata identity/path relationships, and Obsidian path metadata are
runtime-schema validated; journal paths are canonical and unique under host-native path
rules (so POSIX backslashes remain literal filename characters). A corrupt journal or
authoritative file is unavailable, never an empty store. Derived indexes may be rebuilt
from validated records through the adapter's explicit reindex path. Symlinked roots,
directory entries, and publication paths are refused.

**Seam, Implementation, callers, and tests.** Each writable adapter constructs the
coordinator at its root and routes record, graph, alias, path, archive, relocation, and
authoritative directory-tree reads through it. Project-document content and metadata go
through `ProjectFileTransactions.mutateDocuments`/`readDocuments` instead. Project-document vectors are a post-commit derived Adapter effect.
Every vector carries the authoritative content hash; search, content reconstruction, and
injected context join derived hits back to transaction-gated metadata and reject a stale
or missing hash. Legacy metadata without a hash is not authority for vector text and
must be rebuilt. A vector failure cannot roll back or replace committed files, and
vectors remain rebuildable from those files. The public KnowledgeStoreAdapter and
API/SDK/CLI/MCP record verbs remain unchanged; storage conflict/corruption is projected
at the existing API boundary with stable copy. Real child-process crash recovery,
cross-process lock interoperability, conflict, journal corruption, publication-order,
root/path symlink, and post-commit ambiguity proofs live in
`src-server/knowledge-store/adapters/__tests__/file-transactions.test.ts`; adapter
contract and project-document service tests cover both caller families. **Do not
reintroduce:** adapter-local `writeFileSync`/`renameSync`/`unlinkSync`, raw
authoritative directory traversal, whole-file mutation without the shared capability,
treating permission/I/O/schema errors as empty, deleting an Obsidian source before
publishing its replacement, splitting project document content from metadata
publication, returning an unverified vector hit, mutating vectors before authority
commits, or storing authoritative knowledge only in the derived vector index.

## KnowledgeSourceObservation

[The observation
policy](../../../src-server/knowledge-store/knowledge-source-observation-policy.ts) and
[exact source route](../../../src-server/routes/knowledge/knowledge-source-routes.ts) let
the local operator inspect one canonical record without read repair or invented learning
state.

**Intent and Interface.** The existing `KnowledgeStoreProvider` owns
`observeExactRecord(rootId, recordId, authority)`. It defaults to `restricted` and
admits only an exact target approved by its constructor-captured host policy, rechecked
before file access and before returning content. Caller-supplied booleans,
principal-shaped objects, localhost, and registry membership do not confer access. The
runtime captures a personal-root policy requiring a real middleware-bound local-operator
Request: an internal principal, a credential with home possession, or a device
credential with current owner-device standing. It also requires
personal runtime/request context, current credentials and route scope, an exact route
target, and the matching registered root incarnation. The source-observation GET and SDK
query feed the Memory record browser's optional host action and source-only dialog. No
project-root authority or ordinary-get fallback is inferred.

**Contract.** The first slice supports only registered built-in `kit-default-store`
roots and exact path-safe record IDs, not alias/prefix resolution.
`FileStorageAdapter.observeKnowledgeStoreRoots()` reads bounded registry bytes without
repair or bootstrap. A separate construction-free observation port inside
`KnowledgeFileTransactions` shares the writer's journal/lock identity rules. It opens no
journal/lock payload, acquires/reaps no lease, launches no process, and writes no data,
events or indexes. Any observed transaction artifact, unsafe path, corrupt data,
detected replacement, or exceeded budget refuses the read. Every existing ancestor and
leaf identity is checked; leaves must be regular, single-link files, opened
no-follow/nonblocking and read with a fixed byte budget. The shared YAML codec applies
parser depth/alias/merge limits; bounded schema validation checks exact filename/id
before projecting only source fields.

**Truth boundary.** Before/after checks are not an atomic filesystem capability or
snapshot; an intervening transaction may start and finish between checks. Every result
therefore declares `consistency: non-atomic`, unknown transaction state and unknown
owner revision. Its content digest/time describe Station's observation, never owner
revision, commit proof or mutation CAS. Record type/provenance/status retain published
meanings; absent status stays absent. No source text becomes instruction, candidate,
approval, activation, deployment scope, evaluation or effect evidence. Unsupported,
restricted and unavailable outcomes carry no record identity or payload.

**Seam and tests.** Real registry → provider → canonical-file proofs live in
`knowledge-record-observation.test.ts`; actual writer lock/journal interoperability and
a real FIFO swapped at native open live in
`knowledge-record-observation.process.test.ts`. Only synthetic disposable fixtures are
used. Windows FIFO behavior is explicitly not verified. The public
LearningSourceObservation shape is explicitly source-only and does not populate the full
LearningReviewProjection below. Production-constructor/authenticated-route proofs are in
knowledge-source.routes.test.ts; managed-browser desktop/mobile viewport and
replacement-root acceptance is in `tests/learning-source.spec.ts`; this is separate from
physical mobile-device qualification. **Do not reintroduce:** ordinary read-repair under
a read-only name, private Kit imports, raw route-owned file reads, inferred learning
lifecycle, caller-created authority, unbounded scans, or an atomicity claim based on
absence of a journal.

## LearningReviewProjection

[The learning-review contract](../../../packages/contracts/src/learning-review.ts)
keeps source, candidate, evaluation, decision, activation, effect and retirement
separate. [LearningReviewService](../../../src-server/services/learning-review/learning-review-service.ts)
projects Knowledge Kit's public revisioned records. The
[runtime adapter](../../../src-server/runtime/learning-review-runtime.ts) resolves
canonical standing Task records and rated responses, rechecks exact source
versions and Project access, and supplies approved active revisions to both Task
brief consumers. Station retains no parallel lifecycle index.

[Project routes](../../../src-server/routes/projects/learning-review-routes.ts)
require the operator for review and mutation. Only the selected review read
includes a recorded approval or rejection reason with a matching decision
receipt. The Project list, comparisons and Task briefs omit that text.
The published reader also
admits a current Project member with source Task access. A `project-lesson`
target binds publication to the proposal digest. The reader checks the active
revision again before releasing bytes and returns only reviewed wording,
attribution and version references. Member Task briefs skip other targets.
Intent JSON cannot supply actor,
scope or decision capability. The immutable Project header is a currentness
precondition, never authority. Guarded release and SDK cache keys also bind the
Project incarnation and host authority.

The [mounted panel](../../../src-ui/src/views/learning-review/LearningReviewPanel.tsx)
is an off-by-default personal POSIX preview under Project Files → Folder and
repositories. It retains explicit
unsupported, restricted, unavailable, corrupt and not-captured states, and exact
owner receipt references. Approval does not imply activation; activation
registers guidance, rather than installing or deploying an asset. Empty effect
observations do not become success. A source without an owner-captured timestamp
stays not-captured. Retirement stops future context contribution while retaining
history. The private file adapter's host trust boundary is not hostile-same-UID
isolation.

The real owner/runtime integration test, route tests, SDK tests and component
tests own distinct persistence, authority, transport and presentation checks.
They do not establish live owner publication, provider consumption, causal
improvement or human usability. See [bounded agent work](../../guides/agent-efficiency.md).

## WalkthroughService

**Purpose and interface.** The [service](../../../src-server/services/walkthroughs/walkthrough-service.ts)
accepts one streamed recording and exposes start/status/list/manifest/frame
operations. The [pure contract](../../../packages/contracts/src/walkthrough.ts)
owns manifest validation; [frame selection](../../../src-server/services/walkthroughs/frame-selection.ts)
reconstructs deictic words, merges/ranks scene, pause and interval signals,
and accounts for the 120-frame cap. Bounds refuse without truncation.

**Composition and authority.** `ConfigureRuntimeRoutesContext.walkthroughImportDependencies`
in [runtime-routes.ts](../../../src-server/runtime/routes/runtime-routes.ts) is the
composition point supplied by [bootstrap](../../../src-server/runtime/bootstrap/station-runtime.ts)
with the same acquisition and recognizer used by speech routes and decoding.
Personal-host routes select the live Walkthroughs preview before every operation;
MCP uses these routes and preserves typed refusals while keeping tool discovery stable. [Routes](../../../src-server/routes/walkthroughs.ts)
resolve the canonical Project and authorize view/drive with Browser's Project
authorizer. Project revision and drive standing are rechecked under the Project
transaction authority before publication. Non-operator agent callers stay in
their recorded Project. [Pairing scopes](../../../src-server/security/pairing-route-scopes.ts)
and [MCP policy](../../../src-server/tools/station-control-policy.ts) name the leaves.

**State and failure.** A hidden Project staging directory holds the uploaded
original and extracted frames. A validated manifest and fsynced JPEGs publish
with one directory rename. Original bytes are removed on ordinary settlement.
A durable private receipt records typed outcomes apart from the prunable
ActionOperation ledger. In-process duplicate ids join; two imports run at once. The composed HTTP
budget supplies a lazy byte-counting stream so preview, Project authority and
service admission precede body reads. Refusals close the upload connection.
The contracts module owns the shared upload route/limit policy; the Node-only
`station-shared/http-upload` owner applies receive deadlines to API and CLI
listeners while preserving ordinary limits and keep-alive timers.
A restart status read reconciles a complete manifest or marks interruption;
that request’s staging directory is cleaned, while unknown crash staging
directories are retained. Cross-process execution
coordination and cancellation after admission are not claimed. An admitted
import retries a full recognizer queue with bounded backoff inside its
transcription deadline; other terminal failures remain terminal.

[SDK](../../../packages/sdk/src/client/walkthroughs.ts),
[CLI](../../../packages/cli/src/commands/walkthrough.ts), and
[MCP reads](../../../src-server/tools/station-control-walkthrough-tools.ts) share
HTTP fetchers. MCP reads images in bounded pages. The Activity operation row
shows import progress and reopens the Project. Task Browser clips use the
separate Task-scoped store and Review player described under
[TaskReviewThreads](work-and-projects.md#taskreviewthreads).
See the [guide](../../guides/walkthroughs.md#verification-limits) for evidence owners
and explicit recognition, hosted and publication limits.
