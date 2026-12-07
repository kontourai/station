# Opt-in installation analytics

Status: proposal. The owner selected a separate opt-in installation mode on
2026-12-06, while retaining identifier-free daily counts. No receiver, sender,
consent or collection behavior is changed by this proposal.
Delivery is tracked in [#5936](https://github.com/kontourai/station/issues/5936).

## Questions to answer

- Which platforms and releases are downloaded, installed and actively used?
- Does a fresh installation reach its first successful agent turn?
- Do upgrades finish, fail, or roll back, and how quickly are versions adopted?
- Do participating installations return after one, seven and thirty days?
- How complete and recent is collection, and where are reports being lost?

## Keep the units separate

| Unit | Source | Limits |
| --- | --- | --- |
| Download | GitHub asset or npm metadata | Includes CI, bots, reinstalls and updates; not an installation |
| Daily report | Existing identifier-free Lite sender | At most one attempt per publisher/day; missing is unknown |
| Participating installation | New opt-in random installation code | One Station home, not a device, account or person; clones and resets affect counts |
| Account | Explicit Station account relationship | Not inferred from engine credentials; outside this proposal |
| Person | No reliable current source | Never relabel installations or accounts as people |

The current [usage telemetry contract](../reference/usage-telemetry.md) remains
authoritative. Detailed already uses a destination-specific monthly code;
the hosted Kontour Worker accepts Lite only. A stable installation mode must
not silently reuse Detailed's rotating code or add a code to Lite payloads.

## Consent and identity

```mermaid
flowchart LR
  Choice[Per-destination sharing choice] --> Off[Off: no product reports]
  Choice --> Lite[Identifier-free daily counts]
  Choice --> Install[Opt-in installation events]
  Lite --> Public[Existing Lite receiver and privacy publication]
  Install --> Private[Separate versioned private receiver]
  Downloads[Public GitHub and npm metadata] --> Snapshots[Daily download snapshots]
  Private --> Insights[Private Insights with separate metric units]
  Snapshots --> Insights
```

Add a separately disclosed, off-by-default mode behind a Feature Preview.
Keep Don't share and identifier-free Anonymous usage counts available. The
new explanation must say that its random code links activity over time and
is therefore pseudonymous. Existing consent never authorizes the new mode.

Generate the random secret only after confirmation, under the selected Station
home. Derive distinct codes for each destination and product. Never use email,
provider sign-in files, hardware fingerprints, IP addresses or hostnames as
identity. Do not correlate the new stream with identifier-free Lite, feedback,
personal usage receipts or OTel identities. Send one product mode per publisher
so dashboard totals do not double count both modes.

Opt-out stops queued delivery. Provide an authenticated deletion capability
and a reset action; resetting must remove the previous identity's retained
records before starting a new cohort. Keep raw events for a proposed 90 days,
publish the retention rule in the disclosure, and qualify backup/deletion
behavior before activation. Retention, cloning behavior and deletion authority
need contract review; a hash alone does not make a stable code anonymous.

## Minimal event contract

Use explicit bounded events and closed enums, with no content or user-chosen
names. Reuse existing canonical usage/build facts rather than deriving a second
accounting system. Unknown values remain unknown.

| Event | Purpose |
| --- | --- |
| Installation first observed | Cohort origin and platform/architecture/channel/version |
| First successful agent turn | Activation, emitted once from a real completed turn |
| Active day | Retention based on deliberate use, excluding idle servers and reconnects |
| Upgrade started/completed/failed/rolled back | Source/target versions, outcome and duration bucket |
| Classified connection or turn failure | Reliability by supported engine and version |

Upgrade completion must be observed after the new binary starts and validates
its target version. A downloaded installer or an updater's accepted request is
not completion. Persist an upgrade operation identity across restart; keep
outcomes unknown when the lifecycle cannot establish them. Report native,
portable-server and CLI upgrade paths separately.

Each event needs a stable event UUID, observation time, contract/disclosure
revision and build provenance. Persist a bounded outbox and deduplicate
at durable receiver commit. Retry only within an explicit age/attempt budget;
expose dropped and expired counts. Keep development/CI out by default and
never turn unreachable, unconfigured or opted-out sources into zero activity.

## Downloads and access

Snapshot public GitHub asset IDs, creation times, platform/architecture,
release/tag/version and lifetime counts daily. Detect replaced assets and
counter resets; never subtract unrelated asset IDs or sum signatures,
checksums, manifests and installers as installations. npm day windows are
separate from overlapping week/month windows. These passive snapshots need
no app identifier and can ship independently.
Use scoped read-only GitHub authentication for a full release traversal: the
current passive script makes at least one asset-list request per release,
which can exceed GitHub's unauthenticated hourly quota. Missing pages or quota
failures must remain explicit failures, never partial totals presented as all
downloads.

Use one private analytics entry point with panels for download requests,
activation, participating installations/retention, upgrade outcomes, version
adoption and collection health. Every panel names its unit, UTC window,
population and partial/missing coverage. Link the public dashboard and
Cloudflare website metrics, while keeping their datasets separate. Public
publication requires its own reviewed privacy mechanism; exact installation
cohorts must never be placed in the existing public Lite publication.

## Evidence and delivery

Implement as separate reviewable slices: passive download history; a versioned
installation/consent/deletion contract; sender/receiver/outbox; activation and
upgrade producers; then dashboards and release qualification. Update the
inventory, privacy explanation, CLI/Control parity where needed and canonical
docs with each behavioral slice.

Acceptance must cover consent off/on/withdrawal, restart, cloned/reset homes,
destination separation, duplicate retry after a lost acknowledgement, receiver
outage, deletion/retention and actual packaged upgrades on each supported path.
Prove first-turn and upgrade events through real callers, not helper fixtures.

## Comparable implementation

T3 Code at `de0bc69004a98d8dfcfb06dfd80c8cda415dac0a` documents a persisted
random install ID, hashed owner associations resolved at query time, active
use from command-deduplicated message submissions and event UUID retry
deduplication. Its owner links are a different collection policy and are not
part of this proposal. Its docs and code are useful for implementation seams,
not proof of deployed user-count accuracy:

- [Product analytics and identity](https://github.com/pingdotgg/t3code/blob/de0bc69004a98d8dfcfb06dfd80c8cda415dac0a/docs/internals/08_product-analytics.md)
- [Identity implementation](https://github.com/pingdotgg/t3code/blob/de0bc69004a98d8dfcfb06dfd80c8cda415dac0a/apps/server/src/telemetry/Identify.ts)
- [Delivery](https://github.com/pingdotgg/t3code/blob/de0bc69004a98d8dfcfb06dfd80c8cda415dac0a/apps/server/src/telemetry/AnalyticsService.ts)
- [Provider outcomes and token accounting](https://github.com/pingdotgg/t3code/blob/de0bc69004a98d8dfcfb06dfd80c8cda415dac0a/apps/server/src/telemetry/ProviderUsageAnalytics.ts)
