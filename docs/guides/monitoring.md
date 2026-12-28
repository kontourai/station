# Monitoring & Telemetry

Station has three separate measurement paths:

| Path | Owner and destination | What enables it |
| --- | --- | --- |
| Local monitoring events | `MonitoringEmitter` and daily NDJSON files; read by Monitoring and Insights | Runtime event producers; independent of OTel export |
| OTel metrics and traces | OpenTelemetry SDK → configured collector | Saved collector address or `OTEL_EXPORTER_OTLP_ENDPOINT`, subject to SDK configuration and persisted installation identity |
| Product-usage telemetry | Independent publisher sinks owned by `UsageTelemetryService` | A configured address and resolved tier; Lite requires a confirmed choice, Full requires that publisher's current disclosure receipt |

For local database capacity, use the [database storage report](../user/settings.md#inspect-database-storage).
It records daily file sizes on the Station and keeps report data outside all
three measurement paths above.

Full product observations use the disclosed v1 envelope: stable retry IDs, producer
times, inventory revision and allowlisted immutable build attribution on every
event. Full product telemetry is pseudonymous: its installation hash rotates
monthly and is never linked to an account by Station. Built-in Lite is identifier-free
by contract and sends only the completed previous UTC day, starting with the day after a confirmed choice. Plugin publishers default Off and require opt-in; plugin-chosen Lite counts can encode identifiers even though Station adds none. The optional [product receiver](../../packages/telemetry-broker/README.md)
authenticates separate product source keys, durably commits PostgreSQL observations,
and deduplicates retained source/event UUIDs. Its operator queries describe received
observations with unknown delivery coverage; these observations are separate from
canonical personal receipts. Acknowledgements
must name the displayed inventory revision, so stale/older UIs cannot silently
approve newly exported fields. See the [usage inventory](../reference/usage-telemetry.md).

Managed broker restores support product/diagnostic-only recovery through the
offline `--fence-managed-restore` command. Stop all receivers and disable their
network access before restoring; after successful fencing, recreate every
process. Compatible migrations, product credential revocation, publisher-key
deletion and permanent publication suppression commit atomically, before
listeners or timers. The state is **publication permanently suppressed; history
unreconciled**. Lite pings/feedback and publication remain disabled; operator
product/exact queries, retention and privacy erasure remain available. Aggregate
reads return empty cells, no cursors and `no-store`; historical publications,
noise and product receipts are preserved. There is no supported resumption.

The command refuses restored private vault custody (including revoked/unbound
vaults); private restore is not qualified by this profile or the older
product-only fence command. Reapply managed fencing on every restore. This
policy cannot retract already released data and does not protect arbitrary
SQL/VM rollback, old binaries or drain live replies. See the
[broker restore instructions](../../packages/telemetry-broker/README.md) for
preconditions and verification limits. Existing v1 qualification is unchanged
and does not establish managed suppression qualification.

The companion receiver additionally accepts identifier-free `station_daily`
Lite pings through public source IDs, each mapped to a publisher and the
channels it admits. Its owner view is exact:
operator `sto_` endpoints return daily marginals and weekly sums, including daily
distinct-network counts (weekly contributor-days; not cross-day unique people).
The same Lite URL accepts strict fixed-enum feedback bound to the source's
publisher. Operator responses include exact publisher/action/reason counts by
UTC arrival day or week, covering retained days including the current partial
period. Migration 7 stores feedback separately; it deduplicates per daily key,
publisher and action, erases hashes after day closure and expires rows at the
configured UTC-day cutoff (default 90 days including today). Feedback hash
erasure still runs if ping-hash erasure fails. Committed Lite responses always
return `{ "accepted": true }`, without exposing dedupe state. Public and
third-party publisher views exclude feedback.
IPv4 or IPv6 /48s supply daily contributor keys, separately from /64 rate limits.
Forwarded headers are ignored by default. A Cloudflare Tunnel needs explicit
trusted connector CIDRs so clients do not share the connector key; only a trusted
peer's single-IP `CF-Connecting-IP` is used transiently. Invalid values fall back
to the peer and increment a content-free private counter. Startup refuses
non-canonical ranges, whitespace, IPv4 prefixes wider than /24 and IPv6 prefixes
wider than /64. Trusted-proxy peers can reach only the public GET routes and
Lite POST route; private routes return 404 even with valid credentials. See the
[single-host tunnel recipe](../../deployment/telemetry/README.md#single-host-cloudflare-tunnel)
for public route limits and the separate infrastructure logging review.

Public dashboards and scoped publisher keys receive only **weekly noisy
estimates** over ten profile/adoption fields. The fixed public domain includes
all enum values and operator-configured public versions, registry IDs and channels, even true
zero; no true-count k pre-filter remains. Sources default to catalog-only
version admission. Optional `versionPolicy: "semver"` admits valid sender
versions plus `custom`; operator exact views show all of them. Its public version
support still comes only from `releaseVersions`, with no version dimension
contributed by an empty SemVer catalog. Unlisted versions never expand public
support. Migration 8 preserves catalog policy for existing sources. Published counts sum distinct daily
contributor keys per value (network-days), so NAT undercounts installations.
Sensitivity 40 per added ping and per-count ε=1/280 give ε≤1/7 per ping. If a
network contributes at most 40 coordinates per day, its week sensitivity is 280
and ε≤1; arbitrary traffic has the conservative domain-based bound D/40,
computed from stored publication cells. The
ideal geometric mechanism is pure ε-DP; persistent-key HMAC and finite-precision
sampling qualify this implementation. Expected absolute noise is about 280
weekly network-days. Multiple weeks/publishers compose. Counters and friction stay in
the exact operator view. Set histograms overlap and cannot be summed or joined.

Schema 6 freezes each publisher/week and its estimates once. Bounded 200-cell
cursor pages replace the published row cap; repeated/restarted reads return the
same stored values. A blocked dimension retains its publisher/day's associations
while others erase theirs. Independent retention expires raw pings after 90
days. Reads serve stored publications and finalized days without running
finalization. Failed daily/weekly jobs appear in operator diagnostics and do not
block other publishers/days. The captured cutoff and arrival fence prevent
publication of a week that closes during the pass. Publisher-scoped HMAC cursors
are verified before caching; public pages cache for at most 60 seconds and reset
at UTC midnight. Failed credential refresh beyond 60 seconds returns
503. This receiver implementation does not establish an installed Station sender
or a deployment. The [Worker receiver](../../deploy/telemetry-worker/README.md)
serves the same Lite contract and public routes from one Cloudflare Durable
Object, with Workers rate limits instead of a tunnel, and adds a private owner
dashboard at [private Insights](https://telemetry.kontourai.io/insights), alongside
[public estimates](https://telemetry.kontourai.io/public/). Reachable dashboards
and received reports do not establish complete collection coverage or qualify
every installed build; use the release acceptance checks in the Worker guide.
See the [Lite contract, privacy/utility table and dashboard](../../packages/telemetry-broker/README.md#lite-observations)
before interpreting received pings as activity estimates.

The repository includes an optional Docker profile for Collector → Prometheus
→ Grafana metrics and Collector → Tempo traces. Starting that profile is not
proof that Station recorded or delivered a measurement. The local event log is
also separate from the canonical orchestration EventStore.

Configured OTel registers its providers synchronously when the telemetry module
loads, before Station creates its instruments. Installation identity resolves
as an asynchronous resource attribute; export waits for it without delaying
application startup. Hosted persistence admission precedes schema/identity
writes; deployment-mode detection has no metric imports that could create
instruments before provider registration. Failed identity persistence stops the SDK and refuses
export rather than sending an unidentified payload. With no endpoint, the SDK
stays inactive and performs no identity I/O.

The [telemetry regression](../../src-server/__tests__/telemetry.test.ts) records
the actual exported chat counter while identity I/O is held, then observes both
that record and a later record at a loopback OTLP receiver with the persisted
identity hash. A failure control receives no payload, and unsafe hosted homes
remain untouched. This repairs
[#2755](https://github.com/kontourai/station/issues/2755); it does not qualify a
deployed collector, storage backend or dashboard. The tables below remain
declarations and recording call sites, not proof of those destinations.

## Canonical usage export source

The `GET /api/analytics/usage-export` path selects retained canonical
usage observations in committed global order. It reuses the EventStore receipt
SELECT, mapping and pricing projection. Dates are inclusive UTC Station-observed
days, at most 366 days; each page selects at most 100 observation events. One
event can produce distinct token and provider-cost receipts. Continuation fixes
the stream epoch/high watermark and binds the source, request principal, tenant,
owner set, scope and dates. It is pagination data, never an authentication grant.

`scope=individual` selects only the verified person's own recorded owner id.
`personal-account` explicitly selects the existing approved personal-conversation
owner set; hosted mode refuses that broader scope and keeps exact owner+tenant
selection. Runtime composition refuses unverified/operator-only person claims,
rechecks existing credential/account authority at response release, and rechecks
the owner set/source epoch. Unknown query keys and malformed continuations refuse.

Coverage stays unknown: retained observation pages do not establish missing
provider reports, all historical source deletions or complete history. This
interactive path does not issue a companion grant or borrow a peer bearer. The
separate grant, custody and receiving-page owners are described below. The
source now journals deletion/scope invalidations and fences snapshots; Core now
replays those invalidations into private companion storage. Core also
materializes current receipts and checks source authority for queries. The
[activation owner](../../src-server/analytics/analytics-activation.ts) binds
private analytics to the physical home and recovery record as a negative fence.
Stream epoch is copied by backups and is not that restore fence. Arbitrary
clone, mirror and deployed recovery qualification remain open under #3459/#3460.
Focused mounted-route and runtime-composition controls have exercised more than
500 retained observations, fixed-head paging, owner/tenant scope, membership and
queued-body revocation, verified person-bound Device and account reads, and
cumulative-history refusal. They use controlled identity fixtures; live
enrollment, durable sync, measured query performance, full gates and deployment
qualification remain separate. The source refuses cumulative-cost projection
when selected threads exceed a combined 1,000-event sequence budget, before
hydrating their history; its evidence read also has a row bound. It reports
unavailable rather than truncate cost segments. Durable cost-segment indexing
and measured larger-history budgets remain open.

The [scoped SDK reader](../reference/sdk.md#canonical-usage-export) validates
receipt observation clocks, source/window/scope, committed order and a captured
continuation snapshot without folding page facts into totals. Its fetcher and
two-observer query controls have executed; a query key grants no source access.

### Destructive source changes

The source keeps a private SQLite invalidation journal beside the canonical
EventStore. Deleting a history row and changing its owner/tenant record the
relevant scope and thread in the same transaction as that mutation. Late history
attribution with retained usage also records scope entry. These are minimal
metadata tombstones, without prompts or tool bodies. The latest 10,000 entries
and a retained-after floor bound storage. A durable initialization marker
distinguishes a fresh legacy store from a lost journal on reopen. Missing
retained evidence or a changed schema refuses export rather than resetting the
revision.

Pages capture this mutation revision in their SQLite read snapshot. Continuations
and queued release check it independently of append-only high water and stream
epoch. A deleted thread or tenant reassignment invalidates old cursors and queued
pages; a failed mutation rolls both facts and journal back. After an upgrade or
mutation refusal, restart at the first page instead of reusing an old cursor.

The narrow grant endpoint returns `x-station-usage-source-revision`. The
receiving reader carries that value into its final HEAD checks and requires the
same revision back, so deletion after arrival at Core still fences a queued
receiving response. This revision is separate from credential rotation. Core
replays this journal into private companion storage before advancing facts. It
does not prove pre-upgrade deletion history and is copied by backups; the
separate physical-home/recovery activation owner supplies the negative fence.

### Replay source invalidations

GET `/api/analytics/source-grant-export/<approvalId>?mode=invalidations` uses the
same narrow credential, receiving proof and current grant/person/tenant checks.
It returns only the authorized scopes' thread IDs, reasons and observation times;
private owner and tenant fields never leave the journal. `after` is a journal
revision, not an event commit position. A nonzero `after` requires the prior
`streamEpoch`; `pageSize` is 1–100. A continuation uses only `cursor` plus the
mode, binding the grant generation, exact scope, epoch and fixed journal high
water. Later invalidations do not enter that pagination cycle.

`nextAfter` advances over the authorized page, or to the fixed high water once
that cycle is exhausted, including a tail containing only other scopes. A
checkpoint or continuation older than the retained floor returns 410
`usage_export_history_gap`, rather than an empty success. The caller must
reconcile or explicitly reseed its replica; advancing blindly would retain
possibly deleted facts. An unknown/rolled-back source epoch or position refuses,
and rotation or revocation fences old cursors and queued replies.

These are historical invalidations with
`coverage:"retained-invalidations-only"`, not proof that an index is current or
that pre-upgrade deletion history exists. When applying a withdrawal, use the
facts' captured source revision: remove facts captured before that invalidation,
not a later authorized incarnation of the same thread. Scope entry signals a
refresh/backfill, not deletion. The companion stored-page/checkpoint transaction
is described below. The receiving page-bounded Core consumer is described below.
The companion withdrawal transaction, Core replay integration and current
indexed-query checks are implemented in the receiving sync and query owners
below. Real deployment qualification remains separate.

### Private companion checkpoints

The companion now has a separate private usage storage namespace. An operator
service registers only an empty bucket's key hash. The private capability alone
binds and accesses its data; Core must hold it in the verified person's analytics
custody. The page-sync path now derives it from the owned receiving analytics
key with a target/grant-generation-specific domain; it never returns that key.
Operator/product telemetry credentials cannot read private usage. The store
never treats a claimed person ID or product installation hash as authority.

A strict canonical page, its captured source revision, window checkpoint and
operation receipt commit in one PostgreSQL transaction. Expected checkpoint and
receiver-incarnation checks reject stale writers and a recreated empty store.
A lost reply can be recovered by operation ID; replay does not advance twice.
Different content under the same observation identity is a conflict. Missing
checkpoint/row evidence refuses rather than silently returning empty history.

Retained storage alone does not establish current source authorization or spend.
Core orchestrates invalidation replay and checks current source permission
before releasing queries; the companion derives canonical receipts and grouped
summaries. Retention and erasure follow the separate [private receiver
contract](../../packages/telemetry-broker/README.md#private-usage-storage).
PGlite transaction tests do not establish real PostgreSQL deployment, source
identity, restored-backup fencing, installed/native or release qualification.

### Capture a page into the private companion

POST `/api/analytics/recipient-candidates/<recipientId>/sync` with
`{operationId,from,to,restart?}` commits or recovers one bounded page. It requires
the current verified person and owned slot, source-address confirmation and a
live narrow source grant for new capture. Core selects the installed companion
itself, revalidating signed artifact, home/daemon/container custody and runtime.
No target URL, person, tenant, storage key or source credential is body input.

If the private bucket is absent, the person sync refuses with
`private_usage_provision_required`. Use the separate
[person request and operator preparation](#connect-a-personal-source-in-insights)
before retrying. The operator's companion-management action registers only the
private key hash. Existing buckets use the person's private capability; they do
not require the viewer to gain operator data access. The storage key is derived
from the owned receiving proof key, installation/custody and source grant/revision
under a separate domain. Operator keys provision only infrastructure; source
bearers go only to the approved source origin.

Core chooses the source continuation from the durable companion checkpoint.
Before sending a write it records the exact page intent privately and rechecks
person/source/recipient access after target validation. A lost reply retains the
same operation ID; retry that operation to recover its original receipt before
sending anything again. Different input or a new operation while the prior
outcome is unresolved conflicts. An explicit `restart:true` begins a fresh fact
snapshot under checkpoint CAS without erasing old stored observations.

The result is a historical `AnalyticsSourceSyncStatus`. `page-stored` means issue
a new operation for the next page; `facts-captured` ends that fact cycle. Neither
means a live index is current: `sourceAuthority:"not-established-by-status"`
remains explicit. The separate query path checks current authority and materializes
receipts; a sync status does not establish either.
Cancellation discards the local staged body and stops writes; it does not claim
that the remote copy was erased.

A staged body expires at the earlier of source expiry or 24 hours. Runtime
health housekeeping and sync actions discard expired bodies while retaining only
content-free receipt expectations. `unconfirmed` is not process liveness; a
historical commit can still be recovered after body expiry, but an absent
receipt cannot trigger blind retransmission without its original body. No viewer
bearer is persisted. Controlled actor/resource/transport tests copied 503
canonical observations from each of two Source EventStores through one receiving
home into PostgreSQL semantics, including lost-reply recovery and final-write
denials. Those controls do not establish real TLS/person/device, TCP/fsync,
native, restored-backup or release qualification. UI/SDK foreground
orchestration and Personal Insights consume this path; background sync and full
two-Station acceptance remain pending.

### Withdraw invalidated companion facts

The companion's private invalidation transaction is now implemented. It accepts
only a bucket capability, expected receiver incarnation and expected journal
position with a strict source page. Source Station/scope/epoch remain pinned to
the bucket. Thread deletion or scope withdrawal removes older captured facts;
a newer authorized capture of that thread is preserved. Scope entry requests
refresh/backfill. Late older fact writes are fenced after the journal advances.

Data withdrawal, capacity counts, replay cursor and recovery receipt commit
together. The schema-v2 upgrade preserves earlier data and starts its journal at
zero rather than pretending deletion history was processed. A missing journal
receipt or stale position refuses.

The Core sync action now replays at most 100 invalidations before advancing
facts. `invalidations-pending` means use a new operation for the next replay
page; repeating an uncertain operation recovers its original receipt first.
Replay uses the approved source origin, current person/grant checks and a final
write check, with private durable intent subject to the same expiry and
cancellation cleanup as fact pages. Empty unchanged journals create no write
receipt. A pruned source checkpoint returns `410 usage_export_history_gap`; it
never advances as an empty page. Once replay completes, a changed source
revision or scope entry restarts the selected fact window under checkpoint CAS.
Personal Insights uses the separate current-query checks below: `facts-captured`
is historical page delivery, and stored observations are not automatically live
query authority.

### Query captured private receipts

The receiving-person API now exposes
`POST /api/analytics/recipient-candidates/<id>/query` with a date window and
optional index continuation. It checks the current source grant and requires a
complete captured fact checkpoint plus caught-up invalidations. A fresh query
whose source head has advanced returns `409 private_usage_sync_required`.
The server keeps both private credentials; no operator data key is sent to the
viewer. Source revocation is checked again before queued receipt bytes leave Core.

The companion builds up to four selected-window indexes per private bucket in bounded
steps. `indexing` returns progress without receipt rows; repeat with its `indexId`.
`ready` returns at most 100 canonical receipts and an optional `nextAfter`.
Continue with that index and cursor. These are receipt pages, not page totals or
complete provider coverage. Reconciliation uses Station's shared cumulative,
sparse-report and immutable-pricing rules; the interactive rollup's separate
500-receipt cap is unchanged. No new billing calculation is introduced.

A continuation stays at its captured source head while append-only usage arrives;
`asOf` reports both that head and the newly observed head. It never silently turns
a pinned view into a fresh one. Source mutations, changed local capture/index,
retention expiry or a different selected window can require a new index. Expiry,
withdrawal, owner erasure and maintenance invalidate derived receipts too.
Missing index evidence refuses rather than returning an empty successful answer.
Coverage remains retained observations only. The browser source-enrollment
controls and physical-home/recovery negative fence are implemented; real
deployment, arbitrary clone/mirror and native qualification remain open.

### Group indexed usage without truncating history

The same receiving query accepts `mode:"summary"` and `groupBy` of `day`,
`provider`, `model` or `station`. Optional provider/model/account-key filters use
actual receipt attribution; project and engine fields are not inferred or
accepted. Account-key filtering also names its provider. Missing model data stays
an unattributed group, not a guessed engine identity.

After indexing, `summary.phase:"aggregating"` returns progress without totals.
Repeat with the returned index and summary IDs. Each transaction processes at
most 1,000 normalized receipts and atomically saves its accumulator and cursor.
`summary.phase:"ready"` returns completed grouped rows, paged separately from
receipt drilldown. Changing group/filter selection requires a new summary;
reusing the previous summary ID conflicts. Drilldown paging never changes the
full-window totals. Currencies and immutable price snapshots remain separate
buckets; unknown measurements do not become zero or an invoice.

Four index windows per bucket support independent current/comparison ranges.
Each index retains at most eight grouped/filter caches, 1,000 groups and a 1 MiB
accumulator. The existing database/admission/deadline limits still apply; budget
refusal is a failure, never a successful truncated total. Old index eviction,
withdrawal, expiry, pruning and owner erasure also discard grouped copies.
Controlled PostgreSQL-semantics tests exercised 2,002 receipts over 1,001
observations, interrupted aggregation writes, independent windows and stable
money buckets. Their measured action budget is PGlite evidence, not deployed
PostgreSQL/TCP/fsync, native or full query/UI qualification. The saved-view/Insights surface below now consumes these rows; full installed/native qualification remains open.

### Save and open personal Insights views

In **Usage & insights**, open **Diagnostics** and choose **Personal views**.
With the account preview off, open **Diagnostics** in **Profile**.
If you edit a personal view and switch tabs or close Diagnostics, choose
**Cancel** to keep editing or **Discard** to leave without saving.
Choose enrolled sources, UTC dates/period, grouping and a reported or
estimated usage measure. Provider/model/account filters use receipt attribution;
project and engine filters remain unsupported. Apply changes before reading the
new results. Save creates an owned definition; Update uses its current revision.
Use **More view actions** for refresh, reload, definition export and deletion.
Reload a conflicting view before saving again. **More receipt actions → First
receipts** returns a drilled-down source to its first receipt page. Previous/custom comparison periods
keep separate coverage labels; missing rows and measurements are not zero, and
unequal/unknown coverage does not become a regression score.

A view selects at most one connection per advertised Station identity. Separate
identities remain independent populations that can overlap. Differently identified
clones are undetectable here; there is no cross-source deduplication. This is a
selection guard, not verified provenance.

Definitions survive server/browser restart and view remount. Deleting a view
removes its definition, not its source history. Export contains the definition
only. Source IDs and saved IDs do not authorize data: each query still checks the
current verified person and enrolled source. Source enrollment/approval remains
an explicit separate flow in **Connect or manage private sources**. Installed
and native qualification are not established by the saved-view implementation.

Foreground sync resumes an unfinished operation from owned metadata, processes
bounded pages with pacing and stops on failure or cancellation. It does not retry
an uncertain write under a new ID. Operator-only storage provisioning stays
separate from viewer data access. Results pause during this sync and revalidate
when it completes. Receipt drilldown and price provenance use progressive details.

A retained-copy snapshot can appear as dated historical data during service
failure within its validity window. A known access/validation refusal invalidates
older snapshots across windows and remounts; a later outage cannot revive them.
Inventory observations of inactive slots also invalidate their snapshots. A
person-level inventory refusal invalidates the current scope's source snapshots,
so metadata refusal followed by an outage cannot bypass that fence.
Live-mirror data does not use this historical fallback. The controlled browser
fixture exercised two-source save/reload/filtering, comparison rows, access loss,
keyboard focus, dark/light themes and 390px layout. That is not real source
onboarding, signed-artifact, installed/native or production proof.

### Connect a personal source in Insights

The [source setup controls](../../src-ui/src/components/monitoring/AnalyticsSourceSetup.tsx)
are under **Personal views → Connect or manage private sources**. Use a verified
person on both Stations. Installing the companion or signing in as the local
operator does not grant access to another person's usage.

1. On the receiving Station, open **Receive usage here** and copy its receiver
   identity. On the source Station, open **Share this Station**, enter that
   destination identity and origin, select the usage scope and copy policy, and
   choose **Create public offer**. Source access expires after 24 hours.
2. Transfer the public offer to the receiving Station. Enter the authenticated
   HTTPS source address and choose **Prepare receiving key**. Transfer the public
   receiving-key proof back to the source Station.
3. On the source Station, paste that proof and choose **Review source permission**.
   Compare the key confirmation code with the receiving Station before deciding
   on the separate trusted requester page. A self-signed person claim does not
   authenticate that person's identity. Approval alone does not start sync.
4. After approval, choose **Create encrypted connection** and transfer that packet
   to the receiving Station. Store it in the owned receiving slot, then review
   the source address on its separate requester page. Credential storage and
   address confirmation are separate operations.
5. On the receiving Station, choose **Request private storage preparation**.
   Give its request ID to that Station's operator. Under **Developer → Monitoring
   → Companion → Prepare a person's private storage**, the operator enters the
   ID, reviews the receiving person, slot, Station, companion installation and
   credential revision, then chooses **Prepare this person's private storage**.
   The companion must already be admitted, installed and running.
6. Return as the receiving person, refresh the source list, select the authorized
   source in the personal view, and run foreground sync before querying copied
   history. Sync remains explicit, bounded and cancellable. The person uses the
   prepared vault without acquiring operator credentials or management access.

Storage preparation requests are held in memory for at most five minutes and
expire with their source credential if sooner. After a Station restart, expiry,
or a new request for the same slot, ask the person to request preparation again.
The review binds the real receiving principal and current session/Device grant,
slot, source confirmation, credential revision and managed installation custody.
Operator approval allocates an empty vault and reserves capacity; it grants no
source export, transfer or query permission. Changing the person, slot, credential
or companion refuses the old request. Source authorization is checked before a
source-qualified success response. If source consent disappears after allocation,
success is withheld and the empty allocation may remain; failure is not rollback.
Local authority is checked synchronously at dispatch and queued release, while
source HEAD proves authorization only at the source validation boundary. Remote
revocation after that HEAD cannot atomically retract release. A bounded shared
installation lease excludes cooperating install/start/stop through each dispatch
or enqueue, not external Docker administration or daemon/filesystem changes. Retrying the
same live request provisions the same vault. A lost reply requires checking the
request again; it is not evidence of failure or success. The request exposes no
source, private-vault or operator credential. It does not start sync or grant
source permission. An ordinary person cannot prepare storage or choose an
arbitrary vault or receiver URL.

Account-bound person Devices with a current matching account session may reach
only the exact enrollment, requester review, receiving confirmation, saved-view,
sync and query leaves marked in the
[pairing-scope owner](../../src-server/security/pairing-route-scopes.ts).
They still require `orchestration:read` and each route's current person, source,
consent and grant checks. Account tokens, agents, cookies alone and Project
membership alone do not obtain this access. Generic analytics, companion
management and the orchestration commands endpoint remain closed to these
Devices. Real dispatch from this account surface remains a checkpoint gap:
the commands route's general session-read authorization does not establish
Project execution permission, so telemetry access does not open it.

Real HTTPS/person/PostgreSQL/UI enrollment, native execution, current visual
verification at 390px and 1440px in both themes, and publication remain unverified.
Source implementation does not establish installed runtime or release acceptance.

The source offer and receiving slot selectors recover owned setup state after a
reload. **Revoke source access** withdraws the source grant. Stopping a receiving
slot does not claim that a remote copy was erased. Transfer controls expose only
public or encrypted packets; private keys and plaintext credentials stay with
server custody. The [SDK client](../../packages/sdk/src/client/analytics-enrollment.ts)
uses the existing scoped enrollment routes and checks trusted review URLs before
navigation. The main Insights view contains no consent approval action.

Browser controls stop when the trusted popup cannot open. The native source
implementation instead captures the exact enrollment response's HTTP-only
requester cookie inside the HTTP owner, with a five-minute use limit. It binds
that session to the request ID, partition, source origin and active profile
authorization epoch. The renderer receives neither the cookie nor a decision
nonce. Requester-only mode shows the server-authored description in OS chrome,
checks the profile binding again before deciding, and has no operator fallback.
The ordinary native operator broker still cannot substitute for this proof.

Native onboarding is not qualified: Rust compilation was refused by the host's
disk-space guard, and the changed handoff has not run in a real shell. The
executed TypeScript suite covers the native IPC authority mode, requester-secret
route validation, actual enrollment and encrypted credential routes, and the
separate address review. It does not establish Rust compilation, OS-dialog,
real two-Station TLS, installed-shell or deployment behavior.

### Operational outcome consent and private terminal outcomes

The source enrollment API and SDK can reserve the explicit consent profile
`operationalConsent:"terminal-outcomes/v1"`. Existing intents and credentials
without this field remain usage-only. Changing consent requires a new enrollment,
receiving candidate and source approval; retry and rotation cannot widen it.
The source requester review names the consent choice, the candidate signs the
exact intent digest, delivery seals the choice, and receiving custody checks it
against the enrolled intent. No prompts, tool input/output, error strings or
paths are authorized by this profile.

The backend path for #3460/#3463 is implemented:

- **Classification.** The
  [canonical terminal classifier](../../packages/contracts/src/runtime-events.ts)
  is shared with live engine-turn telemetry. A completed or aborted turn is an
  outcome, and so is a turn-scoped `runtime.error` unless it is codex's deferred
  retry. A deferred retry is never counted as a failure.
- **Source export.** When the current grant record carries the exact consent,
  the existing EventStore export page also selects those terminals. It uses the
  same committed `globalSequence`, high water, stream epoch, source revision and
  owner/tenant joins. Each terminal is an allowlisted fact: class, engine family,
  Station-observed UTC time and opaque event/thread/turn IDs. The grant echo,
  page literal and cursor context bind the consent. Usage-only grants keep
  byte-identical receipt pages, and the legacy interactive rollup and dedup are
  unchanged.
- **Receiving storage.** Core takes consent only from the decrypted credential,
  requires the source grant to echo it and binds it into the companion commit.
  The companion PG store keeps terminals as ordinary observations, so
  invalidation, retention pruning and revocation remove them with usage facts.
  Restore-generation fences refuse them as they refuse usage queries.
  Invalidation removes a terminal only with its own thread. Additive migration 5 adds a partial index; earlier digests are
  unchanged.
- **Query.** `POST …/recipient-candidates/<id>/outcomes` returns engine or day
  counts. Each opaque thread/turn in a source bucket counts once, with its
  latest terminal. The response includes the observed-turn denominator and
  retained-only, unknown coverage. Equal IDs from different sources stay
  separate. Missing consent, stale snapshots, alien owners/tenants and held
  responses after source revocation are refused.

The [setup UI](../../src-ui/src/components/monitoring/AnalyticsSourceSetup.tsx)
offers this opt-in with usage-only sharing as the default. Saved definitions use
`kind:"outcomes"`, completed/aborted/failed measures and engine/day grouping.
The [SDK reader](../../packages/sdk/src/client/private-insights.ts) checks
`privateOperationalOutcomes` before querying; mounted Personal Insights renders
per-source counts, the observed-turn denominator and unknown retained coverage.
These are independent source populations, without cross-source deduplication or
full reliability/error rates. Product/fleet incidents remain separate.
The full consent-to-PostgreSQL/UI execution journey, real HTTPS/person enrollment,
installed/native behavior and release qualification remain unverified by this
source review.

### Source enrollment proposals

`/api/analytics/source-enrollments` now records a verified person's explicit
proposal for a source/destination relationship. This is the first stage of
#3459, not an active analytics grant. Every result has `exportAuthority:false`
and `destinationVerified:false`; no credential is issued, destination contacted,
usage copied or sending enabled. Approval, custody, the enrollment UI and
foreground durable sync are implemented as separate downstream steps below.
Preparing this proposal activates none of them; background sync and real
two-Station acceptance remain pending.

POST supplies an operation UUID, proposed destination Station/origin, individual
or personal-account scope, expiry within 30 days and an explicit live-mirror or
bounded retained-copy policy. The source derives the person, tenant, owner set
and source identity from current verified ingress and the canonical export policy;
body identity or authority fields are refused. Hosted personal-account scope
remains unsupported. Agent/plugin callers and unbound/operator-only attribution
cannot prepare a proposal. Authority and membership are rechecked across storage
and queued response delivery.

GET lists the latest 20 own intents; GET `/<operationId>` recovers one.
Repeating the same immutable intent returns its record; changing it conflicts.
DELETE `/<operationId>` cancels the proposal and retains its receipt. Reusing a
cancelled ID does not reactivate it. Records are private, bounded and atomically
replaced under a cross-process lock. Corrupt or unsafe bytes refuse reads/writes
without resetting the store. At most 20 unexpired prepared intents per
person/tenant and 1,000 retained intents per source are accepted. These metadata
bounds do not establish authorization, data retention or sync completeness. The
downstream approval, narrow credential custody, revocation, source/deletion and
physical-home/recovery fences, and foreground durable sync have separate
implemented owners. This metadata stage does not establish remote-person
identity or qualify the full two-Station journey.

### Receiving key candidates

`/api/analytics/recipient-candidates` prepares a receiving key slot for the
current verified person and tenant. POST supplies an operation UUID, a canonical
proposed source origin and a prepared source-intent DTO. The intent's proposed
destination Station must match the receiving Station's current identity. No
origin is contacted. Recipient identity comes from verified local ingress,
never a body person/tenant field.

The slot stores separate X25519 encryption and Ed25519 proof private keys in
private analytics storage. API results contain only a signed public candidate,
its proposed source intent, confirmation code and observed candidate/expired/
cancelled state. The signature binds the source-intent digest, source/destination
IDs and proposed origins, recipient identity/context, both public keys and a
five-minute lifetime capped by the proposal's expiry. Reopening or repeating the
same operation recovers the same keys; changing its proposal conflicts. GET
lists the latest 20 own slots; GET/DELETE `/<recipientId>` reads or cancels one.
Cancellation retains the keys for reconciliation and never reactivates on replay.

Every view retains `verification:"key-possession-only"`, `sourceVerified:false`
and `exportAuthority:false`. A self-signed candidate does not authenticate a
remote person, approve Station trust, establish current source authorization or
grant home-transfer authority. Its recipient ID is a locally derived echo, not a
portable authorization credential. Independent destination confirmation, source
approval and encrypted credential delivery are separate steps. Foreground sync
is a separate implemented downstream action; this key stage starts no transfer.
No Station/F1 signing key or generic personal-token bearer is reused.

### Source approval review

`/api/analytics/source-grant-approvals` now requests an actual Station consent
review for an immutable source intent and receiving-key candidate. The source
person must use a live, person-bound Device with read access; operator fallback,
unbound Devices, generic personal tokens, agents and plugins cannot originate
this approval. Recipient/source principal IDs must match exactly: matching local
usernames across distinct issuers is not an identity link.

The source checks the saved owner/tenant snapshot, requested scope, expiry,
recipient signature/digest and destination binding. The separate-origin review
shows the source person, owner count, scope, target/origin, public receiving key
and confirmation code, expiry and retention choice. A signature is still only
key possession: the user must compare the key with the authenticated receiving
Station. The review is partitioned by source/person/tenant and accepts only its
transaction-bound requester session; ordinary operator or promoted-device
consent authority cannot render or decide it. Browser review requires a one-use
render nonce, expected Origin/Fetch Metadata and a re-derived target guard before
the commit. Native requester custody is described in the onboarding section;
its installed-shell qualification remains open.

Source cancellation or changed eligibility refuses the decision without granting
anything. The committed `AnalyticsSourceApproval` records source-user approval
of the exact key/policy, not remote-person authentication. It retains
`exportAuthority:false`; credential delivery and each export read require
separate admission. Core supports explicit bounded receiving sync. Verified clone/mirror identity
and installed recovery qualification remain open. GET `/<operationId>` reads the
own receipt, DELETE revokes the recorded approval, and GET `/requests/<id>` reads
the own pending review status. The requester-only browser path needs a listening
consent origin on the same hostname for its host-only cookie; it does not borrow
native operator authority as a substitute for person consent.

Source approvals also bind to the private home activation: physical root identity
and the restore owner's recovery ID. This is a negative fence, never identity or
source authority. Restoring an approved snapshot after revoking its credential
must not make that credential usable again. The source refuses such a record
before person-authority lookup. Older records without activation evidence cannot
be silently adopted or redelivered; the owned setup route asks for a new source
connection and permission review. Revocation remains available for cleanup.

Runtime bootstrap separately binds private receipt and invalidation epochs to
that activation. Normal home restore and supervised update rollback change
those analytics epochs without
rewriting the generic database stream identity. A live activation change or
unreadable recovery metadata refuses private export reads. If provenance is
unavailable at startup, bootstrap installs a refusing private-export callback;
it does not turn that failure into a fallback epoch or stop generic Station
startup. Repairing the metadata requires a restart before private exports resume.

Receiver key records also bind to activation. A restored or legacy unbound slot
reports `restore-required` and omits stored-credential, source-confirmation and
sync status. It cannot materialize a delivery, resume sync, read source pages or
query private storage. The owner can cancel the old slot and prepare a fresh,
unapproved key; preparing that key does not grant source access. Setup hides the
old proof and asks for fresh source permission. These are operation fences, not
claims that backup key material has been erased.

Controlled tests use the actual home restore owner, real encrypted grant flow,
private usage observations and PostgreSQL-semantics checkpoint storage. They
cover approved-snapshot → revoke → restore and key/checkpoint-snapshot → cancel
→ restore through both normal restore and in-place update rollback, including
attempted data reads and fresh-key preparation. Update rollback publishes a fresh
recovery record before removing copied state, preserves that fence if interrupted,
and advances it again on retry. These checks do not establish arbitrary raw-copy
detection, verified clone/mirror identity or installed/native recovery; those
remain open.

### Encrypted source credential custody

POST `/api/analytics/source-grant-approvals/<operationId>/delivery` now creates a
source credential for an approved, unexpired policy. The private owner/tenant/set,
approving Device and binding must still match. Account standing is checked since
the approval time, so a later sign-in does not silently revive approval predating
a global sign-out. The source keeps only the credential hash and encrypted
delivery; repeated requests return the same ciphertext/key rather than rotating it.

The JWE uses ECDH-ES/A256GCM with the approved slot's X25519 encryption key and
binds source/approval/intent, destination/recipient context, revision and expiry.
POST `/api/analytics/recipient-candidates/<recipientId>/credentials` materializes
it only under the receiving person/tenant and an uncancelled slot. Mismatched
context, altered envelopes, stale revisions and expired new deliveries refuse.
The recipient stores plaintext only in private person-scoped analytics custody;
API results contain metadata, never the credential or private keys. Lost-reply
replays recover the same stored receipt.

`credentialStored:true` means custody only. Decryption proves the receiving key
worked; it does not authenticate the source, prove current source permission or
activate a data pipeline. `sourceVerified:false` and `exportAuthority:false`
remain explicit. No source origin is contacted by materialization. Source grant
revocation stops further delivery and narrow export reads, including queued
responses. The explicit receiving page reader is a separate step. The enrollment
UI and foreground durable sync are separate implemented steps; live transport
and full two-Station qualification remain open. Generic personal, peer, MCP and
provider credentials are not used for delivery.

### Rotate a source credential

POST `/api/analytics/source-grant-approvals/<operationId>/rotate` accepts a fresh
`rotationId` UUID and `expectedRevision`. The same currently eligible approving
Device/person and exact approved policy are required. Rotation changes only the
credential generation; it does not extend expiry, broaden scope or confirm a
source address. The source atomically replaces the hash and encrypted delivery.
Old credentials, proofs, cursors and queued export responses stop working.

Repeating the current rotation ID with its original expected revision recovers
the same ciphertext. A stale revision, reused ID with changed input or replay of
an older rotation conflicts. A grant retains at most 128 rotation IDs; after
that, enroll a new policy rather than pruning its replay history. Materialize the
new envelope at the receiving slot before using it; the receiving owner refuses
revision rollback. Automatic rotation and transfer remain separate work.

### Confirm and read a receiving source

After materialization, POST
`/api/analytics/recipient-candidates/<recipientId>/source-confirmation` with `{}`
requests a separate requester-session consent review. Open the displayed HTTPS
address as the source Station and check its identity before approving. This
records that person's choice of the exact source address, slot and credential
generation. Operator consent cannot substitute for the requester. The slot's
`sourceConfirmation` is historical person-approved-HTTPS-origin metadata;
`sourceVerified:false` remains distinct from that choice. Rotation clears the
confirmation and requires reviewing the new generation.

POST `/<recipientId>/read` on the same API takes a UTC `from`/`to` window,
optional `pageSize` (1–100), and cursor plus snapshot for later pages. It refuses
until source confirmation exists. Before each connection Station resolves the
source name and connects only to the public address it checked. If any answer
is private, loopback or link-local, Station sends nothing and returns
`403 recipient_source_private_address`. The reader first checks an unauthenticated
Station handshake over the approved HTTPS origin; an identity mismatch sends no
credential. Only then does Core send the private narrow credential and delivery
proof to that source's export leaf. Redirects and HTTP fallback are refused.
The deadline is 10 seconds and the page body ceiling is 2 MiB. A shared strict
contract decoder rejects foreign source/scope/snapshot, out-of-order observations,
unknown content fields and invalid money/provenance shapes.

Receiving authority and the current private slot are rechecked, and a source
HEAD request revalidates current grant permission before release, including a
queued response. Cancellation, rotation or revocation refuses further release.
No browser, peer, operator or provider credential is forwarded, and no plaintext
export credential is returned. This is an explicit bounded page read: it does
not create a durable index, checkpoint, background sync, deletion journal or
restore fence. Live TLS, two-machine and installed/native qualification remain
separate from mounted controlled-transport tests.

### Scoped source export

GET `/api/analytics/source-grant-export/<approvalId>` accepts only the delivered
`stax_` credential and the receiving key's signed delivery-possession proof.
The proof binds the credential hash, source, approval, recipient context,
revision and expiry. It is reusable delivery evidence, not a fresh request
signature. Neither credential nor proof grants general Station API access.

The source derives scope from its saved approval, rechecks the approving Device,
account standing, owner set and ingress tenant, and reads the canonical usage
export. Every page and queued response rechecks current approval. HEAD on the same
leaf authenticates the same grant and returns 204 without usage facts. Cursors bind
the grant revision and credential hash in addition to the canonical snapshot;
they cannot be exchanged with interactive export cursors. Retained observations
still carry unknown coverage. Receiving custody does not authenticate a proposed
source origin. The receiving page reader requires a separate explicit
source-address confirmation. The enrollment UI and explicit foreground sync are
implemented; background sync and real two-Station acceptance remain pending.

## Developer diagnostics

Developer → Monitoring → Companion checks the selected Station's local container
prerequisites from an operator session. It reports missing Docker/Compose,
unsupported or remote contexts, and observed container architecture/versions.
On capable servers it also shows retained parent-release evidence, distinguishing
missing/invalid envelopes and payloads from a verified parent signature and
matching build inventory. That evidence does not authenticate the original
archive bytes or establish runtime qualification.
An authorized operator can choose **Prepare signed archive** to download and
verify the signed parent archive and prepare its fixed companion files in the
selected Station's private storage. The pane distinguishes a verified archive
from companion files prepared and verified; neither starts services.
Background status checks (and the fallback **Check preparation status** control
when background checks exhaust or reads fail) read the retained receipt in place
without collapsing the panel. After a lost response,
the pane checks the same operation; it never automatically repeats the download.
Reopening the pane recovers the latest recorded operation. An unconfirmed result,
pending receipt, lock or missing receipt requires reconciliation before another
attempt; a recorded intent or lock does not establish that a process is running.
The pane also exposes conditional installation and explicit start/stop controls.
Installation requires fresh host and parent-release evidence, prepared archive
bytes with a matching architecture profile declaration, and an explicit choice
to use managed Docker volumes on the selected Station. Installation creates
stopped services. **Start companion** starts an owned installation; **Stop
companion** preserves its volumes. Current runtime and authenticated storage
status come from a fresh state read, not a completed action receipt.

After a lost install or control response, the pane reads the same operation's
receipt without automatically repeating the mutation. Unconfirmed state blocks
a new start; an explicit stop remains available when current custody permits it.
Reopening recovers recorded installation and action state. A failed refresh does
not retain an earlier positive status. No complete official architecture profile
has been issued, so these conditional controls do not yet establish a qualified
public installation journey. Sending and personal source access remain separate
choices.

When managed runtime and receiver storage are ready, **Received product trends**
reads this companion through Core. It offers 7/14/30-day UTC windows and a release
filter over the bounded received groups, with 50 groups per page. Counts describe
received disclosed product observations, not personal usage or billing. Producer
wall-clock time, retention and unknown delivery coverage stay visible. A failed
refresh hides earlier results. The receiver operator key stays on the selected
Station; the pane receives validated aggregates only. Real qualified-artifact
installation and rendered-query acceptance remain outstanding. See the
[companion profile](../../deployment/telemetry/README.md#station-host-prerequisite-api).

### Review an incident draft

Open **Incident groups and issue drafts** under the companion's received product
trends. It uses the same UTC window and reads only while expanded. The
[incident reader](../../packages/telemetry-broker/src/product-incidents.ts) groups
retained product observations by event/component, attributed engine, classified
failure and immutable process-build metadata. Engine failures currently carry
`unclassified` rather than a guessed stack signature. Recovery observations use
the existing failure-kind inventory.

Each group separates succeeded, failed, aborted, unresolved and unknown
populations. Its observed denominator covers received source/event observations
in that cohort, not every attempted operation. Affected/observed installation
counts use reported installation identifiers; they are not person or hardware
counts. First/last problem times use producer wall clocks. Storage probes create
no product observations. Delivery coverage remains unknown, so comparing counts
alone cannot establish a release regression.

**Review issue draft** reads fresh evidence before generating text. **Copy
reviewed draft** performs another current operator read before writing to the
clipboard. A failed read hides earlier groups and drafts. Drafts include the
window, group reference, exact available process revision and its provenance,
outcome populations, denominator and uncertainty. A checkout hash does not
identify served bundle bytes. Reproduction steps and approved sanitized
attachments still need user review. These controls do not publish externally.

The [Core route](../../src-server/routes/system/telemetry-companion-routes.ts)
retains the receiver key and rechecks operator access after reading. Reports
contain no raw stack traces, prompts, filesystem paths, source or installation
identifiers. Strict contract validation rejects extra fields, unsafe build
metadata and inconsistent population counts. More than 1,000 groups fails rather
than returning a successful truncated report; the pane displays 25 groups per
page. Definitions and drafts do not grant personal-source access.

Executed coverage includes PostgreSQL-semantics grouping and overflow controls,
Core response/authority checks, and a Core→SDK→UI copy-refusal test after access
loss. This does not qualify deployed PostgreSQL, installed/native rendering or
external publishing. Private-source incident detail remains unfinished.

### Link an existing issue

In a reviewed incident draft, **Linked issues** accepts canonical GitHub issue
URLs. These are user-supplied references: Station does not check issue existence,
publish a comment, attach diagnostics or change the external issue. Other
tracker providers are not implemented by this control.

Core checks current operator access and reads the current managed companion's
product evidence before returning or adding references. Links belong to that
installation and incident group. A different installation cannot read or remove
them; a missing current group prevents listing or adding references. Removal
changes the local reference only. The receiver's public report and generated
draft do not automatically include user-supplied issue URLs.

The private `security/telemetry-incident-links.json` file keeps at most 1,000
records, eight active references per group, within a 1 MiB file bound. References
become invisible after 30 days. Expired records are physically pruned on a later
successful link-creation mutation; this is not a timed erasure guarantee.
Removal drops the issue URL immediately and keeps a minimal operation tombstone
until expiry. These records contain no incident evidence snapshot or raw event
content.

A create operation has a stable UUID. A lost-reply retry with the same UUID and
input returns its recorded state; conflicting reuse and duplicate active issue
references fail. Replaying a removed create operation cannot resurrect it while
its tombstone is retained. After the 30-day retention horizon, that recovery
record is no longer guaranteed. The pane keeps the same operation ID when
retrying an uncertain reference and refreshes current links after settlement.
No external publishing authority follows from a link or its operation receipt.

Executed tests use actual private-file writes and reopen, installation boundaries,
current-group and operator refusals, lost replies, duplicate/conflicting writes,
deleted-operation replay, expiry, capacity and corruption. The UI→SDK→Core journey
also exercises a lost reply and stable-ID retry against the real link store.
Installed rendering, timed physical erasure, other tracker integrations and
private-source incident detail remain unqualified or unfinished.

Developer → Monitoring → Activity provides five views over existing Station measurements:

| View | Source and limits |
| --- | --- |
| Activity | Live monitoring events plus bounded file history. Search and filters apply to loaded rows. The expandable session list reads canonical current session summaries independently of the event window. |
| Tool latency | Reported `station.tool.duration_ms` on filtered tool-result events. p50/p95 use measured durations only; unreported durations and outcomes remain separate. Truncated or failed history makes the result partial. |
| Usage | Existing usage receipt rollup and operator-only Station usage overview. Reported cost, estimates, currency and coverage retain their existing distinctions. |
| Context | Latest statistics for a selected session with an assigned Agent and conversation identity. Engine observations and Station estimates are labeled separately. Missing conversations or unreported measurement sources do not produce a percentage. Occupancy is not token consumption. |
| Routing | Recent consuming and serving inference receipts, using each reader's own bounds. |

**Usage across Stations** compares up to five groups for the selected period
by reported input and output tokens. Select a bar to see the counts. Open
**Tokens & costs** for every group, including rows with missing
token counts, reported costs and optional estimates. Use the arrows above the
table to page through five groups at a time. On phones each value has its own
label. **View receipts** opens individual records with separate reported costs
and published-rate estimates. Open **Rate source** for tariff and route details.
A reported amount comes from a usage record. An estimate needs token counts and
matching rates. **Show estimates** controls visibility on this device. No engine
supplies a subscription fee allocation in this view. For actual charges, check
the provider account.

Enable the **Usage views** Feature Preview in Settings to switch between
daily, model, provider and project views for this Station. The separate
**Usage by agent** preview adds the Agent grouping. Use **New view** to save
your period, measure, grouping, engine split, project filter and chart or
table choice as a tab on this device. Each person has separate tabs for each
Station, and re-pairing preserves them. While **Usage by agent** is off, saved
Agent tabs stay stored but hidden, and an open Agent tab returns to **By day**.

With **Station Fleet** enabled, open **Delegated runs** in Profile, the
Account preview’s Usage page or Monitoring → Usage. Choose **Group by** to
compare Stations, outcomes or start dates (UTC). **Runs on** filters to one
destination. Each task you can read on the connected Station counts once per
destination. For paired tasks, the sender shows the original task outcome.
Later replies stay in the conversation. **This Station** includes local
delegations and tasks received here. The view uses retained dispatch records,
so it can show a task while its destination is offline. Remote token and cost
reports stay separate from these counts.

Monitoring → Usage summarizes tokens, costs and the busiest project for the
selected period and project filter. Choose **Engine** under **Split by** to
stack the bars by engine. Token shares describe reported tokens in the selected
window. The outside-engine breakdown below the chart keeps reported costs and
Station estimates separate. Its subscription column shows a provider-reported
current plan when the engine's usage in that window can be attributed to one
signed-in saved profile. Claude Code and Codex use the account's enabled
provider allowance read. Muse Code uses its native account read. The plan
describes the account today. Recorded costs and estimates describe usage in
the selected period.

Use **Show estimates** in Monitoring → Usage or **Show estimated costs** in
Settings → This device → Chat to hide estimated amounts on this device. Engine
account activity, Profile insights, and Project Usage share this setting. Estimated amounts are marked **est.**
Reported amounts keep their original currency or unit. When the header
allowance preview is on, open the Station capsule to see the same provider
allowance readings as Usage account meters.

Developer → System → Performance polls host CPU and memory diagnostics every
five seconds while mounted. The CPU probe keeps its shared cache and sampling
interval; host memory and Station-process RSS/heap have a separate observation
time in `resources`. The chart retains up to 60 received samples during that
mounted visit, not durable historical performance. System → Services exposes
existing engine and capability readiness reasons. Developer → Logs offers
optional refresh, time bounds and structured records with scan-coverage warnings.
See the [Developer surface](../design/developer-surface.md) for implementation
owners. None of these views requires OTel export to be enabled.

### Session read model readers

Every read of the session read model (`listSessionReadModel`) declares a
caller purpose from a closed vocabulary
(`src-server/services/orchestration/session-read-model-purpose.ts`, for example
`session-list`, `sse-snapshot`, `attention` or `agent-activity`), so you can see
which consumers drive its rate (#4992). Each read records:

- `station.orchestration.session_read_model.reads`, by `purpose` and `scope`
  (`all`, or `threads` when a caller selects threads or asks for a limited list)
- `station.orchestration.session_read_model.duration` (ms), by `purpose` and
  `phase`. `total` includes the awaited adapter session sync; `build` is the
  synchronous fold that holds the main thread.
- `station.orchestration.session_read_model.threads`, by `purpose` and
  `outcome`. `considered` counts the readable threads built. The other
  outcomes say whether the event store's per-thread cache folded or counted a
  thread again or reused it: `projection_refolded`, `projection_reused`,
  `count_refreshed` and `count_reused`.

The projection and count cache keeps up to 2,048 marked threads. A wider
read holds reusable entries until it assembles its response. It refreshes
existing cache entries and fills spare slots. Other results from that
request stay request-local. Expect some refolds for a set larger than the
cache even when the event log is idle.

A purpose outside the vocabulary is recorded as `invalid`. No session, user or
thread identity is ever a dimension. Without a collector, the diagnostics
bundle's `sessionReadModel` field carries the same per-purpose totals since the
server process's first read; divide `reads` by the time since `since` for a
rate.

## Profile usage and paired people

With the [Account and usage preview](../user/settings.md#developer-tools),
open your initials and choose **Usage & insights** for Station reports or
**Access & permissions** for paired people. **My account** contains identity
and personal preferences. A saved Overview layout applies to the daily report.
Operator breakdown and multi-Station receipts keep their own scopes.

By default the [Profile page](../../src-ui/src/pages/ProfilePage.tsx) puts the current
identity next to usage on the connected Station. These are different scopes:
the identity does not make the Station-wide retained-source summary a personal total.
Lifetime counts combine saved messages with completed external-engine turns.
Daily and model breakdowns include retained file-memory messages and external-engine
observations. UTC days use saved-message timestamps and canonical provider-event
`createdAt` values, not precise consumption dates or the receipt ingestion clock. Completed external-engine turns contribute activity on their
recorded UTC day. Missing or invalid dates, missing models and unknown principal or
provider attribution remain in `unallocated`. Saved messages have no authenticated
principal or provider writer and remain unallocated in those dimensions even if
arbitrary metadata names them. Engine person attribution uses the server-stamped `turn.started`
principal; usage-event principal fields cannot override it. Current app or Agent configuration
never fills historical gaps.
The hero graph shows the last 14 UTC days rather than the last 14 populated rows,
with full date endpoints at narrow widths. The usage summary shows retained activity,
conversations, active UTC days and recorded cost. It does not divide a partial token
or cost sum by all turns to imply a measured per-turn average. Model rankings show
only recorded model identities and disclose unattributed turns; current Agent defaults
do not establish historical model-to-Agent relationships. Model and Agent rows and
details distinguish absent cost from a reported or estimated zero. Agent cost buckets
retain optional `reportedCostUsd` and `estimatedCostUsd` alongside their combined `cost`.
Paired people, the operator breakdown, peer receipts, milestones, diagnostics and
history mount when their disclosure is opened and unmount when closed. Shared
analytics queries, including milestone data, continue to follow their context
ownership. Existing authorization rules still apply to the connected Station.
Initial analytics loading or failure is local to the usage area. My access,
Paired people and Diagnostics remain available, and an open Paired people
disclosure stays open when usage recovers. Each child retains its own read and
authorization rules.

**Retry** keeps the current usage error and shows **Retrying…** while its read
is pending. If it fails again, the same Retry action remains available. After
successful keyboard recovery, focus returns to the named Station usage region
when the previous action disappeared; it does not move away from another
control or an open dialog. The open Paired people disclosure stays open.

[UsageAggregator](../../src-server/analytics/usage-aggregator.ts) rebuilds the
snapshot on an active read when the previous scan is at least a minute old.
Concurrent readers join that rebuild. Idle Stations retain the existing
30-minute startup timer. A rebuild rereads only the engine sessions whose events
changed since the previous one: each session's fold is kept in the event store
behind a `global_sequence` watermark, and deleting or rewriting a session's
events drops its fold, so the totals equal folding every retained event again.
`station.usage_projection.pass.duration` and
`station.usage_projection.rows_scanned` report each pass by mode. The Profile
page displays the scan timestamp, failed refreshes, unavailable engine reads,
and skipped message rows. **Rebuild usage** discards the kept folds and rereads
every session. Clearing the aggregate is not a history deletion;
retained transcripts and receipts rebuild it, so the profile does not offer a
permanent-reset action.

The current summary is rebuilt from retained records. Corrected or deleted facts
can decrease its counters and remove obsolete date, model and Agent buckets. Any
saved summary from before this projection is preserved separately as
`legacySummary` with `evidence: "unverified"`; it contributes nothing to current
figures. Retention therefore limits current coverage.

The shared usage fold applies each provider's token and cost scopes once while
producing record allocations. Per-call measurements use their recorded model.
Initial cumulative thread/process baselines and intervals crossing model changes
remain unallocated by model and principal. A downward cumulative token correction
cannot identify the earlier buckets to subtract from, so its corrected total is
unallocated by date, model and principal. Thread-cumulative Codex tokens survive
process restarts. Claude cost allocations use the same running-total segments as
the session total: a resumed process continues its previous total; a fresh process
or a lower cost figure starts a new segment and retains the previous spend.
These distributions are recorded observations, not an exact consumption split
or a billing statement.

`tokenReports` counts retained measurement contributions, including explicit zero.
A numeric compatibility sum without a corresponding report remains unmeasured.
Optional `reportedCostUsd` and `estimatedCostUsd` keep provider-reported amounts
and saved estimates distinct. No rescan reprices historical records. The receipt
rollup below separately carries currencies, pricing snapshots and missing-source
coverage for bounded comparisons.

A Station-agent relay identifies its saved transcript only through canonical
relay provider, one consistent recorded `agentId`, and the exact thread ID used
by its `/chat` request. Saved messages remain the primary ledger for that join;
`mirroredEngineActivity` separately discloses relay sessions and completed turns
with partial coverage because exact per-turn overlap is unavailable. A matching
conversation ID alone never excludes an unrelated external engine. Ambiguous
Station-agent overlap is held outside current totals as `ambiguousRelayActivity`,
with its activity count and any measured evidence preserved separately.

Station milestones use this current retained-source summary, not a person's
sent-message count. A cost milestone does not unlock from unreported engine or saved-assistant
cost, completed engine turns without cost, unknown exact relay overlap, skipped
message records, or a failed engine read. Message-write and enrichment notifications invalidate the projection; the next
active reader rebuilds it rather than adding replacement usage again. Replacement
retains the original timestamp, including an unknown or invalid timestamp; it
never gives an undated retained record today's date. Its
API result supplies `measurementUnavailableReason` and omits numeric progress;
the UI shows that gap instead of a budget amount or progress bar. A reported
zero cost remains a real measurement. `snapshot.projection` identifies
`retained-source-v1`; `snapshot.dayScope` identifies
`recorded-observations-utc`. These markers do not establish complete historical
coverage. The [public stats DTO](../../packages/contracts/src/usage-stats.ts)
exposes recorded-principal and recorded-provider buckets for authorized consumers.
Recorded-person breakdowns require the bound local operator boundary; a principal
is attribution, never a grant or a claim of personal lifetime totals.

| Ingress | Usage the current implementation can observe | Limits |
| --- | --- | --- |
| Claude engine | Per-turn input/output/cache tokens and provider-reported USD cost | Cost is a running total. A process that resumes its transcript continues that total; a restart without resume, or a lower figure, starts a new total that is added |
| Imported Claude transcripts | Input/output/cache tokens accumulated from assistant records | This importer supplies no provider-reported cost |
| Codex engine and imported rollouts | Session-cumulative input/output and cache-read tokens | No provider-reported cost; cumulative totals are not per-answer deltas |
| OpenCode native transport | Per-step tokens with the exact OpenCode provider and model IDs when Station sees the matching step start | A gap or missing step start leaves the served observation absent. The evidence describes OpenCode’s route and model fields, with no claim about upstream identity or tariff. |
| Imported OpenCode sessions | Per-turn input, output (reasoning included) and cache read/write tokens, summed from the turn's steps | OpenCode's own cost figure is an estimate from its price catalog, not a provider charge, so it is not imported |
| Bedrock and Ollama adapters | Tokens reported for each model call | Absent usage stays absent; cost estimates need an eligible pricing snapshot |
| Muse serve | Model-call input/output/cache figures, emitted as per-turn usage; the session's USD cost from `cumulative.cost` when Muse priced every call; context occupancy and window from `session/contextUsage` | Tokens use the wire `usage` object rather than `cumulative`; a `partial` cost is a lower bound and is not published; live 1.4.20 sent both a priced cost and the context window (1.4.18 on the probed provider sent no cost); child-work usage stays a separate projection |
| Muse stdio | Completed work and other reported lifecycle facts | Its envelope supplies no token-usage event |
| GitHub Copilot (SDK) engine (Feature Preview) | Input/output tokens of each model call, a subagent's calls included, plus cache read/write and reasoning tokens when reported, from `assistant.usage`, summed as per-turn usage | No cost figure: the SDK's `cost` is an experimental billing multiplier, not spend |
| ACP, including ACP-backed engines | Reported context occupancy/window, an engine's own context percentage, costs in the engine's own unit, and per-turn tokens from the prompt answer's `usage` for an engine recorded reporting them (Antigravity) | Occupancy is not consumed tokens; a reported cost (an ISO currency or a vendor unit such as credits) is shown in conversation statistics as reported, one total per unit, never converted to USD, and usage receipts do not include it |
| Station agent / direct model-provider chat | Saved messages and their recorded usage/estimates | Canonical relay joins use saved messages as primary; overlapping engine activity is separately disclosed |

OpenCode native step model observations are available on local usage receipts.
The v1 usage export carries its existing receipt fields.

Attached Claude transcripts retain a bounded record-to-turn ancestry map in the
persisted cursor. Older aggregation cursors recover identities from a bounded
look-behind when their active turn boundary is still available. A late
turn-duration record closes its known parent turn
without clearing a newer turn's usage. Unknown or evicted ancestry does not
close the current turn. A person prompt or a background task notice that starts
a new turn flushes any remaining usage for the previous turn. Consecutive notices
reuse a provider turn that is still waiting for content. A person prompt closes
a waiting provider turn without recording usage for it. The bounded cursor
remembers that displacement so a late duration for that turn cannot complete
it again.
The bounded per-turn conversation window retains all Claude and Muse usage
observations, including split observations already persisted before this fix.
Codex session-cumulative observations still use the latest snapshot. This
repairs [#581](https://github.com/kontourai/station/issues/581); it does not
expand the window's event or byte limits.

The viewer receipt panel partitions its cache by captured Station authority and
credential-profile filter. A lost scope hides cached rows; 401/403 pauses polling
until retry. Pagination restarts when authority changes. Current cost cards say
**Not reported** when no cost contribution exists, while measured zero stays
numeric. An empty retained history cannot certify a cost-per-message milestone.
Cache-only and total-only engine measurements count in token-reporting coverage.

In **Usage across Stations**, select the coverage status to check each Station
and provider. Unknown coverage means the source supplied no coverage details.
Reported costs and estimates describe usage. Check your provider account for charges.
Tokens used to generate summaries appear in compaction details, outside these totals.
An empty receipt page leaves the window totals intact. Use **Next receipts**
when available, even if the current page is empty. **View receipts**
appears only when the page contains receipts.

Local aggregate reads select at most 500 observations. A page selects at most 100.
Reaching the aggregate limit produces partial coverage. Paired transfer applies
replacement and deduplication before its separate 500-receipt limit, preserving
explicit dropped-material coverage instead of failing the entire peer read.

A context-only ACP observation produces no empty token receipt and does not
count as a consumed-usage report. Codex token snapshots retain one identity
across engine-process restarts. A Claude cost snapshot keeps one identity per
running total. A process started with the SDK `resume` option continues the
total its transcript saved, so its figures replace the previous process's.
A restart without resume starts a new total. A figure lower than the one it
would replace also starts a new total; a missing-transcript resume reports
`0`, for example. The session cost and the receipt rollup use the same rule.
`session.started` events recorded before this marker existed read as restarts,
so older resumed sessions can still over-report their cost. The SDK reports
no starting total, so the rule has two blind spots. A reset or a resume whose
transcript saved no total undercounts when its first figure already exceeds the
previous total. A restated total slightly below the last live figure starts a
new total and overcounts.

Durable event sequence resolves equal Station-observation timestamps,
and sparse cumulative updates preserve previously reported components.
Combined counter estimates remain unpriced when their model, price snapshot,
or inherited component evidence does not support one estimate. These receipts
are observations; their latest cumulative snapshot is not a per-day consumption
delta or an exact mixed-model allocation.

These are implementation and captured-wire/fixture boundaries, not a new live
billing reconciliation across every account and model. The scope declarations
live in [the shared usage fold](../../packages/shared/src/usage-fold.ts); the
[receipt fold](../../packages/shared/src/usage-rollup.ts) owns rollup grouping.
The Muse serve fixture replay also exercises per-answer usage visibility.

#### Usage by agent

With the **Usage by agent** Feature Preview enabled, request
`GET /api/analytics/usage-rollup?days=7&groupBy=agent` to group this Station's
receipts by the Agent recorded at turn start. When an imported observation has
no turn start, Station uses the assignment recorded by the time of observation.
Station uses its current registry name when available. Otherwise it uses the
latest Agent name recorded for included usage, then the Agent ID if no name
was recorded. A Session that starts without an assignment has no Agent until
one is recorded. Receipts without an assignment appear under **Unattributed**.
Station records an Agent rename only when a new Session starts, so if you only
continue an existing Session after renaming the Agent and then delete it, its
usage shows the earlier name.
For cumulative receipts, the retained observation determines the Agent bucket.
Rows retain reported and estimated costs separately, including their currency
and pricing snapshot buckets. The same observation window and coverage limits
apply. This grouping reads this Station only.

### Task outcomes and reviewed retail value

Usage receipts can carry separately attributed Task outcomes and optional
reviewed published-rate value. A done Task is an owner status, not an independent
quality score. Reported cost, estimates, retail value, billing and quota remain
different facts; missing evidence stays unknown. See
[bounded agent work](agent-efficiency.md#compare-usage-and-outcomes-honestly)
for capture provenance, current-authority checks and measurement limits.

### Usage with children

**Usage with children** shows input and output tokens alongside cost.
**Partial** means some usage is missing. The reason stays visible when
**Breakdown** is closed. Expand it to see this chat, its subagents and
delegated tasks, with each task’s figures and whether they count toward
the total. A measured zero stays visible. If the only cost is an estimate
and you turn off **Show estimated costs**, the total says **Estimates hidden**.

Station reads the [conversation usage tree](../reference/session-api.md#conversation-usage-tree-get-conversationsconversationidusage-tree)
and applies [these counting rules](../../packages/shared/src/thread-usage-tree.ts).

| Child | Tokens | Cost | Evidence |
| --- | --- | --- | --- |
| Station-delegated task (this Station) | Added | Added | A delegate is its own session with its own receipts |
| Station-delegated task (paired Station, named when recorded) | Not counted | Not counted | Its usage is recorded on the other Station |
| Claude Code subagent | Not counted | Already in the parent's | The SDK documents `result.usage` as main-loop only and `total_cost_usd` as covering Task subagents. A measured run matched both. A subagent's own `total_tokens` equals its last request's size, not its consumption, in recorded transcripts, so it is shown as "last request", never as tokens used |
| Codex subagent | Added | Not counted | Each child is its own thread; in the recorded collab captures the parent's cumulative total is the sum of its own calls only |
| Muse workflow subagent | Added | Not counted | In the recorded `muse serve` captures the session's cumulative figures exclude the child's usage |
| Any other engine | Not counted | Not counted | Undeclared; never guessed |

A child’s own figures remain visible even when excluded. The token total
sums input and output. The breakdown says when cached input is excluded,
when its treatment is unknown and when engines count it differently.
Station lists currencies and estimates from different price snapshots
separately. The tree covers sessions on this Station only.

Delegated tasks are found through an indexed projection of parent mentions
in `session.started` and later `session.configured` events: delegation context,
legacy `parentConversationId`, or a `parentTaskId` the request names. The
[storage migration](../../src-server/domain/migrations/016-session-parent-mentions.ts)
backfills existing events and maintains mentions in the event write transaction.
The read preserves context precedence and matching-start provenance; these
mentions describe naming, not authority to stop a child. They do not record an
exact initiating Session or a detached lifetime. For a `delegate_task` call
from Claude Code, Codex or Station's own agent, Station derives the context
from the calling session's own record. A station-control request with no
verified caller is refused, so it launches no task. A task you can't read is never named
or figured. When Station derived or attested its link to your conversation
(in hosted mode, a delegate Station couldn't attribute to a bound caller is
the Station operator's), the total is partial and says how many such tasks
there are. When the link was only a request's claim, the task is ignored, so
no one can mark your total partial by naming your conversation. The tree
refreshes every 15 seconds while the dialog is open, and stops after a 404 or
422.

**People paired with this Station** reads the existing paired-device registry
through a captured API/authority scope. Only active interactive devices with an
approved person binding contribute. Account issuer plus subject (or approved
tailnet subject) separates people; devices for the same person are grouped.
Names come from those bindings, not a guessed user-directory alias. The detail
shows their approved devices and last authenticated request, when recorded.
An open primary event stream is shown as connected; absence of a reported stream
is not a claim that every client is offline. A failed registry read hides cached
profiles. HTTP 401/403 pauses registry polling to avoid consuming the auth-failure
rate limit; an explicit retry can reauthorize it. This surface grants no access and shares no personal usage statistics.

### Operator view of this instance

Open **Profile → Operator breakdown** or, in the device preview,
**Usage & insights → Breakdown**.
The bars compare messages and completed turns for the first five groups in
the current order. Select a bar for reported input and output tokens. Open
**Tokens & costs** to page through all matching groups. Filtering leaves the
totals above the chart unchanged. The authorized local operator can inspect usage by engine or
provider, model, person/principal, and UTC day. **Unknown / unallocated** keeps
missing attribution visible. Identity comes from server-stamped events; saved
message metadata cannot certify a person. Corrections and deletions change
current totals. Ambiguous relay activity is shown separately and excluded from
those totals. A measured zero stays visible. A dash marks a missing measurement.
If a group has only a message count, the table explains the gap once for that
group. Reported costs and estimates stay separate. Model details show the
available input and output rates per 1K tokens separately from recorded cost.

The instance read requires the runtime-bound home-possession local operator and
is unavailable on hosted deployments or tenant workers. Ordinary analytics and
rescan responses omit the person breakdown. The SDK partitions its cache by
Station and captured authority; an access error hides cached results, and
401/403 pauses polling until retry. The view queries no peer Station.

Measurements currently come from retained conversation history and
orchestration events. Native direct invocations, inference served for peers,
voice/realtime, embeddings, and provider activity outside recorded sessions are
not independently metered here. Their existing lifecycle/routing receipts do not
contain durable token/cost measurements. Fleet-routed measurements saved in a
conversation are counted through that conversation once. Do not add serving and
consumer observations together without shared call correlation. Context
occupancy is not consumed tokens, and some harnesses report activity without
usage. The overview's **Coverage & sources** explains these boundaries;
missing measurements are not zero. Fixture/source verification does not prove a
live provider invoice, every plan, or historical usage recovery.

The Profile page keeps receipts, milestones, diagnostics, and detailed activity
history in expandable sections. **About these totals** explains the summary
without repeating it above every chart. Main usage refresh failures remain visible; each expanded section shows its own
access or read failure.

## Quick Start

The local stack is the [developer profile](../../deployment/telemetry/README.md#developer-profile)
of the private telemetry deployment: the same pinned Collector, Prometheus,
Tempo and Grafana, without the product receiver. Create its two private
credential files as that section describes, then:

```bash
export TELEMETRY_PRIVATE_DIR="$HOME/.station-telemetry-dev"
docker compose -f deployment/telemetry/compose.diagnostics.yaml \
  -f deployment/telemetry/compose.dev.yaml up -d
```

| Service    | URL                        | Credentials     |
|------------|----------------------------|-----------------|
| Grafana    | http://127.0.0.1:44484     | `telemetry-admin` and the `grafana-password` file |
| Prometheus | http://127.0.0.1:44483     | —               |
| Collector  | http://127.0.0.1:44482     | OTLP HTTP, `x-api-key` from the `otel-key` file |

Grafana provisions `deployment/telemetry/dashboards/station.json`; traces are
in its Tempo data source. No manual import is needed.

## Environment Variables

| Variable                    | Required | Default     | Description                                      |
|-----------------------------|----------|-------------|--------------------------------------------------|
| `OTEL_EXPORTER_OTLP_ENDPOINT` | No | — | OTLP HTTP base endpoint when no saved collector address exists. Without either address, or under a [managed policy](managed-policy.md#capability-switches) with `limits.telemetry: false`, no OTel SDK initializes; local monitoring remains available. |
| `OTEL_SERVICE_NAME` | No | `station` | OTel service name. |
| `STATION_OTEL_API_KEY` | No | — | Optional `x-api-key` header for OTel export. This is not the product-usage key. |
| `STATION_TELEMETRY_API_KEY` | No | — | Legacy alias for the OTel key; a nonempty canonical key wins. |
| `STATION_EVENT_LOG_RETENTION_DAYS` | No | `30` | UTC daily monitoring files retained on disk. |
| `STATION_EVENT_LOG_MAX_BYTES` | No | `268435456` | Maximum retained monitoring-event bytes; the active UTC day's file is protected. |

Operator Full observations use separate `STATION_PRODUCT_TELEMETRY_*` variables and
disclosure authority; see [usage telemetry](../reference/usage-telemetry.md).
Legacy names remain supported until a separate release decision. Bootstrap
notices name aliases or conflicts without printing key material.

Settings → Telemetry distinguishes exporter initialization, metric and trace
callback acceptance/failure, and explicit connection checks. An OTLP check sends
empty trace and metric requests and establishes only collector HTTP acceptance.
The response marks downstream delivery unverified; stored metrics, trace
queries and dashboards need their own runtime qualification. Status and
connection results describe the current Station process.

To enable telemetry against the local stack:

```bash
export OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:44482
export STATION_OTEL_API_KEY="$(cat "$HOME/.station-telemetry-dev/otel-key")"
export OTEL_SERVICE_NAME=station
```

<a id="resource-attributes-and-a-breaking-rename-station2484"></a>

## Resource Attributes, and a Breaking Rename (archive#2484)

Station supplies these two resource attributes:

| Attribute | Value |
| --- | --- |
| `service.installation.id` | SHA-256 of a random UUID created once per install and stored at `STATION_HOME/config/otel-installation-id`. Stable for that install, independent of the machine. |
| `os.type` | Platform name. |

**`user.anonymous_id` is removed.** It was `sha256(hostname:username)` truncated to 48 bits — a deterministic function of the OS username, so anyone holding the value and a candidate list of hostname/username pairs could confirm a match. The name claimed a property the value did not have.

If you have dashboards, alerts, saved queries, or cardinality groupings keyed on `user.anonymous_id`, **they will stop receiving it** and must move to `service.installation.id`. The values are unrelated — the new one is random, so historical series cannot be joined to new ones. Treat it as a new dimension rather than a rename in your backend.

It remains a stable **pseudonymous** installation identifier: consistent within your collector, so per-install grouping still works. It is not "anonymous" in a sense implying unlinkability inside a store that also holds other data about that install.

Besides these two, a payload's resource carries `service.name` (from
`OTEL_SERVICE_NAME`), the SDK's own `telemetry.sdk.language`,
`telemetry.sdk.name` and `telemetry.sdk.version`, and whatever you name yourself
in `OTEL_RESOURCE_ATTRIBUTES`. Station does not add the computer's name, the
login name or the command line. It names its resource detectors itself, so
`OTEL_NODE_RESOURCE_DETECTORS` has no effect; to add a field, put it in
`OTEL_RESOURCE_ATTRIBUTES`. The
[resource field test](../../src-server/__tests__/telemetry-resource-fields.test.ts)
reads the complete list from what the real SDK sends to a loopback collector.
Collectors and dashboards that group by `host.name` or a `process.*` field no
longer receive it from Station.

### What a request record says

A trace is made of request records. Each says which kind of request it was, how
it ended and how long it took, and nothing else about it. Station builds this
list itself before a record leaves, so every collector gets the same:

| Record | What it carries |
| --- | --- |
| A request to Station | Method, status and the route pattern, such as `GET /api/projects/:slug/files`. An address Station does not have carries the method only. |
| A request Station sends | Method, status, and the host and port it went to. For an AWS call, the service and operation names. |
| A chat turn | The Agent's name, the names of the tools it called, and token counts. |
| An error | Its kind, such as `TypeError`, not its text. |
| A step the Agent framework records itself | The framework's name, how it ended and the kind of an error. |

The path as it was called, its query, the caller's address, the name Station was
called by and the browser's name are not sent. Agent and tool names are names you
or a plugin chose, so choose them knowing they are sent. The
[request record test](../../src-server/__tests__/telemetry-span-privacy.test.ts)
sends requests with made-up private values and reads what arrives;
[the list itself](../../src-server/telemetry-request-records.ts) names what is
kept.

Measurements are separate. They carry the labels their call sites give them, and
some of those are names: Agent, tool, tool server, skill, plugin and model. They
count what is used. A Project's name is not among them.

## Local Event History and Retention

Station writes queryable monitoring events as daily NDJSON files under
`<STATION_HOME>/monitoring`. Retention removes closed-day files older than 30
days, then removes the oldest closed-day files to reduce retained history
toward a 256 MiB budget. The active UTC day's file is protected, so the byte
setting is not a hard cap on all monitoring data. Invalid environment values fall back to these
defaults.

These files are operational telemetry, not the canonical orchestration event
store. To preserve a longer audit or diagnostic window, copy the NDJSON files
to an export directory before they leave the configured retention window. Files
that do not use Station's `events-YYYY-MM-DD.ndjson` naming scheme are excluded
from automatic retention.

<a id="a-counter-is-not-a-local-read-path-station1686"></a>

## Local evidence and the historical migration shadow

Without an OTel SDK, metric instruments **discard their writes**. Configured
startup registers providers before creating instruments; an instrument created
by a different entry point before registration can still bind to a no-op meter.
Such discarded observations are not recoverable after the fact. That is fine
for a rate you would only ever read on a dashboard, and it
is *not* fine for a counter some gate is supposed to read as evidence: an
instrument that throws its writes away produces exactly the same silence as a
subsystem that agreed with everything, and the reader cannot tell them apart.

If a metric is load-bearing for a decision, it needs a local record as well.
Station's own server logs are one instance of this: `station.logs.read` counts
read-path *queries*, but the durable local record is the NDJSON store itself
(`<STATION_HOME>/logs/server/`) plus its self-read path — `GET
/api/diagnostics/logs` and the `read_logs` MCP tool (archive#1896; see
[docs/reference/config.md#logging](../reference/config.md#logging)) — so the logs
this section's own counters describe are themselves locally readable, not just
counted.

The worked example is the project-resource migration shadow
(archive#1501): alongside `station.project_resource.shadow_comparisons`
it aggregates comparison counts by dimension in a per-home
record at `<STATION_HOME>/project-resource-shadow.json`
(`src-server/services/projects/project-resource-shadow-record.ts`). Read it
with:

```bash
npm run project-shadow:report              # rendered summary
npm run project-shadow:report -- --json    # machine-readable
npm run project-shadow:report -- --gate    # requires intact coverage with no
                                         # divergence or tripwire outcomes
```

The record's shape is what makes it honest: an outcome that has never been
observed is **absent**, never a zero row, and a home with no record at all
answers `NOT OBSERVED` for every question rather than `0`. "The observer ran
and saw agreement" and "the observer never ran" are different answers.

**What a passing `--gate` does not prove (archive#1775).** The gate states its
own limits: it prints a `WHAT THIS PASS DOES NOT PROVE` block alongside a
passing verdict, and `--json` carries the same strings as `gateLimits`. Read
them there rather than here — one of the two is *derived from the record* (the
seams actually observed), so a copy in this document would go stale exactly
when it mattered, and a second, differently-worded copy is how a limit quietly
stops matching the thing it limits.

The short version, for orientation only: coverage is a statement about a
*home's history*, not about the resolver currently on disk. The current runtime already wires `createProjectSessionDirectoryResolver`
and uses it after the legacy shadow comparison. The old one-way-flip discussion
is migration history, not an instruction to perform another cutover. This
record still does not identify the resolver revision that produced each count;
a recovered record is a qualified floor and does not pass the gate.

The write is deliberately `tear-safe` rather than fsync-durable: it happens
on the resolution path. It keeps the same-directory temp file, atomic rename
and retained `.previous`, and omits the fsyncs. Earlier notes reported about
15 ms with fsync and 0.4 ms without; this audit did not repeat those measurements.

Be precise about what that gives up, because an earlier version of this
paragraph was wrong. `rename()` is atomic for concurrent readers either way,
so no reader ever sees a half-written file. What fsync bought was
data-before-metadata ordering across a **power loss**: without it a filesystem
that commits the rename before the temp file's data leaves a primary that
exists and is garbage — not an undercount, but the loss of every accumulated
observation, and (because the writer correctly refuses to overwrite a record
it cannot read) a home that would never record another one.

`tear-safe` is therefore only honest because the reader **recovers**: a
primary that is present but unusable falls back to the retained `.previous`,
exactly as a missing one already did, and the resulting report is marked
`RECOVERED` with its counts declared a floor rather than being passed off as
intact. The residual is losing the observations written since the last
rotation — that much *is* the undercount direction the record already
discloses for cross-process writes. A future-versioned primary deliberately
does **not** recover: it is intact, not corrupt, and falling back would let an
older Station overwrite a newer one's history.

## Stack Architecture

```
Station server
  └─ OTel SDK (src-server/telemetry.ts)
       ├─ Traces  → OTLP HTTP /v1/traces  → Collector → Tempo → Grafana
       └─ Metrics → OTLP HTTP /v1/metrics → Collector → Prometheus → Grafana
```

`src-server/index.ts` imports `src-server/telemetry.ts` before runtime/instrument
modules. Provider registration runs before the initializer's first await;
installation identity and export readiness remain asynchronous. A failure
warns and Station continues. Alternate entry points must preserve registration
before instrument creation. The configured SDK includes:
- `HttpInstrumentation` — auto-instruments HTTP requests, rewriting long hexadecimal, colon-bearing, and encoded-colon path segments to `:id` (not every route parameter). Scheduler job paths use `:target` and omit query values in trace URL attributes, so job names do not become span names or URL attributes.
- `AwsInstrumentation` — auto-instruments AWS SDK calls
- A `PeriodicExportingMetricReader` with a 30-second export interval and delta temporality
- No SDK log exporter: Station's durable logger remains a separate local path.
  `OTEL_LOGS_EXPORTER` does not implicitly add an unreviewed export signal.

## Metrics reference

These are the instruments covered by this guide. The generated
[declaration catalog](../reference/metrics.md) lists every instrument declared
in [the definitions](../../src-server/telemetry/metrics.ts); it does not prove
that an instrument records or exports observations. Follow the
recording owners below. Attribute sets are unions across current callers; not
every observation carries every attribute. Several families mix route and
domain operations, so their totals are not counts of one business action.

<a id="counters"></a>
<a id="chat--tokens"></a>

### Counters with recording calls

| Instrument | What the current callers record | Attributes |
| --- | --- | --- |
| `station.chat.requests` | Primary-chat finalization plus separate invocation requests; these are different populations | `agent`, `plugin`, or `op` |
| `station.tokens.input`, `station.tokens.output` | Reported usage at primary-chat finalization; missing values are omitted | `agent`, `plugin` |
| `station.tool.calls` | Tool-call chunks seen by `MetadataHandler`; external-engine bridge calls do not increment this counter | `tool` when reported, `plugin` |
| `station.chat.errors` | Outer chat-route failures; not every streaming failure | `agent`, `plugin` |
| `station.cost.estimated` | Positive primary-chat estimates with supported pricing; not total provider spending | `agent`, `plugin` |
| <a id="plugins"></a>`station.plugin.installs`, `station.plugin.uninstalls`, `station.plugin.updates`, `station.plugin.settings_updates` | Their plugin lifecycle/settings operations | `plugin` |
| <a id="crud-operations"></a>`station.agent.operations` | Agent route and service operations | `op` or `operation`, sometimes `agent` |
| `station.project.operations` | Project route and service operations | `op` or `operation`, sometimes `outcome`, `source` |
| `station.tool.definitions.operations` | Tool-definition management, separate from tool execution | `op` |
| <a id="providers--infrastructure"></a>`station.provider.operations` | Provider management and adapter outcomes | `op` or `operation`, plus `type`, `provider`, `reason`, `model_options`, `outcome`, `status` where supplied |
| `station.notification.operations` | Notification service/route operations | `op` |
| `station.notification.agent_operations` | Agent notification admission outcomes; no content or Session identity | `result`, `urgency` |
| `station.notification.retention_pruned` | Settled records [retention](../reference/config.md#notification-retention) removed from `notifications.json`; `station.notification.operations` counts `op=tombstone-hit` when a removed record's dedupe tag is scheduled again and nothing is delivered | `status`: `expired`, `actioned`, `dismissed` |
| `station.setup_requirement.probe_outcomes` | Setup-requirement probe reads behind the attention item (memoized reuses are not counted). A failure is logged once per distinct error and once on recovery; this counter keeps every read | `outcome`: `ready`, `blocked`, `failed` |
| `station.file_mutation_lock.orphan_temporaries` | Orphaned `*.mutation.<uuid>.tmp` lock temporaries the startup sweep found | `outcome`: `removed`, `retained_live`, `failed` |
| `station.scheduler.job.runs` | Confirmed built-in executions whose terminal receipt this process applied | `source=built-in`, `status=success\|error` |
| `station.scheduler.management.operations` | Create, edit, enable, disable, delete, and manual-run requests that reached route dispatch | `op` |
| `station.recovery.admission_refused` | Automatic recovery attempts refused while credential readiness is unreadable or indeterminate; one observation per refused attempt, not per account | `reason`: `scan-unavailable` or `reconciliation-indeterminate` |
| `station.scheduler.concurrency.deferrals` | Invocation-capacity lifecycle outcomes | `reason`, `disposition` |
| `station.mcp.lifecycle` | MCP connection lifecycle observations | `event`, `server` |
| `station.mcp.negotiation.total` | Negotiation outcomes | `era`, `protocol_version`, `fallback`, `extensions`, `outcome`, and failure-only `error_class` |
| `station.knowledge.operations` | Knowledge operations, including derived-index unavailability | `op` |
| `station.feedback.operations` | Feedback route/service and context operations | `op` or `operation`, plus `rating`, `agent`, `reinforceCount`, `avoidCount`, `durationMs` where supplied |
| `station.approval.operations` | Approval registry operations | `operation` |
| `station.terminal.operations` | Terminal service operations | `operation` |
| `station.acp.operations` | ACP connection configuration create/update/delete, not the full lifecycle of engines connected through ACP | `op` |
| `station.voice.operations` | Voice Session and route operations | `op` |
| `station.template.operations` | Template listing/application | `op` |
| `station.conversation.operations` | Conversation operations | `operation`, with `source`, `outcome`, `agent`, `format` where supplied |
| `station.coding.operations` | Coding file/search/Git/execution operations | `operation` |
| `station.auth.operations` | Auth status, renewal and user search operations | `operation` |
| `station.filetree.operations` | Filesystem route and file-tree/preview service operations | `op` or `operation`, sometimes `outcome` |
| `station.registry.operations` | Registry operations | `operation`, with `outcome`, `source`, `item` where supplied |
| <a id="skills"></a>`station.skill.discoveries` | Discovery passes; the discovered count is an attribute | `count`, `scope` (`project` or `global`) |
| `station.skill.activations` | `activate_skill` tool calls, including failed reads; not proof an Agent executed a skill | `skill` |
| <a id="other"></a>`station.analytics.operations` | Analytics route operations | `op` |
| `station.bedrock.operations` | Model catalog and Bedrock operations | `op` |
| `station.config.operations` | Config and connection operations | `op`, sometimes `id` |
| `station.sse.operations` | Event-stream connection operations | `op` |
| `station.insight.operations` | Insights queries | `op` |
| `station.system.operations` | System status/update/resource-posture operations | `op` |
| `station.uicommand.operations` | UI command operations | `op` |

The built-in execution owner records one outcome and one duration for each
confirmed settlement. A manual run reaches that owner through the route and
the scheduler service. Refusals before invocation, indeterminate outcomes,
recovery reconciliation, and third-party scheduler providers do not create
execution observations. The management counter records request dispatch even
when the operation fails. The dashboard filters the execution counter and
duration by `source="built-in"` to exclude historical mixed series.

For the separate concurrency lifecycle, `waiting` adds a parked retry and
`admitted`/`stopped` remove it. `released` and `indeterminate` describe first
attempts, not parked depth. Within one process lifetime, parked depth is
`waiting - admitted - stopped`. An ungraceful exit can leave unmatched waits;
reset/rebase the calculation at restart. `indeterminate` deliberately has no
`job.deferred` SSE counterpart: an uncertain release must not be announced as
a confirmed deferral.

<a id="histograms"></a>

### Histograms with recording calls

| Instrument | What is measured | Attributes | Unit |
| --- | --- | --- | --- |
| `station.chat.duration` | Primary-chat duration | `agent`, `plugin` | ms |
| `station.tool.duration` | Matched call/result elapsed time from MetadataHandler **and** the external-engine bridge | `tool` when reported, `plugin` | ms |
| `station.scheduler.job.duration` | Elapsed time of the same confirmed built-in executions as the run counter | `source`, `status` | ms |
| `station.approval.duration` | Explicit registry settlement time | `action` | ms |
| `station.skill.activation.duration` | `activate_skill` call duration, including failed reads | `skill` | ms |
| `station.mcp.negotiation.duration` | Negotiation plus discovery duration | Negotiation attributes above | ms |
| `station.runtime.event_loop_lag` | How late a 10-second runtime timer woke | None | ms |
| `station.json_store.write_bytes` | Bytes one durable JSON store write puts on disk. Only stores that name themselves record (currently the notification feeds and the notification dedupe tombstones); `previous` is the retained prior copy each durable write also rewrites | `store`: `notifications`, `notification-tombstones`, `principal-notifications`; `artifact`: `primary`, `previous` | By |

The exported lag metric samples the wake of the 10-second reporting timer and
requires an OTel endpoint. Independently of OTel, Node's native event-loop
delay histogram samples at a nominal 100 ms cadence and resets at each
10-second report. A window with a sampled maximum of one second or more writes
an `Event loop stalled` warning to the server log (`<STATION_HOME>/logs/server/`).
The warning carries `sampleResolutionMs` and the histogram's `maxDelayMs` and
`p99DelayMs`, rounded to milliseconds. These values describe intervals between
samples. Even when idle, intervals are typically around the sample cadence.
Compared with 20 ms sampling, 100 ms sampling reduces idle timer wakeups and
uses fewer observations per window. A block slightly shorter than one second
can trigger a warning because its sample includes time before the block. Sample
timing and window resets can also leave a block unreported.

The warning also shows what the process did during `elapsedMs`:
`cpuUserMs`, `cpuSystemMs`, `majorPageFaults`, and `gcCount`, `gcTotalMs`,
`gcMaxMs`, with `rssMb` and `heapUsedMb` at the end of the window. Read them as
leads. CPU time is the whole process's, across all of its threads, not only
the event loop. GC totals are main-thread pause time, so a GC total near the
stall points at garbage collection. On Linux and macOS, many major page faults
mean the process waited on pages read from disk (swap, or evicted code and
mapped files); on Windows the count includes soft faults too. Little
CPU time and few faults point at a call that blocked without computing, or at a
host that ran other work. The warning is written about 250 ms after the window
ends, so it includes GC pauses that Node reports late.

`topContributors` lists up to five instrumented subsystems in descending
order of synchronous wall time during the window. Nested timers credit their
recorded work to the inner subsystem. SQLite calls longer than 5 ms are
grouped by code location and operation with no SQL or parameter values in
the warning. These totals can include blocking I/O and cover only instrumented
code.

The cost counter has USD semantics in its producer but no declared instrument
unit. Token counters likewise have no explicit unit property.

<a id="observable-gauges"></a>

### Gauges and unavailable series

`registerObservableGauges` registers callbacks polled during export. Current
runtime wiring supplies these map sizes:

| Instrument | Current meaning |
| --- | --- |
| `station.agents.active` | Loaded entries in `activeAgents`, not currently executing turns |
| `station.mcp.connections` | Entries in `mcpConnectionStatus`, including failed entries, not only healthy connections |
| `station.workload.scope_cleanup.backlog` | Workload scopes whose cleanup failed and has not settled, by `state` (`pending`, `abandoned`); registered by the Linux workload launcher, not `registerObservableGauges` |

`station.tokens.context` is declared, but this audit found no current
production recording call for it in the repository.
`station.layout.operations` and `station.voice.duration` have no current
declaration. The dashboard omits these unavailable series and declared
instruments with no recording calls, such as prompt operations and context
tokens. Historical retained series do not establish a current producer.

<a id="token-field-fallback-pattern"></a>

### Token values and missing observations

The primary-chat finalizer accepts both usage field shapes through nullish
fallback: `promptTokens ?? inputTokens` and `completionTokens ?? outputTokens`.
It records only defined values, preserving a measured zero and leaving missing
usage absent. Do not replace this with `|| ... || 0`, which turns missing
observations into a zero and can override a reported zero. Field spelling is
not a universal way to identify the provider.

### Cost tracking

The primary-chat finalizer is the current producer of the cost counter.
`findModelPricing` resolves supported Bedrock pricing. `estimateCost` is absent
if no components are reported, or any reported token/cache component lacks a
valid count or rate. An estimate covers only reported components; input-only
usage can be priced even when output usage is missing. A valid zero estimate can be retained locally
without a positive counter increment. This is neither an all-engine billing
ledger nor proof of a provider invoice.

See [chat finalization](../../src-server/routes/chat/chat-lifecycle.ts) and
[pricing](../../src-server/utils/pricing.ts) for the actual conditions.

## Grafana Dashboard

The [dashboard](../../deployment/telemetry/dashboards/station.json) states each
panel's population in its description. The pinned Collector exports the
histograms with `_milliseconds_bucket` and Prometheus counters with
`_total`. Quantiles aggregate rates by `le` and any retained grouping labels
before calculating the quantile.

- Primary Chat panels select finalizations using the `agent` attribute.
  Invocation routes produce separate `op` observations. Chat Route Errors
  counts the outer route catch. Stream failures after the response opens
  belong to the span status and do not all reach that catch.
- Agent, Project and Provider panels split the `op` and `operation` families.
  Notifications and Knowledge group by `op`. Overlapping route and service
  observations can describe one operation.
- Confirmed built-in scheduler executions and duration use the new source
  label. Scheduler Management Requests uses the separate request counter.
- Loaded Agents and Tracked MCP Server Entries show their respective map
  cardinalities. The tool-call count covers MetadataHandler chunks. Tool
  duration also includes matching external-engine call/result pairs.
- Cost is a partial primary-chat estimate. Missing observations stay absent,
  including for Chat Route Errors. An empty error series cannot prove an
  error-free window.

The Compose profile pins the Collector, Prometheus, Tempo, Grafana and
PostgreSQL images by digest. See the [profile README](../../deployment/telemetry/README.md)
for private credential files, loopback ports, and operator-selected sources.
The dashboard is a diagnostic view for private operators.

## Distributed Traces (Tempo)

Traces are exported via OTLP to the Collector, which projects their attributes
and forwards them to Tempo over OTLP HTTP on the internal diagnostics network.

Open Grafana's **Explore** view, choose the **Tempo** data source and search for
service `station` (or the value of `OTEL_SERVICE_NAME`). The Collector renames
spans to `station.operation` and keeps only the attributes listed in the
[telemetry profile](../../deployment/telemetry/README.md#diagnostic-semantics-and-retention).

The primary-chat stream creates a `station.chat` span with `startSpan`.
That call neither forces it to be a root span nor makes it the active context.
`MetadataHandler` adds tool events only when its monitoring emitter/context
exist and an active span is available; the code does not establish that every
such event belongs to the new chat span. Other engines have their own paths.
The stream owner settles its span once after finalization. A thrown stream or
finalization error is recorded as ERROR, with the kind of error on the source
span. A terminal stream reason of `error` is also ERROR. A normally drained
invocation is OK. Confirmed client cancellation and
requests that never enter the agent remain unset. The Collector's trace
projection keeps the status code and strips exception events and messages.

The conditional event write looks like this:

```ts
trace.getActiveSpan()?.addEvent('tool-call', {
  ...(chunk.toolName ? { 'tool.name': chunk.toolName } : {}),
});
```

The `tracer` export from `src-server/telemetry/metrics.ts` can create custom
spans. Parenting depends on an active or explicitly supplied parent context;
this example does not activate a new context:

```ts
import { tracer } from '../telemetry/metrics.js';

const span = tracer.startSpan('my-operation');
// ... work ...
span.end();
```

## Adding New Metrics

Follow the pattern used in `MetadataHandler` (`src-server/runtime/streaming/handlers/MetadataHandler.ts`):

**1. Define the instrument in `src-server/telemetry/metrics.ts`:**

```ts
export const myCounter = meter.createCounter('station.my.counter', {
  description: 'What this counts',
});
```

**2. Import and record in your handler:**

```ts
import { myCounter } from '../../../telemetry/metrics.js';

myCounter.add(1, { label: 'value' });
```

**3. Add a Grafana panel** by editing `deployment/telemetry/dashboards/station.json`. The provisioned dashboard is read-only in Grafana; copy edited JSON back to the file to persist it.

Define the observation and its owning caller before choosing a metric name.
Test that caller with a registered in-memory meter, including missing-data and
failure cases. Match the panel's labels and aggregation to those observations;
a declaration or a mocked factory argument does not establish collection.

`MetadataHandler` omits an unreported tool name instead of inventing `unknown`,
adds the plugin attribute, and stores a start only when a call ID exists. On a
matching result it records elapsed time and consumes that entry. The resolved
name/duration also travel into the local result event. Follow the
[handler](../../src-server/runtime/streaming/handlers/MetadataHandler.ts) and its
caller instead of copying a partial snippet that changes those conditions.

The optional SDK shutdown joins Station's shared 1.5-second network-teardown
budget. Configured exporters can flush during that budget. Expiry fences their
credentials and probes immediately, even if SDK shutdown is still pending;
later callbacks cannot record an accepted delivery. It is best effort; process
exit or that deadline is not proof of collector delivery.

## Application-Level Monitoring (MonitoringEmitter)

Beyond OTel infrastructure metrics, Station tracks GenAI-specific events through the `MonitoringEmitter` class. This is a separate system from OTel — it captures structured events about agent conversations, tool calls, and health checks.

### Architecture

```
Station-agent stream / OrchestrationMonitoringBridge
  └─ MonitoringEmitter (src-server/monitoring/emitter.ts)
       ├─ EventEmitter (SSE fan-out to /monitoring/events)
       └─ Best-effort asynchronous persistence (events-YYYY-MM-DD.ndjson)
```

Station-agent streams feed the emitter through their streaming pipeline.
External canonical engine events are projected by
[OrchestrationMonitoringBridge](../../src-server/services/orchestration/orchestration-monitoring-bridge.ts),
which excludes Station-agent to avoid a duplicate projection. The bridge does
not own lifetime usage accounting; that has its own canonical usage fold. On an
external engine's agent-complete span, token usage is that turn's own figure
only for a provider declared `per-turn` in
[usage semantics](../../packages/shared/src/usage-semantics.ts), summed across
the turn's frames. A session-cumulative provider (Codex) or an undeclared one
leaves the span's usage absent, because its frames are session totals, not that
turn's usage. Spans written before this change can carry a Codex session total.
The bridge writes one `execute_tool` start per open tool call id: an engine
that re-publishes `tool.started` as a call's title, kind or input changes (ACP)
does not add start rows. The start row records the input known at first sight.
When a later `tool.started` reports a different input (OpenCode first reports
`{}`; Grok backfills fields into a partial input), the end row carries the
latest in `gen_ai.tool.call.arguments`. Claude is the exception: its
`task_started` re-publishes a started Agent call with a task descriptor, which
is not the tool's input, so a known Claude input is kept. Both rows use the
name the call started under, so Insights counts a call and its outcome under
one tool; a later retitle (OpenCode's description, such as "List files") is not
a tool name. A call first reported with no name keeps its id on the start row.

The emitter redacts content, emits the live event, and tracks an asynchronous
persistence promise. Persistence rejection is contained; `flush()` waits for
pending attempts but does not turn a failed write into durable evidence. The
event log serializes appends and writes each line with one append call; a line
torn by a writer that died mid-write is left as one malformed line, which reads
skip with one warning per file per query. This is operational history, not an
execution receipt or the canonical EventStore.

### Event Schema

Station's flat [event schema](../../src-server/monitoring/schema.ts) uses
OTel-style GenAI names and Station-specific fields. The record is not an OTLP
span encoding. [Shared key constants](../../src-shared/monitoring-keys.ts)
keep producers and readers on the same spelling.

Typed event fields (stored or imported rows can still be incomplete):

| Attribute | Type | Description |
|-----------|------|-------------|
| `timestamp` | string | ISO-8601 |
| `timestamp.ms` | number | Epoch ms for sorting |
| `trace.id` | optional string | Groups related events when reported; absence is not an empty identifier |
| `gen_ai.operation.name` | string | Schema permits `chat`, `invoke_agent`, `execute_tool`, `embeddings`, and `text_completion` |
| `span.kind` | string | `start`, `end`, `event`, `log` |

GenAI attributes (set per operation type):

| Attribute | Set On | Description |
|-----------|--------|-------------|
| `gen_ai.request.model` | agent start/end | Model ID |
| `gen_ai.conversation.id` | when reported | Optional Conversation ID |
| `gen_ai.usage.input_tokens` | agent complete | That turn's input token count; absent when not reported or not attributable to the turn |
| `gen_ai.usage.output_tokens` | agent complete | That turn's output token count; absent when not reported or not attributable to the turn |
| `gen_ai.tool.name` | tool call/result | Tool name. **Omitted when the producer reported none** (archive#3073) — absence is absence, never a tool named `unknown`. Events written before that change carry the literal string, so the two eras stay distinguishable; `/api/insights` buckets the omitted case as `(unnamed)`. |
| `gen_ai.provider.name` | tool call/result | The engine that ran the tool (archive#3074): `station` for Station's own runtime, the dispatch provider for external engines. Absent on events written before that change, so any engine grouping must handle a pre-change window rather than fill it with a fallback. |
| `gen_ai.request.model` | tool call/result | Session-configured model at dispatch — not observed per call. |
| `station.tool.duration_ms` | tool result | Elapsed milliseconds from call to result, rounded (archive#3077). Recorded on the EVENT because the OTel histogram is a no-op unless an exporter endpoint is configured. Absent when the matching call was never seen. |
| `gen_ai.tool.call.id` | tool call/result | Unique call ID |

Station extensions:

| Attribute | Description |
|-----------|-------------|
| `station.agent.slug` | Agent identifier. **Omitted when the session reported none** (archive#3082) — absence is absence, never an agent named `unknown`. Events written before that change carry the literal, so the eras stay distinguishable; `/api/insights` buckets the omitted case as `(unnamed)`. |
| `station.agent.steps` | Steps taken in agent loop |
| `station.input.chars` | Input character count |
| `station.output.chars` | Output character count |
| `station.user.id` | User identifier. Omitted when the session reported none (archive#3082), same discipline as the agent slug. |
| `station.reasoning.text` | Extended thinking content |
| `station.telemetry.producer` | The telemetry producer token that delivered an ingested row. Absent on rows Station wrote itself or a paired credential sent. |
| `station.telemetry.producer_owner` | The principal who created that token. A producer row is readable only by this principal, whatever session id the producer reported, and stays so after the token is revoked. Set from the admitted token, never from the body. |

### Emitter Methods

| Method | When | Key Data |
|--------|------|----------|
| `emitAgentStart` | Chat request begins | slug, model, input |
| `emitAgentComplete` | Chat request ends | tokens, steps, finish reason |
| `emitToolCall` | Tool execution starts | tool name, arguments |
| `emitToolResult` | Tool execution ends | tool name, result; input that changed after the start row |
| `emitReasoning` | Extended thinking | reasoning text |
| `emitHealth` | Health check | healthy, checks, integrations |
| `emitRaw` | Custom events | any MonitoringEvent |

### External telemetry producers

Programs outside Station can add rows to this history through the
[telemetry ingest routes](../reference/api.md#telemetry-ingest). Flow Agents'
Codex and Claude Code telemetry hooks are the first such producer. The
contract a producer implements:

1. **Credential.** The operator creates a token for it:
   `station telemetry producers create <name> --token-file=<path>`. The file
   holds one `sti_…` token and has mode `0600`. Station keeps only its hash.
2. **Configuration.** The producer is given the full URL of the ingest route,
   for example `http://127.0.0.1:3141/v1/agent-events` on this machine, or
   `https://<serve-host>/v1/agent-events` (the Tailscale Serve HTTPS address) in
   front of the UI port for a remote producer, and the token file's path. It
   does not guess Station's port.
3. **Request.** One event per `POST`, with `Authorization: Bearer <token>`,
   `Content-Type: application/json`, and the event JSON as the body
   (`schema_version` `0.x`; see the reference for required fields).
4. **Responses.** `2xx`: accepted. `400`: the event does not match the schema;
   resending it will not help. `401`: no token, or an unknown or revoked one.
   `403`: the token expired (`telemetry_producer_expired`) or the sender is not
   on this machine and the token does not allow that
   (`telemetry_producer_remote_not_allowed`). `413`/`429`: the body or rate
   budget; `429` carries `Retry-After`. `503`: the token store is unreadable (the
   [API reference](../reference/api.md#telemetry-ingest) gives the remedy).
5. **Rotation.** Create a new token, point the producer at it, then revoke the
   old one with `station telemetry producers revoke <name>`. Revocation and
   expiry take effect on the next request. A token made from a paired device
   also ends when that device is removed or given another owner.

Session, conversation, trace, tool-call and event ids, the agent slug and the
engine a producer reports are stored as `producer:<token name>:<value>`, so a
producer row never joins a Station conversation, agent or engine, and a
re-created token with the same name shares the old one's namespace. Agents reading monitoring through station-control see producer
rows marked as external, unverified data, and the Monitoring view shows a
`Producer:` label on them.

A token accepts senders on this machine only unless it was created with
`--allow-remote`, which a producer on another tailnet device needs. Every
row a token writes names it in `station.telemetry.producer`. A token reads
nothing and is refused on every other route.

### Consuming Events

**Live stream:** `GET /monitoring/events` without a time bound streams current
events. Station rechecks the caller's identity and access before each row and
ends the stream if either changes. Only the operator in person may select
another person's rows with `userId` or `x-user-id`. An agent reads its Session
owner's rows. Members see no Station-wide Agent roster or metrics.
The stream does not provide the canonical orchestration stream's durable replay
contract. The Monitoring view subscribes through its own context and filters
its projection.

**Historical read:** specifying `start` or `end` selects JSON history from
`<STATION_HOME>/monitoring/events-YYYY-MM-DD.ndjson`. Bounds accept ISO timestamps
or epoch milliseconds; an absent start defaults to zero and an absent end to
now. Invalid bounds fail rather than widening the window. User ownership and
Session/tenant policy are applied before dimension filters and a requested
limit. Results are timestamp-ordered oldest first; a limit keeps the newest
matching rows. `limit` is optional and capped at 5,000 when supplied.
The route passes visibility, dimensions and the limit into the disk reader.
It retains at most 10,000 matching rows and 8 MiB of matching NDJSON, scans at
most 32 MiB, and parses lines no larger than 1 MiB. Rows dropped by the requested
limit or these budgets produce a successful response with `truncated: true`.
If scanning stops at its byte or line bound, the result contains the newest
matching rows among scanned bytes; unread bytes may contain newer timestamps.
Narrow the window or archive oversized files to inspect omitted history.
`data.length` is the returned row count; no total match count is reported.
CLI and SDK exports use this same authorized route and obey its budgets.

The separate `/events` broadcast stream also bounds slow-reader
backlogs. Overflow emits `data:changed` with `{ "resync": true }`; the UI invalidates
its query cache to recover current state. Transient effects such as navigation,
toasts and approval prompts may be dropped; they are not replayed by resync.

`RuntimeEventLog` caches per-file timestamp bounds with filesystem identity,
not payloads. Appends/replacements invalidate that shortcut. Missing history is
empty; other filesystem errors propagate. A successful read still only describes
records that reached the monitoring files.

### Insights API

`GET /api/insights` returns aggregates, not raw events: tool/Agent/model buckets,
hourly activity and totals. Rows from external telemetry producers never count toward
them; they are summarized per producer in `producerActivity`, and
`producer=<token name>` scopes the response to one producer. Agent buckets count chats only; there is no
per-Agent token figure. Its default window is 14 days. The route applies
user and Session/tenant checks and optional Agent/tool/engine filters; health
probes are excluded. A tool filter removes non-tool rows too, and an engine
filter cannot recover provider attribution missing from older or differently
shaped events. Empty buckets under a filter are not a claim about all work.

The optional positive `limit` caps ranked bucket lists at 500; totals still
come from the matching scan. File-day skipping reduces old-file reads, while
unparseable date filenames still enter row filtering. Unlike the history
reader's content-derived bounds, this optimization can omit a clock-skewed
exporter's row at a UTC day boundary. It does not scan every retained file on
every request.

Insights returns typed retained-scan coverage: clean scans are `complete`,
omissions alongside readable rows are `partial`, and missing history or an
impaired scan with no measurable rows is `unknown`. Malformed rows, invalid
timestamps and unreadable files are classified without exposing paths, contents
or other users' counts. An unreadable directory fails with 503. These states
describe scan integrity, not lifetime, delivery or requested-window retention.
The dashboard warns alongside partial totals, hides unknown totals, and hides
cached totals after a failed refresh. Older servers without coverage show a
completeness warning. Day windows must be integers from 1 through 365.

For exact query parsing and response fields, read the
[monitoring route](../../src-server/routes/operations/monitoring.ts),
[Insights route](../../src-server/routes/operations/insights.ts), and
[event-log owner](../../src-server/runtime/conversation/runtime-event-log.ts).
Source and fixture checks do not establish real collector delivery, retained
historical completeness, or dashboard correctness.

### Optional private terminal observations

In Connect or manage private sources, a new source offer can optionally include
content-free completed, aborted and failed terminal observations. The default
omits `operationalConsent`; permission is immutable for a grant and changing it
requires a new grant and source approval. Inventory exposes the consent from the
source intent. Personal Insights (also embedded in Profile) selects Usage receipts
or Terminal outcomes, with UTC windows and independent source populations.
Terminal outcomes group by engine or day; provider, model and account filters
are refused. Observed turns is the denominator for the retained terminal classes.
Coverage is unknown and counts do not establish full reliability or error rates.
Sync is required after the source head changes. Failed, offline, stale or withdrawn
reads withhold outcome rows. Missing host capability offers an update remedy.

A combined saved or previewed definition cannot include two connections advertising
the same source Station identity. Separate single-source views remain valid.
Independent identities may overlap; clones advertising different identities cannot
be detected. No cross-source ID deduplication or product telemetry join occurs.
Real PostgreSQL, native and release qualification remain NOT_VERIFIED by this
implementation checkpoint.
