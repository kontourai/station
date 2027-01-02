---
status: current
subject: Retire Personal Boards before launch and keep private views on personal Layouts
decided: 2026-12-30
evidence:
  - kind: issue
    ref: https://github.com/kontourai/station/issues/7155
  - kind: issue
    ref: https://github.com/kontourai/station/issues/7162
  - kind: doc
    ref: docs/design/shell-ownership-and-boards.md
  - kind: doc
    ref: docs/design/first-release-apps.md
  - kind: doc
    ref: src-server/routes/me/__tests__/personal-layout-recovery.routes.test.ts
  - kind: doc
    ref: docs/reviews/personal-views/comparison.html
---

# Retire Personal Boards and keep private views

**Decision for [#7153](https://github.com/kontourai/station/issues/7153).**
Let people start with an answer in chat, save a useful arrangement privately
if they want to, and open an app directly. Keep a basic reader and recovery
controls in Station. [#7162](https://github.com/kontourai/station/issues/7162)
owns the prelaunch cutover. See [recovery and saved links](../user/personal-boards.md)
and the [intentional API breaks](../reference/api.md#personal-layouts). The comparison
below records the earlier design and baseline.

The [original ownership argument](../design/shell-ownership-and-boards.md)
holds. A person can have work across Projects without owning any Project.
They also need a private arrangement of one Project without changing it for
colleagues. The [Layout contract](../../packages/contracts/src/layout.ts)
already distinguishes the person, the optional Project subject and the
rendered content. The separate dashboard adds a quick visual builder for
mixing notes, links and live lists. Losing that convenience is a real cost.
Preserve authored content and simple manual changes. Defer arbitrary dashboard
design to optional apps. Reopen this choice if people repeatedly need a mixed
dashboard they cannot assemble or recover through ordinary views.

## Compare the same six jobs

Alice reviews Web and Mobile. Bob can read Web only. The [comparison](../reviews/personal-views/comparison.html)
illustrates the first two jobs and the effect of changing people, presentation
and chart availability. Both panels use fixtures. The other rows trace the
current product and the implications of each choice. Only the checks below
establish executed behavior.

| Job | Keep today's Boards | Use personal Layouts and views (chosen) | Rely on an optional dashboard app | Save no dashboard |
| --- | --- | --- | --- | --- |
| Find which blocker frees most work across Web and Mobile | Create a Review desk, edit Task sections, preview and save. Compare recent items manually. | Ask in chat, inspect evidence and optionally save the ranked list. | Install a capable app, allow its reads and set both filters and sort. | Visit both Projects or ask each time. |
| Customize Web for Alice | Filter a section. A private Project clone is a separate API operation. | Save a personal copy with Web as subject. Bob keeps the shared default. | The app still needs private settings and Project checks. | Reapply the filter each visit. |
| Open a chart without a repository | Add a supported pane to Apps and open its tab. | Open the app directly. Save only a customization. | Launch the installed app directly. | Use the same launcher. |
| Ask for oldest first | Build with chat can propose supported edits. This order is missing. | Inspect the rule change, preview, apply or dismiss. Switch presentation independently. | Each app must support proposal review and stale edits. | Ask again. There is no saved rule to revise. |
| Give Bob the arrangement | Clone is local. Move to project changes the original's audience. | Share a reviewed rule and presentation. Bob binds Web locally. | Requires app-specific export, installation and rebinding. | Send instructions and rebuild by hand. |
| Remove the chart | An unavailable tab can coexist with a saved dashboard. | Reopen the same view with text, links and a neutral unavailable tab. | Content stored only in the app may be stranded. | Source work remains, with no arrangement to recover. |

The last option has the lowest setup cost for one question. A dedicated
builder needs six section renderers, a schema, tools and an editor kept in
sync. An app alone pushes recovery and editing into every implementation.
The chosen path keeps one saved arrangement of references and settings.
Tasks, approvals and evidence stay with their sources. A copied definition
can diverge deliberately. Neither copying nor switching presentation should
copy live rows or run another model turn.

## What Station must keep

| Responsibility | Decision and failure if omitted |
| --- | --- |
| Personal ownership | **Keep** principal-scoped storage and reads. A Project-only model would expose private edits or exclude people with no Project. |
| Layout subject | **Keep** a separate optional Project binding. A section filter selects rows. It cannot enforce [Project membership and pane policy](../../src-server/services/layouts/personal-layout-policy.ts). Recheck them at open and save. |
| Live sections | **Replace** the six-kind dashboard with authorized reads and links, starting with a list of decisions and evidence. Static copies go stale after access changes. Show missing facts and read failures explicitly. |
| Authoring | **Merge** into view editing. Preserve direct controls, inspection, preview, explicit Apply, dismissal, conflict refusal and undo. Chat alone excludes people without a usable agent. |
| Placement | **Keep** IDs, personal order, restore, dock placement and direct links. Otherwise a second device or missing renderer strands work. Retain named controls, keyboard and touch alternatives to drag, narrow stacking and focus return. |
| Sidebar vocabulary | **Retire** New Board and Build dashboard. Apps opens installed screens. Label personal views as saved work and keep them discoverable when an app disappears. Removing the row without another route loses the way back. |
| Distribution | **Replace** the fixed default with an optional editable example through the same public path as independent authors. Separate private save, adding to a Project and sharing a copy. Conflating them can publish private content or require another person's grants. |

## Evidence and reproduction

Baseline [dccb282c341](https://github.com/kontourai/station/commit/dccb282c341eb64228bc8f2d77699352291a7556).
Use Node 24 and `npm run dependencies:ci` on that revision to reproduce the baseline.

```sh
npm run test:focused -- \
  src-server/routes/me/__tests__/personal-layout-recovery.routes.test.ts \
  src-server/routes/me/__tests__/personal-layout-subject.routes.test.ts \
  src-server/routes/me/__tests__/personal-layouts-route.test.ts \
  src-server/routes/me/__tests__/personal-layouts-pane-apps.test.ts \
  src-server/routes/me/__tests__/personal-layouts-agent-proposes.test.ts \
  src-ui/src/views/__tests__/PersonalBoardView.test.tsx
```

- **Stored record.** The [recovery test](../../src-server/routes/me/__tests__/personal-layout-recovery.routes.test.ts)
  seeds one subjectless personal Layout directly on disk with Tasks, a note,
  a link, a plugin tab and a separate proposed Project filter. Recreate the
  file adapter and routes with plugin visibility denied. The Layout marks
  the tab unavailable. The saved definition, proposal, revision and file
  bytes survive. Even with plugin visibility Bob's list is empty and both
  reads match a missing slug. These are injected principals and visibility
  with real handlers and storage. This tests rereading on the same build.
- **Separate authorities.** [Subject tests](../../src-server/routes/me/__tests__/personal-layout-subject.routes.test.ts)
  exercise clone, membership loss and policy changes. [App tests](../../src-server/routes/me/__tests__/personal-layouts-pane-apps.test.ts)
  add a pane from a temporary manifest, remove its files and distinguish
  unchanged shortcuts from edits. This does not qualify an independent
  package install or uninstall. [Proposal tests](../../src-server/routes/me/__tests__/personal-layouts-route.test.ts)
  cover stale saves, surface inspection and dismissal.
- **Why the builder falls short.** [Review desk](https://github.com/kontourai/station/blob/3d0a70258b3211dba4a666c3cd7431e46e7303ab/src-ui/src/views/personal-board/board-templates.ts)
  combines attention, Tasks and a note. The [Task renderer](https://github.com/kontourai/station/blob/3d0a70258b3211dba4a666c3cd7431e46e7303ab/src-ui/src/views/personal-board/PersonalBoardSections.tsx)
  selects one Project or all available Projects and sorts by latest update.
  The [SDK validator](https://github.com/kontourai/station/blob/3d0a70258b3211dba4a666c3cd7431e46e7303ab/packages/sdk/src/personal-board.ts) accepts one
  Project. The test rejects a Project array, blocked status, downstream
  ordering and a plugin-pane section individually. Two Task sections still
  cannot produce one ranked list.
- **Managed browser baseline.** The [authoring suite](https://github.com/kontourai/station/blob/3d0a70258b3211dba4a666c3cd7431e46e7303ab/tests/personal-board-authoring.spec.ts)
  passed at 1280 and 390 CSS pixels in Chromium, including named controls,
  preview, save, a live Task, reload and explicit application of a supplied
  proposal. A third case checked tab fallback. These are browser viewports.
  To repeat, follow [browser setup](../../tests/AGENTS.md) and run
  `npm run test:e2e:product -- --spec=tests/personal-board-authoring.spec.ts --grep='authors, previews and persists|legacy Board tabs'`.
- **Paired clients, one owner.** On a fresh isolated Station, create Web
  and Mobile and four Tasks in the order Verify rollback, Check mobile build,
  Approve schema change (Mobile), Update release notes. Save a Tasks list,
  note and link at `/boards/desk`. Submit a proposal filtering to Web via
  the Board API. In separately paired Safari on an iPhone 18 Pro simulator
  (iOS 27.2), all four links remained until review. Preview showed three.
  Apply and reopen preserved the three Web links, note and reference.
  Pair a fresh desktop browser to that Station and reopen the same path.
  Chromium at 1280 pixels showed the same three links, note and reference
  with no pending proposal. The phone stacked the half-width note and links
  that appeared side by side on desktop. These were live Tasks with default
  status and an API-supplied draft. No agent generated the proposal.
- **Comparison fixture.** Open the linked HTML locally at 1280 and 390 CSS
  pixels. Switch Alice to Bob, all Projects to Web, impact to age, chat to
  list, then hide the chart. Alice starts with Approve schema change (four
  Tasks freed). Bob starts with Check mobile build (two). Both switch to
  Verify rollback (six days). Counts survive chart loss. In Chromium, all
  32 combinations at each width matched the expected ordering, scope and
  fallback without horizontal overflow. From Oldest wait, typing M chose
  Most work freed and Tab focused presentation. Arrow Up alone did not
  change the selection on this Mac. The fixture invents the blocker facts
  and performs local filtering. It cannot prove access
  control, saving, sharing or model cost. A real provider must exclude
  forbidden work before ranking or sending data.

## Cutover contract for #7162

1. **Inventory first.** With consent, count shapes per owner in internal
   homes, including already promoted Project layouts. Count references and
   pending changes without logging private content. The seeded record above
   proves a mixed shape exists in the test. No inventory of people's homes
   was taken. An empty inventory needs no converter. Let replaceable starters,
   empty shells and caches expire only after confirming they carry no edits
   or valued references.
2. **Preserve work once.** Keep plain Layouts, subject, IDs, slugs, order,
   tabs and provenance. Convert supported filters and settings exactly.
   Never broaden an unsupported scope to all Projects. Export unmapped notes,
   links, filters and drafts privately to their existing owner for review.
   Keep `config.dashboardProposal` separate from `config.dashboard`, including
   draft-only records. Never apply or publish a draft. Keep Project-owned
   content under Project controls. Hide inaccessible subjects without
   deleting them. An unavailable plugin grants nothing. Retain edited tabs
   and [distinguish untouched shortcuts](../../src-server/services/layouts/plugin-pane-app-boards.ts).
3. **Recover safely.** Stage a private backup and destination keyed by owner,
   source ID and revision. Verify content and audience before marking complete.
   Stop on conflicting edits. After interruption, resume from the verified
   result or restore the backup. Repeating must leave one copy, with no new
   grants. Keep the source until the owner can reopen or recover every valued
   item. No dual writes or permanent old reader.
4. **Keep addresses useful.** Preserve [`/boards/:slug`](../../src-ui/src/app-shell/board-route.ts)
   and [`board:<layoutId>`](../../packages/contracts/src/workspace-layout-pane.ts)
   for retained work where possible. If replaced, rewrite saved destinations
   once and provide owner-scoped recovery for obsolete links. Never guess by
   title or resolve another owner's record. Keep Project links in their own
   scope.
5. **Withdraw together.** Remove Daily brief, Project watch, Review desk,
   Start blank and their dedicated editor and proposal flow. Retire the
   [Board reads, save and proposal routes](../../src-server/routes/me/personal-layouts.ts)
   under `/api/me/boards/:layoutSlug`, the [Board SDK client](https://github.com/kontourai/station/blob/3d0a70258b3211dba4a666c3cd7431e46e7303ab/packages/sdk/src/client/personal-boards.ts)
   and section schema,
   [`station boards list` and `station boards get`](../../packages/cli/src/commands/board.ts)
   and [`list_personal_boards`, `get_personal_board`, `propose_personal_board`](https://github.com/kontourai/station/blob/3d0a70258b3211dba4a666c3cd7431e46e7303ab/src-server/tools/station-control-personal-board-tools.ts).
   Publish the intentional breaks and replacement operations with caller,
   prompt, [parity](../../scripts/cli-mcp-parity.json), guide and test updates.
   Keep generic Layout reads, app launch and inspection. Preserve the
   [pane app removal check](../../packages/sdk/src/client/personal-layouts.ts)
   at `/api/me/layouts/from-plugin-pane/boards` or update it with its callers.
   Leave singular `station board`, Task status, conversation pins and spatial
   work alone.

## Delivery boundaries

| Existing owner | What changes |
| --- | --- |
| [#5465](https://github.com/kontourai/station/issues/5465) under [#5386](https://github.com/kontourai/station/issues/5386) | Supersede the arranged-app rename, six-section chat screen and Daily brief default. Keep custom plugin creation. [#5464](https://github.com/kontourai/station/issues/5464) retains Library, updates and removal review. |
| [#2997](https://github.com/kontourai/station/issues/2997) under [#2993](https://github.com/kontourai/station/issues/2993) | Test saving the first useful result from an empty library. Drop the always-visible first-Board button. Keep authorized arrangement, clone, ordering, second-device and member isolation tests. Instance-wide publishing needs its own authorship decision. |
| [#3007](https://github.com/kontourai/station/issues/3007) | Continue Console Board pane extraction independently. Preserve Project and personal references and existing audience. A stored reference alone cannot justify a visibility grant. |
| [#5438](https://github.com/kontourai/station/issues/5438) and [#2995](https://github.com/kontourai/station/issues/2995) | Keep shared Project tab management separate from private customization. Verify real installed pane identities, narrow widths and composer focus. |
| [#2159](https://github.com/kontourai/station/issues/2159) and [#2175](https://github.com/kontourai/station/issues/2175) | Qualify links, multiple placements and independent close on retained Layouts. Reuse the placement menu. Fine-pointer drag remains optional and independent of link identity. |
| [#5982](https://github.com/kontourai/station/issues/5982), [#7159](https://github.com/kontourai/station/issues/7159) and [#7160](https://github.com/kontourai/station/issues/7160) | Transfer candidate validation, revision checks, diagnostics, review and agent refusal tests. Prove one result across chat and view before removing any needed path. Visual Skills remain unproven here. |
| [#7161](https://github.com/kontourai/station/issues/7161) and [#7163](https://github.com/kontourai/station/issues/7163) | Test a removable default and a reviewed copy containing only portable choices. Bob chooses local bindings. Exclude grants, private text, source rows and execution history. |

Use a [Feature Preview](../guides/feature-previews.md) for changed journeys.
Before deletion, #7162 must verify clean and upgraded homes, two independently
signed-in people across devices, installed renderer removal, revocation,
interrupted and repeated conversion, recovery from old links, keyboard focus
and screen-reader use. Neither the simulator nor the prototype qualifies that
release.
