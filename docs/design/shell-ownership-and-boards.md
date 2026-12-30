# Shell ownership scopes and Boards

> **Prelaunch amendment (#7155).** [Retiring Personal Boards](../decisions/personal-boards.md)
> retains D1 ownership and the later Project subject. The separate editor,
> template picker and Board creation controls below describe the earlier
> product. #7162 owns retirement. The [user guide](../user/personal-boards.md)
> describes the current experience.

> **Activity retirement amendment:** Activity and its Quick review pane are
> removed. Home and the inbox list work; Session links and child transcripts
> open in Chat. The Activity-specific delivery notes below describe the earlier
> design. See [placement](placement.md) for migration and URL compatibility.


> **Reading status: accepted design; all nine delivery slices landed.** Epic
> #2058's slices shipped in three pull requests: slices 1, 2 and 6 in #2080;
> 3, 5 and 8 in #2084; 4, 7 and 9 in #2095. Personal Boards have an
> authenticated [layout route](../../src-server/routes/me/personal-layouts.ts),
> [service](../../src-server/services/layouts/personal-layout-service.ts), and
> [view](../../src-ui/src/views/PersonalBoardView.tsx); the
> [Apps section](../../src-ui/src/components/project-sidebar/ProjectSidebarApps.tsx)
> reads the list and loads [row controls](../../src-ui/src/components/project-sidebar/ProjectSidebarBoards.tsx)
> when it has apps to show. [Personal Board authoring](../user/personal-boards.md)
> adds templates, a visual section editor, live projections and chat proposals
> with explicit preview and Apply. Existing Layout tabs remain supported.
> Still unbuilt: instance-shared Boards (storage only, no route or UI), placing
> the Review layout kind on a Board, arbitrary plugin-pane composition from
> the Board editor. The Plugin apps preview supports personal ordering.
> Clone and subject-bound template opening now have a [personal layout API](../reference/contracts.md#personal-project-layouts-2996);
> the private view journey remains with #2997. Use the
> [pane authoring guide](../guides/workspace-pane-authoring.md) for the
> current pane contract.
>
> **Amended 2026-09-29.** [shell-plugins-distributions.md](shell-plugins-distributions.md)
> extends D1 with a layout *subject* (personal project layouts and personal
> templates), clone, and a per-project personal-layout policy, adds a personal
> hide/disable layer on top of D2, and replaces the open question about Home
> becoming a Board with Home as a required kernel slot.
>
> **Amended for the first release.** The
> [first-release navigation design](first-release-navigation.md) replaces D3's
> panel with a quiet sidebar, which is now the only sidebar: New chat, then
> Home, Chats and Automations above Projects, an Apps section with one row per Layout
> you own and Discover last, and labelled Customize and Settings rows pinned to
> the bottom, and any Customize item a person pins as a row of their own under
> Automations. The `quiet-sidebar` Feature Preview and the panel it replaced
> are gone. See [the quiet sidebar](#quiet-sidebar-first-release) under D3.

Status: **accepted direction, slices landed** (owner decisions
2026-09-13, recorded from a design session). This record owns the reasoning
for the next shape of the left panel and for the ownership model that makes
project-less, user-owned views possible. All nine slices of epic #2058 have
landed (see the reading status above for what remains unbuilt); the problem
statement below describes the panel before them.

Vocabulary follows [the glossary](../glossary.md). Where this record
introduces a term (**Board**, **personal scope**, **attention inbox**) it
says so; those terms enter the glossary with the slice that ships them.

## The problem

The left panel today lists Home, the projects, and then eleven destinations
in a bottom band split into `primary`, `Customize`, and `System`
(`src-ui/src/app-shell/destination-registry.ts`,
`src-ui/src/components/project-sidebar/ProjectSidebarNav.tsx`). Three things
make it hard to read:

1. **Configuration sits beside work.** Agents, Connections, Guidance,
   Registry, and Plugins are visited to set Station up, not to use it. They
   take the same rows as Activity and the projects.
2. **Two inboxes with disjoint data.** Notifications is driven by the
   attention projection (`src-server/services/projects/attention-projection.ts`)
   and carries the only badge. Review — the global `/review-queue` page, since
   retired by D4 below — aggregated four unrelated stores: pending proposed
   changes, unresolved diff comments, paused Survey and Flow gate reviews, and
   independent-review receipts. Neither read the other's data, so "what needs
   me" had no single answer and Review read as an unexplained global page.
3. **No project-less view.** Every Layout has a required `projectSlug`
   (`packages/contracts/src/layout.ts`), stored under the project's directory
   (`src-server/domain/file-storage-adapter.ts`). The only project-less surface
   is Home, and Home cannot be customized beyond the unwritten workspace-home
   role grant (`src-server/services/plugins/workspace-home-role-service.ts`).
   Comparable products expose user-defined global pages (a personal board, a
   daily digest, a CI wall) at the top of the panel.

The owner's product stance, restated so later slices do not drift from it:
Station is UI-first. Projects organize work around layouts that leverage
agents, not around chat threads. Chat remains available and familiar, but it
is one layout among several, never the spine of navigation.

## Decisions

### D1. Three ownership scopes, and Boards live in the new one

Station stores artifacts under three scopes today:

| Scope | Holds today | Owner |
| --- | --- | --- |
| Instance (the Station home) | plugins, global agents, Station settings | operator |
| Project | layouts, project agents, tasks, knowledge, memberships | project members |
| Device | region arrangement, sidebar state, device flags (`packages/contracts/src/device-settings.ts`) | this browser or app |

Principals exist for attribution and authorization only
([principals.md](principals.md)); nothing is stored under one. "Personal"
therefore means either instance-wide, which only works on a single-operator
instance, or device-local, which does not follow a person to their phone.

Decision: add a fourth scope, **personal**, keyed by principal and stored
server-side so it follows the person across devices. A **Board** is a Layout
whose owner is a principal rather than a project. Boards render through the
same layout machinery as project layouts; nothing about the renderer, pane
host, or plugin pane contract changes.

Consequences:

- `LayoutConfig` gains a polymorphic owner: a project slug or a principal
  reference. Storage for principal-owned layouts lives outside
  `projects/<slug>/layouts/`.
- A Board can be **promoted**: moving it into a project makes it that
  project's layout, visible to every member. The same promotion rule is the
  intended path for personal agents later (`AgentSpec.project` today admits
  only global or project ownership, `packages/contracts/src/agent.ts`).
- Instance-shared Boards (an operator's "everyone sees this" page) are a
  Board owned by the instance. They are listed with personal Boards, marked
  as shared. This keeps one section for project-less views.

### D2. Plugins stay instance-installed; visibility becomes per-principal

Plugin installation is one directory per instance
(`src-server/services/plugins/plugin-installation-service.ts`), and the
membership design already requires that a collaborator's first-member journey
refuse to enumerate the instance's plugin list
([project-membership.md](project-membership.md)). A Board composed of plugin
panes would otherwise inherit the whole instance's plugin set.

Decision: keep installation instance-wide. Add a per-principal projection of
which installed plugins a member can see and enable. Personal Boards and
personal agents compose only from that projection. This is additive: the
installation service already carries opaque `scope` and `dataScope`
identifiers that the local adapter currently binds to one directory.

### D3. The left panel lists places only

The workspace map keeps places in the sidebar and retains the app header:

```text
Station                             (app header toggle)
Home
Activity
PROJECTS                                             +
  Campfit                                  2 live [⌄]
    Coding
    Tasks
    Chat
    Research
  Ferry                                    1 live
  Thread
PERSONAL BOARDS                                      +
  Daily brief
  Research desk
─────────────────────────────────────────────────────
[Schedule] [Customize]                 [Updates] [account]
```

[Implementation screenshots and local evidence](../reviews/workspace-map-20261015/README.md)
record the exact reviewed revisions and limits. The
[Personal Board authoring review](../reviews/personal-boards-20261016/README.md)
does the same for the Board templates and editor.

**Quiet tree refinement, accepted 2026-10-15.** The expanded desktop map is
216px; its collapsed rail is 52px. Only the selected project's configured
Layouts appear beneath it, as a vertical list. Up/Down/Home/End move within
that list's single tab stop. The disclosure folds the selected project's
views; project selection and Layout selection still use canonical guarded
navigation. Below its Layouts the selected project lists its channels (#4794):
another vertical list with one tab stop, read only while the project is
expanded, with unread marks and counts from the server's read markers. Task
rooms open from Tasks. A quiet **New channel** appears for the operator and for
members whose role can edit the Project; other members can still open every
listed channel. Opening one navigates to the room's address.

Clicking a collapsed project opens a popup with its Layouts followed by
**Open project**. Layout and Board-availability reads are enabled only for visible
expanded views or an explicitly opened rail popup. Failed Layout reads show
Retry when another attempt can help. If the first Projects read fails, the
sidebar shows one compact row and the rail shows a single mark. A failed
refresh keeps the rows and shows their age in the heading. **Retry** and
**Refresh** appear only when another attempt can help. The expanded list
says **No projects yet** after a confirmed empty answer. A device awaiting
owner confirmation shows setup instructions instead.

While Station can't be reached, the Station button says **Offline**. Projects
and Apps show the age of any saved rows, such as **As of 4:52 PM**. They show
a shared time once and load again when Station returns.

Escape, focus leaving, outside pointer input, navigation and changing sidebar presentation dismiss
the popup. The header's sidebar control toggles the desktop rail or the
mobile drawer. The header retains breadcrumbs, its Layout picker,
notifications and Station controls, and ends with its region controls. The
phone drawer follows the same places-only rule as the desktop map. **Chats**
opens the Chats page or, with the Chat workspace preview off, the dock.
The drawer has no separate list of recent chats. The
account control moved to the footer
([pane workspace plan](../plans/pane-workspace.md)); the phone's `⋯` menu keeps
a Profile row while the drawer is closed.

**Apps** follows Projects and remains visible when empty. Loading and failed
reads remain visible, with Retry on failure. It has no `+`: **Discover** is how
apps are added, and the command palette has no New Board entry. The `+` this
section once carried, the first-name
address it gave a Board (#4405) and the collapsed rail's one dashboard button
with its popup were retired with the old sidebar: the rail now shows each app
as an icon. See [the quiet sidebar](#quiet-sidebar-first-release).

The default-off **Apps library** preview adds **Your apps** to this section's
top, in the expanded sidebar and the phone drawer. It presents the same personal
Layout inventory as searchable launch tiles, grouped by recorded plugin source,
and edits metadata through the existing SDK mutations. Named creation opens the
Board editor. Layout hosting, plugin admission and owner authority stay in their
existing boundaries. See [the user journey](../user/personal-boards.md#browse-apps).
Instance-shared Boards remain in #2997. Behind the Plugin apps preview, a
person's order is stored per person through `POST /api/me/layouts/reorder`
(#5463).

The footer places labelled Customize and Settings rows at the bottom, with an
icon-only Updates control and the account control beside Settings. (It once
placed unlabelled Schedule and Customize icons on the left, and a collapsed
rail put them behind **Sidebar utilities**; the quiet sidebar replaced both.)
Customize and Settings are there from the first paint and stay when the rest of
the footer cannot load.
The account control shows the signed-in person's initials and opens My access,
Profile, Ask Station for help and Open settings. Live work no longer appears
in the footer, and Settings is a labelled row there, not a separate gear. The collapsed rail keeps every
row as an icon, with Updates and the account control below them. Updates opens one panel with separate app and connected-server
actions on desktop, web and mobile. Its accessible name and tooltip report
available update details, app download progress and restart readiness, with an
indicator when attention is needed. Notifications stay in the header.

With the [Chat workspace preview](chat-composer.md#chat-workspace-preview)
off, the sidebar’s Chats row opens the chat list in a bottom dock or on a
phone. A side dock opens without a list. With the preview on, the Chats
page owns the list. The obsolete section-visibility
controls are removed from Appearance. Older device settings and preference
backups retain their stored section values for compatibility.

- **Home and Activity** keep their placed-surface semantics
  ([placement.md](placement.md)): each row opens its surface as the page
  (`main` at `/`), and the row whose surface is the page is current.
- **Activity details** keep transcript events chronological and open at the
  latest message. New content follows the tail until the reader scrolls back;
  **Jump to latest** resumes following. Pending decisions stay above the
  transcript, and errors or attention take priority over following. A failed
  conversation-window read shows its error and Retry rather than an empty
  conversation. The Station-owned detail's live indicator reads its owning
  connection's transcript stream; session metadata and the raw event log stay collapsed.
  Explicit evidence links still open and focus the evidence disclosure.
  Follow-up drafts use the canonical device draft store under the selected
  Station URL and exact session identity. Switching sessions preserves each
  draft; pending sends stay with their session and cannot clear a newer draft.
  Draft rows use creation age, matching their lane order and older-draft group,
  even when runtime housekeeping updates the session's other timestamps.
  A routed item missing from the inventory gets an exact-session read. Only
  the requested identity is admitted. If that read fails, Activity discloses
  that the item is not in the current list, offers Retry, and can return to the
  list through a fresh Activity surface intent; it does not infer deletion.
  Owners: [`ConversationBody`](../../src-ui/src/components/conversation/ConversationBody.tsx),
  [`ConversationReader`](../../src-ui/src/components/conversation/ConversationReader.tsx),
  [`MutableSessionDetail`](../../src-ui/src/components/session-detail/MutableSessionDetail.tsx),
  and [`useSessionTranscriptEvents`](../../src-ui/src/hooks/orchestration/useSessionTranscriptEvents.ts).
- **Apps** is the project-less section following Projects. It lists one row
  per personal Board, then Discover. Instance-shared Boards remain unbuilt; no
  shared group is shown without a backing list.
- **Projects** expand to Overview, Tasks and the project's installed views,
  followed by channels and chats. An expanded project puts its Waiting on you
  count beside Tasks. A collapsed project puts the count on its own row.
- **Chats** opens the full chat workspace. The project tab strip is for the
  project's views, files and settings. The chat dock still contains drafts
  and individual conversations.
- **Footer**: labelled Customize and Settings rows, with Updates and the
  account control beside Settings. Notifications remain in the header, and the
  command palette opens from its keyboard shortcut or the header's **Search or
  jump to…** entry. Customize and Settings do not occupy project-list rows;
  Automations, once a footer icon, does sit above Projects (see the quiet
  sidebar below).

The original slice moved Agents, Connections, Guidance, Registry, Plugins,
Schedule, and Developer behind the Settings gear and command palette, removing
the old Customize/System disclosure groups. The October settings simplification
supersedes that entry-point placement: a separate **Customize** button opens a
chooser for Agents, Skills, Connections, and Plugins, with Developer gated
by the Developer setting. Schedule is a footer destination. Settings contains only
settings-topic navigation; its gear remains available from management screens.

#### Quiet sidebar (first release)

The panel is the [first-release navigation design](first-release-navigation.md)'s
quiet sidebar (`navigation-06`, `-07`, `-10`, `-11`). It was built behind a
`quiet-sidebar` Feature Preview, and is now the only sidebar for everyone:

- **New chat** leads the sidebar as an action, never a current row. It makes
  the dock's own New chat request and shows Chat when no dock is listening;
  its hint is the dock's New chat shortcut as bound now.
- **Home, Chats and Automations** are the only places above Projects.
  Automations moves out of the footer because it is daily work, not setup.
- **Apps** follows Projects with one row per Layout you own, each with its own
  icon (today's Boards are these Layouts), then **Discover**, which opens
  Apps › Discover and is current anywhere on the Apps page. Empty, it reads
  "Apps you add get their own screen here." The header has no `+`: Discover is
  how apps are added, and the palette has no New Board entry.
- **Pinned Customize items** sit under Automations and above Projects, in the
  order the person pinned them. A person pins an item with the Pin on its
  Customize card and takes it back with **Unpin from sidebar** in the item's
  page header or on the row. Each pinned row is its item's own link, is current
  on the item's page, and carries the item's own attention dot
  (`useCustomizeGroups`), so it agrees with the page and the Customize row.
  A row's `⋯`, a right-click, or the keyboard's context-menu key opens the
  shared floating row menu (a pushpin for **Unpin from sidebar**, chevrons for
  **Move up** and **Move down**), beside the row on a desktop sidebar and
  under the `⋯` in the phone drawer. It covers the rows below it and moves
  none of them. Each move or unpin is announced from a region that stays
  mounted once there were pins, so removing the last row is still said. On a
  pinned item's page only its pinned row is current, never also Customize. The rail keeps a pinned row as an icon, with no menu.
  The pins are an account preference of the signed-in person
  (`customizePins`), so they follow the person across devices and are not a
  Station-wide setting. When pins cannot be saved the Pin stays on the card,
  unavailable but focusable, and says why: "Pins are saved to your account,
  and this device isn't signed in to one." with no signed-in person; "Couldn't
  load your account preferences, so pins can't be changed right now." when
  they did not load; "This Station can't save pins yet." on a Station too old
  to store them; and "You can pin up to 32 items. Unpin one to pin this." when
  the list is full (a full list blocks only a new pin). Every pin-changing
  control follows the same rule: the card's Pin, the header's Unpin from
  sidebar, and the row menu's Unpin, Move up and Move down stay focusable with
  `aria-disabled` and the same reason, and pressing one does nothing: no write,
  no focus move, no announcement. Unpin and Move are announced only once the
  Station confirms the write, so a write that fails leaves no success message
  behind. A change is one operation that the Station applies to the list it
  holds: pin an item, unpin it, or place it immediately before or after
  another pinned item (Move up is "before the item above", Move down "after
  the item below"). A move states the order the person meant, so a device
  that is behind cannot erase pins another device made, and repeating a move
  another device already made changes nothing. An operation is never sent
  with another preference, and the Station refuses such a patch whole. A
  Station that refuses a pin operation as one it does not know is remembered
  for the session as unable to save pins.
- **Customize and Settings** are labelled rows pinned to the bottom, with the
  account control beside Settings. Customize is current on its page and on
  every item it lists, except an item with its own pinned row: on that
  item's page the pinned row is the one current row and Customize is not.
  Customize carries a dot when any of those items does
  (`useCustomizeGroups`), so the dot and the page that explains it share one
  derivation.
- The **collapsed rail** keeps every row as an icon: New chat, Home,
  Chats, Automations, project initials, app icons, Discover, Customize with its dot,
  and Settings, with Updates and the account below them. The **phone drawer**
  has the same structure, and its New chat closes the drawer before it opens
  the chat. Focus then goes to the chat's composer, or its first control,
  not back to the menu button; closing the drawer any other way still
  returns focus to the button.
  One rule draws every icon here and in the expanded panel: one box (20px on the
  rail, 18px beside a name), one line width and one ink, only the open page's
  stronger. On the rail the rows have one height and one centre line, and a dot
  sits on the box's corner (`narrow-panel.geometry.test.tsx` measures both).
- Discover is the add path for apps. The default-off `apps-library` preview
  still offers its launcher through **Your apps** at the top of the expanded
  Apps section and in the phone drawer, not on the rail, until the Apps
  destination replaces that preview.
- Its footer reads the Customize items' signals on every page, the reads the
  Customize page makes, because the dot shares that page's derivation.
- An app row keeps today's Board menu (Rename, Move to project, Open in,
  Delete) until the apps slices replace them.

**One sidebar** (slice 1.12, #5412). The quiet sidebar replaced the old panel
for everyone when the first release's Phase 1 was whole, and the old panel's own
entries went with it: the footer's unlabelled Schedule and Customize icons and their **Sidebar
utilities** popup, the Apps `+` with its **Boards across Projects.** line, and the
rail's one Apps button with its popup. The reason is the design's own: a
sidebar that could be either made every later change carry both, a Pin had to
show on both, and the footer showed Automations and Customize as unlabelled
icons, and the rail hid them behind a popup. Nothing else about where a destination lives changed.
Every row still opens an address that worked before, so a bookmark or an older
client keeps working. An older client that no longer finds the preview in the
list draws its own old sidebar, which still opens Customize and Settings.

This reverses one row of the rejected "global views band" below. That band
listed Schedule above the places, and the first release puts Schedule, now
called Automations, back above Projects: an automation is daily work a person
returns to, not setup, and the footer icon hid it. The band's other rows stay
rejected: Activity and Review are gone. A person's own pinned Customize
items are the one other kind of row it now allows, and they are chosen by the
person, not placed for everyone: the band was rejected because it listed the
same global rows for every person above their work. Customize and Settings
themselves stay out of the project list, in the footer.

The destination registry owns `sidebar: { order }` for panel destinations and
`customizeNav: { group, order }`, read by `getCustomizeNav`, for chooser entries.
Composition refuses a destination claiming both, so no Customize item is a
sidebar row for everyone. A Customize item is a sidebar row for the person
who pinned it, through `resolveCustomizePins`, which maps the person's saved
ids onto the advertised Customize items in the order they were pinned and
skips an id it does not offer. Routes and pages keep their
existing identities. The chooser uses canonical guarded navigation, with native
modified-click behavior for its links.
One palette entry is ADDED rather than moved: Review's panel row was its only
advertised entry point, and D4 below requires it stay palette-reachable until
`/review-queue` retires.

### D4. One attention inbox

Decision: Notifications is the inbox. It widens to carry every item whose
meaning is "a human must decide": tool approvals and pairing (already there),
plus proposed-change decisions and paused gate reviews (from Review). The
current workspace-map refinement in D3 keeps the bell and its single projected
count in the header; the original footer placement below remains design history.
The Project row counts pending items that the same server projection
assigns to that Project. A live orchestration approval takes its Project
from its authorized Session. The collapsed map opens the same channel list as
an expanded Project and keeps one tab stop across its rows.

Local connection and recovery facts are owned by the Station control and remain
readable offline. Short client outcomes use toasts, which are not kept once they
leave the screen and are in no attention count. App and server update
actions share the sidebar Updates panel while retaining separate mechanisms.

Independent-review receipts and the "run independent review" action move
into the project's Coding layout, next to the Git range they judge. Diff
comments resolve inside the diff. (As built, the Coding inspector tab was
never mounted and has been removed; the project's Review layout is the live
surface for receipts, receipt detail, and the run action.)

The Review page's role as the host for sibling Kontour products is preserved
by making **Review a layout kind** backed by the Survey review workbench
([survey-flow-review.md](survey-flow-review.md)). A project places it — and,
because its configuration is empty, it also **renders without being placed**:
nothing materializes the builtin layouts, so a project has only the layouts
its starter applied, and every link the inbox, Starter work and the
retired-route redirect mint into Review would otherwise 404. When the API
answers "no layout by that slug" for `review`, `ProjectLayoutRenderer`
resolves the builtin definition instead, and writes nothing — so the
project's view list still names only what someone actually added. Scoped to
`review` alone: `coding` and `tasks` read persisted configuration, where an
absent record is not an empty one. Board placement is **deferred** and not implemented. When the slice-7 state
mapping was recorded on [#2065](https://github.com/kontourai/station/issues/2065),
slices 1-4 had not merged, so there was no Board owner to place one. They have
since landed (#2080, #2084, #2095), but `ReviewLayout` still requires a
`projectSlug` and no Board-owned test exists, so the deferral stands. The global `/review-queue` destination
retired once the inbox and
the layout kind both shipped (#2064, #2065): the route is gone, its
`NavigationView` member and sidebar destination with it, and
`src-ui/src/components/review/ReviewLayout.tsx` is the layout kind's host. A
stored `/review-queue?project=<p>&…` link resolves into that Project's Review
layout with its item selector intact; one that names no Project goes to
`/notifications`, which lists the same work across Projects, rather than
guessing a Project.

### D5. Presence is a tray, not a section

**Superseded 2026-10-25.** The footer no longer has a presence tray, and the
tray component has been removed. The original decision below is kept as
history and does not describe the current footer.

Original decision: the footer shows an avatar stack and a count of people present on
projects the viewer shares. Opening it lists people (with a message action)
and agent workers (with a follow action) together. Data comes from the
host-wide live-activity projection (`useLiveActivityQuery`) and the task-room
presence authority. Activity no longer renders its own collaborator section;
the footer tray is where presence is shown. Direct messaging requires the membership
admission work tracked on the membership record and is not part of the panel
change.

## Alternatives considered

- **Global views band in the panel** (Home, Activity, Review, Schedule, and
  pinned layouts as rows): rejected as a transposition of another product's
  panel; it reintroduces a status band above the places. The first release
  reverses this for two things, both in the
  [quiet sidebar](#quiet-sidebar-first-release): it puts Schedule, now
  Automations, above Projects beside Home, because it is daily work rather
  than setup, and it lists the Customize items a person pinned, because a row
  the person chose is not a band every person gets.
- **Home as a widget board instead of Boards**: kept as a *use* of Boards
  (Home may itself become a Board later) but rejected as the *answer* to
  global views, because a widget tile is not a full page.
- **Two rails (places rail plus a per-place context column)**: deferred. It
  scales to many places and scopes attention per place, but costs a second
  column of chrome before content.
- **Named cross-project arrangements ("benches")**: deferred. The region
  arrangement is per device today; naming and sharing it is a later idea
  that Boards do not preclude.
- **Time-ordered stream as the panel**: rejected for the panel; retained as
  the Activity surface's design direction.

## Non-goals

- No change to chat semantics, the chat dock, or the composer.
- No change to region and surface placement rules.
- No new plugin contribution types. Boards use existing layout and pane
  contracts.
- No visual system decisions. Chips, pills, and trays in the session
  mock-ups are hierarchy illustrations, not the shipped design.

## Delivery

Slices, in order (epic #2058, issues #2059 through #2067). Each lands behind
the existing registry seams so the panel can move one section at a time.

1. **Registry re-sectioning and footer.** Move configuration destinations
   behind the gear; footer with presence placeholder, bell, gear. Pure
   grouping change.
2. **Layout owner polymorphism.** Contract and storage for principal-owned
   and instance-owned layouts; project layouts unchanged.
3. **Personal scope store.** Principal-keyed server-side store, first used
   by Boards.
4. **Boards in the panel.** Section, create, rename, promote to project.
5. **Project rows with layout chips**, including Chat as a chip.
6. **Attention inbox widening.** Proposed changes and paused gates join
   Notifications; footer bell and per-project counts.
7. **Review as a layout kind**, then retire `/review-queue`. *(Shipped
   project-scoped: the layout kind and the retirement both landed; Board
   placement is still deferred although Boards themselves have landed.)*
8. **Presence tray.** Read-only people and workers; message action gated on
   membership admission.
9. **Per-principal plugin visibility.** Required before a Board built from
   plugin panes can be shared.

## Open questions

- Should Home itself become the viewer's default Board once slice 4 lands?
- Does an instance-shared Board need its own role, or is operator-only
  sufficient for the first cut?
- Which Survey workbench states map to inbox items versus layout content?

### New-chat project choice

The start composer owns project choice. Neither phone nor desktop dock headers
carry a project picker. New chat retains the current dock default: the project
page context or the remembered choice, falling back to No project when absent.
Clear project scope remains an Inbox filter action, separate from that default.
