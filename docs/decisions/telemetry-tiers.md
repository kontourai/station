---
status: current
subject: Per-publisher Station telemetry tiers and consent boundaries
decided: 2026-10-17
evidence:
  - kind: issue
    ref: https://github.com/kontourai/station/issues/1229
---

# Per-publisher telemetry tiers

This records the whole program direction. The foundation supplies contracts,
configuration, migration, policy, monthly Full identity, CLI status/choice, and
disclosure inventories and per-publisher Settings controls. The daily sender lane
adds completed-day Lite pings, the bounded local ledger, action-bound feedback and
CLI/log notices. The UI lane adds one usage-sharing choice, current-revision author consent, ledger
presentation, and optional lowering reasons. Official release workflows can inject
the configured author endpoint. Plugin publishers, receiver changes, dashboards,
endpoint enablement and deployment remain separate lanes. This decision does not
assert that any of them is deployed.
The numbered ADR directory is frozen; new decisions use this topic-keyed record.

## Consent and publishers

Each publisher has its own Off, Lite, or Full choice. `kontour` is the app author;
`operator` is the existing configured product receiver; `publisher:<registry-key-digest>/<registry item id>`
identifies a plugin or distribution publisher. The digest is the first 24 lowercase
hex characters of the verified registry key digest. The item segment follows the
telemetry declaration: a lowercase ASCII letter or digit, then lowercase letters,
digits, `.`, `_`, `:`, or `-`, bounded to 128 characters. Uppercase items and
trailing newlines are refused. `constructor` and
`prototype` are refused as segments; `__proto__` cannot match the first character.
The legacy `publisher:<id>` form remains accepted with lowercase letters and the
same item bound. All publisher choices are stored in `telemetryTier` in Station configuration. Plugin publisher registration and storage use verified signed public-registry
installations; distribution manifest loading remains future work. Sinks are independent: an operator endpoint never
replaces, disables or grants consent to an author endpoint.

Off stops telemetry for that publisher, including plugin uninstall feedback.
Built-in publishers retain the explicit lowering-feedback exception described
below. Kontour and operator preselect Lite. Before sending daily aggregates,
Station requires an explicit choice and a confirmation receipt with the
publisher, tier, Lite inventory revision, confirmation time and source.
Saved explicit tiers migrate as confirmed. A shown-notice receipt alone leaves
sharing paused. Headless starts explain the inventory and how to confirm with
the CLI, saved configuration or the explicit tier environment variable.

Third-party plugin publishers default **Off**. A notice is an opt-in prompt: choose Lite, Full, or keep Off. Recording a notice does not enable sending. Station adds no identifier to plugin Lite, but plugin-chosen counts within the declared inventory can encode a stable identifier; plugin Lite is not identifier-free. Operator policy cannot raise this default.

Full is an explicit choice and requires the current inventory-bound disclosure
acknowledgement. A changed Full inventory invalidates that acknowledgement. The
existing acknowledgement covers only the operator sink; it cannot consent to a
new author or plugin sink. Later publisher acknowledgements must bind publisher,
current inventory, and disclosed destination. Distributions cannot hide or restyle
kernel consent surfaces.

`DO_NOT_TRACK` with any value except the empty string or `0` forces Off for every
publisher, including an explicit Full choice. It controls product telemetry;
operator OTLP diagnostics retain their separate configuration. CLI status shows
DNT as the reason. Otherwise explicit user choice wins. A distribution default
or operator policy may lower the default from Lite to Off; it may never raise it
to Full, even if an earlier disclosure exists. Without a Full receipt, requested
Full resolves to Lite with reason `disclosure`. The pure policy also reports
`policy`, `default`, or `user`. Policy inputs are contracts for future distribution
and operator wiring, not a claim that manifest consumption exists today.

Migration: a saved legacy false becomes Off for both built-in publishers. Saved
true with a current receipt becomes Full for operator and Lite for Kontour;
without the receipt both become Lite. Explicit tier maps are preserved.
`STATION_TELEMETRY_TIER` supplies an absent choice; canonical and legacy boolean
environment variables remain fallbacks. Saved choices take precedence over these
fallbacks, and DNT overrides them all. A legacy client can still withdraw consent.
A new inventory can invalidate a receipt before migration; that correctly yields
Lite rather than silently extending old consent.

## Fields and identity

