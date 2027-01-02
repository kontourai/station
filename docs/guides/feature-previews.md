# Ship a feature preview

A Feature Preview is an off-by-default switch for a capability that is not
yet hardened and whose off state protects the operator: it spends credits,
sends data off the Station, runs in the background, or writes something that
is hard to undo. Station offers at most 15 at once (see the
[preview budget](#preview-budget)), so most new work ships without one:

- Finish unfinished interface work before it lands, or land the finished part.
- Ship hardened, low-risk behavior without a switch.
- Make a lasting choice, such as consent, spending or a default, a
  [setting](../user/settings.md) from the start, not a preview.
- Extend an area's existing preview instead of adding a second one beside it.

Before implementation,
name the preview owner, its entry points, costs, disabled behavior, and the
evidence needed to promote it, and record them in its
[lifecycle record](#lifecycle-review-by-and-outcomes). Existing hardened
behavior does not need a new preview merely because its implementation changes.

## Preview budget

At most 15 Station-wide previews may be offered at once.
`npm run docs:feature-previews:check` counts the
[lifecycle records](#lifecycle-review-by-and-outcomes), one per bound preview.
Within the cap a change may add previews. Above it, a change may not offer more
than its merge base with `origin/main` did, so a change that adds a preview must
promote or remove another in the same change. The count therefore falls to 15
as previews are reviewed and stays there.

The check compares with the merge base, not the tip of `origin/main`, so a
retirement that lands on `main` after a branch was cut does not read as an
addition on that branch. The merge queue checks the combined candidate. Above
the cap, the check fails when it cannot find the merge base; pass
`--base=<ref>` to compare with another commit.

## Choose the scope

| Mechanism | Use it for | Choice and authority |
| --- | --- | --- |
| Station-wide Feature Preview | A new capability with server behavior, shared state, providers, resource use, or background work | Settings → Advanced → Feature previews. The choice affects everyone on this Station and persists in `<home>/config/feature-previews.json`. |
| Device developer preview | Developer-only UI experiments that need no new Station-wide authority or side effects | Settings → Advanced → Developer tools reveals independent device preview switches. Both Developer tools and the individual switch must be on; the individual choice is saved on this device. |

Device previews do not gate server operations or replace authorization. A
Station-wide preview also does not grant permissions: ordinary authentication,
authorization, approval, and resource limits still apply. See the
[user settings guide](../user/settings.md#feature-previews) for the offered
previews and the separate Developer tools controls.

## Desktop-shell preview

The desktop shell owns **Local setup preview on this device** in the
[app-only build](desktop-build.md#app-only-host-download-preview). It must
work before there is a Station to ask. The [desktop lifecycle decision](../decisions/desktop-host-lifecycle.md#l2-one-first-run-screen)
sets the defaults. Nightly and development builds offer setup on first run.
Stable requires opting in from Settings or the tray. The native shell saves
the choice separately per channel. Skipping suppresses the welcome screen
while keeping setup available later. Disabling the preview removes the
local choice and the shell refuses installation. Remote connections remain
available. The switch controls setup only, so it cannot remove an installation.

The desktop maintainers track this preview in [#6020](https://github.com/kontourai/station/issues/6020).
Review by 2027-03-14. The first local download costs bandwidth and disk
space. Running the host uses CPU and memory until the app quits. Before
promotion, verify signed clean installs, offline restarts, saved connections,
cancellation, competing owners and shutdown across desktop platforms.
Background connections require a separate security review under #6019.

**Local server updates (preview)** is a separate desktop preference in the
app-only build. The desktop maintainers own [#6023](https://github.com/kontourai/station/issues/6023)
and will review it by 2027-03-14. On a verified app-managed Station, open
**Updates** or go to **Settings → Advanced → System**. The switch is off by
default, which stops new checks, downloads and restart requests. Turning it
on enables signed downloads and restarts when running turns finish
(**Restart when idle**). **Ask me** is the alternative and can be chosen
before turning it on. Setup and normal offline startup still work.
Downloads use bandwidth and storage. A trial needs room for a home backup
and temporarily disconnects clients. **Restart Station now** pauses new
turns during review and interrupts running turns only after confirmation.
The desktop maintainers also own [#6024](https://github.com/kontourai/station/issues/6024).
**Update all** additionally requires **Station updates preview**, an app
update channel and matching offers for the app and its local server.
Turning off the preview hides the combined action. Turning off local
server updates cancels a pending idle restart. The current app-only build
has no signed app update channel.
Before promotion, verify busy and idle turns, cancellation, policy refusal, offline rollback and app-first holds on
signed builds across supported desktop platforms. See the
[managed host guide](desktop-build.md#app-only-host-download-preview).

**Background Station preview on this device** is a desktop-shell preference
stored per channel beside the managed host, owned with
[#6022](https://github.com/kontourai/station/issues/6022). It is off on every
channel by default. Turning it on in **Settings → Advanced → System** shows
why Station runs only while the app is open. **Updates** shows the same
status for the active managed host. This build keeps `TRUST_QUALIFIED`
false pending the trust review (#6019), so the app cannot offer background
mode even on supported platforms. First-run local setup stays app-only.
On builds that offer background mode, switch back to app-only mode before
turning the preview off. Before promotion, verify
both switch directions, interrupted hand-overs and the tray on signed builds.

**Desktop input activity (preview)** is owned by the desktop maintainers.
Review by 2027-03-17. It starts off. A supporting app such as Meeting Notes
can offer **Watch for meetings** in Capture. Each session requires confirmation
in the main Station window. The [native adapter](../design/native-capabilities.md#desktop-input-activity)
checks input activity about every two seconds while watching, including when
the user leaves the pane. Turning off the switch, unloading the app, changing
Station or quitting ends the watch. No background service is installed. Before
promotion, verify consent, revocation, missed and false reminders, notification
delivery and resource use on signed macOS, Windows and Linux builds.

## Bind the real consumer

The [registry](../../src-server/services/feature-previews/feature-preview-registry.ts)
owns persisted choices and the runtime's offered catalog. Bind **once per
feature during runtime composition**, and pass the returned selector to all
consumers. Use a stable, quoted kebab-case `id` in an inline object, a short
user-facing `label`, and a `description` explaining the effect and any cost.
Omit `defaultEnabled` (the registry defaults to off), or set it to `false`.
Do not make binding conditional on the enabled choice: the operator must be
able to discover an offered preview before enabling it.

Built-in UI-only previews are registered as UI
consumers in the registry and read through `useSurfaceVisibilityFlags`. Server
routes keep their own authority checks whatever the choice.

```ts
const preview = featurePreviews.bind({
  id: 'example-capability',
  label: 'Example capability',
  description: 'Try the new capability. Running it can spend provider credits.',
});

// At the operation's actual consuming branch:
return preview.select({
  enabled: () => performOperation(),
  disabled: () => refusePreviewOperation(),
});
```

Read the selector at each consuming branch; do not cache an enabled boolean
at boot, read the JSON file directly, or use catalog membership as permission.
Each selection reads the current persisted choice. Unreadable preview state
selects the disabled branch; catalog reads report the storage failure. Without
a live binding, a remembered choice cannot make a preview offered.

The registry accepts a repeated identical definition, but throws if the same
ID is bound with a conflicting definition. Its current comparison uses the
serialized definition, so property order also matters. Reuse the one selector
instead of duplicating definitions. Do not rename an ID to change its label:
the ID owns the persisted operator choice.

[`fleetProbes`](../../src-server/runtime/bootstrap/station-runtime.ts) shows
the consuming shape: fleet probes were a composition-bound preview until
2026-12-21, when they became the `fleetConsumerProbes` setting. Its off branch
skips optional probe work and continues ordinary routing.

A preview with no server branch, whose only consumer is the UI, is offered
by the
[registry's](../../src-server/services/feature-previews/feature-preview-registry.ts)
own constructor through `rememberConsumer`, not a composition bind. The UI reads
its choice from the catalog at each entry point; any server operation it uses
keeps its ordinary access checks and is not gated by the preview.

Task review keeps its constructor-owned catalog definition and its existing
anchored-feedback access checks. Code review binds that definition in runtime
composition and checks the current choice before requests, reviewer effects
and result delivery. [Shared answer comments](../reference/api.md#shared-answer-comments)
and answer decisions require both **Task review** and **Shared Task agents**.
Turning Task review off and back on invalidates pending comment and decision
responses. While it is off, code review and shared answer comments return
the typed 404 below. Decision reads and writes return 404 without disclosing
the answer. The switch grants no execution or approval authority.

## Gate every entry point

Inventory every path that can reach the feature, including direct callers that
bypass the UI. Complete the applicable items before shipping:

- **HTTP routes:** select before feature work, including reads, streams,
  uploads, and mutations. An off preview must return the typed refusal below,
  without allocating resources or writing feature state. Retain the ordinary
  access guards; a preview is not an authorization check.
- **Retained execution maintenance:** a preview may keep narrowly documented
  operator audit, disable, revoke, cancellation, unknown-effect resolution and
  archival routes available after it is turned off. They must retain current
  operator authority and cannot start a provider, create a new grant or enable
  configuration. [Isolated repairs](agent-efficiency.md#run-an-isolated-github-repair)
  kept this exception when the preview became a setting. The operator can
  inspect or settle unknown effects after disabling repairs. Setup and
  enable writes still check the setting inside the mutation lock.
- **Station Control MCP tools:** gate tool advertisement/registration where
  appropriate and select again in the handler. A cached tool list or direct
  call must not bypass the switch. Return a tool error (`isError: true` at the
  MCP boundary) containing the refusal code, preview ID, and Settings path.
  See [Station Control's shared tool boundary](../../src-server/tools/station-control-shared.ts).
- **CLI commands:** preserve the server's refusal and a nonzero exit status.
  Show Settings → Advanced → Feature previews and the preview name. A CLI
  switch, stale help listing, or device preference must not enable it.
- **UI destinations:** set `previewFlag` to the same ID in the
  [destination registry](../../src-ui/src/app-shell/destination-registry.ts).
  [`useSurfaceVisibilityFlags`](../../src-ui/src/hooks/useSurfaceVisibilityFlags.ts)
  combines enabled server previews with Developer tools visibility. Flags are
  absent without enabled preview data, including initial loading or a failure
  with no cached data. Cached visibility cannot authorize an operation. Also
  gate direct navigation, actions, and mounted feature components; hiding a
  sidebar item alone does not prevent a direct URL or request.
- **Providers and registrations:** gate factories, command/search entries,
  subscriptions, pane contributions, tool registrations, and startup side
  effects as well as the destination. Long-lived registrations must either
  reconcile changes or select again before each operation; explain which
  behavior the feature implements.
- **Background jobs and schedulers:** gate scheduling and the actual execution
  branch. A job queued while enabled must recheck before work begins. Document
  whether disabling cancels in-flight work or prevents the next operation,
  how subscriptions stop, and how persisted jobs recover after restart. The
  registry does not cancel work or unregister anything automatically.

For optional augmentation of an existing operation (such as fleet probing),
the disabled branch may continue the existing core behavior with the preview
work omitted. Document and test that fallback explicitly. A direct request
for the preview-only capability receives a refusal rather than empty success.

For example, [Shared Task presence](../reference/api.md#shared-task-presence)
adds optional hints to an existing history stream. Before it graduated on
2026-12-21, ordinary Brief and Chat updates continued without a roster,
typing indicator or renewal timer while its preview was off, and a direct
GET or POST to the presence route returned the disabled response. Where
presence is not served, the route still refuses and the history stream is
unchanged. The [route tests](../../src-server/routes/projects/__tests__/shared-task-presence.test.ts)
check both paths and the removal of a queued hint after access changes.

### Disabled HTTP refusal

Use **404** with Station's `success: false` / string `error` envelope, plus
the discriminant `code: 'feature_preview_disabled'`, `previewId`, and
`settingsPath`. The existing
[disabled S3 capability route](../../src-server/routes/projects/project-s3-source-routes.ts)
uses 404 and this envelope when its capability is off; the
[preview update route](../../src-server/routes/system/feature-previews.ts)
also uses 404 for an ID that is not offered, with `persisted: false` (no other
answer of that route carries the marker). The discriminant distinguishes an
off offered preview from an unknown route or a not-offered update.

The [Station Fleet connection check](../../src-server/routes/environments/peer-readiness-routes.ts)
uses this convention for a preview-only route. The separate inference fleet
probe augments an existing operation. Build the response from authored metadata
and leave caught exceptions private.

```ts
type PreviewDisabled = {
  success: false;
  error: string;
  code: 'feature_preview_disabled';
  previewId: string;
  settingsPath: '/settings?view=feature-previews&highlight=feature-previews';
};

const refusal: PreviewDisabled = {
  success: false,
  error: 'Enable Example capability in Settings → Advanced → Feature previews.',
  code: 'feature_preview_disabled',
  previewId: 'example-capability',
  settingsPath: '/settings?view=feature-previews&highlight=feature-previews',
};
return c.json(refusal, 404);
```

Keep one response mapping at the owning route boundary. Extract a route helper
when multiple real route consumers need it; there is no shared helper today.
MCP and CLI should preserve these refusal details through their own transport
contracts rather than fabricate HTTP responses.

## Verify and document

- Exercise enabled and disabled paths through each real route, tool, command,
  provider, UI entry point, or job seam the feature adds. A registry-only unit
  test cannot prove caller gating. Assert the refusal and absence of feature
  side effects while off, and the intended operation while on.
- Test a choice change after composition, unavailable state, direct entry,
  and restart/queued work where applicable. Include ordinary permission
  refusals while enabled. Keep provider/device proof distinct from fixtures.
- Add one row to the **Feature previews** table in
  [`docs/user/settings.md`](../user/settings.md#feature-previews): ID, user-facing
  name, what turning it on does, and notable cost/risk. Runtime binding remains
  the authority for whether this Station offers it; the table covers bindings
  present in server source, including conditional composition.
- Run `npm run docs:feature-previews:check`. It resolves registry `.bind()` calls
  across non-test `src-server` TypeScript source, including typed/renamed
  receivers, and requires an inline string literal ID. Comments, source strings,
  and unrelated binds do not count. Spreads and indirect definition objects
  fail rather than hide IDs. The check rejects missing and stale rows and
  compares the Name column with each label TypeScript resolves to a single
  string literal. Check labels flagged for manual review against the binding
  or its imported constant. The check also validates each preview's
  [lifecycle record](#lifecycle-review-by-and-outcomes).
  `ci:fast` and `docs:truth:gate` run it. Its CLI rejection tests live in
  [`scripts/__tests__/feature-preview-docs-check.test.ts`](../../scripts/__tests__/feature-preview-docs-check.test.ts).
  This proves catalog/documentation consistency, not that feature entry points
  obey their selectors.
- Follow [documentation review and freshness](documentation-review-ledger.md)
  and record the checks actually executed, the feature's limits, and the
  promotion evidence still needed.

## Lifecycle: review-by and outcomes

See the [January review plan](../plans/feature-preview-review.md) for the
December 16 inventory and proposed checks by product area.

A preview is a temporary state. Every bound preview has one lifecycle record,
`config/feature-previews/<id>.json`, added in the same change as its bind:

```json
{
  "owner": "@octocat",
  "introducedAt": "2027-01-04",
  "reviewBy": "2027-02-18",
  "promotionCriteria": "Tested disabled path, recorded on/off comparison, 30 days without a fix.",
  "extensions": []
}
```

- **owner** is the GitHub handle or team that decides the outcome.
- **introducedAt** is the date the bind landed.
- **reviewBy** is when the owner must decide. Use `introducedAt` plus 45 days
  for a new preview. The first window may not end more than 60 days after
  `introducedAt`; for previews that existed before this lifecycle, the window
  starts on 2026-12-11.
- **promotionCriteria** is one line naming the evidence that would let it
  graduate.
- **extensions** is empty until the first extension.

`npm run docs:feature-previews:check` fails when a bound preview has no record,
a record has no bind, a field is missing or malformed, or `reviewBy` is in the
past, or when a change breaks the [preview budget](#preview-budget). It warns
14 days before a `reviewBy`. On or before `reviewBy`, choose one outcome:

1. **Promote**: remove the flag as described below and delete the record.
2. **Remove**: delete the feature, its bind and the record.
3. **Extend**: append `{ "grantedAt", "from", "to", "reason" }` to
   `extensions`, where `from` is the old `reviewBy`, `to` is the new one, and
   `reason` says what evidence is still missing. Set `reviewBy` to `to`. Each
   extension may reach at most 60 days past `grantedAt`, and a preview may be
   extended at most twice. After that it must be promoted or removed.

Promotion evidence is the owner's review of correctness, authorization,
recovery and cost, plus: the disabled path's tests by name, an observed on/off
comparison on a real instance (screens or API output), and the fixes that
landed since introduction. A preview whose disabled path is untested, or that
is still receiving fixes, is extended, not promoted.

To plan a promotion or removal, list every quoted reference to the ID:

```sh
npm run docs:feature-previews:check -- --inventory=<preview-id>
```

It groups the lifecycle record, documentation rows, registry and server
consumers, Station Control tools, routes, UI, CLI and tests. It is read-only and
finds only quoted references, so review each consumer before deleting it.

A saved choice for a retired ID stays in `<home>/config/feature-previews.json`
and is ignored: the registry offers and selects only bound previews. Station
does not prune these entries, because a preview bound conditionally (for
example, not on hosted Stations) is unbound on some builds, and pruning there
would erase the operator's choice. A graduated preview whose choice moved
into a setting is the exception: the registry's `forgetGraduatedChoice`
removes the entry only after the setting holds that choice.

When a preview becomes an ordinary setting, carry its saved choice into the
setting once at startup and mark the old entry with `migratedTo: <setting>`,
so clearing the setting later does not restore the old choice. Keep the
entry's `enabled` value for older builds that read the same home.
[`retired-preview-choices.ts`](../../src-server/services/feature-previews/retired-preview-choices.ts)
owns this: add the preview, its setting and any previews it absorbs to
`RETIRED_PREVIEW_SETTINGS`, and the one startup lift carries a saved "on"
into the unset key (a saved "off" for a default-on setting). It never
replaces an operator's own value, and an entry that fails is logged while the
rest run. Consumers read the setting through `booleanSettingSwitch`, whose
generation advances with each change, and a route answers its
`settingDisabledRefusal` while it is off. **Log requests in chat** was the
first such setting, on December 18, 2026; the December 21 retirement added
the rest.

A graduation must not quietly turn back on background work or data sharing
that a saved "off" was holding back. Settle that choice once with
`settleRetiredPreviewChoice` before the work can start: Wi-Fi connections,
Installation analytics, Provider failover and Plugin updates do.

## Promote or remove

Promote only after the feature's owner reviews the relevant correctness,
authorization, recovery, resource costs, usability, and platform/provider
evidence. Enabling it for one operator or passing fixture tests does not make
it hardened. Promotion makes the feature ordinary supported behavior: remove
the bind, selector plumbing, disabled branches, preview-only registrations and
`previewFlag`; retain ordinary access checks. Move the usage and cost guidance
into its canonical user guide and remove the offered-preview row. Delete its
lifecycle record and add its id to
[`config/retired-feature-previews.json`](../../config/retired-feature-previews.json)
(with its registry `selector`, if it had one) in the same change. Revisit tests
for the supported behavior and run the sync check and documentation review.

Then follow [Retired previews](#retired-previews): the check fails while
source still reads the id.

Check both upgrade directions. An older client may still require an enabled
catalog entry to open the feature. If so, return a read-only entry with
`enabled: true` and `graduated: true` only on hosts that support it. The SDK
keeps the entry for consumers. Settings excludes it from switches and counts.
Older Settings pages may still show a switch, so explain in its description
that it cannot be changed. Delete the entry once supported clients no longer
need it. If an older host can still refuse the operation, check its existing
choice before showing a new editor.

A preview that is on by default may have operators who turned it off.
Promoting it must not turn the behavior back on for them. Chat images from
the host graduated this way on December 18, 2026. The owner waived the rest
of its 30-day window because the old rendering stays available. Its choice
became the ordinary `chatHostImages` setting, which only the operator can
change. While the key is absent, [`ChatHostImagesSetting`](../../src-server/services/orchestration/chat-host-images-setting.ts)
reads the home's saved preview choice: saved off stays off, and no saved
choice means on. Startup writes a saved off choice into the key once. It then
removes the saved entry, so clearing the setting later means on. Runtime
composition registers the compatibility entry with the registry's
`keepGraduated`, which reads its `enabled` from the setting on every catalog
answer. Clients read that entry from the chat's own Station. An older
Station answers with its preview entry, so remote chats read the same way.

Earlier promotions such as Guided engine setup used `transitional: true`.
Clients released since December 4 already filter that marker in the SDK,
before a feature can see it. Use the workload budget editor as the example
for new promotions. The quiet sidebar needs no compatibility entry because
an older client can still reach every destination in its original sidebar.

Removal deletes the bind, all consumers/entry points, the table row and the
lifecycle record, and
updates incoming docs links. Explain handling of persisted feature data and
queued work. Removing the binding hides the preview even if an old saved
choice remains; do not reuse its ID for a different capability.

## Retired previews

A retired preview's id is listed in
[`config/retired-feature-previews.json`](../../config/retired-feature-previews.json)
and nothing reads it. Read what replaced it:

| It became | Read instead |
| --- | --- |
| A setting | The setting: `booleanSettingSwitch(config, '<key>')` on the server, with the key from `RETIRED_PREVIEW_SETTINGS` in [`retired-preview-choices.ts`](../../src-server/services/feature-previews/retired-preview-choices.ts). A route answers `settingDisabledRefusal` (`setting_disabled`) while it is off. |
| Served only by some hosts | A capability flag in [`station-capability-flags.ts`](../../src-server/capabilities/station-capability-flags.ts), which clients check with `hasCapability` ([server scope](../../src-server/AGENTS.md)). For an entry the catalog lists only where it is served, such as the personal-host Browser and Device entries, use [`servedOn(previews, id)`](../../src-ui/src/hooks/useSurfaceVisibilityFlags.ts): the entry must be listed and on. A missing entry means not served. |
| On everywhere | Nothing. Delete the check and keep the feature on (owner rule 15). |

No helper reads a missing entry as on: a feature on everywhere needs no read
at all. New code never reads a preview id for something that is a setting or
a capability. Catalog entries that follow a setting or that only some hosts
serve stay for released clients, and their existing `servedOn` reads stay.
New code checks the setting or a capability flag instead of adding a reader.

`npm run docs:feature-previews:check` fails while source still reads a
retired preview, and each failure names the replacement:

- a `featurePreviews.<selector>` access;
- a `setEnabled` or `bind` of its id. A test may expect the refusal
  (`expect(…).rejects`), or bind and set the id on its own registry to save
  an older build's choice;
- a read of an id no catalog entry still lists, which silently reads as off;
- a catalog entry that lists a retired preview as on everywhere.

It follows literals and exported string constants, and ignores the same words
used as an agent slug or pane id. A catalog id it cannot resolve fails.
Only the catalog, the retired-choice lift and the tests that save an older
build's choices may name retired ids freely.
