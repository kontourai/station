# Preparing a personal home-transfer controller

For a personal Project's discussion channels, see [Mirror a Project room](#mirror-a-project-room).
That preview can switch writers with a standby alone or with a third Station as a witness. Task rooms use the separate
controller below.

This integration preview binds explicitly paired Stations to real Task-room
identities. It supports durable preparation, live binding checks and an optional
[sealed Task room replica](#copy-a-sealed-task-room). A second approval can
open the verified target for new edits. Whole-home moves, Agent resumption and hosted tenant sharing
remain outside this protocol.
The [authority design](../design/channel-home-authority.md) owns the protocol and
remaining execution requirements. The mounted owner is
[`home-authority-routes.ts`](../../src-server/routes/environments/home-authority-routes.ts),
composed by [`runtime-routes.ts`](../../src-server/runtime/routes/runtime-routes.ts)
with the optional external database. Private adapters below are distinct from
that API; their existence does not enable target execution.

## Run separate Station identities

Use matching Station builds, Node 24, and the existing
[deployment guide](deployment.md) for a controller and the prospective source
and target. They may be separate isolated instances on one development machine;
that is useful testing, not independent-host qualification. Give each instance
its own home, identity, and ports. A controller cannot bind its own environment
as a remote home. Two participant identities cannot alias the same remote
Station identity.

Run one controller process. Keep its database in a private directory outside
every portable Station home. Use the account that runs the server. The
controller checks the directory at startup and creates the database on the
first authorized request. Hosted tenant mode is unavailable.

**macOS and Linux** (including a Linux Station inside WSL2)

```bash
mkdir -m 700 "$HOME/.station-controller"
export STATION_HOME_AUTHORITY_DATABASE="$HOME/.station-controller/authority.sqlite"
```

In WSL2 use a Linux home on the distribution's own filesystem. Give the Linux
Station its own identity, home and ports. Never point it at a running Windows
Station's storage. In a container, use a separate persistent volume owned by
the service user.

### Windows private storage

**Keep a copy** and **Move room** work directly in the Windows desktop app
with its personal server. Station creates their private folder automatically.
Only use the steps below for a Task transfer controller or manual enrollment.

Choose a new folder on a local fixed NTFS drive. In Windows PowerShell 5.1,
run this once as the Station user. Change the folder name for each purpose.

```powershell
$folder = Join-Path $env:LOCALAPPDATA 'StationController'
if (Test-Path -LiteralPath $folder) { throw 'Choose a new folder' }
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = [Security.AccessControl.DirectorySecurity]::new()
$acl.SetOwner($me)
$acl.SetAccessRuleProtection($true, $false)
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
    $me, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow'))
[void][IO.Directory]::CreateDirectory($folder, $acl)
```

For a controller, set this in the shell that starts Station each time.

```powershell
$env:STATION_HOME_AUTHORITY_DATABASE = Join-Path $env:LOCALAPPDATA 'StationController\authority.sqlite'
```

Station checks that only the current account controls the folder and that new
files inherit that protection. If Windows assigns new files to Administrators
by default, Station first verifies the private parent and the single access
rule for your account, then sets that account as the owner and verifies it.
Avoid junctions, network shares and synced
folders. On every platform the database and SQLite sidecars must be private
regular files with one link each, owned by the controller user.

SQLite uses WAL and FULL synchronization. Keep controller backups separate from
home exports and stop the controller before backing it up. Do not run a second
controller from a copied database or rename active database files. The OS user
is trusted; these path checks are not a defense against a hostile process
running as that same user.

## Pair in both directions

Use the normal owner-approved [device pairing flow](../security/remote-access-threat-model.md).
On the host creating an offer, an operator sends `POST /api/pairing/offers` with:

```json
{"endpoint":"https://station.example.test","scope":"home:transfer"}
```

Complete request, owner approval and exchange. Do this separately for each
participant and for each direction:

| Credential | Issuer | Used for |
| --- | --- | --- |
| Source participant credential | Controller | Source preparation and its own binding reads |
| Target participant credential | Controller | Target operation and binding reads |
| Controller outbound source credential | Source Station | Source identity and seal probes, approved export |
| Controller outbound target credential | Target Station | Target identity and seal probes, approved import |

A controller-issued participant ID is different from the device ID the remote
Station assigned to the controller. Record which issuer owns each ID. Ordinary
default, standard and delegation credentials do not acquire `home:transfer` on
upgrade. The scope provides no general orchestration or terminal authority.

Store credentials using private credential owners. Never put them in Project
manifests, workspace packages, source control, or request logs.

## Register outbound peers

Use the controller operator's authenticated API client to send
`POST /api/environments/peers` for each remote:

```json
{
  "environmentId": "<remote Station environment ID>",
  "apiBase": "https://source.example.test",
  "credential": "<credential issued by that remote to the controller>",
  "scope": "home:transfer",
  "label": "Source Station"
}
```

This is the server-side peer store. Client UI saved connections and native
transport credentials do not populate it automatically. Registry mutations
require current operator or verified internal authority, including after waiting
for the file mutation lock. Historical `access:manage` device grants may still
read permitted metadata, but cannot write this credential registry. No route
returns a stored credential, to any caller: Station reads it in-process only,
to present it to the peer.

## Enroll a room mapping

Use the actual source room's channel ID and Task IDs that exist on the remote
Stations. A Project slug or display label is not the channel ID. The channel
identity is derived from the Task's exact Project/Task scope; the remote probe
checks that scope without opening the room or draining publications.

As the controller operator, send
`POST /api/home-authority/channels/:channelId/bindings`:

```json
{
  "controllerDeviceId": "<controller-issued source participant ID>",
  "remoteEnvironmentId": "<source Station environment ID>",
  "remoteTaskId": "<source Task ID>"
}
```

Repeat for the target with its own participant/environment IDs and restored
Task ID. The API derives the outbound origin and credential from the peer store;
the body cannot supply a URL, bearer credential, tenant or remote-issued device
ID. It sends a fresh nonce to the remote room probe and checks the exact returned
nonce, environment, remote-issued device, Task and channel identities. Redirects
are refused; responses are limited to 4 KiB and the whole probe has a 15-second
deadline, including body reads.

HTTP 200 returns `kind: stored` and a `HomeTransferRoomBindingObservation` value
from the [cloud-move contract](../../packages/contracts/src/cloud-move.ts). The
public value includes the two sides' IDs, but no bearer, peer fingerprint or
private tenant namespace. Both execution flags remain false.

Identical enrollment is idempotent. Initial bindings are immutable: a different
mapping conflicts. Any outbound peer-record change, including label or timestamp
changes, invalidates the stored fingerprint. Replacement, removal and credential
rotation for an existing binding need a future explicit maintenance flow; they
are not production-supported by this preview. Do not repair bindings by editing
the database.

## Recheck and prepare

A participant can recheck only its own mapping through:

```text
GET /api/home-authority/channels/:channelId/binding
```

The operator can inspect a specified participant through
`POST /api/home-authority/channels/:channelId/bindings/:controllerDeviceId/inspect`
with `{}`. This POST is operator-only even when a participant also carries the
historical `access:manage` scope. Both reads re-probe the remote and recheck the
participant and peer record before returning a bound result.

For the separate owner registration and prepared-operation bodies, use
[personal decision preparation](../design/channel-home-authority.md#personal-controller-decision-preparation).
The prepared source participant can send `{}` to
`POST /api/home-authority/transfers/:operationId/advance`. The controller builds
its network readers only from the enrolled mappings and current peer records.
It does not accept a URL, credential, adapter, grant or checkpoint in this request.

An unsealed source returns HTTP 202 with `source-not-closed`. The source owner
must already have produced a real closing seal for this exact operation. A
general source-close UI/CLI is not shipped in this preview; this read-only network
path does not create that seal. After a separate owner action closes the source
and its state is restored, the controller reads the closing seals from both
expected endpoints, verifies the exact identities/nonce/tuple/digest, and may
commit the metadata decision. HTTP 200 `decision-committed` still has both
execution flags false. This step leaves the copied target sealed.

The remote read-only endpoint is
`POST /api/home-authority/rooms/:taskId/seal-observation`. Its body contains
`channelId`, `operationId`, `sourceHomeRef`, `targetHomeRef` and `nonce`.
It exposes the existing closing checkpoint, not message/document content.
The controller uses it internally with an 8 KiB response ceiling and a 15-second
whole-RPC deadline. Individual identity and seal RPCs have their own deadlines;
a complete advance can make several calls. Lost responses are resolved by
operation ID, not by assuming rollback. A committed replay uses the stored
decision and current controller-side participant grants; it does not require
the source or its outbound peer record to remain available.

Use the separate replica action below to close and copy a room. The controller
checks both Stations itself. Only the activation step opens the target for
writing. None of these operations launches an Agent.

Revoked participants, removed/changed peer records, failed remote authentication,
wrong identities and corrupt storage prevent a successful binding result. Missing
records use 404, denied caller authority 403, conflicting identity/mapping 409,
and unavailable storage/transport 503. A failed remote credential can appear as
unavailable transport to the controller; never interpret it as permission to use
another endpoint or start execution.

## Copy a sealed Task room

> **Use disposable Tasks for this preview.** Source approval lets the specified
> paired controller close this room permanently and read its contents. After
> closure, writes, Task memory updates and new bound executions stay fenced,
> even if delivery fails. Both Stations can read the copied room after import.
> Only the target can become writable. Keep all three Stations and their
> credentials intact until you have confirmed the result.

1. Enable **Station Fleet** on all three personal Stations. Register HTTPS peer
   addresses. HTTP replication is restricted to loopback. Use a trusted controller
   because it relays the room contents in memory.
2. Prepare the transfer above. Both Stations need the same Project ID, Project
   slug and Task ID. Match title, description, priority and status (`todo` or
   `ready`). Use a standalone Task with no dispatch, Agent, skill, tracker,
   links, parent, child or work chat. Open the source room first. Keep the
   target empty and idle. Check the operation, channel and both home references.
3. As each Station's **local operator**, send
   `POST /api/home-authority/rooms/:taskId/replica-approval` to that Station.
   Replace the example values below. On the target, use role `target` and the
   device ID the **target** issued to the controller.

   ```json
   {
     "operationId": "<prepared operation ID>",
     "channelId": "<prepared channel ID>",
     "sourceHomeRef": "paired:<controller-issued source participant ID>",
     "targetHomeRef": "paired:<controller-issued target participant ID>",
     "deviceId": "<source-issued controller device ID>",
     "role": "source"
   }
   ```

   Each Task has one approval lasting five minutes in the current process.
   A replacement supersedes it. Send the same fields with role `revoke` to
   withdraw it. Restart requires fresh approval. Revocation cannot undo a seal.
4. With the **source participant** credential, send `{}` to the controller's
   `POST /api/home-authority/transfers/:operationId/replicate`. The controller
   checks both sides, reserves the target and closes the source. It relays
   the archive to the target and verifies the two durable seals. Ordinary `/advance` never starts a
   copy, even while approvals exist.

| Result | Action |
| --- | --- |
| HTTP 200 `decision-committed` | Read the sealed target. Both execution flags remain false. |
| HTTP 202 `pending` | Resolve outstanding execution, publication, admission or connectivity and retry the same operation. |
| HTTP 409 `conflict` | Check the enrolled identities, target contents and seal. The importer refuses to overwrite an existing room. |
| Lost response or HTTP 503 | Inspect the stored operation, check preview settings, pairings, approval expiry and peer connectivity. Retry with the original ID. A lost response can follow a durable seal or import. |

The [room archive](../../src-server/services/orchestration/project-task-room-replica.ts)
holds up to 2 MiB including encoded files. Use the same build on all three Stations.

| Travels with the Task | Stays local | Blocks transfer |
| --- | --- | --- |
| Retained messages, posted attachments and send receipts | Unposted uploads and drafts | Missing files or an oversized archive |
| Working documents, edit receipts, retained revision history and save order | Live cursors and local workspace paths | Pending saves, claimed publications and Station-signed evidence |
| Task summary, records, Brief answers and settled acknowledgements | Credentials, Sessions, provider state and the history of who changed the Task | Pending execution, notification delivery, automation and Learning records with local effects |

### Start writing on the target

1. Inspect the copy and confirm the controller says `decision-committed`.
   Leave the original Station online. Copy approval alone keeps both sides sealed.
2. On the target, repeat the operator approval above with role `activate`.
   Keep the same Task, controller device and four transfer fields.
3. Within five minutes, use the source participant credential to send `{}` to
   `POST /api/home-authority/transfers/:operationId/activate` on the controller.
   Check for HTTP 200 with `value.roomActivated: true`. Open the target Task,
   read the last message and send the next one there.
4. If the reply is lost, renew approval if needed and repeat the same request.
   Activation checks the current owner and the original source seal again.
   A retry preserves later messages. A failed response can follow a successful
   write. Never start a second transfer to resolve an uncertain one.

The source stays read-only across restart. A crash during the move can leave
Task details locked until the same operation completes. The target reservation
survives a failed export or import and never expires automatically. If the
source changed after inspection, resolve the conflict on the source and retry
the same operation. A change that cannot be reversed can strand the reservation. Keep the original
data and never restore an old home into service. This one-way preview cannot
move the Task again or resume a provider Session. Both execution flags stay
false. Start any new work separately under the target's own permissions.

## Private admission journal

The controller storage adapter records unresolved room-write and execution
admissions against the exact current home and owner revision. Preparing a move
blocks new admissions; an identical unresolved admission can still be settled.
Ownership commit returns HTTP 202 `admission-pending` while any admission for
that channel remains unresolved. Finishing requires the exact admission identity
and a stable receipt digest. A changed intent or receipt conflicts. Restarting,
waiting, or losing a process does not finish an admission.

`ProjectTaskRoomHistory` also accepts a private optional write-admission port.
With that port configured, a new append obtains admission inside the local
write transaction after checking local authority, existing proposal identity,
source seal and capacity. Local authority is checked again after admission.
Admission is also the last step before the transaction's first durable write:
the sequencing envelope, its validation, the record and receipt budgets, and
the retention plan including its anchor are all computed first, over rows the
transaction has only read. A refusal from any of them rolls back without having
asked the controller for anything, so no deterministic local failure can leave
an admission behind.

Committed and duplicate outcomes settle only from the validated durable receipt;
a lost settlement acknowledgement returns unavailable, and the same intent can
be retried on the open room, where it replays through the duplicate path.
Duplicate replay does not request new admission. A duplicate whose record the
controller holds no admission for — an existing room whose home is adopted
later — settles as a duplicate rather than as unavailable: the port reports
that there is nothing to settle, which is a distinct result from being unable
to settle. A durable record never becomes unretryable.

Each port call is bounded to one second, and a call that returns exactly on the
deadline is kept. The admission phase as a whole (the local authority check, the
port call and the repeated authority check) runs while the worker holds the write
transaction and shares the worker's pre-existing five-second request budget;
the authority checks are not separately bounded. Nothing settles an admission
whose effect never became durable: reconciliation settles only from a verified
finished admission carrying a receipt digest, so an admission recorded for a
write that never committed stays unresolved until an operator acts. Losing the
response to a timeout does not clear the controller's record either. Rooms
without the port write through the same transaction without requesting
admission, and the legal alphabet does not depend on whether a room is
controlled: the room's own identifier check refuses code points below 32 and
127 whether or not a port is attached, so a `proposalId` like `"line\nbreak"`
is refused as `malformed` by both. Every identifier the room accepts is
therefore one the controller's `plannedHomeAdmissionIdentifier` accepts too.
The relation is containment, not equality — the room is the narrower of the
two, because it also refuses lone surrogates, which that validator accepts —
and containment is the direction that matters: attaching a port can never turn
an append the room already allowed into a `denied` that reads as a permission
decision.
For every room, with or without the port, a commit-time local authority check
that is unavailable now returns unavailable rather than denied.

A port refusal reported as denied is not necessarily a permission decision: the
journal collapses a full journal, a pending transfer, an owner-revision
mismatch, a changed intent under a known admission id and a malformed call into
one conflict result, and the history has no derived way to tell them apart.

This is private integration infrastructure: production runtime composition and
Agent launch paths are not yet connected to the controller journal. Integrators must verify a durable local effect
receipt before calling finish; storing a digest does not verify the receipt or
prove that execution stopped. A previously finished record is historical replay,
never permission to run the effect again. No public admission endpoint is shipped.

The preview journal has a controller-wide limit of 4,096 records. At capacity,
new admissions are refused; existing admissions can still finish or replay.
Records are not automatically deleted. Commit checks the bounded journal's
integrity, including routing columns, before checking the channel. Corruption
or excess records fails closed. Production retention and runtime admission
integration remain prerequisites for enabling sustained Agent execution.

## Private control sessions

The private control-session authority adds a separate `home:control` pairing
permission. An operator must add it to an already-paired home. Operator
currentness is rechecked after body buffering and parsing, so credential
rotation while a scope-change request is pending prevents the promotion. It is
absent from the default grant and every pairing preset, including `home-transfer`.
Transfer participation cannot open or bind a control session, and a control
session does not authorize room access or Agent execution.

The controller stores one session record per paired home, bounded to 4,096
records in the external authority database. The record stores capability and
replay secrets only as SHA-256 digests, alongside their identity and generation
metadata. The controller mints the 256-bit capability. The replay secret is
supplied by the caller as a 64-character hex string; the controller checks only
its format, never its entropy, so a caller must generate it with a
cryptographically secure random source. Both values remain in runtime memory
and must never be written to a Station home, Project, peer record, log or
portable archive. A new open or same-process retry supplies the open ID and
replay secret. Knowing the inspectable open ID or copying the pairing
credential is insufficient to recover the cached capability, but only to the
extent the caller's replay secret is unguessable. After restart, a caller may
instead present the exact retained capability. If the controller loses its
replay cache and the runtime has no retained capability, the result is
`recovery-required`, even if the runtime still knows the replay secret. A
different open cannot replace an active session. There is no timeout,
process-ID expiry or automatic deletion path. Removing and re-granting
`home:control` advances the grant revision: the existing session no longer
binds, and a new open is refused as a conflict until an operator retires the
old generation.

Operator retirement names the exact paired device and expected session
generation. It refuses while any admission for that home remains unresolved.
The private operator inspection returns only the home reference, open ID,
generation, state and unresolved-admission count; it omits capability material.
Retirement and admission use the same durable SQLite transaction and current
authorization checks, so either the admission wins and blocks retirement or
retirement wins and later admission fails. A retired session can be followed
only by an explicit new open at the next generation; stale capabilities cannot
bind, and a stale retirement generation cannot retire the successor.

Operator scope grant/removal advances a private persisted control-grant
revision. A session must match that revision, so removing and regranting
`home:control` cannot revive an old capability. Missing grant provenance denies
control. Owner revisions govern room ownership, session generations distinguish
runtime sessions, and grant revisions fence changed permissions. Room history
keeps its existing epoch and hash chain.

Binding also fixes the admission kind and requires the exact current owner
channel/revision plus a separate caller-owned synchronous local-authority guard.
Historical finished admission replay returns `settled`, never permission to
repeat an effect. The caller must verify a durable local effect receipt before
finishing; a stored receipt digest does not independently verify it.

The personal-controller prototype exposes only these control-session endpoints:

| Method and path | Authority and result |
| --- | --- |
| `POST /api/home-authority/control-sessions/open` | A current `home:control` participant submits an exact open/replay body and receives a no-store capability observation. |
| `POST /api/home-authority/control-sessions/:deviceId/inspect` | The current operator reads the home reference, open ID, generation, state and unresolved count. No capability or digest of one. |
| `POST /api/home-authority/control-sessions/:deviceId/retire` | The current operator conditionally retires the exact expected generation. |

Every successful OBSERVATION carries execution-transfer and resume flags, and
both are always false; a refusal carries only its `kind` and has no such
flags, so it is not a place those flags could be true. A malformed body is
refused with 400 before this route's control-session authority runs, so a payload that can never
succeed is distinguishable from a 409 the caller can act on. There is no
admission begin/finish endpoint or Agent launch in the control-session API.

## Private room-write adapter

`createPlannedHomeControlRoomWriteAdmissionAdapter` connects an existing
control-session capability to the optional `ProjectTaskRoomHistory` write port.
It fixes the channel, owner revision and room-write kind, and requires a current
local-authority guard. Failed configuration returns a concrete refusing port;
it never falls back to an unmanaged room. Observed room scope must hash to the
bound channel, and historical `settled` work cannot authorize a new append.

The controller admission ID is a versioned hash of channel and proposal IDs.
Two rooms can reuse a proposal ID without colliding in the controller journal.
The owning `plannedHomeControlRoomWriteAdmissionId` helper defines that mapping.
Receipt-verifier adapters must verify this mapping against the actual retained
proposal and intent digest; the controller admission ID is not the room's raw
proposal ID. No network transport or production bootstrap installs this adapter
yet. The activation procedure above runs independently of this adapter.

## Private operator receipt reconciliation

A grant may be revoked after an effect commits but before its admission is
finished. The separate `createPlannedHomeAdmissionReconciliation` service allows
an operator to reconcile an existing admission by paired device and admission
ID. Its required, trusted receipt-verifier adapter must read and verify the
actual durable effect receipt. The operation accepts no caller-supplied receipt
digest. Verified proof must match every immutable admission identity field;
settlement rechecks current operator authority and the exact owner revision.

Receipt lookup has a five-second maximum deadline. Missing, corrupt, conflicting
or late evidence leaves the admission unresolved. A completed admission can be
read again without contacting the receipt owner. Reconciliation does not restore
the revoked session or grant permission for another effect. An operator can
retire that session once all its admissions are settled, then explicitly open
its replacement with fresh control permission.

The internal room-write verifier reads one indexed immutable append receipt
through EventStore. It accepts a bounded proposal ID only as a lookup hint, then
proves the canonical channel-plus-proposal admission hash, the exact trusted
controller tenant/home/channel/owner revision, the proposal intent digest, and
every stored receipt identity column before returning the stored receipt digest.
That expected owner is a trusted server-composition binding to the selected
EventStore. It is not inferred from the receipt and must never come from an HTTP
request.
This local verifier does not let a separate controller open a participant's
portable database. Future remote recovery needs authenticated receipt transport
bound to the persisted paired-home mapping, with no raw path or caller-supplied
expected owner crossing HTTP.
It does not scan room history, equate room epoch with owner revision, or expose
SQLite. A missing or corrupt receipt is not proof of completion or cancellation.

Operator reconciliation HTTP composition is still absent. The later route must
accept no receipt digest, compose the verifier with the server-owned EventStore
and trusted owner binding, and retain the existing five-second reconciliation
ceiling. Provider execution reconciliation remains a separate owner-adapter
requirement.

## Reproduce the integration checks

From an isolated repository worktree with managed dependencies installed:

```bash
npm run test:focused -- \
  src-server/routes/environments/__tests__/home-control-session-routes.test.ts \
  src-server/services/orchestration/__tests__/planned-home-control-session-authority.test.ts \
  src-server/services/orchestration/__tests__/planned-home-control-room-write-adapter.test.ts \
  src-server/services/orchestration/__tests__/planned-home-control-room-write-receipt-verifier.test.ts \
  src-server/services/orchestration/__tests__/planned-home-admission-reconciliation.test.ts \
  src-server/services/orchestration/__tests__/project-task-room-append-receipt.test.ts \
  src-server/services/orchestration/__tests__/planned-home-admission-store.test.ts \
  src-server/services/orchestration/__tests__/planned-home-transfer-store.test.ts \
  src-server/services/orchestration/__tests__/home-transfer-room-binding.test.ts \
  src-server/services/orchestration/__tests__/home-transfer-room-probe.test.ts \
  src-server/routes/environments/__tests__/home-authority-routes.test.ts \
  src-server/routes/environments/__tests__/remote-home-transfer-decision.test.ts
```

These tests use disposable pairing registries, external SQLite and authenticated
HTTP fixtures. The replica test copies a real message and document between
separate databases, rejects a corrupt import and verifies both seals after
reopen. It also tests a lost activation response and a subsequent write on the target. Runtime identity tests separately use persisted TaskGraph scope and
the production principal composition, asserting no room-history effects. They
do not establish a real cloud deployment, hardware attestation, unique physical
hosts or live Agent continuation.

## Mirror a Project room

For a phone and laptop, sign in to **one Station** from both. It owns the
room, orders messages and keeps history. No second server is needed.

For a planned change of computer, use **Keep a copy** on a disposable personal
Project with the **Station Fleet** preview. Sends complete on the current
Station. The other Station can sleep. Only **Move room** changes where people
write. The destination never opens the copy just because the source disappears.

```mermaid
sequenceDiagram
  participant C as Client
  participant L as Laptop
  participant S as Studio
  C->>L: Send message
  L-->>C: Saved locally
  opt Studio is reachable
    L->>S: Copy changed channels together
    S-->>L: Copy verified
  end
  C->>L: Confirm move
  L->>S: Check the latest copy
  S-->>L: Exact version saved
  L->>L: Stop writes if unchanged
  L->>S: Open this version
  S-->>C: Continue here
```

### Start from the Project room

[Pair the servers](#set-up-the-pair) first. A saved sign-in on your device
alone cannot copy a discussion. Use the desktop connected to its own server
on each computer or [the operator API](../reference/api.md).

| On Studio · destination | On Laptop · current home |
| --- | --- |
| **Receive a copy** → **Laptop** → **Allow for 5 minutes** | |
| | **Keep a copy** → **Studio** → **Check destination** |
| | Check the arrow points to Studio. Select **Start copying**. |
| **Copy ready** | Send a message. Check the copy time after Studio reconnects. |

**Cancel approval** releases the empty room. If approval expires before the
first copy starts, allow the same source again. Station checks for changes
every ten seconds. Linked files, unfinished Agent requests or a snapshot over
1 MiB can block the copy. Local messages still save. The version and time
show the last confirmed copy, which may be behind.

**Ready to switch?** Bring both Stations online. On Laptop choose **Move room**
→ **Confirm move**. A failed final copy leaves Laptop writable. After Laptop
seals its history, only Studio can accept new writes. If the reply goes missing,
keep both Stations and their original storage intact. They retry the same
move. Check for **Active here** on Studio before sending there. There is no
automatic switch back. If Laptop is lost before the move, recover Laptop.
A passive copy cannot replace a backup.

Keeping a copy never locks Laptop. The Project on Studio that receives it cannot
open channels of its own while it holds the copy, and there is no way yet to give
the copy up. Choose a Project on Studio that needs no channels of its own.

The servers generate the key and install one private configuration per home.
Keep the hidden sibling directory `.station-project-room-<hash>` beside each
home on persistent local storage. The server user needs permission to create
it. Never share or move it with a copied home. Disabling the preview pauses
copying and cannot undo a completed move.

### Set up the pair

1. Use two personal Stations on the same build with distinct homes,
   Station identities and local disks. Keep hosted tenancy, accounts and
   Project sharing off. Enable **Station Fleet** in Feature Previews on both.
   Either side can use Windows, macOS or Linux. WSL is optional.
   This path uses no third controller or external authority database.
2. Use the same portable Project on both Stations. Check the portable `id`
   in each Project's `manifest.json`. Open the source room. Leave the target room **unopened
   and empty**. Check the source has no linked files or unsettled Agent
   requests. All channels together must fit in a 1 MiB snapshot.
3. On the target, issue a dedicated `home:transfer` pairing to the source.
   Follow [Register outbound peers](#register-outbound-peers) on the source.
   Use the target's environment ID and bare HTTPS origin. Plain HTTP is
   limited to IP loopback for tests. The target's paired device ID identifies
   this grant. Record both environment IDs from `/.well-known/station/v1`.
   Use a test pair with no other outbound credential for that target, since
   the peer store has one slot per Station.

For two Stations, [continue in the Project room](#start-from-the-project-room).
For automatic failover, choose the separate manual configuration below
**before** enrolling. Never switch protocols on an enrolled pair.

### Manual enrollment

**Before you start: an automatic mirror cannot be turned off yet.** Once it is
set up, removing its configuration does not make the source writable on its own
again. If the standby is lost for good and there is no witness, new channel
messages on the source are refused. Use a Project you can do without, or add
[a witness](#optional-independent-witness) from the start.

**Advanced automatic failover only.** Use this when the loss of a source
must allow a new writer without a planned move. Each send then needs an
independent vote to prevent two writers during a network partition.

| Setup | Required for writes | If the source fails |
| --- | --- | --- |
| Automatic failover | Source and standby | A synchronized standby can take over after 90 seconds |
| Independent witness | Source and witness | The standby needs the witness and the latest confirmed copy |

```mermaid
sequenceDiagram
  participant C as Client
  participant S as Source
  participant T as Standby
  C->>S: Send message
  S->>T: Reserve next write
  T-->>S: Durable grant
  S->>S: Commit once
  S->>T: Publish all channels with grant
  T-->>S: Verified copy saved
  S-->>C: Message confirmed
  Note over T: After 90 seconds without contact
  alt No outstanding grant
    T->>T: Activate verified copy
    C->>T: Continue on this Station
  else Write unresolved
    T->>T: Wait for original source to recover
  end
```

1. Record each local `id` from its `project.json`.
   Generate a fresh UUID and a random 32-byte key for this pair. Store the
   following JSON under a private, owner-only directory **outside both homes**
   on each server. On macOS and Linux use directory mode `0700` and file mode
   `0600`. On Windows create a [private folder](#windows-private-storage)
   and create the JSON file inside it so it inherits the folder's permissions.
   Replace each placeholder. Only `slug` can differ between copies. Never
   use the pairing credential as the key or include either secret in a Project.

```json
{
  "slug": "<local-project-slug>",
  "deviceId": "<target-issued-device-id>",
  "targetOrigin": "https://standby.example.test",
  "secret": "<64 lowercase hex characters>",
  "transfer": {
    "operationId": "<fresh UUID>",
    "sourceStationId": "<source environment ID>",
    "targetStationId": "<target environment ID>",
    "portableProjectId": "<shared portable ID>",
    "sourceLocalProjectId": "<source local ID>",
    "targetLocalProjectId": "<target local ID>"
  }
}
```

2. Set `STATION_PROJECT_ROOM_MIRROR` to the absolute path of that server's
   file. Restart the standby first and then the source. Each supports one
   configured Project. On each server, use its operator credential to read
   `GET /api/home-authority/project-rooms/status`. Wait for `ready` with
   the same `version` and a recent `updatedAt` on both sides. Send a message
   on the source, then check that both versions advance together.

### Optional independent witness

Use a third personal Station on a separate failure domain. Enable
Station Fleet there. Give the source and standby separate `home:transfer`
grants on the witness, then register its HTTPS origin and the corresponding
credential on each peer. Keep the original direct pairing for content.

On the witness, create a private configuration file as above. Use the exact
same `transfer` object as the pair and one additional top-level field named
`witness`. Its value looks like this.

```json
{
  "stationId": "<witness environment ID>",
  "origin": "https://witness.example.test",
  "sourceDeviceId": "<witness grant to source>",
  "targetDeviceId": "<witness grant to standby>"
}
```

Start the witness with `STATION_PROJECT_ROOM_MIRROR` pointing to its file.
Station creates a private `.sqlite` journal and a `.key` file beside it.
Add that same `witness` object to each peer configuration, with an extra
`secret` field inside the object containing the key file's value. Transfer it
privately. Keep it separate from the direct pair secret. Start the standby,
then the source. Do not change the witness on an enrolled pair.

The witness records a digest, version and outstanding write, without room
contents. It serializes grants and promotion. If the standby disconnects,
writes can continue. Check `standbyVersion` against `version` on the source.
A lower value means the standby is behind and cannot take over. Reconnect
the standby and wait for a checkpoint. If the source disappears before then,
restore the same source. If the witness goes offline, recover its original
journal before attempting writes or takeover. Never replace it with a fresh
database.

### Check a takeover

| Status | Action |
| --- | --- |
| `waiting` or `arming` | Confirm pairing, preview, matching identities and empty target. The standby cannot take over yet. |
| `ready` | The source contacts the standby every 10 seconds. To exercise takeover, stop the source after both copies agree. |
| `granted` or `settling` | The write may have committed. Restore the original source and link so Station can republish the actual stored history. Retry an uncertain send with the same intent on the original Station. |
| `promoting` | The decision is durable. Restore the same standby if interrupted. |
| `active` | Open the target Station and its Project. Check the last message and send the next one there. The source can still show stale history and cannot write. |

After 90 seconds without contact the standby can promote on its next check
only with a verified snapshot and no open grant. A network partition, sleep,
preview change or clock jump can trigger a switch. Preview disablement or
revocation on the standby stops automatic promotion. A failed check sets
`lastAttemptFailed` on that server. Inspect both statuses before retrying.
A version counts completed write attempts, including duplicate sends.

Do not copy, restore, rename or replace a live database or enrollment file.
The fence binds the database to the host, location and file identity.
Keep the source intact if a grant remains outstanding. Loss of that source
can leave the room read-only indefinitely. With two Stations alone, loss of the standby blocks writes
on the source. There is no force-promote endpoint.

Channels, messages, edits, reactions, notes and send receipts travel together.
The mirror refuses file links, new Agent requests and changes that would
exceed its budget. Presence, local access, unread markers, workspaces, provider
Sessions and credentials stay local. Accounts and actors retain their original identifiers.

### Follow a room on this device

Save a direct sign-in to the standby and enable **Paired Station chats** on
the source. Setup records the destination slug. For manual enrollment with
different slugs, set `targetSlug` in the source file. Open the full room and
select **Follow move** (**Follow takeover** for automatic failover). While
that room stays open, Station checks the saved destination every 15 seconds. It
keeps the channel and thread when the verified copy becomes active. It pauses
while you edit or a send is pending. Drafts and pending sends stay on their
original Station. Turn off the switch to cancel.

Use **Connect** to add the missing sign-in or **Manage stations** to resolve
duplicate sign-ins. If the original Station is already offline when you open
the app, select the standby yourself and
check its status. There is no automatic switch back.

### Verify a room move between computers

The [live room check](../../scripts/room-copy-live.mts) creates a temporary
Project and Station home on each computer. Use the same revision and Node 24
on both. Run `npm run dependencies:ci` in both checkouts. In WSL2, use Linux
Node and keep the checkout and temporary files on the Linux filesystem.

Use a free port on both computers. The example uses `47311`. Set
`STATION_ROOM_LIVE_PORT` to that port on both. Generate a fresh 32-byte random
key and set `STATION_ROOM_LIVE_KEY` to the same 64 hexadecimal characters
on both through a private channel. Keep the key out of shell history.

| Step | Computer | Command |
| --- | --- | --- |
| 1. Receive | Destination | `node --import tsx scripts/room-copy-live.mts target` |
| 2. Connect | Source | `ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:47311:127.0.0.1:47311 studio` |
| 3. Move | Source, second terminal | `node --import tsx scripts/room-copy-live.mts source` |

Replace `studio` with your SSH destination. Leave the authenticated tunnel
open during the test. The check takes the destination offline briefly, saves
a message on the source, then moves the room. It verifies the history in order
and confirms that only the destination accepts writes after both homes reopen.

Check that **both processes exit successfully**. Close the tunnel and clear
the test variables. This exercises the server's room operations with synthetic
data. It does not test an installed desktop app or replace a backup.

The [setup tests](../../src-server/runtime/routes/__tests__/project-room-setup.test.ts),
[HTTP tests](../../src-server/runtime/routes/__tests__/project-room-continuity.test.ts)
and [process test](../../src-server/runtime/routes/__tests__/project-room-continuity.process.test.ts)
exercise isolated homes on one computer. The [cross-platform replay](../../scripts/room-copy-platforms.mts)
checks signed requests across operating systems without a live connection.