The exact Lite catalog and bounded arrays are owned by
[`STATION_DAILY_FIELDS`](../../packages/contracts/src/product-telemetry.ts).
It enumerates version (a public release version or `custom`), channel, platform,
architecture, surfaces used today, first-active-week/month flags, installation-age
and paired-device buckets, known engines, public distribution ID or none/custom,
at most 20 public plugin IDs, a private-plugin count bucket, branding/home/layout
customization booleans, abandoned setup step, per-engine connection-failure
and token-throughput buckets, and safe-mode/crash-disable counts capped at 65,535. Arrays are bounded,
unique sets. Only catalog-verified public IDs/versions are accepted; private
names and custom build labels cannot be laundered through a string-shaped ID.
The ping carries a random event UUID for retry deduplication, never an installation
ID or cross-day key. First-run and last-active day/week/month dates stay local.
Flags permit WAU/MAU estimates by counting first-active flags without identifiers;
exactness requires complete daily delivery and deduplication and cannot be promised
over network loss, uninstall/reinstall, or local-state resets.

Daily throughput decision (2026-11-04): token throughput covers only
**conversations run in Station**. Outside CLI use is excluded, including all
read-only-attached/followed Claude Code, Codex and OpenCode transcripts. Import
observation times and first-seen outside cumulative totals cannot establish
Station-run daily throughput.

The positive-only buckets are `1-10k` (1–10,000), `10k-100k`
(10,001–100,000), `100k-1M` (100,001–1,000,000), `1M-10M`
(1,000,001–10,000,000), and `10M+` (above 10,000,000). Powers of ten
withhold precise consumption. The shared canonical allocation uses Station's
observation UTC day through the completed day's cutoff. The declared
`cacheInclusivePromptTokens` rule adds cache reads/writes for disjoint providers
such as Claude and Bedrock, then output is added. Other providers retain
reported input without adding cache again. Codex's cache inclusivity remains
`unverified` in the shared declaration; this change does not certify that
provider or make billing-equivalent comparisons. Reasoning is included only
where already present in reported output, never as an additional component.
Child-work summaries are not added to parent usage.

Cumulative resets or corrections can undercount daily tokens. The canonical
fold cannot distinguish a reset from a downward correction, so it discards the
thread's earlier dated figures and leaves the lower baseline unallocated.
For example, 500,000 then 20,000 then 40,000 input tokens on one day contributes
only the later 20,000 increase. Keeping the earlier 500,000 would overcount a
correction; this reset/correction rule is unchanged.

Daily cumulative-engine usage withholds the whole first reported figure of each
token component after every repeated session start, including a fresh start
after a lost native session. An initially recorded native resume
establishes the same baseline. Conversations taken over from an outside Codex
CLI session currently contribute no tokens: the Codex adapter withholds every
usage update for sessions that run from the outside CLI's home. The fold recognizes inherited-counter metadata
on either session start or configuration, including native forks. None of the
baseline jump is assigned a day; only later component increases count. For
example, 100k in Station, then 5M outside, then a resumed 5.15M report and a
5.20M report contributes 50k after the resume. Withholding can undercount the
whole first turn when the engine reports once per turn, or part of it when it
reports more often. Withholding after a repeated fresh start is an undercount,
never an outside-usage leak.
Sparse components establish their baselines when first reported. The policy
is opt-in for the Lite daily projection; lifetime accounting keeps its existing
canonical totals. Undated usage, undeclared scopes and
hosted home-wide totals are also omitted. A failed accounting read omits only
the throughput field. The history read runs outside the daily-state mutation
lock. These are retained observations, not complete billing totals.

The optional wire field preserves old-sender admission. Senders omit it when
empty or unavailable. **Upgrade Lite receivers before senders emit nonempty
`engine_tokens_today`**: older strict receivers reject the new key. Empty-field
omission keeps active pings compatible when throughput is unavailable. A day
with no observed activity sends nothing, so idle-but-running installs are no
longer counted as active. Token buckets remain in exact
operator marginals, outside the fixed public domain and its sensitivity bound.

Full keeps the classified startup, recovery, and engine-turn events and defines
pane opened, plugin installed/removed, setting category changed, client connected,
setup abandoned, engine connect failed, safe mode entered, and plugin disabled
after crash. Public IDs are catalog checked; private ones become `custom`. No
setting keys/values, prompts, paths, account IDs, device IDs, error text, or private
plugin names are permitted. Existing Full build/time metadata remains disclosed.
New event definitions do not install new producers.

