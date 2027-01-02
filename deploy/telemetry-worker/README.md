# Station Lite telemetry Worker

A Cloudflare Worker configured for `https://telemetry.kontourai.io` that
receives Station's Lite usage telemetry: one identifier-free `station_daily`
ping per installation per UTC day, plus fixed-enum `TelemetryFeedback`. It
needs no home server or database. All state lives in one SQLite-backed Durable
Object. It also serves the public weekly aggregates page and a private owner
dashboard. Separate optional endpoints support opt-in installation outcomes and public download snapshots.

The dashboard and API are served at `telemetry.kontourai.io`. Worker
deployment, Cloudflare Access and sender activation are managed separately
from source merges. Use the [release acceptance checks](../../docs/guides/release-rings.md#author-telemetry-in-official-builds)
to verify a specific installed build and receiver.

Like the [push gateway](../push-gateway/README.md), this Worker sits outside
the pnpm workspace and has no dependencies of its own. It imports the shared
contract parsers (`@kontourai/station-contracts`, `@kontourai/station-shared`)
and the Lite receiver rules from
[`packages/telemetry-broker/src/lite-core.ts`](../../packages/telemetry-broker/src/lite-core.ts).
A root `npm run dependencies:ci` makes these importable for tests and `tsc`, and
Wrangler bundles them on deploy.

## One contract, two receivers

The [Node receiver](../../packages/telemetry-broker/README.md#lite-observations)
(PostgreSQL) and this Worker share `lite-core.ts`. That module covers:

- validation through the shared `parseStationDailyPing` and
  `parseTelemetryFeedback`, and the source channel and publisher checks;
- ping normalization and marginal values, both driven by `STATION_DAILY_FIELDS`;
- source provisioning rules;
- the fixed public domain, noise and publication cells;
- signed publication cursors;
- the exact operator and public response shapes, and error codes to HTTP status.

Each receiver keeps only its storage adapter, its transactions and its clock.
A field added to `STATION_DAILY_FIELDS` therefore reaches both receivers'
operator marginals and this Worker's dashboard without receiver edits.
Public release stays limited to the hand-reviewed `PUBLIC_FIELDS` list.

## Routes

Public routes:

| Route | Answers |
| --- | --- |
| `POST /v1/lite/<source>` | 202 `{ "accepted": true }` for a new ping, a retained replay and any feedback; 400 `invalid_daily_ping`; 401 `source_unauthorized`; 409 `event_conflict` for a changed payload under a retained event UUID; 422 `day_closed` when the receiver's arrival day is already closed (a receiver clock fault, not a client error); 413 `body_too_large` over 16 KiB, or over 512 bytes for feedback; 429 `receiver_rate_limit` (edge limit, `Retry-After: 60`) or `lite_rate_limit` (the day's reports or the hour's feedback are used up, `Retry-After` until the next one); 507 `storage_limit` |
| `GET /v1/public/aggregates[?cursor=]` | Kontour's noisy weekly marginals, at most 200 cells per page. Unknown or repeated parameters and forged cursors return 400 `invalid_cursor` |
| `GET /public/`, `/public/dashboard.js` | The public weekly aggregates page |
| `GET /insights`, `/insights/insights.js` | The owner dashboard page and script |
| `GET /insights/data` | Read-only exact insights, requiring a signed Cloudflare Access user session for the configured team and application |
| `GET /health/live` | `{ "state": "alive", "scope": "worker" }`, without touching storage |

Operator routes require `Authorization: Bearer <OPERATOR_KEY>`. A missing or
wrong key returns 401 `operator_unauthorized`. While the secret is unset, these
routes return 503 `operator_unconfigured`; ingestion still works.

| Route | Answers |
| --- | --- |
| `POST /v1/operator/lite/sources` | 201 `{ "created": true }`; 400 `invalid_source`; 409 `source_conflict` |
| `DELETE /v1/operator/lite/sources/<source>` | `{ "revoked": true \| false }` |
| `GET /v1/operator/lite/daily`, `/weekly` | The exact operator view, same shape as the Node receiver's. Query strings are refused |
| `GET /v1/operator/lite/insights` | Exact pings per day for every dimension and value, from the first of the month three months back through today. Today, and any closed day not yet finalized, is counted live and listed in `provisionalDays` |
| `GET /v1/operator/storage` | Database bytes, retained rows, and their ceilings |
| `GET /v1/operator/diagnostics` | `invalidClientIpHeaders` since this object instance started |

Additional preview and reconciliation routes are listed under [Installation analytics and distribution](#installation-analytics-and-distribution). Other routes return 404. That includes the Full-tier product, private-usage
and incident routes, which this Worker does not implement, and the publisher API
(`/v1/publishers/*`, `/v1/operator/lite/publishers`). No third-party publisher
exists yet; adding that API would reuse `lite-core.ts`.

## State and lifecycle

[`src/receiver.ts`](src/receiver.ts) defines the `LiteReceiver` Durable Object.
It is a single writer, so it gives the same guarantees the Node receiver gets
from running one process. Each request runs its SQL inside one
`transactionSync`, so a refused write leaves nothing behind.

- **Client address.** The Worker reads `CF-Connecting-IP` for one purpose: it,
  or the IPv6 /64 it belongs to, is the key of Cloudflare's own rate limiters,
  which count for 60 seconds. The Worker does not hand it to the receiver
  object. **So the receiver holds nothing that comes from it, coded or not, not
  even in memory.** One test reads every request the object gets, another
  compares two whole databases filled from different addresses. Anything that is
  not one bare address keys as `unavailable` and is counted in diagnostics.
- **Limits for everybody together.** Nothing here knows who sends, so the limits
  are shared: 14,000 reports in a UTC day (`LITE_MAX_REPORTS_PER_DAY`) and 60
  feedbacks in a UTC hour (`LITE_MAX_FEEDBACK_PER_HOUR`). Replays do not count.
  Somebody could therefore use up the hour's feedback, or with more effort the
  day's reports, and others would be refused until the next hour or day. That is
  accepted: the alternative is to recognize senders.
- **What the counts mean without it.** A report counts once. An installation
  sends at most one report per publisher and UTC day, so a day's number is the
  number of installations that reported.
  - Before, the receiver counted distinct daily networks (IPv4 address or IPv6
    /48). Two computers behind one address counted once then and count twice
    now, so numbers go up where homes or offices run several.
  - Nothing recognizes a sender any more, so invented reports are easier. One
    IPv4 address or IPv6 /64 could add one to a day's count before. Now only the
    edge limit (60 requests a minute) and the day's 14,000 reports bound it.
    Read a sudden jump as a reason to look, not as growth.
  - Weeks published before the change stay as they were, so the series has a
    step at that point.
  - The Node receiver still counts networks and stores a coded address for the
    open day.
- **What an earlier version left.** Its coded addresses and the open day's key
  are erased from live storage at the first start of this version. They stay in
  the platform's storage history until it ends: Durable Object point-in-time
  recovery reaches back 30 days. Restoring this object is forbidden by policy
  (see the restore warning below).
- **The clock is trusted; faults cost availability, never data.** The
  Worker uses the platform clock, which Cloudflare keeps in sync and this
  receiver does not control. Recovering from clock jumps is out of scope. The
  guards only make a fault harmless to the data: one opening and one
  finalization per day. Publication depends only on the clock and
  configuration, never on traffic.
  - A day closes once a later day has begun, maintenance has passed it, or it
    is finalized. Every day at or before the latest closed day (the
    `closed_through` watermark, which only increases) refuses arrivals with
    422 `day_closed`. That is content-free and not a 5xx, because the same
    request is refused again until the clock passes the watermark; 409 keeps
    its changed-payload meaning.
  - **Backward step** from day C to an earlier day B: every arrival is
    refused until the clock reaches C again. Day C is not affected.
  - **Forward jump** from day R to a later day F: day F opens, and every
    day from R+1 through F−1 can no longer receive pings.
    After the clock is corrected, arrivals are refused until real time
    reaches F, and then day F takes them again. Pings in the refused
    windows are lost, because senders do not retry.
  - Every closed week is published whether or not it had traffic, so a
    forward jump can publish the skipped weeks from zero data, and they stay
    frozen (publications are immutable). That is accepted under the
    trusted-clock assumption, not guarded: gating publication on arrivals
    would release an unnoised bit that one report could flip,
    breaking the differential-privacy guarantee.
  - `lite_finalized` and `lite_closed_days` hold about one row per publisher
    per day and are never pruned: pruning would let an old day reopen after
    a long jump.
- **Finalization and erasure.** An alarm runs once per UTC hour. For each closed
  publisher/day it computes exact marginals and erases the contribution arrays
  they were counted from in one transaction. Finalization happens once
  per publisher/day: a pending row that appears for a finalized day is
  erased but never changes the day's marginals, and the pass records
  `day_already_finalized`. A failed publisher/day is skipped, retried on the
  next pass and recorded as a content-free code in the exact view's
  `finalizationDiagnostics`.
- **Weekly publication.** Each of the last four closed ISO weeks is
  published once per publisher, with or without traffic, after all of its
  days are finalized. Every cell of the fixed domain gets noise, including true zeros.
  Channel cells are the publisher's provisioned channels. The marker and the
  cells commit together and are never rewritten.
- **Retention.** Raw pings and feedback keep 90 UTC days including today
  (`LITE_RETENTION_DAYS`). Retention also ends replay deduplication. Finalized
  marginals and publications are kept.
- **Ceilings.** `LITE_MAX_ROWS` (1,000,000 retained pings plus feedback) and
  `LITE_MAX_BYTES` (1 GiB of database) refuse ingestion and provisioning with
  507.

Differences from the Node receiver:

- The Node receiver still bounds attempts per network, with a coded address in
  memory. This one has shared limits only.
- Raw-ping retention is counted in UTC days instead of a rolling 90 × 24 hours.
- Finalization diagnostics persist from the latest pass instead of living in
  process memory.
- There is no restore fence. **Never restore this object with Durable Object
  point-in-time recovery.** It would roll back publication markers, and a week
  published twice under the same noise seeds exposes the exact difference. For
  30 days after this version first starts, it would also bring back the coded
  addresses an earlier one stored.
- Public aggregate pages are cached in Cloudflare's cache for at most 60
  seconds and never past UTC midnight.

## Going back to the version before

`wrangler.jsonc` declares no new Durable Object migration, so Cloudflare can
return to the version before under Deployments. That version creates its key
table again and stores coded addresses again from its first request, so the
privacy pages would have to say so on the same day. Reports of a day that was
still open under this version are kept, but the version before does not count
them.

## Rate limits

`wrangler.jsonc` binds three Workers rate limiters. They replace the edge WAF
rule the [tunnel recipe](../../deployment/telemetry/README.md#single-host-cloudflare-tunnel)
recommends. They are per location and eventually consistent, so treat them as
cost ceilings, not accounting:

| Binding | Applies to | Key | Limit |
| --- | --- | --- | --- |
| `LITE_PER_IP_LIMITER` | `POST /v1/lite/<source>`, including refused and oversized bodies, plus installation requests described below | IPv4 address or IPv6 /64 | 60 per 60 s |
| `LITE_GLOBAL_LIMITER` | Lite and installation requests that passed the per-network limit | one shared key | 1,200 per 60 s |
| `READ_PER_IP_LIMITER` | public aggregate cache misses, enabled download reads, `GET /insights/data` before session verification and every operator request before key verification | IPv4 address or IPv6 /64 | 60 per 60 s |

At `/v1/installation/station`, both limiters for Lite ingestion also apply to
`DELETE` and, when installation analytics is enabled, `POST`. The Worker
rejects query strings on those requests and on `GET /v1/public/downloads`
before checking the limits. Download reads require distribution history.

The limiters' `namespace_id`s (4201–4203) must not collide with other Workers
on the same account; the push gateway uses 4101–4110.

## Cost on the Workers Free plan (estimate)

Each accepted ping is one Worker request and one Durable Object request. It
writes the ping row and its index entry and increments the capacity counter and
the day's count. Erasure and retention later write it twice more. That is roughly
seven rows written per ping over its life. Workers Free allows 100,000 Durable
Object rows written per day, which suggests roughly 14,000 accepted pings per day,
the default limit. **This is
arithmetic, not measured billing.** Before relying on a plan, check Cloudflare's
current allowances and the account's usage graphs. Dashboard loads read about
one row per stored marginal in their window plus today's pings.

## Deploy (owner)

Kontour deploys the hosted service from its own infrastructure. Merging a change
here does not deploy it, and nobody should deploy the hosted service from a
checkout of this repository.

**Running your own copy.** Set your own hostname, IDs and values in
`wrangler.jsonc`, and check the bundle first:

```sh
cd deploy/telemetry-worker
npx --yes wrangler@4 deploy --dry-run --outdir /tmp/telemetry-worker
```

**Warning: a plain `wrangler deploy` removes settings that exist only at
Cloudflare.** It makes `wrangler.jsonc` the whole configuration: variables you
added in the dashboard are deleted, and limits, schedules and bindings are
replaced. Keep every value in your file, or pass `--keep-vars` to keep the
variables. Secrets are not deleted. To keep your data, never rename the Worker
or its Durable Object class, and leave `migrations` as it is.

A new copy also needs an operator key:

```sh
# Generate the private operator key and keep it in the owner's password manager.
printf 'sto_%s\n' "$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n')"
npx --yes wrangler@4 secret put OPERATOR_KEY      # paste the key at the prompt
```

The first deploy creates the Durable Object class (migration `v1`), the custom
domain and its DNS record. The configuration serves only the custom domain;
`workers_dev` and preview URLs are off.

**Domain ownership.** `telemetry.kontourai.io` is managed with Kontour's
infrastructure. This repository owns the Worker's code and the names of its
bindings. For your own copy, replace the hostname in `routes`.

Provision one source for Station. It lists every release ring's channel;
each ping carries its own channel, and a channel the source does not list is
refused with 400. The publisher comes only from this mapping:

```sh
curl -s -X POST https://telemetry.kontourai.io/v1/operator/lite/sources \
  -H "Authorization: Bearer $OPERATOR_KEY" -H 'content-type: application/json' \
  -d '{"id":"station","publisher":"kontour","channels":["nightly","preview","stable"],"registryIds":[],"releaseVersions":[],"versionPolicy":"semver"}'
curl -s -H "Authorization: Bearer $OPERATOR_KEY" https://telemetry.kontourai.io/v1/operator/storage
```

**Never revoke `station` while builds post to it.** Every released build posts
to the baked-in `/v1/lite/station`, and senders record a refused ping as
dropped without retrying, so revoking it silently loses every ring's pings
until a new build ships with a new URL. Provision its channel list final up
front (every channel a released build can report). Sources cannot be edited
yet: changing `station`'s catalogs or channels in place needs an operator
update route, which is future work. Until then, version estimates for
`station` come only from the `releaseVersions` provisioned with it.

An empty `releaseVersions` with `semver` admits every valid version but
publishes no public version cells. To publish version estimates, list the
public release versions, which are frozen per published week. Every ring's
senders post to `https://telemetry.kontourai.io/v1/lite/station`, the one URL baked into official
builds through `STATION_AUTHOR_TELEMETRY_ENDPOINT` (see
[author telemetry in official builds](../../docs/guides/release-rings.md#author-telemetry-in-official-builds)).
Setting that variable is a separate owner-gated activation.

## Browser sign-in

Protect `/insights` and all its child paths with a Cloudflare Access application
and an explicit owner allow policy. Configure `ACCESS_TEAM_DOMAIN` with the
team hostname (`example.cloudflareaccess.com`) and `ACCESS_AUDIENCE` with that
application's audience tag. These are trusted deployment settings; neither is
accepted from the request. Use the same settings for tests of the deployed
application and the Worker deployment.

The Worker verifies the Access JWT's RS256 signature against that team's JWKS,
issuer, audience, expiry and subject. A user email must be present. Missing or
invalid sessions return 401; missing configuration returns 503. Only
`GET /insights/data` accepts this session, and it exposes only aggregate reads.
The administrative `/v1/operator/*` routes still require the operator key;
login grants no source-provisioning or revocation authority. The dashboard
sends its same-origin session, never an operator key, and removes a previously
stored dashboard key from local storage. Sign out uses Access's logout route.

## View the dashboards

[Private Insights](https://telemetry.kontourai.io/insights) uses Cloudflare
Access sign-in. It never asks for the operator key.

- **Overview** compares the last 7, 28 or 42 closed UTC days to the preceding
  period of equal length. Choose a measure and switch between a comparison
  line, bars for the selected period and a table with both periods.
  A missing activity row leaves a gap. A report with no successful turns
  counts as zero active installations. Comparison totals include only dates
  with observations in both periods and show the number of paired days.
  A closed day may still receive delayed reports.
- With anonymous reporting alone, Overview counts reports by arrival day.
  It cannot identify use outside the operator's own testing. With the
  installation preview enabled, Overview uses opt-in activity days instead.
  Choose Regular use, Kontour internal or Testing. These groups are
  self-selected. Weekly active and returning installations always cover the
  last seven closed days. Summing the daily active series counts
  installation-days. Return rates show eligible enrollment counts and wait
  for the retry window to close. The signed-in export groups those returns by
  Monday enrollment week in `installations.weeklyRetention`. Each offset
  includes enrolled, eligible and observed return counts. A zero denominator
  means pending. The first week may start before the retained window.
  `installations.versions` groups reported days by population and base
  version with report and active counts. If `versionsTruncated` is true,
  the 4,096-row limit was exceeded. Do not infer a complete version trend.
  First observed versions do not establish release dates or upgrades.
- **Anonymous reports** remains separate in either mode. Filter the archive
  to activity or breakdowns. It includes today's partial arrivals, first
  activity flags, new telemetry histories, reported harnesses, versions,
  platforms, surfaces and per-engine buckets.
- **Methodology** explains coverage, units and timing, with links to the
  aggregate JSON and download sources.

[Public usage](https://telemetry.kontourai.io/public/) shows up to four
published weeks. The current week closes Monday UTC. Choose a week for
the headline and breakdowns, or limit the view to weekly activity. If no
displayed estimates clear their thresholds, the publication dates remain
visible. Low signal cannot establish zero activity. **Distribution** loads
public download snapshots separately when opened and links to npm and GitHub.
**Methodology** explains privacy noise and the limits of the estimates.

Weekly activity and breakdowns use separate noisy estimates. The dashboard
never adds them together. Each card shows a cell only above a
Bonferroni threshold for its m candidate cells, `ln(m / (0.05·(1+α))) / ε`
with α = e^(−ε), so a card has at most a 5% chance of showing any false bar.
Everything else reads "within noise". It names a top harness or platform
only when the leader also beats its runner-up by the 95% bound for the
difference of two noisy cells (about 1,151). Values are daily reports with
privacy noise, not people.

Both pages load only same-origin script under a `script-src 'self'` policy and
write data through `textContent`.

### Report explorer Feature Preview

The Worker operator can enable the read-only explorer by setting
`INSIGHTS_EXPLORER_ENABLED` to the exact string `true` in the Worker's live
variables. It is off by default; removing the variable or setting it to `false`
removes the explorer on the next page load. This standalone hosted Worker has
no Station runtime Feature Preview registry: the Worker variable is its preview
gate. It does not grant access; Cloudflare Access still protects Insights and
its data. The existing dashboard remains available when the preview is off.

Open **Explorer** in Private Insights. Choose UTC arrival dates,
date grouping, and one dimension/value, then Apply. Calendar weeks start Monday;
the first/last groups may cover only the selected dates. Report shares use all
received reports in each selected date group; multi-value dimensions can sum
above 100%. Today and unfinalized days remain explicitly provisional. A zero
cell means no retained report for that value, not proof of inactivity or delivery.

Save named views in this browser (up to 20), put the filters in the address bar
for sharing with another authorized owner, or download CSV. Saved definitions
contain filters only, not report data or credentials. Browser storage refusal
does not block filtering or export. Old views outside the retained date range
need updated filters. On-screen tables show at most 2,000 rows; CSV includes all
rows of the current selection.

The explorer reuses the authenticated aggregate JSON already loaded by the
dashboard: it adds no receiver reads, writes, identities or background work.
It cannot cross-filter independent marginals (for example, version within
Linux) or compute unique installations or retention. Promotion needs real owner
browser evidence for filters, export and saved-view recovery, plus bounded
rendering under the largest retained dimension set.

Private Insights links to its exact JSON, public estimates, GitHub desktop
asset counts and npm CLI downloads. Its expandable explanation distinguishes
received reports, local telemetry-history age, downloads and completed upgrades.
GitHub's asset counters include automated requests and updater packages;
replacing a rolling asset loses that asset's earlier counter. Neither GitHub
nor npm counts people or successful installations. Keep historical download
snapshots separately before deriving trends.
The manual [passive report](../../packages/telemetry-broker/README.md#passive-distribution-report)
fetches assets for every release; use its optional scoped read-only GitHub
token for large histories, which can exhaust the unauthenticated quota. It
refuses a partial summary. The linked desktop release JSON is a single-release view,
not an all-time product download total.

The public page's false-bar bound applies per card. A displayed platform or
leader can still be a noise false positive, especially at low volume; it is
not evidence that an installation on that platform reported. Use exact private
reports when investigating collection. Never subtract exact private counts
from public estimates in a public report.

Disable automatic Cloudflare Web Analytics injection on the telemetry hostname.
The dashboard's CSP intentionally permits only its own scripts, and app usage
collection belongs to the disclosed server sender. An injected Cloudflare
beacon will be blocked by CSP; do not widen this dashboard's policy to collect
browser visits as app use. Website traffic analytics for `station.kontourai.io`
are separately owned by `kontourai/station-site`.

## Check

```sh
npm run test:focused -- deploy/telemetry-worker/test/ingest.test.ts \
  deploy/telemetry-worker/test/lifecycle.test.ts deploy/telemetry-worker/test/pages.test.ts
node scripts/tsc-slot.mjs -p deploy/telemetry-worker/tsconfig.json --noEmit
npx tsx deploy/telemetry-worker/test/preview-server.ts 48792   # seeded local preview
```

The tests run the real `LiteReceiver` class and SQL over Node's SQLite, reached
through the same namespace binding and fetch protocol the Worker uses.
`restart()` replaces the object over the same database to model eviction. The
page tests run the served scripts in jsdom against the Worker's own answers.
The preview server seeds synthetic pings through the receiver's own ingest and
maintenance and serves both pages locally. `--with-tokens` adds a simulated
token dimension to preview that panel.

**Limits of this evidence.** A local `wrangler dev --local` run exercised
ingest, replay, conflict, refusals, operator auth, the insights and exact views,
storage, the public route, the pages and the per-IP limiter under the Workers
runtime. The alarm path and the clock-fault guards (backward step, forward
jump, a jump past raw retention) ran only under Node's SQLite, with a fake
clock; the local Workers runtime's clock cannot be moved. Nothing here establishes
deployed behavior, custom-domain routing, Cloudflare's logging and retention,
limiter accuracy, or plan sufficiency.

## Installation analytics and distribution

Both Worker switches default to off. Leave them unset during deployment until
the [release checks](../../docs/guides/release-rings.md#qualify-installation-analytics)
and data-handling review are complete. The switches do not grant consent.
The existing anonymous protocol, network-day privacy mechanism and publication
schedule stay independent.

- `INSTALLATION_ANALYTICS_ENABLED=true` accepts `POST /v1/installation/station`
  and adds an aggregate-only `installations` section to signed-in Insights and
  operator Insights. Each report covers one closed activity day from the last
  seven days. The receiver checks a closed versioned shape, caps bodies at
  1 KiB, enforces the edge rate limits, and stores the first accepted report
  for each code/day. An identical replay acknowledges its UUID. Conflicting
  days or UUIDs return 409. The receiver sees self-reported groups and outcomes.
  They have no independent proof of human involvement.
- `DELETE /v1/installation/station` accepts the random 32-byte deletion
  capability encoded as a lowercase hex JSON string. The hash selects the
  enrollment. Deletion remains available with ingestion disabled. A short-lived
  tombstone blocks in-flight replay through the retry window. Hourly maintenance
  removes activity older than 90 UTC days and expired tombstones. Recovery
  history and the prohibition on restoration described above apply here too.
  Do not enable request body logging.
- Regular use is selected initially. Internal and testing views are separate.
  Returning means a successful turn on at least two of the past seven closed
  days. Exact-day return rates include only enrollments whose target day has
  passed the seven-day retry window. Missing reports, code resets, copied homes,
  automation, older clients and self-selection limit interpretation. Anonymous
  reports are unclassified. Never subtract these populations from each other.
- `DISTRIBUTION_HISTORY_ENABLED=true` enables daily snapshots during hourly
  maintenance and `GET /v1/public/downloads`. The last 90 days of complete
  snapshots include yesterday’s npm CLI requests and lifetime counters for
  the two rolling Nightly desktop installers, keyed by GitHub asset ID. A
  replacement starts a different series. No updates, checksums or signatures
  are added to installer counts. Automation can request installers too.
  Missing source data leaves a gap and is retried on the next maintenance pass.
- `POST /v1/operator/lite/reconcile` requires the operator key and a JSON array
  of 1–256 distinct v4 event UUIDs from controlled Station outboxes. The result
  contains the submitted count and matched counts by UTC arrival day for source
  `station`. Include ambiguous transport failures. Never submit other people's
  outboxes or record the request body. Reconciliation cannot detect unknown
  internal homes or identify people.
