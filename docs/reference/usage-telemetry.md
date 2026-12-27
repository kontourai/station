# Usage telemetry

Station product telemetry is server-side only and sends no prompts, paths, repository names, hostnames, branches, account identities, or other free text. It does not read third-party vendor configuration or credential homes.

Home shows a **Usage sharing** card under the message field, ahead of the other
cards, with the combined choice. Detailed is unavailable in the combined choice
when Kontour's build-provided receiver accepts Lite only. The card selects the
setting in force: a fresh install preselects Anonymous usage counts, and a saved
Detailed preference awaiting renewed confirmation shows Detailed. If the two
destinations differ, no option is selected and **Save choice** is disabled until
an option is chosen. **See exactly what is sent** opens what Anonymous usage
counts include. **Save choice** confirms the choice: the host saves it, and a
send then rests on that confirmation for the saved choice. The
× closes the card and decides nothing: it records no notice, confirms no choice
and writes no choice, so until a choice is confirmed, here or in Settings →
Privacy & sharing, anonymous counts stay paused, and the card says so.
A start from a terminal prints how to confirm a choice; printing it confirms
nothing. All the browser keeps is that the card was closed, and when. While the
choice is unconfirmed, the card comes back once, on the first Home visit at least
seven days later; closed again, it stays closed until the wording changes. The card is shown
once on a new Station's Home, even when the notice was already printed to the
log (the card is still shown), and on any other Home only while a choice is
outstanding for the current wording. Where nothing has an address to send to
(no product endpoint and no author's endpoint), the card isn't shown: the choice
would change nothing. No screen opens the two-action sharing
dialog on this tree (Home's card replaced it); the component remains until it is
removed, and a direct action in it applies its named choice to both
destinations, with initial keyboard focus on the selected radio, or the first
radio when none is selected, applied after the launch dialog closes when
startup is still covering the app. Settings → Privacy & sharing uses the same
labels:

| Display label | Config/API/CLI value | Meaning |
| --- | --- | --- |
| Don't share | `off` | No automatic usage sharing. |
| Anonymous usage counts | `lite` | One daily aggregate, without an installation ID, account identity or content. An explicit confirmation is required. |
| Detailed usage to help improve Station | `full` | Classified usage events with a monthly rotating installation code. Selecting this choice shows What's included; saving acknowledges that displayed revision before enabling detailed sharing. |

Each choice has a short explanation and the same row spacing. Detailed's
**What's included** begins with a short list: app/build and device information,
feature and connection outcomes, the anonymous daily counts (sent without a
code), a destination-specific monthly code, and the
account/content/path information that is never collected. The full server-owned
field definitions remain available in a nested, initially collapsed
**Technical details** disclosure. Its position does not change the revision
that Save acknowledges.

In **Settings → Privacy & sharing**, the usage sharing options stay unselected
until Station has a status to show. Opening the page leaves consent unchanged.
If the sharing status fails to load, **Retry** checks it again without reloading
the page or saving your edits. **Retry loading** checks which choices you can
make when Station cannot load the sharing options.
Choosing an option creates a draft and reveals the **Save / Discard** bar.
Detailed shows the same inline explanation
as first run and says to select **Save** to confirm. Only that Save action sends
the required acknowledgements and writes the choice; the Settings intro does
not send users back to the page they are already on.

The primary choice applies to Kontour and the configured additional destination.
With a Lite-only Kontour receiver, use **Advanced** to choose Detailed for a
compatible additional destination. An existing Kontour Detailed preference
uses anonymous daily counts, subject to its saved choice and policy.
Saving an available Detailed choice acknowledges each selected destination separately
before storing `full` for both. Kontour's acknowledgement is bound to its
build-provided address as well as the displayed definition revision. Without a
Kontour address, its stored choice cannot produce traffic; a newly configured
or changed address requires review again. An additional configured endpoint is introduced as **Additional destination:
&lt;host&gt;**, without its path, credentials or query. The disclosure projects only the additional host for environment-configured addresses too; full addresses stay out of that response. Third-party destinations
are excluded from first run. Their separate controls, existing built-in choices,
connection details and local history live in the collapsed **Advanced** section.
Advanced retains independent choices and the same three option labels. Importing a `full` setting does not acknowledge unseen details. Settings requires an explicit Detailed choice bound to the displayed revision before it creates that acknowledgement; a changed revision requires choosing Detailed again.

Closing the card preserves the existing setting (the new-install default is
`lite`) and records nothing. Merely displaying the card, even past
its ten-second send interval, records nothing and does not enable daily counts:
a daily count needs a confirmation receipt for the saved choice, which only a
saved choice writes (Save choice, Settings, `station telemetry confirm`, or an
explicit `STATION_TELEMETRY_TIER`).
In the two-action sharing dialog component (no screen opens it today), Lite is preselected
and **Share anonymous counts** confirms it; choosing **Don't share** changes the
button to **Turn off**, which saves Off. Detailed sharing has its own
confirmation. **Not now**, close, Escape and backdrop dismissal defer the
decision without saving a choice.
Save choice on the visibly presented card also records the notice with the
choice, which no send rests on. On the card the host
stages the receipts first, under a journal (`config/telemetry-consent-pending.json`)
that keeps every send closed, then writes the chosen preference, then completes
the choice; saving Don't share therefore cannot temporarily enable a count.
Closing during a pending Save does not record early; that save owns the choice.
Closing never writes a notice or a choice.
A usage-sharing-only save applies through the Station settings store without
waiting for Agent configuration or nearby discovery.
A failed choice
save records no notice. On Home's card the choice and its receipts are one
request, and only a host whose status reports `bundledConsent` is sent it.

How a choice is applied, and what holds sending while it is:

- **One lock.** Every change to consent under a Station home (a choice, the
  undo of an unfinished one, a separate receipt write from Privacy & sharing or
  Advanced, and the notice a terminal or headless start records) runs under one
  exclusive lock file, `config/telemetry-consent.lock`. It names its owner and
  process. A lock whose process is gone is broken by renaming it away, and so is
  one that names this very process but an owner this process does not hold (a
  run that died and whose process id was reused, as after a container restart).
  It is never broken by age, and a lock held by a live other process is waited
  for, then the choice is refused (409 `telemetry_consent_busy`). Two Station
  processes on one home therefore cannot interleave. Every preference write that
  can change a usage-sharing tier (Settings, Advanced, an older client) takes the
  same lock, after an unfinished choice has been undone under it; while that
  cannot be undone, such a write that changes a tier is refused with 500
  `telemetry_consent_recovery_pending`, so a tier saved meanwhile is never put
  back by that undo later. The same refusal applies while Station is still starting and the
  service is not built yet, if a journal stands.
- **One journal, written first.** Under the lock, before anything is written, the
  host creates `config/telemetry-consent-pending.json` exclusively. It holds the
  choice's id, the tier in `app.json` before and after (noted from the
  preference write's own input, before it lands) and, for every record the choice
  writes, the raw bytes it replaces (or that there were none) and the exact bytes
  it will write. A journal that already stands is undone first, or the new choice
  is refused with 500 `telemetry_consent_recovery_pending`; it is never written
  over.
- **Delivery is held while it stands.** Nothing is admitted for the daily count
  or for Detailed product usage while the journal exists: a flush already running
  cannot reserve a day or send, and a service that finds the journal after a
  restart undoes it before admitting anything.
- **Both stores are undone from it.** If the preference is refused or cannot be
  written, or the choice cannot complete, the host puts back the tier (where it
  still holds what the choice wrote) and every record that still holds what the
  choice wrote, then removes the journal. A receipt or tier someone else changed
  since is theirs and stays. If either cannot be put back the journal stays,
  delivery stays closed, nothing new is accepted, and the next choice or start
  tries again; the response is 500 `telemetry_consent_recovery_pending` on every
  path where something is left un-undone.
- **Only a clear absence is clear.** A journal that cannot be read, or does not
  validate (the schema, every record, every field), is not trusted and not
  removed: delivery stays closed. Only a read that finds the file absent counts as
  no journal.
- **What it holds.** The journal holds the sends that rest on the receipts and
  tier a Home choice changes: the daily anonymous count and Full product usage
  for Kontour and the additional destination. Plugin telemetry that Station's own
  daily and Full flush starts waits while a journal stands (those flushes return
  first), but plugin telemetry rests on its own consent, not on these receipts.
  Built-in feedback, including a tier-lowering reason, and plugin feedback are
  not held: each is governed by its own consent.

**Resetting by hand.** Two things can leave Station unable to finish a choice
without help. A journal that cannot be read or does not validate keeps the daily
count and Detailed usage closed, and the usage-sharing card answers a new choice
with "Your sharing choice could not be saved or fully undone, so Station sends
nothing until it is undone. Try again, or restart Station." A lock that never
clears answers every choice with 409 `telemetry_consent_busy`, even after a
restart (the lock file is unreadable or empty, or a live process that is not
Station holds that process id). If neither a retry nor a restart helps, stop
Station and do the following. It restores what the journal's undo would have.

1. **Locks.** Delete `config/telemetry-consent.lock` if it is there. For a busy
   state that never clears, that is all you need.
2. **Read the journal.** Open `config/telemetry-consent-pending.json`. Its
   `before` and `intended` values for a Detailed receipt are base64 of the whole
   file; `tier` and notice values are plain JSON. If the journal is not valid at
   all, there is nothing to read: skip steps 3 to 5, delete the journal, start
   Station and save a choice in Privacy & sharing. Until you do, the files as
   they stand apply: a receipt, notice or tier the interrupted choice staged
   stays in force, which can already allow sending (for example Detailed with
   its staged confirmation). Station is stopped during these steps, and while a
   journal stands Station refuses every new choice and every tier change, so the
   choice cannot be made before the journal is deleted.
3. **Detailed receipts**, for each `receipt` record
   (`config/usage-telemetry-disclosure.json` for `operator`,
   `config/usage-telemetry-disclosure-kontour.json` for `kontour`). Only if the
   file's current bytes equal the base64 `intended` decoded: put the decoded
   `before` bytes back, or delete the file if `before` is `null`. Do not delete a
   receipt that held a confirmation before the choice. Otherwise leave it (it
   was changed since, and is the person's).
4. **Notices**, for each `notice` record in `notices` of
   `config/telemetry-daily.json`. Only if the entry for that publisher equals
   `intended`: put `before` back, or remove the entry if `before` is `null`.
5. **Preference.** If `tier` is `null` the choice never reached the preference:
   leave `config/app.json` alone. Otherwise, per key in `telemetryTier` of
   `config/app.json`, only where it still equals the key's value in
   `tier.intended` and differs from `tier.prior`: set it to `tier.prior`'s value,
   or remove the key if `tier.prior` has none (if `tier.prior` is `null`, leave
   `telemetryTier` empty).
6. **Delete the journal**, then start Station.

Station then sends whatever the restored choice allows. If the restored choice
was a saved anonymous-counts choice, counts resume with the first full UTC day
of sharing; if
nothing was saved, or the choice was Don't share, nothing is sent until a
choice is saved on Home or in Privacy & sharing.

The request carries nothing but the choice and its receipts. In Privacy & sharing and
Advanced a Detailed acknowledgement is written separately, then the choice, and
the saved choice is itself the confirmation; neither records a notice. Viewing
Privacy & sharing also records nothing. DNT still refuses notice writes.
Headless starts with an outstanding choice print how to confirm and record
nothing: printing is not confirming. A foreground or background `station start`
prints that again while an unfinished choice's journal stands, because what that
choice saved is undone on the next start and is not a confirmation yet; the
server's own standard error goes to the instance log, never to that terminal.
Under a managed policy with `limits.telemetry: false`, neither `station start`
nor a headless server prints it. A status fetch alone never records
presentation. A confirmed choice means the card is not shown on a Home with
work; a changed notice revision shows it again. Off remains available in
Settings. Resetting Station settings preserves sharing choices.

When Do Not Track is on, the shared callout says: “Do Not Track is on, so nothing
is shared. The choice below applies if you turn it off.” Saving records the
chosen setting for both built-in destinations without creating an acknowledgement.
A Detailed choice without a current acknowledgement remains pending after Do
Not Track is removed; a previously valid acknowledgement retains its existing
meaning. Save failures use the existing page-callout tone system and leave the
choice available to retry or dismiss.

The app-wide disclosure stays closed when both effective publishers are Off
and no product endpoint is configured. After a successful Off/Lite save, a
device refused acknowledgement remembers a local decision for this host and
disclosure revision across reloads. It does not create a server receipt or
authorize Full; a changed revision or a saved Full choice prompts again.
Setting-save failures show the server's refusal message.

A standard paired device may lower or keep tiers. Only the operator (including
one of the owner's own devices with
[owner-device standing](../security/remote-access-threat-model.md#owner-device-standing-2026-11-02))
or a device with `access:manage` may raise tiers. Agent-originated requests cannot
change telemetry choices or acknowledge the
disclosure, even with `access:manage`.
`GET /api/usage-telemetry/disclosure` (and the acknowledgement response) reports
`capabilities` for the calling credential, decided by the same gates as each
write: `acknowledge` (the acknowledgement POST), `recordNotice` (the Lite notice
POST), `lower` (a tier write that keeps or lowers every destination) and `raise`
(a tier write that raises any destination). It also reports `defaults`: for a
destination with no saved choice, the tier a write is compared against, which
is Off until confirmed. The comparison ignores Do Not Track because it blocks
sending while preserving the choice. The usage-sharing prompt does not
open for a caller that cannot complete it: outside DNT confirming a choice
needs `raise` (closing the card records nothing), and under DNT a kept or
lowered choice needs `lower`. Standard paired devices lack the
authority to confirm sharing on a fresh host. Under DNT they can save a kept
or lowered choice. The prompt, Settings and Advanced
controls disable each choice the server would refuse and say that more sharing
is chosen on the host computer. A device that cannot acknowledge is told that
Detailed is confirmed on the host computer instead of being asked to save it.
Settings offers no choice until the disclosure has loaded. If that read fails
before any answer, only Don't share is offered, with Retry loading; the server
still decides whether the write is allowed. An earlier answer holds through a
failed refetch, and a failed read of the Kontour destination's disclosure
alone limits neither the choices nor the destination line. Hosts that do not report `capabilities` keep the
earlier behavior.
`STATION_TELEMETRY_TIER` and the legacy boolean environment aliases supply
defaults, reported as `environment`, and cannot grant Full. Only the explicit
tier variable confirms Lite. Hosts that previously
relied on `STATION_PRODUCT_TELEMETRY_ENABLED=true` (or its legacy alias) plus a
receipt now resolve to unconfirmed Lite and stop Full delivery. To resume Full events, explicitly choose operator Full in
Settings or run `station telemetry set operator full`, then acknowledge the
current disclosure in Settings. Explicit stored choices take precedence over
environment defaults; DO_NOT_TRACK always wins.
After migration only `telemetryTier` is persisted. Legacy boolean writes are
translated into tier changes under the same authorization rules.


Open **Settings → Privacy & sharing → What usage sharing includes** to review
the fields this Station reports. The disclosure is separate from the sharing
choice and does not change it.

## Disclosure and activation

Telemetry has per-publisher `off`, `lite`, and `full` tiers. Kontour/operator default to Lite; third-party plugin publishers default Off and require explicit opt-in;
Off permits no product traffic to that publisher, and Full requires explicit choice
and the current disclosure receipt. A [managed policy](../guides/managed-policy.md#capability-switches)
with `limits.telemetry: false` forces Off for every publisher with reason
`managed`, ahead of every other input, and stops OpenTelemetry export as well.
`DO_NOT_TRACK` with any value except empty or
`0` forces Off for every publisher. Saved `telemetryTier` choices precede
`STATION_TELEMETRY_TIER`, then the legacy product-enabled aliases.
Distribution/operator policies can lower the default, never raise it to Full;
explicit user choice wins except for DNT and the Full disclosure requirement.

The server sends independently to the `kontour` build-time author address and
`operator` configured address, each under its own resolved tier. Neither address
replaces the other. An empty author build constant is inert, including when a
runtime environment variable of the same name is supplied. Source builds have
no author address. Official release producers can bake the public endpoint only through the
[owner-gated build variable](../guides/release-rings.md#author-telemetry-in-official-builds);
leaving it unset preserves the empty constant. A build address under
`/v1/lite/` only receives Lite daily counts and fixed-choice feedback.
The existing Full acknowledgement covers operator only. Author Full requires a
separate receipt bound to Kontour, the current inventory and the displayed
build destination. Settings saves each required acknowledgement before changing either built-in
preference to Full; Home's card stages them with the choice under its journal and
completes them only once the preference is written. A refusal prevents the
preference write; an acknowledgement for one destination never authorizes the other.

Headless starts with an outstanding choice print what Lite would send and how
to confirm: in Settings > Privacy & sharing, or from a terminal that is paired
with that Station (`station stations add <name> http://127.0.0.1:<port> --pair`,
then `station telemetry confirm --tier lite --station=<name>`; a terminal that
was never paired with it is refused, and so is a bare `localhost` address). A
listener bound only to a non-loopback address prints the in-app choice alone.
`station telemetry confirm --station=<name>` saves Lite for both built-in
destinations, and `station telemetry confirm --tier off --station=<name>` turns
them off. You can
also write the per-publisher `telemetryTier` map with `station config set`, or
set `STATION_TELEMETRY_TIER=lite` or `off` for a headless deployment. The
explicit environment value `full` confirms Lite only, and legacy enabled
environment aliases do not confirm sharing. Saved choices take precedence.
Log output has no effect on delivery eligibility.

Built-in daily delivery requires a confirmation in
`STATION_HOME/config/telemetry-daily.json`. The confirmation records
`publisher`, `tier`, `inventoryRevision`, `confirmedAt` and `via`. The status
API exposes these records as `liteConfirmations`. An existing explicit tier
migrates to a confirmation. Installs with only an old shown notice remain
paused until a choice is confirmed. The Lite notice POST remains compatible
with older clients and plugin publishers.

A native phone without a saved Station shows connection setup first; it does
not open the Station's disclosure until there is a real
connection target. This changes presentation only and grants no consent.
Distributions do not supply this copy or its controls.

A saved legacy false migrates to Off for both built-in publishers. Saved true
with a current receipt migrates to operator Full; without it, operator Lite.
Kontour remains Lite when migrating true because an operator disclosure cannot
authorize a different publisher. New inventory fields invalidate old receipts.
The legacy boolean remains an input for older clients, including withdrawal;
`telemetryTier` is the canonical setting. A Full inventory change requires a
fresh Detailed acknowledgement.

Use `station telemetry status` to read effective tiers and reasons (`DNT`,
`managed`, `policy`, `default`, `user`, `disclosure`, `environment`) from a running Station. Use
`station telemetry set operator off` or `station telemetry set kontour anonymous`
to save a single publisher choice. For `kontour` and `operator` only, `anonymous`
is an input alias for `lite`; `lite` remains accepted and is the stored value.
Plugin publishers accept `off|lite|full`, never `anonymous`.
`STATION_TELEMETRY_TIER` also retains `off|lite|full`. Requesting Full without its
receipt remains Lite. These commands support the normal target/credential flags. The status API also
returns the exact Lite field catalog alongside its revision so a notice consumer
can display the server inventory rather than an older bundled copy. Use `station telemetry outbox` or
`station telemetry outbox --publisher operator` to inspect the bounded ledger.
Settings always exposes Kontour and Operator controls, plus any registered publisher. A failed status read is shown explicitly; Full stays disabled unless status reports `fullAvailable: true` for that publisher. Older servers without this field leave Full disabled in Advanced. A configured Lite-only Kontour receiver reports `endpointConfigured: true` and `fullAvailable: false`. The acknowledgement endpoint refuses Detailed for that receiver with HTTP 409 and `telemetry_detailed_unavailable`.
Settings exposes a collapsed **What was sent to {publisher}** section below each publisher’s tier row, showing
the newest 50 records for that publisher and an explicit empty/error state.
Sent entries have a collapsible JSON viewer. Unsent entries expose only their
reason and observation count, with Off/DNT/disclosure/notice/unconfigured
classified as suppressed and transport/rejected/overflow/expired as dropped. There is no
payload viewer for either unsent category. Refresh reads the current ledger.
Opening status/outbox views refetches their current data. Tier writes refresh
both views, including after a partial Settings failure; Full acknowledgement
refreshes effective status again, so a cached Lite label does not outlive Off
or a newly admitted Full choice.

`station telemetry producers` is unrelated to these tiers: it manages the
tokens external programs use to add rows to this Station's local monitoring
history. See [Telemetry ingest](api.md#telemetry-ingest).

The acknowledgement POST must include acknowledgementProtocol:2 and the inventoryRevision the UI displayed. Missing/unsupported acknowledgement versions return 426 with update guidance; a missing revision returns 400 and a stale revision returns 409; an older UI cannot acknowledge metadata it does not display. The service also refuses a mismatched revision before writing. The handshake and disclosure publish this feature version; client/server protocol2 retains core protocol1 admission. An older installed UI only shows its existing generic acknowledgement failure until updated. New metadata stays inactive; no legacy sender fallback runs on this host. For author Full, read `GET /api/usage-telemetry/disclosure?publisher=kontour` and
include `publisher:kontour` and its exact `destination` in the acknowledgement POST.
An absent author build address or changed displayed destination returns 409.
The author receipt is `STATION_HOME/config/usage-telemetry-disclosure-kontour.json`;
an operator receipt cannot authorize it. The default selector remains operator.

A receipt records its acknowledgement timestamp and the SHA-256 revision of this inventory under `STATION_HOME/config/usage-telemetry-disclosure.json`. A changed inventory invalidates an older receipt and stops emission until it is shown and acknowledged again: new data must not leave before the user has seen it.

Full disclosure wording revision 2 participates only in the acknowledgement hash;
batches and probes use the separate data inventory revision. Existing
acknowledgements were reset because the earlier lede overstated anonymity; the
accurate pseudonymous disclosure must be acknowledged again before Full resumes.
Under DNT, the disclosure offers Off, Lite, and Full saves without writing an
acknowledgement. Full saved this way remains pending; after DNT is removed the
card appears again on Home, and only the confirmed choice's anonymous counts are
sent until Full is allowed. The acknowledgement
API returns 409 while DNT is active.

See the [decision and full-map concurrency limitation](../decisions/telemetry-tiers.md#consent-repair-after-foundation-review).

For a company distribution built from source, configure only the operator
receiver to send product counts to your company. The Kontour build address
is empty there. For an official distribution, configuring the operator
adds a second destination. Each publisher has its own event IDs, choices
and delivery results. Compare like tiers rather than joining events by ID.
For more stores, fan out after ingestion at the operator receiver within the
disclosed policy. The optional Kontour installation study does not fan out.
OTel metrics and traces have a separate destination and cannot establish
the product receiver's population or delivery.

When an operator configures `STATION_PRODUCT_TELEMETRY_ENDPOINT`, Station POSTs
batches directly to that full address. It does not append an ingestion path.
`STATION_PRODUCT_TELEMETRY_KEY`, when set, is sent only on Full requests as that endpoint's
`x-api-key` header. `STATION_OTEL_API_KEY` remains exclusive to OTLP exports.
The legacy product aliases are `STATION_TELEMETRY_ENDPOINT` and
`STATION_USAGE_TELEMETRY_KEY`; the legacy OTLP key is
`STATION_TELEMETRY_API_KEY`. A valid nonempty canonical value wins over its
same-destination alias. Blank values are absent; invalid boolean values are
ignored before trying the alias and default. Bootstrap notices name invalid,
legacy or conflicting variables without printing their values. Aliases remain
supported until a separate release decision removes them; neither destination
ever falls back to the other destination's key.

Full telemetry is pseudonymous, not anonymous. Its installation hash rotates
monthly and is never linked to an account by Station. The Full payload carries
SHA-256 of a random UUID concatenated with the publisher ID and UTC `YYYY-MM`. Upgrading from the permanent `sha256(uuid)` scheme immediately changes existing receivers’ `distinct_id`; historical installation series do not continue under the new ID. Station does not send a migration link. The UUID is persisted at
`STATION_HOME/config/usage-telemetry-id`; the raw UUID never leaves the process.

Full `occurred_at` and `observed_at` are rounded down to the UTC minute to reduce cross-publisher correlation. Unknown Full channels are omitted; retired runtime `beta` is no longer mapped. The historical `preview` wire dimension remains readable, while current RCs report `stable`. The broker deduplicates by source and `event_id`, not timestamps; its reporting groups by day. Other shared facts can still correlate pseudonymous Full events.

## Daily aggregates and observation limits

### Installation analytics

Installation analytics is off until you agree to it. On a personal official
Nightly or Stable host, confirm **Anonymous usage counts** for Kontour, then in
Privacy & sharing → Advanced review **Installation analytics**, choose Regular
use, Kontour internal, or Testing and select **Agree and share linked
reports**. Lite confirmation and Full disclosure alone never authorize linked
reports. It graduated from a Feature Preview on 2026-12-21; on a home whose
saved preview choice was off, the first start after upgrading stops any
enrollment once, so upgrading never resumes linked reports.
The choice covers activity on the whole Station home, including other people
using that host. Use it only where you can consent for the installation.

This opt-in replaces the Kontour daily count while active. It leaves additional
destinations alone. A random local deletion secret derives a code used only by
Kontour's installation endpoint. The code links days across restarts and
upgrades. Copying a Station home can duplicate it. Never use the code as a
person or device identifier. CI, test environments and builds without the
official endpoint cannot enroll. Do Not Track, managed Off, unconfirmed
choices and an unfinished consent change hold sending closed.

The [contract](../../packages/contracts/src/installation-analytics.ts) allows a
protocol, random report UUID, code, UTC activity day, enrollment flag, group,
OS, release channel, base version and daily completed, failed and aborted
turn counts capped at 65,535 each. Enrollment records the first confirmed day,
even with no turns. Subsequent idle days produce no linked report. A successful
turn defines activity. The first observed success after enrollment defines
activation. These measures include automated turns on a participating host.
They cannot reconstruct historical first use, upgrades or successful installs.

The [sender](../../src-server/services/installation-analytics.ts) queues at
most eight days in the Station home's private config file. Delivery starts
after each UTC day closes. A matching UUID receipt retires the report.
Unacknowledged reports retry with backoff up to one hour for seven days.
Settings shows pending and expired counts and the latest 30 acknowledged
day summaries. **Stop linked reports** clears the pending queue and restores
the underlying sharing choice. **Don't share** disables automatic product
sharing and clears pending linked reports. Returning to anonymous counts
does not restart linked reporting. Disabling the preview pauses the saved
enrollment. Days awaiting linked delivery stay out of anonymous counts. **Delete linked
reports** stops sending, requests erasure using the deletion secret and clears
local enrollment on confirmation. If offline, retry deletion here. Enroll
again after deletion to get a new code. Keep the Station home until deletion
succeeds. Live retention covers 90 UTC days including today. Cloudflare
recovery history can persist up to 30 more days.

### Viewing hosted analytics

[Private Insights](https://telemetry.kontourai.io/insights) requires the owner's
Cloudflare Access sign-in. **Overview** compares 7, 28 or 42 closed UTC days
with the preceding period. Switch between a line, bars and a daily table.
By default this counts anonymous reports by arrival day. With the separate
installation preview enabled, Overview shows opt-in activity by activity day
and self-selected group. Gaps mean no linked report arrived for the day.
A zero means a report arrived with none of the selected outcome. Comparison
totals use only paired dates with a value on both sides. Check the paired
count and provisional dates before drawing conclusions. The private export
also includes exact-day returns by enrollment week and daily counts by base
version. A first sighting does not prove an upgrade. Weekly active and returning counts always cover
seven days. **Anonymous reports** keeps the original arrival totals separate.

**Methodology** links to [nightly desktop release asset counts](https://api.github.com/repos/kontourai/station/releases/tags/nightly-desktop)
and [npm CLI downloads](https://api.npmjs.org/downloads/point/last-month/@kontourai/station-cli).
Downloads include automation, reinstalls and upgrades. They do not establish a
successful installation. Rolling GitHub asset replacements reset asset counters.

When the operator enables the hosted report-explorer Feature Preview, Private
Insights offers a UTC arrival-date range, day/week/month grouping, and a single
dimension/value breakdown. It can export the displayed query as CSV and save
filter definitions in the owner's browser. View links carry filters in the URL
fragment and still require owner sign-in; they contain no report data.
The existing daily marginals cannot answer cross-dimension questions such as
"which version did Linux installations use?" or follow one installation over time.
This explorer changes no sender, consent, collection or retention behavior.

[Public estimates](https://telemetry.kontourai.io/public/) add privacy noise to
closed weeks. Pick a published week for the breakdowns. Even a displayed
platform can be a noise false positive. **Distribution** opens download
history where snapshots are available. Use
private reports for collection diagnosis; neither view counts unique people.
The hosted Lite receiver gets no installation ID, so version adoption cannot
be joined across days into individual retention or completed upgrades.
The separate [installation analytics](../design/opt-in-installation-analytics.md)
uses a different endpoint and its own explicit consent.

The [Worker guide](../../deploy/telemetry-worker/README.md#view-the-dashboards)
owns dashboard operation. Station owns the receiver and app metrics;
`kontourai/station-site` owns the landing page and website traffic configuration;
`kontourai/kontourai-dns` owns the hostnames. Cloudflare account traffic graphs
and browser beacons are separate from app telemetry.

### Sender timing and coverage

The daily sender reserves at most one attempt per UTC calendar day per publisher
in `STATION_HOME/config/telemetry-daily.json`, before network I/O. It checks on
the service flush interval. Reopening the service or concurrent flushes reuse
that reservation. A failed transport attempt is recorded and is not retried
that day. This deliberately favors avoiding duplicate counts over delivery.
**Reports start the day after the answer.** Station counts locally from its first
start, but a report covers only a UTC day after the one on which sharing was
turned on. A yes on day 1 makes day 2 the first reported day, sent on day 3. Day 1
and everything before it stay on this computer. The same applies when sharing
was off in between: turned off, held by Do Not Track, or held by a managed
policy. An earlier saved choice, including the older `telemetryEnabled: true`,
counts as an answer, and confirming again or switching between Lite and Full
causes no gap. `sharingSince` in `config/telemetry-daily.json` records the day per
destination and is never sent. Full events are kept only while Full is
confirmed, and the installation code's turn counts start at zero on enrollment,
so neither holds anything from before its own answer.

Only the completed previous UTC day's snapshot is eligible: observations on
day 1 can be sent on day 2. Idle days have no daily ping, so idle-but-running
installs are no longer counted as active. After a gap, only yesterday can be
sent; older observed days are discarded instead of replaying a backlog. A
backward clock correction resets future reservations so they cannot prevent
current-day sending. Weekly and monthly flags use
UTC Monday weeks and calendar months, with first-run and last-active dates kept
only locally. Those flags are estimates under delivery loss and state resets.
The atomic local state is capped at 16 KiB and stores bounded daily sets, counters,
confirmation receipts and one previous-day snapshot. Raw dates never enter a Lite body.

The contract validator checks every outgoing daily field. Current sources are:

| Field | Server observation or conservative value |
| --- | --- |
| version | The running package version when it is valid SemVer within the 64-character bound; otherwise `custom`. Receivers default to a configured release list; an explicit SemVer policy can admit valid versions plus `custom` without expanding the public version domain. Version alone cannot establish an official build: source/fork builds can reuse a release version. |
| channel/platform/arch | `captureBuildProvenance(env)?.channel` (baked `__STATION_SERVER_BUILD__.channel`, then existing runtime metadata), server OS and CPU. At daily serialization, the shared `mapRuntimeChannelToTelemetryChannel` preserves permitted telemetry labels; retired runtime `beta` is unmapped. Missing or unrecognized provenance becomes `unknown`. The historical `preview` schema value remains readable, and RCs use `stable`. |
| surfaces_today | Reported web/desktop/CLI origin on an authenticated general-events connection, either `/events` or the shared orchestration stream. This is reported metadata, not device attestation. Missing/unknown/mobile origins are omitted because the current mobile header does not distinguish iOS and Android. |
| first_active_this_week/month, install_age_bucket | Local observed activity dates. The first report after sharing was turned on says yes for its week and month unless one was already reported for them, so it does not reveal earlier use. Age starts when this telemetry state is first created; an existing install without that state starts at `0d`. This is not historical OS/package installation age. |
| engines_used_today | Existing engine-turn terminal observations. |
| engine_tokens_today | Up to eight unique `{engine, bucket}` entries for positive tokens from **conversations run in Station**; outside CLI use is excluded, including read-only-attached/followed transcripts. Canonical allocations use Station observation UTC dates through yesterday, read outside the daily-state lock. `cacheInclusivePromptTokens` adds separate cache components only for declared disjoint providers (Claude/Bedrock); other providers retain reported input. Output is added once, without separately adding reasoning. Codex cache inclusivity remains declared unverified. Buckets: `1-10k` (1–10,000), `10k-100k` (10,001–100,000), `100k-1M` (100,001–1,000,000), `1M-10M` (1,000,001–10,000,000), `10M+` (above 10,000,000). Cumulative restatements and child summaries are not added again. Cumulative decreases can undercount: 500k then 20k then 40k contributes only the later 20k increase because the shared fold discards earlier dates when it cannot distinguish reset from correction. Every repeated cumulative-engine session start, including a fresh start after a lost native session, withholds the whole first reported figure of each token component as an undated baseline. An initially recorded native resume is treated the same. Conversations taken over from an outside Codex CLI session currently contribute no tokens: the Codex adapter withholds every usage update for sessions that run from the outside CLI's home. The fold also baselines inherited-counter metadata on either start or configuration (including native forks) as a backstop. Only later increases count. This excludes outside-session jumps and can undercount the whole first turn when the engine reports once per turn, or part of it when it reports more often. The repeated-fresh-start case undercounts rather than leaking outside usage; the reset/correction undercount is separate. Lifetime accounting is unchanged. Missing/undated usage, undeclared scopes and hosted home-wide totals are omitted. The field is omitted when empty or unavailable, including on accounting-read failure; the remaining ping still sends. Upgrade receivers before senders emit nonempty buckets; older strict receivers reject the key. |
| paired_devices_bucket | The pairing service's current device store. |
| distribution/public_plugins_enabled | `unknown` / empty set: no authoritative public telemetry catalog or distribution manifest consumer exists. Layout-source profiles are not distribution identities. |
| private_plugins_bucket | Valid installed plugin manifests; unverified-public packages are counted conservatively as private. No names leave the machine. |
| branding_overridden | Resolved branding name/logo/theme/welcome differs from built-in empty/default branding. |
| home_replaced | A currently valid granted workspace Home role. |
| layouts_customized | `unknown`: no reliable persisted customization marker; saved default layout copies are not evidence of customization. |
| setup_abandoned_step | `none`: no server-owned setup-abandonment producer. |
| engine_connect_failures | Empty until a classified engine-connect-failure observation is available; a failed turn is not invented as a connection failure. |
| safe_mode_entered/plugin_disabled_after_crash | Zero: no safe-mode or crash-disable lifecycle producer exists today. |

Lite and feedback requests send no Full API key or secret-binding credential:
a per-install authentication key could otherwise join anonymous days. Receivers
for these bodies need the separate anonymous admission path.

Full adds server-observed plugin install/remove, settings-category changes
(`privacy` for product tier/destination settings and `other` for remaining app configuration), and the authenticated
connection observations above to the existing startup/recovery/turn stream.
Unverified-public plugin IDs become `custom`. Pane-open events belong to the UI;
setup abandonment, safe mode, crash disables and engine connection-failure
producers remain unwired rather than guessed from unrelated events.

Inline tier-lowering reasons and standalone feedback share one persisted budget per publisher per UTC day, reserved after validation and before sending. A failed send still consumes that day’s budget. Invalid feedback does not consume it.

## Local ledger and feedback

`GET /api/usage-telemetry/outbox?publisher=operator&limit=50` and the CLI show the payload,
publisher, tier, timestamp, sent/dropped outcome, and classified reason. The ledger
is `STATION_HOME/config/telemetry-outbox.json`, retained for at most 30 days and
5 MiB of actual serialized bytes, oldest first. Reads also enforce retention. The HTTP API returns the newest 50 records by default; `limit` accepts integers from 1 to 200 and rejects values outside that range with 400. Publisher filtering happens before the limit. Settings requests 50 and uses the same authority scope as its status read.
It is an audit log, not a retry spool. A Full batch is recorded once, when it
leaves the queue: `sent`/`acknowledged` on a commit receipt, or `dropped` with
reason `rejected` (a permanent refusal), `off` (consent withdrawn, telemetry
disabled or the destination changed), `overflow` (the oldest event evicted from
a full buffer) or `transport` (still queued when shutdown ends). A retryable
failure that keeps the batch queued writes no record; attempt history lives in
the delivery status counts and the `station.usage_telemetry.batches` metric.
Dropped Full observations are coalesced
in memory, then published at the flush interval, on outbox reads, and at shutdown
as `telemetry_dropped` counts per publisher, reason and UTC day. A process crash
before that publication can lose pending dropped counts. Suppressed traffic
never creates an installation secret. Sent Full payloads retain their exact
batch and event IDs. A Lite/feedback `sent` record means HTTP 2xx, including a
response received after a tier change; only Full's commit receipt proves the
receiver acknowledged event storage.

Agent principals cannot submit user feedback or attest that a Lite notice was
shown. Both writes require the existing `access:manage` authority.

`PUT /config/app` may carry `telemetryFeedbackReason` alongside a `telemetryTier`
change. Reasons are `privacy`, `too-much-data`, `performance`, `not-useful`,
`unexpected`, `other`, or `skip`. Inside the serialized config mutation, each
publisher whose tier actually decreases records a lowering and sends its
optional reason before the new choice is persisted and applied, including Off.
Feedback persistence or transport failure never prevents applying the lower tier.
An unchanged or raised choice sends no reason. A repeated request cannot replay
the reason. DNT suppresses the signal and does not record a feedback window.
Settings offers the fixed reasons and Skip when lowering a publisher's choice;
the comparison uses the saved tier, so editing an unsaved raise back down is not a lowering. The pending tier stays visible in the selector and is named in the reason prompt. The reason is staged until Save. Cancel or Escape closes the Settings prompt, restores the prior draft tier and focus, and sends nothing. Each edited publisher is written independently,
with its optional reason in that same config request, preserving omitted
publishers. Successful writes are marked saved even if a later write fails; the error identifies a partial save and retry includes only unsaved changes. In the combined sharing choice (Home's card), Full acknowledgements are staged with the choice and undone if it fails; if that undo fails, no usage is sent until a later choice or the next start completes it; that choice does not offer tier-lowering feedback. The older operator-only compatibility disclosure retains its separate optional feedback and write-then-acknowledge path. Skip sends no feedback, and DNT suppresses feedback. A failed setting write is not reported as saved; an acknowledgement already written is not rolled back by that failure. Feedback is action metadata, not a persisted setting. The Settings reason prompt focuses its heading when opened and returns focus to the tier control after a reason or Skip is chosen. A failed dialog setting write focuses its error so keyboard users can find the retry actions.

`POST /api/usage-telemetry/feedback` accepts exactly publisher (`kontour` or
`operator`), action and a fixed-enum reason. Non-skip reasons require action
`tier-lowered`, a server-recorded lowering within the last 10 minutes, no prior
reason for that change, and no inline or standalone reason for that publisher that UTC
day. Otherwise it returns 409. It can send the explicitly requested reason
while the resulting tier is Off; DNT always refuses it. Plugin uninstall feedback
is unavailable until a publisher-specific uninstall action records authority.
Skip sends nothing; the standalone endpoint rejects it with 400. IDs, extra fields
and free text are rejected with 400. Direct service rejection returns false;
a recorded rejection contains only a content-free dropped count with reason
`invalid`, never the raw payload. Feedback and shown-notice writes require `access:manage`; agents cannot send them. Ledger
reads require `orchestration:read`, under the authenticated usage-telemetry route
family. Feedback contains no installation ID.

## Product telemetry and personal Insights

Developer → Monitoring → Companion offers conditional installation and
start/stop controls for a separately admitted receiver, plus retained product
trends and incident groups. Its operator
aggregates contain build/classification counts, explicit observed denominators
and unknown delivery coverage. Drafts are local review text; explicitly supplied
GitHub references stay in Core and do not publish or authorize attachments.
Lifecycle controls never enable sending or acknowledge disclosure for a person.

Profile → Insights → Personal views uses a separate verified-person/source
consent flow, encrypted credential custody, explicit sync and bounded canonical
usage queries. Before first sync, the receiving person requests private storage
preparation; the operator reviews that short-lived request in Companion and
prepares its exact managed vault. The person then syncs under their own authority.
Restart, expiry, credential or companion changes require a fresh request.
See the [source journey](../guides/monitoring.md#connect-a-personal-source-in-insights)
for authority checks and the unresolved account-surface dispatch gap.
A product key, operator permission, saved view or key-possession
proof grants no personal source access. These source/UI implementations and
controlled tests are not a qualified official companion install, deployed
storage journey or native release. See [monitoring](../guides/monitoring.md)
for the current workflow and remaining acceptance limits.

## Delivery status and connection checks

Settings → Privacy & sharing → Advanced shows the connected Station's current-process queue,
acknowledged observations, failed attempts and discarded observations. These
are process counters, not lifetime accounting or a durable spool. Failed
attempts count every unsuccessful request, so one batch retried three times
adds three; rejected, overflow and discarded (withdrawal or shutdown)
observations count each event once, when it leaves the queue. A product
batch leaves the queue only after a matching `station-product-commit/v1`
receipt covers its exact event IDs and counts. Generic 2xx responses, malformed
receipts, refused redirects and bounded-response failures retain the batch for
retry with the same IDs. A 4xx refusal other than 408 or 429 cannot succeed on
resend, so it drops that batch at once: its events count as `rejected`, the
ledger records them with reason `rejected`, and the next batch is not delayed.
The latest failed attempt remains visible alongside historical success; for a
refusal, `lastFailure.detail` carries the receiver's stated reason (its JSON
`error`/`code`/`message`/`reason` strings, or plain text), at most 200
characters with installation hashes, event IDs, receiver keys, URLs and paths
masked. It is never logged; Settings shows it as plain text under Product
delivery while delivery has failed. Refreshing or unavailable status hides cached success.

An operator's **Check connection** calls a separate
`station-product-probe/v1` source-key endpoint when the configured address has
the supported `/v1/product/events` shape. The probe verifies source authority
and compatible PostgreSQL schema/query readiness without inserting a source,
observation or commit receipt. It does not create an installation identifier or
acknowledge disclosure. Other address shapes report unsupported instead of
guessing a credential-bearing request path. Revoked keys and incompatible
storage fail. Probe readiness is distinct from an acknowledged usage event.
Under a managed policy with `limits.telemetry: false` both checks are refused,
and the delivery status carries the policy sentence as `managedDenial` on the
product and OTel rows, so Settings disables both **Check connection** buttons.

Status reads require `orchestration:read`; connection checks require
`access:manage`, including paired callers. Status responses contain presence
and counters, not addresses, credentials, source IDs or receipt IDs. Requests
and caches remain bound to the selected Station authority.

OTLP exporter callback acceptance and empty OTLP connection probes have their
own status. They do not establish downstream persistence or querying. Supported
deployment and full acceptance remain [#3458](https://github.com/kontourai/station/issues/3458)
and [#3464](https://github.com/kontourai/station/issues/3464).

The operator can save a full product address and an instance SecretBinding ID
in Settings. A saved address wins over the environment address and does not
inherit the environment key. A saved key reference requires an exact
`instance-telemetry-destination` product grant for that address. Missing,
revoked, person-owned or ungranted bindings fail without environment fallback.
Create the reference under Integrations → Advanced: Secret bindings, then use
Telemetry destination grants to choose an instance reference, a product receiver
or OTel collector, and the exact address. Existing grants can be removed there;
each change requires the reference's current revision and operator authority.
Selecting a reference or saving an address never grants it implicitly. A revoked
or person-owned reference cannot receive an instance destination grant.
Changing a destination or key reference withdraws queued observations bound to
the old destination, aborts/fences its attempts and clears its current health.
The config PUT applies this change from the validated persisted configuration
before awaiting Agent/provider activation. Disabling product telemetry also
withdraws queued observations at that boundary. A pending Agent activation
response does not defer telemetry withdrawal. Unchanged telemetry settings
preserve requests, queues and delivery health. External reconciliation applies
telemetry after its validated config read, before preparing Agents.
The HTTP listener can accept settings before the product service is constructed.
Late construction uses a validated, revisioned config snapshot and rechecks its
revision immediately before assigning the service. Three changed snapshots
refuse initialization; an older Agent boot snapshot cannot restore withdrawn
product sending. Later PUTs reach the assigned service before disclosure loading
finishes. This does not publish a new Agent generation.
External secret backend reads run through a deadline-owned Datum child; raw
keys never persist in AppConfig or appear in status.

Saved collector addresses and key references activate after Station restarts.
The bootstrap observes the saved address before synchronously registering OTel
providers; exporters wait for installation identity and exact OTLP credential
authority. Changing saved collector settings fences the old process's exports
and clears its current health; Settings reports restart required. A saved
collector address never inherits the environment key. Clear standard
`OTEL_EXPORTER_OTLP_HEADERS` and signal-specific header variables when using a
saved collector or key reference: the pinned SDK merges them, so Station
refuses that combination rather than forwarding them to a newly selected
destination. Legacy environment-only collector configuration retains those
standard headers. Product disclosure remains independent.

## What `distinct_id` is, and when it is not stable

`distinct_id` is SHA-256 of the random UUID at
`STATION_HOME/config/usage-telemetry-id` concatenated with the publisher ID and UTC `YYYY-MM`.
Kontour and operator therefore receive distinct IDs even in the same month.
It changes at a UTC month boundary, is never derived from accounts, and is
accessed only after Full admission. The raw UUID never leaves the process.
The persisted identifier helper reads back the destination after creation or
repair; corrupted files receive a fresh UUID by atomic replacement. Concurrent
repairs can temporarily split identity. Monthly rotation and repairs mean this
is neither a permanent installation identity nor a person count. OTLP uses its
separate existing identity and is unaffected by this Full rotation.

## Buffering, delivery and source

[UsageTelemetryService](../../src-server/services/usage-telemetry-service.ts)
accepts only the inventory's event/property vocabulary. Its memory buffer holds
100 events, dropping the oldest on overflow. It flushes batches of 20 at a
10-second interval or when a batch fills. A request has a one-second timeout;
failed batches remain in memory for a later attempt. There is no durable queue.
After a retryable failure (a network error, timeout, 5xx, 408, 429, or a 2xx
without a matching receipt) neither trigger sends again until a backoff
elapses: one flush interval, doubling per consecutive failure up to 15
minutes, with equal jitter. A `Retry-After` on a 429 or 503 is a floor on that
delay, bounded at one hour. An acknowledgement, a permanent refusal or a
destination change resets it; shutdown's bounded flush ignores it. The first
failure of a given code and HTTP status logs a warning naming the publisher;
identical repeats log at debug until the failure changes or a batch is
acknowledged. `station.usage_telemetry.batches` counts batches by publisher,
outcome (`acknowledged`, `rejected`, `retry_scheduled`), failure code and
status class, and `station.usage_telemetry.suppressed_warnings` counts the
repeats. Observation IDs and their producer times/build metadata
are assigned once and preserved on retry, so a receiver can deduplicate a
lost-response retry. The sender alone provides no exactly-once guarantee; the
receiver must commit and deduplicate by source/event identity. Disabling telemetry clears buffered events and aborts an active request;
it cannot retract data the endpoint already accepted. Shutdown attempts a
bounded flush and can drop unsent events; those count once as shutdown drops
(the `shutdown_dropped` outcome and a `transport` ledger record), not once per
failed attempt.

The v1 batch and event shapes are published on
`@kontourai/station-contracts/product-telemetry`. The Node-only shared
`product-telemetry` helper renders/fingerprints the inventory and validates the
strict receiver boundary: bounded batches, exact fields, classified values,
canonical UTC timestamps and full hashes with explicit provenance. Unknown
versions, stale inventories and legacy batches are rejected. An older payload
has no deduplication/time/build guarantees and must not be assigned current
metadata or included in precise release comparisons. Legacy storage/queries,
if later supported, need their own explicit ingestion profile. No onboarding
funnel is inferred from startup. Startup, recovery and engine turns retain their
existing producers; plugin install/remove, persisted settings changes and
authenticated client connections add the server-owned observations described
above. Pane-open and currently unavailable classified friction producers remain
for their owning lanes.

The producers are
[runtime startup and plugin/config lifecycle](../../src-server/runtime/bootstrap/station-runtime.ts),
[authenticated connection/config routes](../../src-server/runtime/routes/runtime-routes.ts), and
[orchestration](../../src-server/services/orchestration/orchestration-service.ts).
The `station_started` call follows successful final registry-policy publication,
virtual application publication when configured, cancellation checks, and the
runtime's `ready` recording step in `StationRuntime.initialize()`. Failed or
canceled startup emits no completed-startup event. Delivery remains optional and does not delay boot;
the event is not replayed when disclosure is first acknowledged later. A failed
operational-event append is reported separately and is not a durable readiness
receipt merely because the runtime became usable.

The [cold-start regression](../../src-server/runtime/__tests__/runtime-cold-start-custom-agent.test.ts)
enters through `StationRuntime.initialize()` with restored disclosure and
success/failure controls at final policy publication, shutdown during that step
in local and virtual modes, and a failed virtual readiness callback. It observes producer order
and durable readiness; it does not establish live ingestion delivery.

[Publisher service](../../src-server/services/telemetry-publisher-service.ts) owns the
Lite/feedback senders; [local state](../../src-server/services/telemetry-local-state.ts)
owns their atomic persistence and the ledger.
[Publisher tests](../../src-server/services/__tests__/telemetry-publishers.test.ts) use
real HTTP receivers and writer-shaped files, including restart and eviction.
[Service tests](../../src-server/services/__tests__/usage-telemetry-service.test.ts)
and the [disclosure route test](../../src-server/runtime/routes/__tests__/runtime-routes-usage-telemetry-late-binding.test.ts)
cover activation, inventory rejection, buffering and disclosure.
The [UI route-seam tests](../../src-ui/src/components/__tests__/TelemetryConsent.routes.test.tsx)
mount the real components against config and telemetry routes with real local
persistence, and observe feedback transport before Off is persisted. They also
exercise hidden notices, stale revisions, and dropped-payload presentation.
The [gallery](../../tests/screenshots.spec.ts) defines desktop and 390px mobile
usage-sharing choices (including Do Not Track, additional-endpoint and light-theme variants), outbox and feedback scenes. These are controlled local evidence;
they do not establish a packaged native-shell or live-receiver deployment. They use
controlled endpoints; a live ingestion deployment needs its own delivery evidence.

# Event inventory

The contracts/product-telemetry inventory declares event and envelope fields; shared/product-telemetry renders and fingerprints them. The Full revision includes envelope and Full events. Lite has its own revision over every field and bound. Neither revision can substitute for the other.

An `engine` value names an engine family, not each engine: a turn on the
`opencode` engine reports `acp`, as OpenCode chats did before that engine
existed (`terminalEngineFamily`).

## Version 1 envelope

### batch fields

| Field | Disclosed meaning |
| --- | --- |
| `schema_version` | Protocol version 1. |
| `inventory_revision` | SHA-256 of the disclosed envelope and event inventory. |
| `distinct_id` | SHA-256 of a separate random installation UUID concatenated with the publisher ID and UTC YYYY-MM; rotates monthly and is not a person identity. |
| `events` | One through twenty inventory observations. |

### observation fields

| Field | Disclosed meaning |
| --- | --- |
| `event_id` | Random UUID assigned once at observation; unchanged on retry. |
| `event` | One name from the classified event inventory. |
| `occurred_at` | Canonical UTC producer wall-clock time when track was called, rounded down to the minute. |
| `observed_at` | Canonical UTC producer wall-clock time at buffer admission, rounded down to the minute. |
| `build` | Allowlisted immutable process build metadata; missing facts stay absent. |
| `properties` | Only the event-specific classified properties below. |

### build fields

| Field | Disclosed meaning |
| --- | --- |
| `version` | SemVer application version, present on every event. |
| `platform` | Operating-system platform from the startup inventory. |
| `arch` | CPU architecture from the startup inventory. |
| `sha` | Optional full 40 or 64 hex Git hash, paired with sha_source. |
| `sha_source` | Optional build-stamp or checkout; checkout does not identify served bundle bytes. |
| `channel` | Optional stable, preview, nightly, dev or source-checkout. |
| `dirty` | Optional boolean supplied by the immutable build stamp. |

Producer wall-clock times do not guarantee synchronized clocks or receiver arrival. Branches, hostnames, instance and boot identifiers are excluded.

## `station_started`

Station completed startup.

| Property | Permitted value |
| --- | --- |
| `version` | SemVer version (MAJOR.MINOR.PATCH, with optional prerelease/build metadata) |
| `platform` | `aix`, `android`, `cygwin`, `darwin`, `freebsd`, `haiku`, `linux`, `netbsd`, `openbsd`, `sunos`, `win32` |
| `arch` | `arm`, `arm64`, `ia32`, `loong64`, `mips`, `mipsel`, `ppc`, `ppc64`, `riscv64`, `s390`, `s390x`, `x64` |

## `session_recovery`

A session recovery reached an existing classified outcome.

| Property | Permitted value |
| --- | --- |
| `failure_kind` | `authentication`, `capacity`, `rate-limit`, `unknown` |
| `decision` | `unsupported`, `reconnect`, `manual`, `retry-now`, `wait-until-reset` |
| `outcome` | `armed`, `resumed`, `succeeded`, `failed`, `canceled`, `manual`, `unsupported`, `compensation-required`, `indeterminate` |

## `engine_turn`

An engine turn reached a terminal outcome.

| Property | Permitted value |
| --- | --- |
| `engine` | `station`, `acp`, `bedrock`, `claude`, `codex`, `muse`, `ollama`, `other` |
| `outcome` | `completed`, `aborted`, `failed` |

## `pane_opened`

A public pane or a custom pane was opened.

| Property | Permitted value |
| --- | --- |
| `pane` | public-registry-id-or-custom |

## `plugin_installed`

A public or custom plugin was installed.

| Property | Permitted value |
| --- | --- |
| `plugin` | public-registry-id-or-custom |

## `plugin_removed`

A public or custom plugin was removed.

| Property | Permitted value |
| --- | --- |
| `plugin` | public-registry-id-or-custom |

## `setting_category_changed`

A setting category changed; no key or value is sent.

| Property | Permitted value |
| --- | --- |
| `category` | `appearance`, `connections`, `agents`, `projects`, `notifications`, `privacy`, `advanced`, `other` |

## `client_connected`

A client connected without a device identifier.

| Property | Permitted value |
| --- | --- |
| `surface` | `desktop`, `web`, `ios`, `android`, `cli` |
| `device_class` | `desktop`, `phone`, `tablet`, `server`, `other` |
| `version` | public-release-version-or-custom |

## `setup_abandoned`

Setup was abandoned at a classified step.

| Property | Permitted value |
| --- | --- |
| `step` | `none`, `welcome`, `connection`, `engine`, `project`, `pairing`, `finish` |

## `engine_connect_failed`

An engine connection failed without error text.

| Property | Permitted value |
| --- | --- |
| `engine` | `station`, `acp`, `bedrock`, `claude`, `codex`, `muse`, `ollama`, `other` |

## `safe_mode_entered`

Station entered safe mode.

| Property | Permitted value |
| --- | --- |
| `reason` | `startup`, `plugin-crash`, `user`, `other` |

## `plugin_disabled_after_crash`

A public or custom plugin was disabled after a crash.

| Property | Permitted value |
| --- | --- |
| `plugin` | public-registry-id-or-custom |

## `station_daily` Lite inventory

- `event`: {"domain":["station_daily"]}
- `event_id`: {"domain":"uuid-v4"}
- `version`: {"domain":"public-release-version-or-custom","maxLength":64}
- `channel`: {"domain":["stable","preview","nightly","dev","source-checkout","unknown"]}
- `platform`: {"domain":["aix","android","cygwin","darwin","freebsd","haiku","linux","netbsd","openbsd","sunos","win32"]}
- `arch`: {"domain":["arm","arm64","ia32","loong64","mips","mipsel","ppc","ppc64","riscv64","s390","s390x","x64"]}
- `surfaces_today`: {"domain":["desktop","web","ios","android","cli"],"arrayMax":5}
- `first_active_this_week`: {"domain":"boolean"}
- `first_active_this_month`: {"domain":"boolean"}
- `install_age_bucket`: {"domain":["0d","1-7d","8-30d","31-90d","91d+"]}
- `paired_devices_bucket`: {"domain":["0","1","2-3","4+"]}
- `engines_used_today`: {"domain":["station","acp","bedrock","claude","codex","muse","ollama","other"],"arrayMax":8}
- `distribution`: {"domain":"public-registry-id-or-none-or-custom-or-unknown","maxLength":128}
- `public_plugins_enabled`: {"domain":"public-registry-id","arrayMax":20,"maxLength":128}
- `private_plugins_bucket`: {"domain":["0","1","2-3","4+"]}
- `branding_overridden`: {"domain":"boolean"}
- `home_replaced`: {"domain":"boolean"}
- `layouts_customized`: {"domain":"boolean-or-unknown"}
- `setup_abandoned_step`: {"domain":["none","welcome","connection","engine","project","pairing","finish"]}
- `engine_tokens_today`: {"domain":"engine-token-buckets","meaning":"Reported tokens from conversations run in Station; outside CLI use excluded. Declared disjoint cache components included; resumed cumulative jumps withheld; empty or unavailable omitted.","buckets":["1-10k","10k-100k","100k-1M","1M-10M","10M+"],"arrayMax":8,"optional":true}
- `engine_connect_failures`: {"domain":"engine-count-buckets","arrayMax":8}
- `safe_mode_entered`: {"domain":"count","max":65535}
- `plugin_disabled_after_crash`: {"domain":"count","max":65535}


## Plugin publishers

Signed public-registry plugins can declare their own bounded event/property
inventory and HTTPS destination. See [Publisher analytics](../guides/plugins.md#publisher-analytics)
for manifest syntax, receipt boundaries, counts and receiver payloads. Installation
requires both applied signature trust and an operator public-catalog classification
in `publicTelemetryRegistries`; absent classification refuses the declaration.
Distribution manifests remain design-only and will share the declaration schema
and tier resolver.

Publishers appear in the existing status map as `publisher:<24 lowercase hex registry-key digest>/<verified registry item id>`.
The item follows the telemetry declaration grammar: a lowercase ASCII letter or
digit, then lowercase letters, digits, `.`, `_`, `:`, or `-`, with a maximum of
128 characters. Uppercase items and trailing newlines are refused.
Reserved item keys `constructor` and `prototype` are refused; the digest segment
must be exactly 24 lowercase hex characters. Extra `/` segments are refused.
Legacy `publisher:<id>` remains accepted with lowercase letters and the same
128-character item bound. `station telemetry set publisher:<digest>/writer lite`
stores and reloads an independent choice; use `off` to disable that publisher;
`station telemetry outbox --publisher publisher:<digest>/writer` filters the shared ledger.
The status API keeps its top-level built-in inventory fields. Each plugin publisher
adds `destination`, `endpointConfigured`, `liteInventoryRevision`, `liteInventory`,
`fullInventoryRevision` and `liteNoticeShown` to its tier/reason/source/choice entry.
The UI lane consumes these entries generically; this lane does not implement UI.

Plugin publishers default Off. A notice prompts the user to choose Lite, Full, or keep Off; a notice receipt alone does not enable sending. Plugin-chosen counts can encode a stable identifier, even though Station adds none to Lite. Use that publisher's `liteInventoryRevision` with the existing Lite notice POST.
Its disclosure and acknowledgement use `?publisher=publisher:<digest>/writer` and the
existing acknowledgement body, including the displayed `destination`. Built-in
operator or Kontour receipts do not authorize it. Headless servers show a separate
log notice for each discovered plugin publisher; desktop sidecars require the UI
receipt. Full uses the existing installation secret with a publisher-specific
monthly ID. DO_NOT_TRACK applies to every publisher.

Operator `telemetryPublisherPolicy` maps publisher IDs to tiers. It lowers defaults
through `resolveTelemetryTier`, never raises the plugin Off default or grants Full.
Saved choices win; setting a user choice Off still wins over a Full/Lite policy.
Changing public registry classification or withdrawing applied signature trust
stops admission and dispatch. Kernel choice/disclosure surfaces remain unbrandable.
Uninstall stops queued sends, withdraws accumulators/receipts, and accepts an
optional fixed-enum reason on the uninstall request before removal only while the publisher is enabled. Off and DNT suppress that reason. The ordinary
standalone feedback route cannot manufacture an uninstall action.

`plugin_daily` and `plugin_event` have an independent data revision. The reusable
strict daily parser is in `@kontourai/station-shared/plugin-telemetry`; broker
acceptance is deferred. No endpoint is enabled by these changes.

Plugin count requests require a short-lived kernel-issued Pane capability bound to
plugin, namespaced publisher, installation generation and declaration revision. A plugin
header is ignored for attribution. Agent principals are refused. Capability-bearing and
Pane-marked requests cannot raise tiers or write Full acknowledgements or notice
receipts.

These Pane-context checks prevent accidental or well-behaved SDK misuse. They recognize
only the explicit `x-station-plugin-capability` and `x-station-plugin` headers; browser
fetch/XHR requests use `Sec-Fetch-Dest: empty`, which provides no Pane identity.
Same-origin plugin code shares the existing shell trust model: it can omit those
headers, call shell APIs, raise its telemetry tier, mint Pane tokens, and read the
shared query cache. Isolating that code remains a separate platform item.

Plugin declarations reject non-public literals. Each send checks every DNS answer with the shared development-proxy validator and pins TLS to a validated address; redirects are refused. Each publisher admits at most 100 count requests and 100 Full observations per UTC day. Full delivery sends one `plugin_events` batch per flush containing the queued `plugin_event` records. Dropped records coalesce per publisher/day/reason. Synchronous uninstall fencing prevents pending ordinary sends from crossing asynchronous withdrawal.

Pane telemetry capabilities are limited to 16 live tokens per plugin, with the oldest
token evicted when another is minted; a global 1024-token limit also applies. An aborted
uninstall restores persisted telemetry state and permits fresh tokens, while sends
admitted before withdrawal stay fenced.