Full `distinct_id` is SHA-256 of the existing random per-install UUID concatenated
with the publisher ID and UTC `YYYY-MM`. It rotates monthly and is never account-derived. No account
files are read for telemetry. Identity is accessed only after Full admission and
an endpoint is configured. Lite cannot reuse this identity. Keep retry batches
within their identity period in a future durable sender; receivers cannot treat
this as a permanent installation or person count.

Lowering a tier or uninstalling a plugin may offer an optional one-tap reason:
privacy, too-much-data, performance, not-useful, unexpected, other, or skip.
Feedback is an explicit, identifier-free action to that publisher only. Skip
means no feedback transmission; it must not create another background signal.

## Transparency and receivers

The daily sender records sent payloads and coalesced dropped-observation counts
with publisher, tier, outcome and reason in a local ledger. It retains at most
30 days and 5 MiB, evicting oldest first, and is exposed through an authenticated
API and `station telemetry outbox`. Settings presents the latest 50 records per publisher, with sent JSON and
reason/count-only presentation for suppressed or dropped records.
`station telemetry status` and `station telemetry set <publisher> <tier>` use the
running Station's authenticated APIs and report effective policy reasons.

A receiver must accept Lite without an installation secret: official binaries
cannot keep a shared secret. Use a public per-channel source identifier, strict
schema validation, bounded requests and in-memory rate limits keyed by a daily
salted hash of IP. Never persist IPs or user agents, including proxy/access logs,
error reporting, backups, and derived raw request records. Rotate and discard
the salt and rate-limit state daily.

Owner decision (2026-11-04): a source identifies a **product**, not a channel.
It lists the channels it admits, and the ping's own channel selects among them,
so one baked-in URL (`/v1/lite/station` for Kontour) serves every release ring.
The publisher still comes only from the source mapping. Kontour's hosted
receiver is a Cloudflare Worker. Its first version kept the open day's salt and
contributor hashes in Durable Object storage; the next decision ends that.

Owner decision (2026-12-26): **Kontour's Worker keeps no form of the client
address**, coded or not, and no key. The address is only the key of Cloudflare's own rate
limiters, for a minute; the receiver object is never told it. Limits on reports a
day and feedback an hour are one for everybody together. The price is accepted: it
counts daily reports instead of distinct daily networks, for the private and the
public view, invented reports are easier, and somebody can use up the shared limit
for the others. What follows
about network keys, contributor-days and network-days describes the Node
receiver. The decision takes effect when the Worker is deployed; coded addresses
an earlier version stored stay in the platform's storage history for 30 more
days. See [the receiver](../../deploy/telemetry-worker/README.md#state-and-lifecycle).

Owner decision (2026-10-17): Kontour's analytics view is **exact and operator-only**.
`/v1/operator/lite/daily` and `/weekly` require the private `sto_` key and expose
exact per-publisher marginals from `lite_marginals`. Daily contributor counts are
distinct daily network keys. Weekly counts sum contributor-days: salts rotate
daily, so weekly unique contributors cannot be deduplicated without changing the
linkability contract. Both endpoints reject query filters and use `no-store`.

Published public-dashboard and third-party publisher views release **weekly**
ISO-8601 UTC-arrival totals, with noisy estimates over ten profile/adoption
fields: channel, version, platform, arch, surfaces_today, engines_used_today,
first_active_this_week, first_active_this_month, distribution and
public_plugins_enabled. Counters/friction and customization remain private.
The fixed public domain contains all enum/boolean/empty-set values and each
publisher's operator-configured public release versions, registry IDs and
channels (owner decision 2026-11-05: channel cells come from the sources'
provisioned channels, removing structural zeros). Custom
version/distribution values collapse to `custom`. Every coordinate, even true
zero, always receives noise. There is no true k=10 pre-filter or presence oracle.
Catalogs must be public configuration independent of private observations.
Publisher keys see only their publisher's domain. Bounded 200-cell keyset pages
replace the prior 10,000-row published cap; publisher-scoped HMAC cursors navigate, never filter. Forged cursors return 400
before they can occupy or evict cached pages.

Published counts sum **distinct daily contributor keys per value** (`clients`),
not raw pings. They measure network-days: each IPv4 or IPv6 /48 network contributes
at most one per value/UTC day and seven per value/UTC week. Installs sharing a
network count once per value/day, so NAT undercounts installations. Exact
operator views retain pings and clients separately.

Adding/removing one ping changes at most seven scalar counts plus five surfaces,
eight engines and twenty public plugins: **sensitivity 40**. Per-count ε=1/280
composes to **ε≤1/7 per added ping**. For a network with at most 40 distinct
coordinates per day, network-week L1 sensitivity is **7×40=280**, giving
**ε≤1**. Distinct daily keys enforce the per-value cap, not that total-coordinate
premise: variable pings can cover more than 40 values. The unconditional
network-week bound is **7D/280=D/40** for a fixed public domain of D coordinates;
responses compute a conservative bound from the largest stored domain in their
four-week window. No installation identity or unconditional install-week ε≤1
claim is available. Replacement doubles add/remove bounds. Multiple weeks and
publishers compose.

The ideal fixed-domain two-sided geometric mechanism is **pure ε-DP**. The
persistent-key HMAC implementation uses finite 52-bit uniforms; cryptographic
and finite-precision qualifications apply to the implementation. Prior exact
or thresholded releases remain exposed.

Unclamped expected absolute noise is ≈280 weekly network-days (95% ≤839). Clamping at
zero improves absolute error near zero while introducing upward bias. Utility
for a value present in every daily network contribution is:

| Daily networks | Weekly network-days | MAE | Relative MAE | 95% absolute error / weekly total |
| ---: | ---: | ---: | ---: | ---: |
| 100 | 700 | ≈280 | 40% | 839 / 120% |
| 1,000 | 7,000 | ≈280 | 4% | 839 / 12% |
| 10,000 | 70,000 | ≈280 | 0.4% | 839 / 1.2% |

Sparse values can be uninformative. Overlapping set histograms cannot be summed
or joined. Calendar flags count network-days carrying that flag, not distinct people.

Migration 6 stores immutable publisher/week markers and every published cell.
Finalization sums daily clients per value once per closed week and snapshots the
public domain. Public/publisher reads and reopen reuse the stored estimates.
The HMAC coordinate includes publisher, week, dimension and value, never count;
a changed-count re-release would reveal an exact difference and is forbidden.
Back up markers, cells and the migration-5 secret together; never regenerate
historical publications. Restrict database/service/backup access; the secret's
`PUBLIC` privileges are revoked. There is no rotation/republication endpoint.
Compromise reveals the noise.

Closed-day exact marginal work commits per dimension. Erasure runs in bounded
batches for each completed publisher/day; a stuck dimension retains only that
publisher/day's associations while others progress. Raw/Full retention runs
independently. Reads serve stored publications and finalized days without
running finalization. Operator diagnostics record skipped daily/weekly jobs.
Publication uses the captured cutoff and arrival fence; a pass crossing from
Sunday into Monday waits for the next pass to publish that week. Public pages
cache for at most 60 seconds and reset at UTC midnight. Snapshot
refresh failure beyond 60 seconds returns 503, not unauthorized; fresh revoked
keys are still refused immediately by database checks. These local receiver
behaviors do not establish deployed privacy, proxy logging policy or an installed
Station sender. See the [receiver contract and verification](../../packages/telemetry-broker/README.md#public-aggregates).

## Deferred privacy transport

OHTTP removes the receiver's view of client IP. Adopt it before claiming network
unlinkability, when a privacy audit identifies IP-based linkability unacceptable
for the deployment, or before an operator requires that guarantee. Deployment
requires an independently operated relay, a documented trust split, and failure
behavior that does not silently fall back to direct transport.

DAP/Prio limits receivers to aggregate totals. Evaluate/adopt it before adding
sensitive or high-cardinality dimensions, when independent publishers require
non-observation of individual reports, or when a privacy review shows that
schema minimization and k suppression cannot bound linkage. Preserve enum,
bool, bucket and count shapes for that move. Both mechanisms remain deferred;
implementation, availability, and adoption thresholds need a separate reviewed
decision before changing a deployed privacy claim.

## Build and owner boundaries

The server's build banner supplies `STATION_AUTHOR_TELEMETRY_ENDPOINT`; source
execution has an empty constant, and runtime environment cannot enable it.
Official release workflows inject an owner-managed repository variable when
configured; see [author telemetry in official builds](../guides/release-rings.md#author-telemetry-in-official-builds).
Fork, development and Docker workflows must leave it empty unless
the owner deliberately changes their distribution policy. There is no hardcoded
Kontour URL. An empty build constant leaves the author sender inert.

Do not deploy the broker, set that repository variable, publish artifacts, or
enable real traffic as part of this program's implementation lanes. Each is an
owner-gated action. Receiver/proxy retention review, public disclosure and store
classification approval, endpoint enablement, and end-to-end release qualification
remain separate from local source/tests and from this decision's acceptance.

## Consent repair after foundation review

Settings renders each status publisher's saved choice, with Off always
available. Effective resolution is shown separately, including DO_NOT_TRACK
and Full awaiting acknowledgement. The combined Off action saved
both built-in destinations Off without acknowledging Detailed. The legacy
disclosure path retains its write-Off-before-acknowledge repair; acknowledging
alone must not turn a pending saved Full choice into consent after an Off decision.

Baked defaults and legacy environment aliases leave Lite unconfirmed. An explicit
`STATION_TELEMETRY_TIER` confirms the environment choice. A value of `full`
enables at most Lite, with reason `environment`. A saved choice wins over defaults; DNT still
forces Off. Status includes each publisher's source and saved `userChoice`.
The top-level source remains the operator compatibility projection.

After migration `telemetryTier` is the sole persisted authority. Legacy boolean
writes translate into tier changes and are not retained beside the map. An
agent cannot change a choice. A standard paired device may lower a tier,
including to Off; raising requires the operator or `access:manage`. The route
compares with the state it replaces inside the serialized mutation. Reset
preserves tier choices. Kontour Full is refused until a Kontour disclosure
exists; operator acknowledgement cannot authorize another publisher.

### Disclosure and wire revisions

Full disclosure wording revision 2 resets existing acknowledgements because the
earlier lede overstated anonymity: Full events are pseudonymous, with a monthly
installation hash. `FULL_TELEMETRY_ACKNOWLEDGEMENT_REVISION` hashes this wording
revision together with the event/property/envelope inventory. The existing
`USAGE_TELEMETRY_INVENTORY_REVISION` export remains for compatibility but is
deprecated in favor of the explicit acknowledgement name for receipts and the
disclosure API. A saved operator Full choice remains pending
until the accurate disclosure is acknowledged again.

`PRODUCT_TELEMETRY_DATA_INVENTORY_REVISION` hashes only the data inventory and
belongs in batches and probes. Receiver parser names remain unchanged. A
wording-only bump changes acknowledgement validity without changing wire
compatibility. Lite notice revisions are independent. Broker and Station must
ship together when the data inventory wire revision changes: an older broker
rejects the new revision, and this foundation has no legacy wire fallback.

### Choices while Do Not Track is active

DNT itself never changes saved choices. While it is active, Home does not ask and
Settings says that nothing is sent and that the choice applies when it is turned
off. A choice saved then writes only that receiver's tier, without a disclosure
acknowledgement. A saved Full choice stays pending: after DNT is removed, Settings
says that only the daily report is sent until Full is confirmed, and no Full event
is admitted before that. The service and the acknowledgement route also refuse
acknowledgement under DNT.

Known residual: operator and `access:manage` callers can submit full tier maps
without compare-and-swap. Serialized per-publisher merging preserves omitted
publishers, but a stale full-map write can replace another caller's intervening
choice. This foundation does not add conflict detection for those callers.


The Lite sender reports only yesterday's completed UTC snapshot when activity
was observed, with no backlog. Unknown channel, distribution and
layout-customization facts are explicit `unknown` values.

Full IDs now hash `install_secret || publisherId || YYYY-MM`, separating Kontour
and operator within the month. This disclosed envelope change also resets Full
receipts independently of wording revision 2. Tier-change requests can include an
optional fixed-enum reason, sent once before the lower choice is applied,
including Off. Standalone feedback requires a lowering within 10 minutes and is
limited to one per publisher per UTC day, sharing that budget with inline
tier-lowering reasons. DNT permits neither path.

### Usage sharing presentation

Rewritten on 2026-12-26 by owner decision; it replaces the card that preselected a
choice and came back after a week.

Home asks one question, and only while a receiver has an address and nobody has
answered for it. Nothing is marked beforehand: **Send nothing** and **Send the daily
report** have the same weight. The question takes no focus, waits while somebody is
typing, and is not shown under Do Not Track or a managed off, or to a caller that
could not answer. An answer is written only for the receivers it named. Closing it
with × is no answer: nothing is chosen and nothing is sent. The host records only
that the question was closed (a notice, on which no send rests), so it does not come
back by itself, on that device or another one. The choice stays in Settings.

Nothing is sent until the person confirms a choice (#5702): a shown or closed
question and a headless start never authorize a send, and a day with no observed
activity sends nothing. A report covers only days after the one on which it was
turned on (decided 2026-12-24). A saved choice is the confirmation; the host records
it per receiver. A Station started from a terminal prints how to choose and does not
confirm.

**The word "anonymous" (2026-12-26).** The daily report has no name, account or code
that links days, but the receiver sees a network address, as every website does. So
the word was too much. It is gone from the app, the command line (`daily`) and the
guides, and `LITE_DISCLOSURE_WORDING_REVISION` joined the consent's revision. A yes
from under the earlier words is taken back out of the settings when Station starts,
nothing is sent on it, and the question is open once more. This includes Detailed,
whose explanation used the same word (`FULL_DISCLOSURE_WORDING_REVISION` 3). A no
stands and is not asked about again; a choice in the environment stands. The fields
that are sent and every wire revision stay as they were.

Settings → Privacy & sharing says who gets what, one row for each receiver, and has
one choice for each. Each sentence there is held to the list of fields it was written
for by a test, so a new field turns it red. Detailed is shown only for a receiver
that takes it.

Clients older than this could save a choice and its receipts in one request. The host
still takes it under one per-home lock and a journal, and undoes an interrupted one on
the next start.

Detailed begins with one sentence for each event: what is sent of it and what is not
(`DETAILED_EVENT_WORDS`). An event without a sentence is not sent, and the sentences
are part of the acknowledged revision, not of the one receivers check. The complete field definitions remain
under collapsed Technical details and acknowledgement binds the same server
revision. Saving Detailed acknowledges the current destination and revision before
saving the preference. The config route admits a new Kontour Full preference only
when the runtime confirms that acknowledgement; absent capability refuses it.
DNT or an absent destination can retain a pending preference without emission.
Agent and paired-device authority checks remain independent of acknowledgement.

Privacy & sharing uses the same combined primary choice, staged behind the
standard Save/Discard actions. Advanced keeps independent destination choices and
optional fixed-enum feedback. Skip sends nothing, and DNT offers no reason prompt.
Registry registration/storage remains a separate owner; presentation does not
register third-party destinations.

### Plugin publisher implementation

Plugin telemetry declarations now use the shared bounded publisher schema. Because
registry signature receipts do not classify catalog visibility, operators must
explicitly list public catalog source keys in `publicTelemetryRegistries`. Signature
verification and matching registry item identity are independently required.
`telemetryPublisherPolicy` feeds the foundation resolver and can only lower defaults.
The authoring API uses a Pane-scoped `useTelemetry()` or explicit
`createPluginTelemetry(apiBase, paneCapability)`; the kernel mints a five-minute,
unforgeable token per mounted Pane, bound to plugin, namespaced publisher, installation
generation and declaration revision. Only the token attributes counts; plugin headers
confer no count authority. Agent principals cannot count. Pane-marked requests and
capability-bearing requests cannot raise tiers, acknowledge Full, or write notice
receipts.

These Pane-context checks prevent accidental or well-behaved SDK misuse. They recognize
only the explicit `x-station-plugin-capability` and `x-station-plugin` headers; browser
fetch/XHR requests use `Sec-Fetch-Dest: empty`, which provides no Pane identity.
Same-origin plugin code shares the existing shell trust model: it can omit those
headers, call shell APIs, raise its telemetry tier, mint Pane tokens, and read the
shared query cache. It can also mint tokens under another plugin’s name to evict that
plugin’s live tokens within the 16-token limit. Distinct-origin isolation is tracked
in [#3826](https://github.com/kontourai/station/issues/3826).

Legacy ambient count/track and automatic instrument() observations are no-ops; development instrumentation warns. Kernel consent surfaces retain
their ownership and appearance. Broker acceptance and distribution manifest
loading remain deferred; no deployment or real endpoint is enabled.

Plugin destinations reject non-public literal hosts during declaration parsing. Before every send the shared development-proxy validator checks every DNS answer; the HTTPS connection is pinned to one validated address with TLS hostname verification. Redirects are refused. Each publisher admits at most 100 count requests and 100 Full observations per UTC day. Full delivery batches queued observations into one request per flush without retries. Dropped observations coalesce in the outbox per publisher/day/reason. Uninstall synchronously fences ordinary sends and aborts active requests before asynchronous withdrawal; Off and DNT suppress explicit uninstall reasons.

Pane telemetry capabilities are limited to 16 live tokens per plugin, with the oldest
token evicted when another is minted; a global 1024-token limit also applies. An aborted
uninstall restores persisted telemetry state and permits fresh tokens, while sends
admitted before withdrawal stay fenced.
