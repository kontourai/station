# Workspace surfaces

[Module map](../module-map.md)

| Module | Intent | Primary source |
| --- | --- | --- |
| [Local speech and media tools](#local-speech-and-media-tools) | Resolve consented media tools and transcribe bounded local audio/video. | `src-server/services/media-tools/media-tools-resolver.ts` |
| [DestinationRegistry](#destinationregistry) | Project one immutable destination inventory into routing, navigation, commands, and badges. | `src-ui/src/app-shell/destination-registry.ts` |
| [Keyboard shortcuts](#keyboard-shortcuts) | Register actions, resolve local bindings, and dispatch only under current input and modal conditions. | `src-ui/src/contexts/KeyboardShortcutsContext.tsx` |
| [ColorThemes](#colorthemes) | Resolve a stored named palette and put it in force before first paint without changing Station's default. | `src-ui/src/lib/color-theme-catalog.ts` |
| [UnifiedSearchService](#unifiedsearchservice) | Aggregate bounded owner-qualified search pages without flattening authorization or source truth. | `src-server/services/search/unified-search-service.ts` |
| [WorkspacePaneHostContributions](#workspacepanehostcontributions) | Bind package-level Pane-host actions and explicit Agent selection without treating Pane requirements as routing authority. | `src-server/services/plugins/workspace-pane-host-contributions.ts` |
| [WorkspacePaneHostAdmission](#workspacepanehostadmission) | Admit one captured package action at the existing foreground invocation boundary. | `src-server/services/plugins/workspace-pane-host-admission.ts` |
| [ProjectRoom](#projectroom) | Own Project discussion, shared notes, presence, and explicit Agent requests independently of Tasks. | `src-server/services/projects/project-room-service.ts` |
| [ProjectTaskRoom](#projecttaskroom) | Present one Task's shared text document, presence, and cursors through the server-owned task room. | `src-server/services/orchestration/project-task-room-runtime.ts` |
| [BrowserSessionService](#browsersessionservice) | Own browser acquisition, profile-scoped sessions and authorized automation independently of viewers. | `src-server/services/browser/browser-service.ts` |
| [Shared live surface](#shared-live-surface) | Fan out current frames and arbitrate input through producer-owned authorization and a fenced lease. | `src-server/services/live-surface/registry.ts` |
| [Personal Board authoring](#personal-board-authoring) | Preview, edit and publish personal dashboards through user and chat authoring. | `src-server/services/layouts/personal-board-authoring.ts` |
| [Custom appearance](#custom-appearance) | Let a person, or an agent proposing for them, restyle Station with a palette and sandboxed CSS. | `src-server/services/identity/custom-appearance.ts` |
| [Personal Work Board](#personal-work-board) | Arrange exact work references without copying their owners' state. | `src-server/services/spatial-board/spatial-board-store.ts` |
| [TerminalView](#terminalview) | Render a terminal session with Station's surface over Ghostty's libghostty-vt WebAssembly. | `packages/sdk/src/terminal-view/TerminalView.tsx` |

## Regions, Panes and hosts

How the app arranges work on screen. The [glossary](../../glossary.md#placement-region-surface-layout-pane-pane-host-arrangement-panel)
defines Region, Surface, Layout, Pane, Pane host and Arrangement.

| Question | Code owner |
| --- | --- |
| What can the shell navigate to? | [Destination registry](../../../src-ui/src/app-shell/destination-registry.ts) and [navigation store](../../../src-ui/src/contexts/navigation-store.ts) |
| Which region holds each tab? | [Region model](../../../src-ui/src/regions/region-model.ts), [saved arrangement](../../../src-ui/src/regions/region-arrangement-record.ts), and [RegionPaneHost](../../../src-ui/src/workspace-panes/RegionPaneHost.tsx) |
| What may be placed and rendered? | [Pane contract](../../../packages/contracts/src/workspace-pane.ts), [catalog](../../../src-server/services/projects/workspace-pane-catalog.ts), and [built-in renderer registry](../../../src-ui/src/workspace-panes/builtinWorkspacePaneRegistry.tsx) |
| What survives a reload? | [Host storage](../../../src-ui/src/workspace-panes/workspacePaneHostStorage.ts) and each Pane's separate state owner; [runtime callbacks](../../../src-ui/src/workspace-panes/workspacePaneHostRuntime.ts) remain ephemeral |
| Where does Task collaboration run? | [TaskWorkspaceView](../../../src-ui/src/views/TaskWorkspaceView.tsx), [TaskRoomEditorPane](../../../src-ui/src/workspace-panes/TaskRoomEditorPane.tsx), and [ProjectTaskRoomRuntime](../../../src-server/services/orchestration/project-task-room-runtime.ts) |

[ProjectTaskRoom](#projecttaskroom) documents that mounted Task path; the
unmounted pure editor controller was deleted. Browser, Device, Work Board and
host actions have their own sections in this guide; sharing a Pane host does not give them the same persistence or authority.

The data contract of a Workspace Pane:

- **Workspace Pane descriptor.** The versioned (`1.0`) data-only declaration of one workspace pane: its renderer reference, bounded placement, one or more modes with their context requirements, actions, provenance, lifecycle, and optional alternative renderer. A descriptor does not prove availability, installation, authorization or renderer execution.
- **Workspace Pane renderer reference.** A Pane descriptor's pointer to its rendering implementation: a built-in component, a trusted plugin component, or a sandboxed MCP App. Reuses the existing Layout component reference vocabulary and its security classes rather than replacing them. It is independent of the application host (Web, Tauri, Electron, or a future native shell).
- **Workspace Pane host adapter.** The edge that translates a Workspace Pane's host-neutral identity, lifecycle, availability, and requested placement into capabilities supplied by the current application shell. Native window/webview handles and geometry remain ephemeral adapter state and never enter the descriptor, instance, catalog, or persisted adaptation contract.
- **Workspace Pane host document.** The versioned, data-only Station shell record for an ambient device scope, an exact Project/Layout scope, or Task-owned Project/Task/Layout scope. It owns bounded tab/split placement, exact instances, active/maximized/collapsed selection and restoration. Ambient hosts do not borrow a synthetic Project. The document contains no renderer callbacks, browser/native handles or authorization grants.
- **Workspace Pane runtime.** UI-local mount, suspend, resume, dispose, failure, and close-arbitration state for placed Pane instances. It is ephemeral and never persisted in a host document or storage adapter.
- **Workspace Pane instance.** One placed occurrence of a Pane descriptor, carrying its own `instanceId` and `stateKey` independent of the descriptor and of any other instance of the same descriptor.
- **Workspace Pane provenance.** The declared contributor (`builtin`, `plugin`, or direct `mcp`) of a Pane descriptor. Security-sensitive renderer class remains on the renderer reference: a plugin can contribute a sandboxed MCP App while retaining its `pluginId` alongside the MCP server attribution.

Rules that hold between them:

- A project owns layouts, knowledge configuration, agent scope, and working directory.
- A project owns durable Tasks; each Task remains distinct from the Sessions that may execute it.
- A Task workspace composes references and local inspection without owning Flow, Builder, Knowledge, or Console semantics. It can hold several Panes; it is not itself one Pane.
- Task experience names retain their intended owners: Station (Direct), Builder Kit (Deliver), Knowledge Kit (Learn), and Console (Operate). [The current selector](../../../src-ui/src/views/task-experiences.ts) treats an enabled plugin's manifest capability as enough to list an optional mode as `available`. That is a declaration, not verification of a trusted owner contract. Generic Task external references do not enable modes. Optional modes currently show the owning product and a one-line description ("From Builder Kit"), plus an explanation and link when the product isn't connected, rather than invoking the declaring plugin.
- Only an `available` revalidated Task workspace binding permits local file or diff inspection. An `ambiguous` or `unavailable` snapshot remains visible for identity and recovery.
- The shell owns regions. Each dock region retains ordered surface tabs and a selected occupant; the main region holds at most one. A region or Layout composition mounts a Pane host, whose document arranges exact Pane instances in tabs and splits. The current move operation removes a surface from its previous region. The saved-record parser's tolerance for future duplicate instance placements does not mean this build offers copy-to-region behavior.
- A Workspace Pane descriptor owns identity, renderer reference, supported placement, mode-specific context requirements, actions, provenance, lifecycle and an optional alternative renderer. Each mode says which Project, Task, Session, run, workspace and source identities it needs; the instance records the exact bound identities. Neither replaces `LayoutDefinition`/`LayoutTab` persistence or render dispatch. The dock chooser enables a surface only when its code-owned instance factory can bind the current context; projectless Device and Project-bound coding panes therefore differ.
- Existing Layout tabs remain the baseline data — the additive Layout-to-Workspace-Pane adapter reads `LayoutTab.component`'s string and structured `LayoutComponentRef` shapes into a lossless retained-Layout record and writes the original tab shape back, never migrating or executing it. The current catalog read seam uses that adapter for built-ins, trusted plugin Layouts, and MCP Apps; it does not install, authorize, probe, or claim renderer availability.
- A Workspace Pane host document is an additive, bounded persistence layer for exact existing instances. Its parser rejects unsafe/version-mismatched/duplicate/orphan data; restoration quarantines a malformed child where valid siblings remain and reconstructs a bounded recovery document rather than trusting raw storage.
- Tab-group selection is local persisted presentation state. `activeInstanceId` remains the exact navigation/focus identity, while desktop visibility reconciles one selected occurrence per uncollapsed group (or the maximized occurrence); compact presentation still mounts only its active occurrence.
- Compact/mobile host presentation is a projection of host data, not hidden desktop geometry. It retains stable tab order and selection as data but mounts at most the active compatible Pane; inactive compact Pane renderers are suspended rather than left in the DOM.
- The host selection bridge writes only through the existing navigation store. URL/popstate/back-forward remains the navigation authority, while persisted host selection is merely a restoration candidate.
- Runtime callbacks, dirty or pending close arbitration, and renderer-failure isolation stay UI-local per instance. A renderer failure cannot dispose or reset its siblings.
- Portable Workspace Pane parsers accept already-deserialized plain data. They reject accessor-bearing data without evaluating getters, but browser JavaScript cannot prove an arbitrary object is not a Proxy without invoking Proxy meta traps. The Node catalog/plugin ingestion edge rejects Proxies before values enter the portable contract or adapter.
- A Workspace Pane renderer reference is the same three-way `builtin-component`/`plugin-component`/`mcp-tool-ui` vocabulary as a Layout component reference; trusted plugin React and sandboxed MCP Apps remain distinct security classes at every layer. Contributor provenance remains separate, so a plugin-declared MCP pane retains both contributor and MCP renderer attribution.
- Workspace Pane data is application-host neutral. The current Web/Tauri UI consumes it through adapters; this does not establish an Electron implementation. Native handles, APIs and geometry stay adapter-local. Unsupported behavior is expressed as typed availability.
- Availability combines rollout, installation/distribution, renderer presence, exact context, permission/configuration, deployment and host facts. The server catalog supplies only facts it owns; the [UI adapter](../../../src-ui/src/workspace-panes/workspacePaneAvailabilityAdapters.ts) adds renderer/native/client-observed facts and reruns the shared resolver. Missing required facts refuse availability. Catalog, add menu, launcher and route share this resolver rather than treating a saved descriptor as permission to render. Plugin visibility is supplied by the server's caller-bound grant policy and cannot be overridden by a plugin declaration.
- Availability telemetry is a bounded projection: built-in descriptor ID (or the single `contributed` category), state, and reason code only. Instance IDs, contributed raw IDs, paths, URLs, credentials, content, and arbitrary reasons never become metric attributes.
- Navigation restore depends on persisting project-layout selection, not just changing URL.

## Coding, File Preview and Changes

**Coding pane.** The built-in `coding` occurrence. It gates the built-in Coding layout's host,
but that layout no longer places it: its Chat position is the Chat page of the
layout's navigation stack (`CodingWorkbench`, see
[placement](../../design/placement.md)). A host that does render the
occurrence gets `CodingChatPane`: the Chat position's effects and the Browser
launcher. Files, diff, terminal, plan, readiness, trust and Flow run console
are separate registered Pane renderers that a workspace can compose; they are
not all children of one monolithic Coding pane. Plan/Flow delivery, Veritas
readiness and Trust UI are independent, default-off device previews under
Settings → Advanced → Developer tools; Coding, files, diff, terminal and chat
remain available without them. See [Settings](../../design/settings-architecture.md#experimental-project-tools).

**File Preview pane.** A code-owned, read-only Workspace Pane occurrence for one workspace-relative
file. Its versioned state contains Project slug, relative path, optional bounded
line range, wrap and Markdown mode preferences, and an optional Session `thread`.
Without a thread it reads the Project checkout; with one, the route resolves
that readable Session's directory and refuses an unavailable or unauthorized
Session instead of falling back to the Project directory. The Session must
belong to the Project its start recorded, whatever its engine; a read-only
attached Session records none there and is refused. Its opaque
instance and state keys never encode a path, and host geometry never contains
file intent. The host restores it only when the builtin descriptor, renderer,
provenance, bound Project/source context, and separately validated state all
match the exact built-in contract. Source is coloured by the shared Shiki
highlighter (the chat highlight worker) and rendered as text, never markup; the
2,000-line render cap and any refusal to colour are stated in the pane. Its
Changes view reads that one file against HEAD through the preview route's own
path and Session rules (`file-preview/changes`), through the same confined
repository read as the coding diff (the Project's own repository, a judged
copy of its config, the output discarded when the repository changed under
the read; a repository being written answers busy, which the pane offers to
ask again), and refuses an oversized patch. A preview opened from a
conversation, or from a docked Files pane, while the Station is verified is a
related occurrence ([pane relationships](../../design/pane-relationships.md)):
it also carries its own Station fence, and it renders, reading nothing before,
only while the verified Station is exactly that one. Without a verified
Station such an open is refused rather than minting an unfenced preview.

**Worktree diff.** The shared diff pane, including a Task's **Inspect worktree diff** action,
reads tracked changes, staged or not, against the last commit plus non-ignored
untracked regular file additions: what **Commit** can record. It is not a
per-turn baseline. New empty files remain file entries and binary additions
have a binary marker, without invented text hunks. File Preview's separate
per-file Changes view retains its explicit `untracked` state.

The [reader](../../../src-server/services/projects/workspace-diff-service.ts)
uses the coding route's confined repository/config snapshot and never stages
files or writes the member's index or objects. A new file that is a symlink, a
hardlink, credential-like, unreadable or beyond a limit is never drawn. The
pane asks for those files by name (`undrawn=named`) and lists them under the
patch; a reader that does not ask gets a refusal, never an unmarked partial
patch. The same goes for changed files: what fits is drawn, whole files only, and
the rest is named, each with its reason. Git's own list of changes is read
before the patch and after it. If the two differ, or a drawn file changed,
Station reads again, up to three times within the deadline; if files still change,
the pane shows the last reading, says so, and reads again five seconds later while
it is on screen. Every file of the list is in the patch or named. Names are
compared as the bytes Git has them in, never as text, so two names that differ
in any byte stay two; those that are no text are counted. Limits are 128 untracked files, 256 KiB per new file, 2 MiB of new
contents, 4 MiB of patch output and a 30-second service deadline. How many files
or folders a repository holds is no limit: Git's own lists name every ordinary
file, also beside a broken `.git` marker, a pipe or a socket, so nothing walks
through the folders. A folder Git may not open is named with the others.
A refusal reaches the pane
as an error; Retry shows only when reading again could help. Path/descriptor
identity checks detect observed races; they are not an atomic filesystem
snapshot. These are source and focused-test contracts, not installed-release
qualification.

**Commit chooser.** The list above the diff of every file a commit would record, each ticked or not.
Credential-like new files start unticked. Station commits exactly the ticked
files as they were listed, through a private index, and refuses with the new
list when the folder changed since. Files left out keep their staged state,
and stay unticked until the page is reloaded.

- A coding workspace composes separate file, diff, terminal, chat and evidence
  panes. The built-in Coding layout shows Chat on its stack's Chat page and
  each pane as a drill-in of a chromeless host whose selection is
  `navigationSelection="explicit"` below the wide fold and `"replace"` past
  it, where the pane is a side panel beside Chat (#3040); the Chat
  position's effects (the phone's maximized dock, the File Preview deep
  link — skipped for the intent the Files pane wrote itself) are
  `useCodingChatPositionEffects` in
  [CodingChatPane](../../../src-ui/src/workspace-panes/CodingChatPane.tsx),
  run by the stack while its Chat page is on screen. Neither owns the pane
  renderers or their state.
- In a layout stack, File Tree opens File Preview through the Workspace Pane
  host. A direct Files route keeps its layout identity and reuses a
  preview for that pane route. Docked Files reuses a preview for its
  Project. Up returns to the original tree in either case.
  The Project picker can open docked Files, Changes and Terminal when no
  Coding layout exists.
  A missing workspace leads to Project settings. Preview state is separately bounded and keyed by opaque
  `stateKey`; corrupt and unreferenced interrupted state records are reclaimed
  without evicting state referenced by another live or persisted host. Source
  and plain-text content remains inert React text. The initial image allowlist
  is static PNG-only: the project-bound service checks signature, chunk
  framing/CRC, a narrow chunk allowlist/count, IHDR fields/dimensions, and byte
  and pixel caps before returning a bounded data URL. The UI revalidates its
  MIME and shape. SVG, APNG, compressed metadata, and other image formats
  remain unsupported rather than entering Station's trusted origin. Markdown
  keeps a persisted rendered/source preference, forces line reveals to the
  exact source projection, bounds rendered complexity, skips raw HTML, and
  replaces links/images with inert text. The bounded renderer is CommonMark;
  GFM remains disabled until a true pre-parse/AST budget can constrain bare
  autolinks and other extensions. HTML, PDF, browser handoff, editing, and
  native surfaces are separate increments.
- File Preview supplies a typed prepare/rollback pair. After preparing the host
  document, prepare writes one bounded state record; a failed preparation attempts
  rollback before the occurrence can become live authority. Storage failure can
  also defeat durable rollback. A retained host superset protects prior state
  references, and hydration quarantines an occurrence whose required state was
  never written. This is not a multi-record storage transaction or a guarantee
  that removal succeeded.
- File Preview open/rollback durability currently assumes one writer in the
  renderer context. Multi-tab or cross-context host single-writer coordination
  is `NOT_VERIFIED` and belongs to #1371; this slice does not claim distributed
  serialization through browser storage. The one exception is the pane
  relations record related previews share: it is written under an exclusive
  Web Lock over a fresh read, and a contended or unavailable lock refuses the
  open rather than writing ([pane relationships](../../design/pane-relationships.md)).
- Proposed changes retain Session/Project correlations and a persisted decision
  history. [ProposedChangeService](../../../src-server/services/projects/proposed-change-service.ts)
  records approval/rejection/supersession; that decision store does not itself
  apply a filesystem patch. Tool execution approval is a separate authority.

**Task experiences.** A named inspection mode inside the Task workspace Details tab. Overview,
Chat, Review (while the `task-review` preview is enabled) and Plan remain
independent of that selection.
Overview shows status, completion criteria, recent activity, linked Agent chats
and subtasks. Chat hosts the shared Task room, Review holds anchored discussion,
and Plan edits the shared document. See [the Review preview](../../user/settings.md#feature-previews). Direct mounts Station's
local inspection composition. Deliver, Learn and Operate name external product boundaries.
The current UI shows those optional modes when an enabled installed plugin
declares the corresponding capability; selecting one renders an explanatory
boundary and alternative link, not a product renderer or verified owner state.

## Local speech and media tools

**Interfaces.** [MediaToolsResolver](../../../src-server/services/media-tools/media-tools-resolver.ts)
finds host-installed ffmpeg/ffprobe or a previously verified pin without network
access. [Transcriber](../../../src-server/services/transcription/transcriber.ts)
returns timed local speech, explicit unavailability or a typed failure. The
Walkthrough importer and the personal-host Station (local) voice provider consume these seams;
the device decoder also uses media resolution.

**Adapters and composition.** [MediaToolsAcquisition](../../../src-server/services/media-tools/media-tools-acquisition.ts)
owns pinned downloads, byte progress, integrity, safe extraction and installation
in the Station home. Only its separate download operation accepts consent.
[SherpaTranscriber](../../../src-server/services/transcription/sherpa-transcriber.ts)
owns temporary conversion, silence-aware chunks, absolute timing, limits and
owned child processes. The runtime binds one acquisition instance to the
operator routes, importer, recognizer and device decoder. One recognizer serves
both imports and transcription requests: one runs, four wait FIFO with queued
cancellation, and overflow returns `busy`. The 15-minute deadline includes waiting.
[Runtime composition](../../../src-server/runtime/bootstrap/local-media-runtime.ts)
composes them on a personal host, which alone mounts the media-tools,
transcription and Walkthrough routes. It binds the default-off Walkthroughs
preview, which every Walkthrough route and Task clip checks, and lists Local
speech as a graduated entry. The media-tools routes need neither switch,
since Local speech is always on there; transcription needs none. Existing
device decoding uses already-present tools. Device setup is a second consent path for ffmpeg alone: the operator-only, person-only `POST
/api/mobile-devices/toolchain/ffmpeg` passes the literal consent to the same
acquisition's download operation with only the ffmpeg component
([device toolchain service](../../../src-server/services/devices/toolchain/device-toolchain-service.ts)). The
[guide](../../guides/local-speech.md) owns platform choices and limits; the adjacent
service and route tests own executable evidence. The UI reconciles the
Station (local) registration with the selected Station's graduated Local
speech catalog entry, records with MediaRecorder, uploads through the SDK, and publishes only
a final transcript. Its `transcribing` state and cancellation are public SDK
contracts. Disabling removes the client provider and aborts its pending work
when the preview query refreshes; server recognition already admitted continues.

## DestinationRegistry

**Intent and Interface.** `createDestinationRegistry(definitions)` composes one
immutable destination inventory. Callers read registered destinations, advertised
destinations for an explicit flag set, ordered sidebar, Customize-navigation or
command-palette projections (a palette entry's `goTo` places it under the empty
palette's Go to list, and an entry without one is found by typing), exact root
routes, the destination owning a
`NavigationView`, and the Customize items a person pinned
(`resolveCustomizePins`). Labels and badges resolve when projected, after locale, branding, and
live attention facts exist. The built-in application composition is
`APP_DESTINATION_REGISTRY`.

**Contract.** Composition rejects empty or duplicate IDs, non-absolute routes, duplicate
exact-route owners, duplicate management-view owners, and duplicate sidebar or palette
order slots. A destination's `aliases` are retired ids published plugins may still name
(`registry` for Apps, `connections` for Customize): `get` answers to them, no projection
lists them, and an alias that is empty or already an id or another alias is rejected. Customize rows have unique order within each group and cannot declare a
static `sidebar` slot or be hidden from navigation, so no Customize item is a sidebar
row for everyone. A Customize row is a sidebar entry for the person who pinned it:
`resolveCustomizePins(ids, flags)` maps that person's saved ids onto the advertised
Customize items, in the order saved, and skips an id that names no advertised
Customize item (an unknown id, a place that is not a Customize item, a surface whose
preview is off) or repeats one already listed. The ids are account data
(`customizePins`, `AccountPreferencesStore`), never part of the registry. The Customize page's groups are
`CUSTOMIZE_NAV_GROUP_ORDER` (Your agents, What they run on, What they can reach), and its
projection orders by group, then by order within the group. `customizeItemForView`
names the item a view belongs to, from the same management ownership, so the page's
list and the sidebar's Customize button cannot disagree about it. Composition and
filtering do not invoke labels or badges; Customize projection resolves its optional
label/route overrides. A flag-gated surface stays registered while
`getAdvertised` hides it. The Chats registry entry always has a sidebar row.
`App.tsx` serves its page, `/chats`, only with the Chat workspace preview on; with
it off, `ProjectSidebar` opens the dock instead and
asks a phone's dock for its list (`app-shell/chat-placement.ts`).
[`routing.ts`](../../../src-ui/src/app-shell/routing.ts) parses `/chats/<id>`.
[`App.tsx`](../../../src-ui/src/App.tsx) waits for preview settings before
opening Chats. Retired Project Coding links carry their selected conversation
to project-scoped Chats. With the preview off, the same link opens the
conversation in the Project dock.
Developer advertisement uses the device-scoped `device:developer-tools` flag; other
flags can come from server previews. `hiddenFromNav` removes the sidebar affordance;
route, palette, badge, and header callers remain independent projections. Parameterized
Project, layout, Task, Agent, connection, and Workspace Pane routes retain their domain
parsers. Dynamic Workspace Panes use their typed availability catalog and join the
palette after static destination projection.

**Seam, Implementation, callers, and tests.** The UI shell composes built-in
descriptors. `routing.ts` consumes exact routes and semantic management ownership;
`ProjectSidebarNav`, the Customize page (`app-shell/CustomizeShell.tsx` and
`views/customize/`), the sidebar footer's Customize button, the sidebar's pinned rows
(`PinnedRows`, from `useCustomizePins`), `CommandPalette`, and the
notification header badge consume their ordered projections. Icons are a presentation Adapter keyed by the registry's finite
icon vocabulary. Future trusted plugin surface contributions must enter at registry
composition and pass the same validation; there is no mutable global `register()`
operation or renderer callback in persisted plugin data. Contract coverage is
`src-ui/src/app-shell/__tests__/destination-registry.test.ts` (including the pins'
resolution) plus sidebar (`PinnedSidebar.test.tsx`), palette, routing, and header suites. **Do not reintroduce:** component-local static destination
arrays, route-to-sidebar switch statements, hard-coded badge copy outside the registry,
mutable post-construction registration, or treating a contributed renderer declaration
as navigation authority.

**Route warming.** [`route-preload.ts`](../../../src-ui/src/app-shell/route-preload.ts)
starts the Automations, Customize and Settings code before the press that opens
them: once per page in idle time after the first view paints (on Home, after the
composer), and for one row when a pointer or focus reaches it. Only the sidebar
imports it, and only at those moments, so it adds nothing before Home's first
paint. `ROUTE_PRELOADS` in `AppViewContent.tsx` lists the loaders the route
outlet itself renders, made with
[`preloadableLazy`](../../../src-ui/src/app-shell/preloadable-lazy.ts), so a
resolved warm lets the first render commit the page instead of the route
placeholder. Idle warming is skipped offline and under Save-Data. A failed warm
is dropped; the route's own boundary owns a failure when the person navigates.
`route-preload.test.tsx`, `preloadable-lazy.test.tsx` and
`QuietSidebar.routeWarming.test.tsx` cover the first commit and warm timing.

**Expressive page transitions.** [`route-view-transition.ts`](../../../src-ui/src/app-shell/route-view-transition.ts)
is the one seam every committed route change passes through:
`navigationStore` sends its listener notification (and, for a push, the
`popstate` App derives `currentView` from) through `commitRouteChange`, and
App's own `popstate` handler does the same. Unless Appearance's Motion is
Expressive and the device allows motion (`prefersExpressiveMotion()`), it
applies them at once, as before. Under Expressive, a hop to a
different `routeSurfaceIdentity` starts `document.startViewTransition` and
holds those notifications until the browser has captured the outgoing page,
then applies them in one `flushSync`. The URL and the store's own state still
change synchronously, and `renderedLocationPathname()` keeps App rendering the
departing pathname until then. A replaced entry passes no hop, so a redirect
never animates. The seam itself is small and on the startup path; the held
state and the transition are
[`route-view-transition-start.ts`](../../../src-ui/src/app-shell/route-view-transition-start.ts),
part of the Expressive chunk. `loadComponentMotion`
([component-motion.ts](../../../src-ui/src/lib/component-motion.ts)) installs
it in the seam once that chunk has loaded, which `applyMotion` requests when
Expressive applies (on start for a person who chose it earlier). Until then
every change applies at once and nothing is held. [Motion](../../design/motion.md#expressive-page-transitions) owns
the visual contract and the reasons for not using React's `<ViewTransition>`;
`tests/route-view-transitions.spec.ts` covers it in Chromium only.

## Keyboard shortcuts

**Interface and owner.** [KeyboardShortcutsContext](../../../src-ui/src/contexts/KeyboardShortcutsContext.tsx)
owns registered handlers, priority, conditional dispatch and local binding
overrides. `useKeyboardShortcuts` exposes registration/binding actions;
`useShortcutRegistry` subscribes readers such as the settings list and palette.
Registration must not re-render registering components into a loop. A replaced
handler's identity and registry order remain observable even when its display
metadata is unchanged.

**Persistence and dispatch.** [Shortcut preferences](../../../src-ui/src/settings/shortcutPreferences.ts)
use the [device store](../../../src-ui/src/lib/device-settings-store.ts), separately
for ordinary overrides and command skills. [Settings import/export](../../../src-ui/src/views/settings/utils.ts)
carries those values. Dispatch skips disabled registrations and matches the
normalized key and modifiers before evaluating the registered `when` expression
and live modal/input ownership. Unmatched typing does not scan the document for
shortcut eligibility; matching candidates still read current ownership on every
press. Priority wins, then registry order. Browser or OS interception remains
outside that matcher.
Plugins register through the SDK's `useShortcut`, which the
[SDK shortcut binding](../../../src-ui/src/core/sdkShortcutsHost.ts) files under
`plugin.<owner>.<id>` (owner: the verified installed-plugin name,
percent-encoded; none means refused `unbound`) at priority -1, below Station's
default 0. Dispatch skips a plugin shortcut on a
[reserved kernel or text-editing chord](../../../src-ui/src/contexts/kernelReservedShortcuts.ts),
and registration refuses one.

**Editor.** The [settings list](../../../src-ui/src/views/settings/KeyboardShortcutsSection.tsx)
describes registered `when` rules and the dispatcher's modal and focus guards.
It checks the first matching effective chord when offering replacement. Key
matching, chord comparison and capture share the same Space normalization,
including saved bindings with the `Space` name. The
[user guide](../../guides/keyboard-shortcuts.md) covers device persistence,
platform interception and read-only mobile settings.

**Evidence.** [Editor tests](../../../src-ui/src/__tests__/KeyboardShortcutsSection.test.tsx)
and [registry tests](../../../src-ui/src/__tests__/KeyboardShortcutsContext.test.ts)
exercise prompt-free dispatch under changed registration and focus rules.
A [Chromium fixture](../../../src-ui/src/__tests__/shortcuts-cheatsheet-layout.browser.test.tsx)
captures, saves, reloads and dispatches a Space chord through the production
editor and provider. Physical keyboard and native-shell interception require
their own evidence.

## ColorThemes

**Purpose.** A person chooses a named palette (Catppuccin, Rosé Pine, Gruvbox,
Nord, Tokyo Night) on top of light and dark; `station` sets nothing. The
[decision record](../../decisions/user-color-themes.md) owns settings,
compatibility and precedence.

**Interface.** The [catalog](../../../src-ui/src/lib/color-theme-catalog.ts) is the
single source of every value: per family, flavors mapped onto the `--k-*`
roles and Station's functional colours, named accents and per-flavor channel
brands. [color-theme-selection.ts](../../../src-ui/src/lib/color-theme-selection.ts)
resolves the `colorTheme`, `colorThemeFlavor` and `colorThemeAccent` settings
against a small generated index (unknown ids fall back, nothing throws), so
the startup path never loads the catalog;
[color-themes.ts](../../../src-ui/src/lib/color-themes.ts) exposes
`COLOR_THEME_OPTIONS` for a picker; the one picker is the lazily loaded
[Appearance page](../../../src-ui/src/pages/AppearancePage.tsx), which reads the
root attributes and shows a chosen family as loading until they name it.
[color-theme-apply.ts](../../../src-ui/src/lib/color-theme-apply.ts)
loads the selected family's stylesheet, stamps `data-color-theme*` and
`theme-color` once it has loaded (a failed sheet is not claimed, is marked
with `data-color-theme-failed` and is requested again only when the selection
changes or on `retryColorTheme()`), records the rendered appearance in
[appearance-cache.ts](../../../src-ui/src/lib/appearance-cache.ts), and stays
bound to the settings store from `main.tsx`.
[branding-theme.ts](../../../src-ui/src/lib/branding-theme.ts) re-rates a
white-label brand on the theme's surfaces.

**Generated artifacts.** [color-theme-css.ts](../../../src-ui/src/lib/color-theme-css.ts)
renders one stylesheet per family, the splash subset, the runtime index and
the index block in [startup-theme.js](../../../src-ui/public/startup-theme.js);
[gen-color-themes.ts](../../../scripts/gen-color-themes.ts)
(`npm run gen:color-themes`) only writes them. Selector weight, not load
order, decides precedence against `index.css` and the channel blocks.

**Evidence.** [Contrast](../../../src-ui/src/__tests__/color-theme-contrast.test.ts)
rates every family, flavor and accent with `@kontourai/ui/contrast`;
[artifacts](../../../src-ui/src/__tests__/color-theme-artifacts.test.ts) fails on
drift or a startup bundle that reaches the catalog;
[cascade](../../../src-ui/src/__tests__/color-theme-cascade.test.ts) runs the real
startup script, store and applier against the real stylesheets in Chromium,
including the appearance cache, a slow sheet and Station's unchanged default.
A signed-in person's appearance is in force before first paint only once this
device has rendered it. No native shell or rendered screenshot is covered.

## UnifiedSearchService

**Intent and Interface.** `UnifiedSearchService.search(request, signal)` asks
one to eight immutable typed Providers for independently authorized pages and
returns a versioned result envelope whose key includes provider and semantic
owner identity. Results retain kind, exact scope, matched fields, currentness,
and a typed open intent that must be re-resolved by
its owner before navigation.

**Contract.** Query, provider, result, string, count, byte, continuation, and
result-acceptance deadlines are fixed by the host. Elapsed monotonic checks
reject late results even when synchronous work prevents the timer from firing.
This in-process aggregator cannot preempt synchronous provider callbacks and
does not establish a server responsiveness bound. The production Task and
transcript providers use the isolated read owners described below; arbitrary
providers do not inherit that isolation. Returning a Promise alone would not
establish it.
Provider output is cloned and validated;
unknown shapes, duplicate identities, excessive pages, throwing accessors,
timeouts, and exceptions become source-level unavailable state without error
detail. Restricted sources return no results or resource counts. A partial,
stale, restricted, or unavailable source never erases authorized results from
another source, and ranking uses provider relevance only—not trust or inferred
correlation. Same-text ids from different Station/tenant/Console owners cannot
collide. Provider continuations are wrapped by the host and bind provider
owner/version, normalized query, and exact filters. Providers are composed over
request-bound read authority, but the aggregate result does not invent a host
authorization receipt; navigation must re-resolve current authority. Console
projection is a contract owner only: Station has no sibling
store reader, and cross-product results remain blocked on a published Console
Adapter.

**Seam, Implementation, callers, and tests.** Public shapes live in
`@kontourai/station-contracts/unified-search`; server composition and validation
live in `src-server/services/search/unified-search-service.ts`. Initial local
Adapters map the existing authority-filtered Session message index and the
personal-mode TaskGraph list. The Task Adapter is deliberately not eligible for
hosted composition until a tenant-bound Task store exists. The runtime/API/SDK
slice below adds read-only transport for the palette’s Task and message results. File scans, output/receipt providers, and a published Console adapter are
not part of this composition. Focused behavioral evidence lives in
`src-server/services/search/__tests__/`. **Do not reintroduce:** a universal
resource graph, sibling-repository scraping, provider-supplied owner stamping,
unauthorized hit/count projection, cached-snippet authority, inferred identity,
unbounded fan-out, or a second command-palette registry.

**Linked pull requests.** A request explicitly including `session` in
`filters.kinds` also selects `station.linked-pull-requests`. The device preview
requests it in Search and Project search. The host requires personal mode and
the `pullRequestAgentFeedback` setting. The provider reads up to 500 recent
owner-scoped history rows in process, excludes remote environments, applies
the Project filter and checks access to the whole conversation before one
batch of linked observations. It reads existing snapshots without scheduling
forge requests. A number can match an unobserved link. Title words require a
current snapshot. The source reports partial results when history or the
eight-chat result window is truncated. Each result carries the matched
link's forge as `provider`, so Search heads these rows "Linked pull
request(s)", "Linked merge request(s)" or, when they mix, "Linked pull and
merge requests". The palette keeps loaded matches,
combines duplicates by conversation ID and resolves the chat again on open.

The current Task and message providers return bounded result windows and do
not issue search-page continuations; they reject a provider continuation if
one is supplied. The generic aggregator's continuation support is a separate
contract from the inspector's content-bound message pagination.

**Task-only isolation prerequisite (#1413).** `TaskGraphService.createPersonalSearchReader(stationId)`
binds one explicit-lifecycle reader to that owner's canonical file. Its fixed
worker operation reuses TaskGraph validation, ordering, and JsonFileStore's
missing-primary `.previous` recovery; corrupt primary data never falls back.
The worker accepts files up to 8 MiB (with a bounded one-byte overflow probe;
oversize is unavailable, not empty). Project and Task filters select the
scope before the 1,000-Task content window. An exact query-ID match is selected
from the whole authorized file before that window and ranks above title and
message matches. Description snippets center on the match when one exists.
A larger scope still reports a partial window; only a bounded provider page
crosses the port.
Each reader executes one request at a time and has no queue. The runtime
warms both readers during composition. When running from source on Windows,
it schedules that work for the next event loop turn so route setup can finish
protecting the per-boot secret file and its directory before the TypeScript
loaders start their helper processes. Each operation waits for the readers it needs
before starting its read deadlines. The worker's own deadline bounds this
wait, so a cold or replacement worker can add time outside the read budget.
Deadline/cancellation fences result acceptance and retains the
exact worker until exit/termination is confirmed. An uncertain or rejected
cleanup occupies the slot; `inspect()` reports retiring/incomplete and bounded
`close()` reports winding-down/incomplete. Repeated close joins pending cleanup
and retries only settled rejection. The owner must close the reader. This is
trusted first-party CPU isolation, not a hostile-plugin security sandbox, and
is not a host-wide pool or a new authorization authority. Do not allocate one
reader per request. Runtime composition below owns the caller; supported-platform
responsiveness qualification remains open. Existing arbitrary Provider callbacks remain in-process and do
not acquire an isolation guarantee from this Task-only slice.

**Transcript read/auth isolation (#1413).** `OrchestrationService.createIsolatedTranscriptSearch()`
is the explicit-lifecycle composition seam used by the runtime owner.
Runtime initialization/recovery must precede query admission; it is not hidden
inside the request deadline. Canonical FTS ranking/scope terms and owner SQL
live in `transcript-search-queries.ts`, reused by EventStore and a read-only
worker. The worker never constructs EventStore, migrates a database, or receives
a branded SessionReadAuthority. Missing databases/schema and oversized read
facts are unavailable, never empty/ownerless success. Candidate content is
bounded before leaving SQLite; excerpts, identities and the current authorized
conversation title cross the worker port. A missing or oversized title falls
back to the message role label; it does not invent a conversation name.
For ACP completions without a final output field, the index and exact reader
use the text deltas recorded before that completion in the same execution Session
and turn. Existing indexes recover those replies in bounded backfill windows.
The existing single SessionAuthorization applies the same personal/hosted/
legacy policy with async cold owner lookups and positive-only caching. Its
generation fence invalidates in-flight lookups on owner/tenant changes. Parent
principal currentness and the generation are rechecked before publication.

**Owner-backed exact open reads (#1363).** The same Task reader now supports a
fresh personal-only Task/project point read, and the same transcript reader
supports exact Session metadata and indexed-message event point reads. Hosted
Task authority is rejected before worker admission. The search route resolves
a Project filter against the caller's readable Projects. An unreadable id or
slug returns the same response as a missing Project. The personal Task worker
receives the allowed Project references and, for a member, the IDs of Tasks
shared with them. A member with no shared Tasks gets no Task hits. An exact
Task open rechecks both Project membership and the Task share. A denied Task
looks like a missing one.
Transcript owner/tenant and
optional project filtering happen in SQL before the search limit; parent
SessionAuthorization, principal currentness, cancellation and runtime generation
still gate returned facts. Indexed messages carry an exact `matchedEventId`
separately from the legacy `messageId` navigation anchor, which multiple events
in one turn may share. Unified hit identity uses the exact event when present;
old providers' navigation-anchor API remains compatible. New message opens
require an exact Session/event pair, verify the canonical event still exists,
and never follow lineage to a newer child. Typed open locators are not cached
authorization receipts. These methods reuse one reader slot and its retained
cleanup, with no new worker per call or synchronous fallback.
The complete query plus authorization sequence has one two-second acceptance
deadline, one active query and no queue. Task and transcript workers share
private termination custody, not a plugin execution framework. EventStore
close reports pending/unavailable while its read worker remains outstanding;
Orchestration shutdown also fences and settles its reader. Native SQLite work
may defer thread termination until its native call returns; uncertain cleanup
retains the occupied slot and is never reported complete. This is CPU isolation
for fixed first-party reads, not a sandbox or a hard-real-time/preemption claim.
**Runtime/API/SDK slice (#1363).** `StationRuntime.configureRoutes` constructs
one `RuntimeSearch` after initialized Orchestration is published. It uses the
existing handshake `environmentId` as result `stationId`, without inventing a
machine/logical-Station identity. Request-bound lightweight adapters reuse one
Task owner and one Orchestration transcript owner; hosted Task search is
restricted and never invokes its worker. `POST /api/search` and
`POST /api/search/resolve-open` use closed 12 KiB bodies and the same
`orchestration:read` pairing scope as existing Task GET routes. No owner or
authority fields are accepted. The ingress-derived SessionReadAuthority,
request abort and live principal scope are checked before and after owner I/O.
Responses are private/no-store. Search/read outcome telemetry contains only
bounded operation/state labels, never queries or resource identities.
Shutdown fences admission synchronously before initialization/configuration
drains, keeps the Task close capability when retirement remains pending, and
leaves transcript shutdown to Orchestration/EventStore. SDK cached hooks require
the existing API-base/authority-epoch request scope and hide cached snippets
until a fresh successful read. Real owner+Hono tests live in
`services/search/__tests__/runtime-search.test.ts`; mounted SDK tests cover
same-origin epoch replacement. The palette caller is described below. Additional
source kinds and supported-platform responsiveness qualification remain deferred.

The SDK root publishes hooks/query keys only; direct operations stay on the
existing React-free `/client` entry. Hooks load that client lazily after
capturing request/scope, recheck cancellation, and use the existing live
credential-authority guard. This avoids introducing a shared search chunk
into the first-paint dependency table while retaining the full typed API.

Search routes bind the same exact ingress principal and home-possession fact
as conversation reads, not the server's OS display alias. A streaming bounded
validator preserves the authenticated Request object and its WeakMap bindings.
The single SessionAuthorization owner derives at most one legacy owner bridge,
only for a personal local-operator authority with home possession; SQL groups
the canonical/legacy owner postings before tenant/project/content filters and
the result limit. Paired, WhoIs, hosted, and remote-operator-only authorities
cannot claim the bridge. Final parent authorization still checks each result.
Failed initialization synchronously fences the captured runtime search, then
retains both retirement capabilities until actual closed proof. EventStore can
release only that identical closed source, never pending/replaced/closing
storage. Retry constructs a fresh Orchestration reader; old wrappers and old
async authorizers remain stopped and cannot borrow its worker. No broad provider
shutdown or source replacement is inferred from a failed search cleanup.

**Exact-message inspector (#1436).** Global find combines local work results with
the shell’s command registry. Connected message search remains an explicit
choice. The chat picker's message search still opens local Workspace search
as a separate mode. A lazy read-only inspector consumes
`POST /api/search/read-message` through the public SDK with captured authority.
The same isolated transcript owner selects prompt/output text from the exact
canonical event, bounded in SQL before JavaScript materialization. Search-index
text is never a displayed-message authority. Content-bound pages preserve the
Session/event and reject mutation, deletion and authority loss. An optional
assigned Agent identity is projected only from recorded owner metadata. No
ChatDock current-conversation resolution, default Agent, second index or worker
is introduced. Task navigation passes existing unsaved guards, then performs a
fresh exact-open read and a final synchronous currentness check before the
canonical route commit. The managed-browser exact-message proof and focused
owner/SDK/UI tests are the evidence route for this tracer; broader source and
platform qualification remains separate. The runtime warmup regression suite
is `services/search/__tests__/runtime-search-worker-warmup.test.ts`; it tests
worker ownership, cold-start readiness and shutdown rather than a production
latency guarantee.

## WorkspacePaneHostContributions

**Intent and Interface.** `createWorkspacePaneHostContribution()` binds one versioned
package-level contribution to an exact plugin installation generation and Project. It
projects host-level prompt actions plus explicit available/default Agent state and
dispatches only an owner-qualified action key. Pane-local actions remain on their
descriptor; a host action is declared once and is never duplicated across every Pane.

**Contract.** An `own-plugin-agent` declaration carries only a clean Agent id; the host
adds plugin and installation-generation identity and re-resolves that exact ownership
before every launch. A `station-agent` is explicit and still passes Project availability
policy. Every action Agent and default must appear in the declaration's available set.
`requiredAgents` remains only a Pane availability requirement and is not accepted as
action or selection authority. Projection and dispatch recheck installation authority
around awaited Agent resolution, and a resolver that returns a different owner,
generation, or Agent is unavailable. Legacy migration is deterministic and read-only:
exact `<plugin>:<clean-agent>` spellings become owner-relative references and
`globalSkills[].prompt` remains literal prompt data. Legacy `prompt` actions require
manual review because the old path ambiguously used both `data` and `label`; another
namespace, an external/internal action, or an action with no explicit/default Agent
likewise returns `manual-review` rather than inventing routing.

**Seam, Implementation, callers, and tests.** Public data shapes live in
`@kontourai/station-contracts/workspace-pane-host-contribution`; validation,
deterministic legacy projection, owner/Agent resolution, and prompt-launch dispatch live
in `src-server/services/plugins/workspace-pane-host-contributions.ts`. The injected
prototype dispatcher is not production admission. WorkspacePaneHostAdmission below
supplies the real invocation guard; WorkspacePaneHostActions composes its production
route, SDK, host UI and example semantic migration under #1372. Focused tests execute
dispatch through the bound launcher and prove owner retirement, identity equivocation,
namespaced migration, and refusal without an Agent. **Do not reintroduce:**
first-required-Agent selection, punctuation-based owner inference beyond exact legacy
migration, ambient default Agent fallback, duplicated global actions, caller-provided
plugin ownership, navigation URLs in prompt intents, or persisted Layout rewrites.

## WorkspacePaneHostAdmission

**Intent and Interface.** `createWorkspacePaneHostAdmission()` prepares one installed
package's inert `workspacePaneHost` action for an exact Project, then lends one
server-only invocation capability to the existing foreground execution owner. It
captures the installation journal incarnation and selected physical artifact digest,
explicit own-plugin clean Agent identity/ownership marker, Project revision, authored
Agent spec and exact literal or registered prompt body. Legacy direct installations
retain explicit compatibility. Preparation is not activation or permission to execute;
the capability is one-shot and valid only inside its installation lease.

**Contract.** Admission linearizes at the irreversible provider invocation, not when its
Promise later settles. The existing plugin-content full-effect lease is acquired outside
Session coordination. At the final start call, and before the existing turn
`beginInvocation`/provider call, the Project revision read guard precedes the short
Agent identity guard. These guards recheck the exact Project, Agent bytes/owner,
installation digest and body binding, then synchronously invoke and return a boxed
Promise; Project/Agent locks release before network settlement. The identity lock never
spans an awaited provider operation. Reentrant installed-content changes are checked
again, not hidden by the outer lease. After invocation, existing receipts retain
accepted/pending/unknown effect truth; policy change cannot turn that into cancellation
or permission to replay. Captured Agent, Project, credential, presentation and
stall-window inputs are passed through the existing resolver rather than rereading
ambient replacements.

**Seam, Implementation, callers, and tests.** `ProjectFileTransactions` owns the
additive exact-revision read guard; `capturePluginAgentInvocation` reuses the canonical
Agent parser and identity mutation lock; installation and admission share one
plugin-Agent marker parser. Prompt-file discovery remains the in-place command-skill
source with bounded invocation reads. `OrchestrationService` and the existing foreground
tool adapter accept the server-only capability, never public JSON. The production
WorkspacePaneHostActions bridge below adds the route, SDK and host UI caller, with a
separate grant admission and one-shot delivery ticket. Its controlled-provider tests
exercise actual Session commands, turn invocation and EventStore receipt/event readback,
including pending-resolution and final-boundary races. Native execution carries a
private companion through the existing authorized-turn relay and repeats captured
admission at the native model-call boundary. Worktree provisioning enters the canonical
execution owner through a guarded phase and mints a private exact Session/Project/CWD
binding; start cannot use a pending, cross-Session, or different-directory binding.
Explicit non-plugin Agent references remain unavailable; none silently substitutes
another execution path. This is not Agent Plugins namespace activation or migration
completion. **Do not reintroduce:** a content lock acquired inside Session coordination,
a network await while holding the Agent identity lock, label/colon inference for
registered prompts, mutable captured snapshots, first-required-Agent defaults, raw
database authority or an automatic retry after possible invocation.

## ProjectRoom

[ProjectRoomService](../../../src-server/services/projects/project-room-service.ts)
owns Project discussion independently of Task rooms and private conversations.
Its scope binds the Station, portable Project identity, local Project incarnation,
and room. [ProjectRoomStore](../../../src-server/services/projects/project-room-store.ts)
retains sequenced messages, actor-scoped duplicate-send receipts, revisioned notes,
and Agent-request records in private SQLite. A Project's room holds named channels
(`project_room_channels`): each channel is one room, keyed by its room UUID, and
the Project's original room is its default `#general`. Schema version 1
(`PRAGMA user_version`) added channels. A newer schema is refused before any table
is created; otherwise tables are created and every channel-less room is adopted as
`#general` under the writer lock, after re-reading the version there, so a racing
newer Station's upgrade is never overwritten. A room whose stored record does not
match its row is not adopted, and it refuses its channels as it refuses its reads. Channel limits, unique names and
archived read-only state are enforced in the store transaction. Schema version 2
adds message activity in separate tables: reactions (one per person and emoji),
superseding edit and delete revisions, the files each message links, and a
per-room activity counter. History projects the latest revision and the
reactions onto each stored message, which is never rewritten. The live
checkpoint counts activity so reactions and edits wake readers, while
`lastSeq`, the read-state version, moves only with new messages. Only a
message's person author may edit or delete it, and Agent messages are never
edited. Message files are stored by `ProjectRoomAttachments` (over the
`RoomAttachments` store Task rooms use) under a binding of Station, Project
incarnation, room and uploader. Deleting a message releases its files, and an
upload first releases its uploader's day-old unsent files. Uploads, releases
and messages naming files hold one store-wide cross-process file lock (the
yielding form, taken before the request's authority check so access revoked
while waiting refuses). Records are written whole (staging, then rename), and
a failed write removes only the staging file it created. A
release reads every record first, never deletes
bytes another record names, and keeps a record, its quota charge and its
retry until its bytes' deletion is confirmed (an unlink, or `ENOENT`). A
damaged record counts only with one whole `blobRef` hash; any record whose
reference cannot be known fails the release closed. Every upload re-derives
the store's health under the lock with the same scan (no cached state), and
any unknown record or unreadable or linked `bindings/` level refuses it with
`project_room_files_unavailable`, as does a failed write (typed as
`RoomStorageFailure`); the marker is a diagnostic only. An almost full disk
answers `409 project_room_disk_low` before anything is written. Repair is offline
only: with every Station process stopped, fix or remove the damaged record
under `bindings/`. A non-empty, linked or unreadable `repair/` (an earlier
build's inbox) blocks uploads and releases and is never applied or deleted. The store never
evicts by age or size. Task rooms share the file lock and whole-record write
and reclaim only blobs a complete scan proves are unbound. Persisted records
are validated against their row identities before use. History reads use a deferred transaction;
discovery is lookup-only. Explicit opening requires current discussion authority.

Schema version 3 adds a [writer record](../../../src-server/services/projects/project-room-writer.ts)
per channel. The Station process takes ownership on its first mutation. All
connections in that process share it. Each commit updates the private revision
inside the same SQLite transaction as the room change. Another process can read
history and resolve committed message retries. It can take over only when the
previous process is gone or its PID has provably been reused. An uncertain
identity keeps the room closed to new writes. A takeover advances the writer
epoch and preserves message sequence, receipts and read markers. See the
[two-process test](../../../src-server/services/projects/__tests__/project-room-writer.process.test.ts).

Run one Station per home on local storage. Stop the old version before upgrading.
Version 4 adds [Project-wide fences](../../../src-server/services/projects/project-room-replica.ts).
Older servers reject that version. Every local writer must see the same file
and host process identities. A copied database cannot establish a second writer.

Two [side tables](../../../src-server/services/projects/project-room-facts.ts)
record what cannot be worked out later. An Agent's answer keeps who asked, who
wrote the question and whose Agent it is, each by ID with the Station that
issued it. No name is stored; it's looked up when shown, so a later change of
name applies everywhere. An answer the coordinator began by itself names who
switched it on instead. The record is saved in the transaction that saves the
answer and never changes.
A channel keeps who it is for; `project` is the only audience, and a channel
with any other is withheld. The tables sit outside the versioned migration, so
an older server ignores them and still opens the file. Each start fills in what
an older server left out: a missing audience, and who asked for an answer from
its stored request. Whose Agent it was is then unknown and stays out. No route
returns these records yet.

The opt-in [personal mirror](../../guides/home-transfer-controller.md#mirror-a-project-room)
adds a [paired HTTP route](../../../src-server/runtime/routes/project-room-continuity.ts)
and a [write protocol](../../../src-server/services/projects/project-room-continuity.ts).
Without a manual file, the [room controls](../../../src-ui/src/views/project-page/RoomStandbySetup.tsx)
use [operator setup](../../../src-server/runtime/routes/project-room-setup.ts).
An empty destination reserves one existing transfer grant for five minutes.
The source checks the portable identity and current peer before accepting
a review ticket. Only the servers [exchange the key](../../../src-server/runtime/routes/project-room-setup-transport.ts)
and [persist it outside each home](../../../src-server/runtime/routes/project-room-setup-storage.ts).
[Private storage](../../../src-server/security/continuity-storage.ts) verifies owner-only
permissions. Windows checks the account and inheritable access rule on the
directory, then publishes the flushed key by handle without replacing an
existing key. A lost installation reply resumes by operation ID.

The [copy worker](../../../src-server/runtime/routes/project-room-copy-runtime.ts)
runs outside the source Project lock. Ordinary sends commit locally even if
the destination is offline. The [copy protocol](../../../src-server/services/projects/project-room-copy.ts)
reserves a version before sending a snapshot. Acknowledged versions can lag
local messages. Moving requires a fresh acknowledgement and an atomic check
that the source still matches the copy. A durable seal ends local writes
before the activation request. Recovery retries that exact move. No timeout
promotes a passive copy.

**Operator-configured automatic failover** uses a separate authenticated
protocol. An optional witness can be selected at enrollment.

The target stages a validated snapshot before the source protects every
channel. Once protected, the source requires a fresh grant per write.
The [journal](../../../src-server/services/projects/project-room-mirror-journal.ts)
and channel records share one SQLite file per Station. Admission checks that
the exact ticket is still outstanding inside the room mutation transaction.
Recovery consumes an ambiguous grant before republishing stored bytes. It
never reruns the mutation. Promotion and grant issuance compete for the same
ready version. Only the promoted target can accept subsequent writes.
An optional [witness](../../../src-server/services/projects/project-room-mirror-witness.ts)
owns the grant instead of the standby. The source can then send the standby
a later checkpoint. The witness refuses promotion until its settled version
and digest match the standby. A client can opt into [following that room](../../../src-ui/src/views/project-page/RoomFollow.tsx)
through a saved direct sign-in after the target proves activation.

The [access adapter](../../../src-server/runtime/routes/project-room-access.ts)
composes Project membership with current transport grants and checks again at
mutation commit and delivery. Reading, discussion, note editing and Agent execution
are separate actions. Presence expires and is not restored as live after restart.
The [routes](../../../src-server/routes/projects/project-room-routes.ts) expose bounded
history and guarded live delivery. [One live stream](../../../src-server/routes/projects/project-room-live.ts)
per client and Project carries up to 50 channels, each admitted as its own history
read and re-checked before each frame (#4798). It sends the next message and the
messages a reaction, edit or delete changed, from the store's commit hints, with the
sequence and activity range each covers. A writer change, an incomplete range
of edit IDs or a burst too large for one page triggers a `resync`. Typing and stream-bound presence live
in the service's memory and clear when their stream closes. Structured person
mentions (#4799) are validated against the access adapter's member directory and
told once per newly named person through the notification service's principal
feed (`project-room-mention-notifications.ts`). The stream also carries each room's
newest Agent request records and its newest 50 still working (unsettled with no
recorded failure), never their Sessions (#4800). The [SDK](../../reference/sdk.md#shared-project-room)
retains exact send intents and retires protected content when authority changes.
The mounted SDK rolls its newest window within the 500-message span, reading
that range in 25-message spans even in a long-running room. Older paging starts
at the rolled boundary. A contiguous live append passes departed rows to the
Room's retained history without a network reread, and the same live updates
reach those retained rows. In-flight reads retain ordering and retry if a
live row they needed fell out of the merge journal.

[ProjectRoomAgentModule](../../../src-server/services/projects/project-room-agent-module.ts)
journals explicit requests before canonical Session launch. On a personal
Station only the Station owner may ask an Agent in a Project channel. The
[access adapter](../../../src-server/runtime/routes/project-room-access.ts)
checks this separately from Project roles. The module captures a bounded
shared context and selected execution directory; membership, compute and workspace
admission remain the production caller's responsibility. Ambiguous launch is not
automatically repeated. Completed answers publish through a stable intent;
oversized publication records a durable failure. Linking or reading a room does
not expose private Session transcripts or grant connector credentials.

`project-room-agent-publication.ts` observes terminal orchestration events through
bounded in-memory requester authority, refreshes authorization, and reconciles the exact
captured request without relaunching it. Request/reconcile routes register the observer;
restart or lease expiry requires fresh authorized recovery. Room checkpoint changes
refresh the UI request handle.

**Coordinator in #general (#5063).** Where Station serves it, a request in a
Project's default channel carries a `coordinator` frame
(routing instructions and a report per coordinator Task) and its answer is routed
by [ProjectRoomCoordinator](../../../src-server/services/projects/project-room-coordinator.ts)
before publication: an answer in place, a card of proposed Tasks bound to the posted
message, or a framed inbox turn to a coordinator Task's chat. The coordinator's
brief and memory arrive through its Session start (`composeProjectSessionContext`,
#5132), and each request rebuilds its picture from the
[store](../../../src-server/services/projects/project-room-coordinator-store.ts)'s rows
and the room, so a replacement coordinator Session loses nothing (#3513).
For a manually reviewed proposal, the
[Agent module](../../../src-server/services/projects/project-room-agent-module.ts)
checks the requester and the published answer in the default room. The
coordinator records the message link and proposed row in one transaction
under the original request key. This path always waits for a separate Start.
The private `security/project-room-coordinator.sqlite` store is Station home
state. Home backups check and checkpoint the database before copying it.
Rows move
proposed → waiting → starting → working → done, failed or refused by compare-and-set,
and slots are claimed in one SQLite transaction against the Project's
`roomCoordinator.maxConcurrentTasks`. A starting row creates its Task with
`createTaskIdempotent` keyed by the row, dispatches it through the canonical
`TaskDispatcher` as the person who pressed Start, and queues the first turn through
the conversation inbox under a row key; boot, a turn-terminal subscription and a
60-second fallback resume rows without repeating an effect. A successful turn
leaves its slot held until the Task is Done. Cancellation or an unsuccessful
initial dispatch reports a stopped status. Before publishing, the coordinator
commits the exact linked status, which it reuses on transient room-write
failure or restart. Private answer text, prompts and engine diagnostics stay
out of settlement and sweep messages. Refusal cards project reviewed public
messages or fixed guidance. Detailed start and dispatch diagnostics stay in
the private coordinator journal. The sweep checks whether the Task has a
stored answer and links the independently authorized Task read. Earlier
preview text already in the private prepared journal is retained and withheld
from replay. The coordinator posts under a stable room intent via
[`coordinatorRoomPublisher`](../../../src-server/runtime/routes/project-room-coordinator-runtime.ts),
which rechecks the Project incarnation, the room and the starter's `execute`
permission inside the room store's write transaction. `matchPullRequestOpen` in
`pull-request-watch-guard.ts` feeds the coordinator's stage of the
`pullRequestWatchPolicy` slot, refusing matching tool calls when a person did
not ask for a pull request. Coordinator routes and handshake capability are
available on personal hosts with Project sharing and deployment sign-in
disabled. Shared publication needs its own recipient authorization and
qualification.
Evidence: `project-room-coordinator.test.ts` (restart, cap and exactly-once, with
fault injection), `project-room-coordinator-module.test.ts` (the real agent module
and room store), `project-room-coordinator-runtime.test.ts`,
`project-room-coordinator.routes.test.ts` and `ProjectRoomCoordinator.test.tsx`.

The Room's **Recap Project** action prepares an editable scoped prompt without
dispatch. The normal Agent picker and explicit request remain the execution
owner; the prompt asks for citations, observed freshness, coverage and gaps.

Explicit Room Agent requests capture only Task summaries already shared to the
Project, even for an operator. The immutable snapshot includes Task/share
identities, title, status and observation time, with shared-subset coverage;
it includes no private Task counts, descriptions or inferred goals. At most
16 summaries and 4 KiB of Task evidence fit within the existing context budget.
Unavailable or omitted evidence is labeled rather than treated as an empty
Project. Exact share and Task incarnations are checked before dispatch and
publication. Short owner fences coordinate TaskGraph, sharing and Room writes;
no such lock spans provider execution. Unsharing can withhold a pending answer,
but does not retroactively redact text already published in the Room.

The operator and member Project pages mount the scoped Room. Focused store,
access, SDK and UI tests cover those owners; production mounting, provider-backed
execution and two-principal browser acceptance require separate runtime evidence.
Custom channels and Task hierarchy are not implied by this Room contract.

**Channel navigation (#4794, #4795).** The room destination's channel and open
thread are route state (`?section=room&channel=<id>&thread=<messageId>`;
[`project-navigation.ts`](../../../src-ui/src/views/project-page/project-navigation.ts),
[`project-room-navigation.ts`](../../../src-ui/src/views/project-page/project-room-navigation.ts)),
so the sidebar, links and Back all address them; opening one is a pushed entry
that asks the room's unsaved-send guard first. A thread is a channel message and
the replies whose `replyTo` chain reaches it; with threads on, those replies leave
the channel stream for the root's summary, and every send from the open thread
replies to its root, read from the route; an open thread keeps its own unsent
draft, so text never moves between a thread and its channel. A thread link to
a root older than the loaded history pages back to it, one window per settled
page, within `PROJECT_ROOM_HISTORY_MAX_PAGES`. Reading only through a thread
leaves the channel unread until the channel itself is shown. [`ProjectConversationList`](../../../src-ui/src/components/project-conversations/ProjectConversationList.tsx)
lists a Project's live channels in server order. The read-marker summary supplies
their unread state in one request per Project ([`useProjectConversationIndex`](../../../src-ui/src/components/project-conversations/useProjectConversationIndex.ts)).
A failed summary keeps the channel rows available with a retry. Channel rows
can also show mentions and working Agent requests. Task rooms are opened from
the Project's Tasks view. The sidebar renders it under the expanded Project (lazily, off the shell bundle); a
phone renders it as the Project page, opens each channel as a full-screen
conversation and restores the list's scroll position on return
([`useListScrollMemory`](../../../src-ui/src/views/project-page/useListScrollMemory.ts)).
[`useMarkRoomRead`](../../../src-ui/src/components/room/useMarkRoomRead.ts) marks a
channel read through the newest message its history read showed (seqs count
messages, so that is the version on screen; a held or failed read marks
nothing) and a Task room through its history checkpoint's `throughSeq`, while
the document is visible. The first visible version is marked immediately.
During a burst the hook sends the latest displayed version at most once
per second. Hiding the tab or leaving the room cancels the pending mark.

## ProjectTaskRoom

**Mounted Task path.** [TaskWorkspaceView](../../../src-ui/src/views/TaskWorkspaceView.tsx)
mounts one `ProjectTaskRoomProvider` across Overview, Chat, Plan and Details.
Overview shows the goal, completion criteria, decisions, blockers, subtasks and,
in [TaskNext](../../../src-ui/src/views/task-workspace/TaskNext.tsx), what is
next: an agent to ask, its run, its question or the kept deliverables. The
Chats section on Overview checks access to
each Agent conversation separately. Chat shows the Task room. Plan owns the
autosaved document.

[TaskRelationshipsProvider](../../../src-ui/src/views/task-workspace/TaskRelationships.tsx)
keeps one subtask title, creation request and unsaved-changes guard across
views. Overview and Details read the child list while visible. An unsent
title lives in memory for the current Station authority, Project and Task
incarnation. Only a submitted request can be restored from session storage
for retry with its original operation ID.

The UI-only, default-off `task-capabilities` preview mounts
[TaskCapabilityPath](../../../src-ui/src/views/task-workspace/TaskCapabilityPath.tsx)
only in Details. Its links use the existing Task view selector. Opening tool
inspection reads the SDK tool library's access projection, then the exact
Project catalog only for a person who can manage its Agents. Reads are bound to
the current Station authority and Task incarnation; mismatched Project or
principal data and failed refreshes remain unavailable. Catalog setup is never
execution admission or verification evidence. Collapsing inspection, leaving
Details or disabling the preview unmounts the readers. It adds no engine,
installer, execution journal or receipt store.
`ProjectTaskRoomProvider` joins and publishes on mount and departs on teardown.
It names its browser tab (`X-Station-Client-Session`), so the runtime takes a
departure as a heartbeat while another of the person's tabs shows the Task.
In a hidden tab it only stops its heartbeats, and the runtime records that lapse
after 12 hours. Every live read drops people whose latest request is no longer
current, and a membership change sends the new list to everyone watching.
`TaskRoomEditorPane` stays mounted across tabs and autosaves through edit plans.
`ProjectTaskRoomConversation` shows named, timed messages and agent threads.
The provider serializes join, announce and departure across mount replacement.
A new live room generation after restart triggers one fresh join and announcement
for the same previously published viewer. After a refusal it
tries again by itself, and **Try now** does so at once.
Reannouncing an already-published viewer refreshes it. Expired departures settle before a renewed join replaces their handles. Legacy checkpoints can recover a retired handle only from a retained principal whose original announcement receipt matches; a different policy remains unavailable. Browser message history
filters human presence lifecycle facts separately from the internal history, and
reads on until a page is at least half full.
Shared history pages retain their continuation cursor and human-only filter.
Room dispatch records a human-authored title separately from the provider prompt
that includes the brief. Failed runs retain retry and inspection controls.

`WorkspacePaneHost` remains in Details for Basis, with Kept answers (Answer
details) directly below it in the same panel. Open Basis and Open Whole Task
Basis reveal the pane, select it and focus its host tab. The page-published
open action retains the #3883 reveal behavior: unless the visible room's tab
strips were already in view, it scrolls the tab's pane group into view below
the applicable page header. An already-visible strip
and focused tab cause no extra reveal scroll. The host retains its tabbed
presentation; the Basis renderer uses chromeless presentation to omit duplicate
portable MCP App controls. Identity and workspace fields are collapsed by default.
The nonsecret `taskView` URL parameter selects the Task view; absent or invalid
values open Overview. It survives authority re-verification and is cleared when
navigation changes the route. The protected Room provider is recreated for the
current Station API, authority and Task incarnation. Explicit Basis reveal
refreshes current authority-scoped Task Basis reads, including an already-mounted
pane. Neither behavior preserves unsaved text across unmount or supplies effect
authority.
[ProjectTaskRoomRuntime](../../../src-server/services/orchestration/project-task-room-runtime.ts)
owns server edit planning, request/principal checks, per-subscriber projection,
ephemeral cursor limits, working-state settlement and history composition.
The [route](../../../src-server/routes/orchestration/project-task-rooms.ts) emits
closed browser DTOs; exact-order document events take priority over queued
presence events without bypassing the final currentness check.

For account-bound Devices, [Task member admission](../../../src-server/runtime/routes/task-member-admission.ts)
requires current transport and account authority, the exact Task/share and
Project incarnation, and the member action. `view` admits reads and presence,
`discuss` admits messages, and `edit` admits edit planning. The account-bound
allowlist does not admit document batch settlement, attachments, review, memory
or personal agent requests. Discovery reports message and document
write availability. A captured membership revision fences delayed effects and
stream delivery; post-commit membership notifications close stale streams, with
the 15-second idle check retained. Task rooms show member message names and
member avatars in the header; showing them does not grant access.
Local real-account route tests and fixture-based renders do not establish the
two-person, two-device acceptance journey.

Personal runtime composition also mounts the
[TaskRoomWorkModule](../../../src-server/services/projects/task-room-work-module.ts),
a separate Station-wide JSON journal for explicit agent requests. It reserves
an execution identity before existing delegation runs, rechecks Task/Project
incarnation and requester authority, and never re-invokes a recorded operation.
The delegation route supplies a private admission that OrchestrationService
rechecks at provider start and initial-turn effects. The same private admission
supplies the existing room-execution binding so source seals and pending-work
joins cover independent room sessions. Known authority loss uses
clean pre-effect refusal; unknown failures retain uncertainty. The
[composer](../../../src-ui/src/workspace-panes/TaskRoomComposer.tsx) selects exact
agent recipients and uses the [scoped SDK hooks](../../../packages/sdk/src/query-domains/taskRoomWork.ts).
Ordinary composer messages also use captured transport authority and an expected
Task incarnation that the history grant rechecks before commit.
The [attachment intake hook](../../../src-ui/src/hooks/useTaskRoomAttachments.ts)
serves both room and thread composers. The
[Task asset store](../../../src-server/services/projects/task-room-attachments.ts)
binds descriptors to the Project, Task and creation time and keeps bytes in a
separate content-addressed store. Upload and provider resolution require current
message-write authority; downloads require history-read authority. Upload
rechecks the binding under the store-wide lock, which also covers capacity
admission and publication. Reclamation requires a complete binding scan.
New unique bytes must fit the budget after reclamation. Room messages
and request journals retain descriptors, while dispatch passes resolved bytes to
the provider attachment contract. Attachment-bearing history advances to at least
v4; member records advance to v5, with permanent old-writer fences. The private request journal advances to v4;
see [images and files](../../design/task-room-agent-requests.md#images-and-files)
for limits and retention. Focused SDK/HTTP/worker tests cover restart and authority;
they do not qualify native image insertion or real-provider image understanding.
[TaskRoomConversationModule](../../../src-server/services/projects/task-room-conversation-module.ts)
composes request publication, todo/ready to in_progress transitions, exact-session
thread replies, and canonical completed-answer reads. Turn events and startup
reconcile the existing agent-publish text append path; no new history body or
storage worker is needed.
When a canonical answer becomes unavailable, the runtime checks the room receipt
for that Session and turn. A delivered answer leaves later replies free to post.
An unconfirmed answer remains visibly blocked and is logged with its Task,
Session, and turn identity. Lifecycle reconciliation continues with other
Sessions so that answer cannot prevent startup. An authorized agent-request list
read retries publication without restarting its provider. Other recovery errors
still fail readiness.
Browser records add optional timestamps, opaque actor identity and
execution/thread correlation. Older records remain readable;
older closed DTO readers reject the additive fields. Full runs open in the dock. Idle, resumable room-bound Sessions are parked
under the lifecycle lock at shutdown so replies retain their raw Session identity
after restart; authority is revoked before cleanup and rechecked before a new
turn. Retryable, uncommitted timer-flush failures retain text and event identity.
Final coalescer disposal cancels retry timers and reports undelivered text;
parking or recovery failures do not skip provider cleanup. History paging waits
for query refreshes rather than canceling them to fetch another page.
The request journal refreshes before fresh submissions and after acknowledgements.
Live presence and history use room SSE. A tab hidden for a while closes that
stream and lapses from the room until it is shown
([ADR 0018](../../adr/0018-sse-is-the-realtime-transport-because-resume-rides-last-event-id.md)).
Publication reconciliation is coalesced
and scheduled after HTTP responses. A bounded proposal cache and durable lookup
skip duplicate writes and history notifications, including after restart. Only
room-origin turns publish answers; private dock follow-ups stay private. Reply
origin requires a server-recorded admission in the private request journal;
a client turn prefix alone is insufficient. Abandoned publication holds expire
after 30 seconds. Each answer pass opens history once and truncates oversized
text precisely at a code-point boundary within both string and body byte limits.
Shared-work history includes human messages. The Brief has its own document
read. Shared agent answers require [separate execute checks](../../reference/api.md#shared-task-agent-requests)
and stay out of general member history. Private Sessions remain separate.

The guest header uses an independent, default-off
[shared Task presence service](../../../src-server/services/projects/shared-task-presence.ts).
The [history watch](../../../src-server/routes/projects/shared-task-change-stream.ts)
sends empty hints. The [guest client](../../../src-ui/src/views/account/guest-task-presence.ts)
reads a fresh roster, checks the current account and renews only a confirmed
visit. The [dialog](../../../src-ui/src/views/account/GuestTaskPresence.tsx)
shows publication-specific labels. The service retains visits in memory and
rechecks both the observer and each visible person. Ordinary Task room joins,
past message authors and Project membership never populate this roster.

Only the [human reply box](../../../src-ui/src/views/account/GuestTaskReply.tsx)
signals typing. After a separate opt-in for a visible visit, the client sends
a boolean on focused edits, at most once every 2.5 seconds while typing
continues. It stops on blur, send, empty text or 2.5 seconds of inactivity.
Restored drafts, Agent prompts and answer comments do not signal. The
server expires activity after five seconds independently of the 30-second
visit. The [account check](../../../src-ui/src/views/account/guest-account-authority.ts)
can group simultaneous checks for the same host and person only before
dispatch. A check after a response always needs a fresh read.

Immutable output review uses the same room history, rather than a second
feedback journal. [TaskOutputModule](../../../src-server/services/projects/task-output-module.ts)
validates fresh version targets against retained output and Task/Project identity;
permanent room identities resolve exact duplicates before output validation.
A per-room SQLite format fence prevents v2 writes after v3 adoption.
The [output surface](../../../src-ui/src/views/task-workspace/TaskOutputsSection.tsx)
checks authorized downloaded bytes before offering a human review statement.
Reviewer acceptance changes no Task or workflow state. Source and focused
contract evidence do not establish a two-human or installed acceptance journey.

The [SDK](../../../packages/sdk/src/client/project-task-rooms.ts) parses opaque
edit receipts and the shared SSE stream. Accepted document objects are offered
synchronously to mounted listeners before the same object enters query-cache
normalization. The [editor](../../../src-ui/src/workspace-panes/TaskRoomEditorPane.tsx)
keeps unsaved text and an exact possible-effect receipt locally. It flushes pending saves before in-app navigation and retains failed or uncertain
drafts in place. Co-editing plan rejection refreshes and retries at most three
times. It uses host and browser-close guards, rechecks Task/authority generations after awaits,
and recovers from authoritative reads. A query gap or unavailable/error state
revokes edit authority even when previously applied text remains visible.
Terminal streams clear live presence; reconnect, duplicate/gap handling and
Task changes use the authoritative recovery path. Unsaved browser text is not
a durable server operation, and closing a stream does not undo a submitted edit.

**Evidence.** Room-runtime, working-state, route and SDK tests cover the
production composition. Mounted
`TaskRoomEditorPane.cache-integration.test.tsx` and `ProjectTaskRoomContext.test.tsx`
cover shared document delivery and recovery. `tests/project-task-room-collaboration.spec.ts`
is the two-browser acceptance route; a unit-test run is not that acceptance run.

The pure `CollaborativeEditorPaneController` that [the archive#2890 design](https://github.com/kontourai/station-archive/issues/2890) describes was deleted, and its design record with it: no pane host, catalog entry, or route ever composed it, and its own tests were its only callers. **Do not reintroduce:** editor-local CRDT/OT/LWW logic, client-owned authority, exported pending payload, opaque-epoch freshness guesses, JSON metadata equivocation, per-cursor document copies, caller-asserted revision verification, local paths, capability conflation, durable chat/history ownership, host placement policy, or renderer-specific transport.

The working-state worker samples another connection's SQLite `data_version`
only while subscribed. Unchanged samples back off from 250 ms to a two-second
ceiling; an observed external commit restores 250 ms sampling. Unsubscribing the
last watcher cancels sampling. Idle external edits can therefore take up to two
seconds plus scheduling delays to notify readers; this polling runs in the
worker, separately from the server event loop.

**Worker lifecycle.** The [working-state](../../../src-server/services/orchestration/project-task-room-working-state.ts)
and [history](../../../src-server/services/orchestration/project-task-room-history.ts)
workers are each a V8 isolate and start on their first request, not at
composition. Each is retired after 60 seconds with no request in flight (and,
for working state, no watcher), and the next request starts a fresh one over
the same database. Every reply follows its commit and the workers keep no
durable state in memory, so retirement is not a failure: it neither makes
working state terminal nor starts the history worker's failure cooldown. A
worker that fails is handled as before.

## WorkspacePaneHostActions

`workspace-pane-host-actions.ts` projects the existing contribution contract and
transports already captured admission through bounded one-shot tickets. It does not
create another run database: Session commands and EventStore remain execution and
receipt authority. Tickets expire after one minute, are scoped to the request principal,
tenant and Project, and are removed before invocation. Missing/spent tickets are
indeterminate and never recreate work. Permission admission uses the canonical
grant-store read lease before the existing short Project/Agent locks; all three release
before network settlement. Public contracts expose intent and opaque installation
identity, never physical artifact paths.

`workspace-pane-host-actions.ts` routes are composed with the same request principal and
session read authority as foreground chat. SDK queries/mutations own HTTP and React
Query behavior. `AppViewContent` mounts `WorkspacePaneHostActionsFrame` around Project
Layout and direct Workspace Pane routes. It does not mount that bar around Task or
personal Board routes. A docked `LayoutWorkspacePane` has no prompt launcher; it reads
and navigates, as recorded in the [placement design](../../design/placement.md).
`LayoutView` never launches plugin-owned actions through the unqualified chat path: safe
installed legacy declarations reuse captured host admission, while saved or unsupported
controls are review-only with an explanation. Non-plugin user-authored actions retain
their explicit Agent launch. Persisted Layout data is unchanged.

Native Agents use the existing runtime instance under a configuration lease, with a private relay companion
that is never serialized as Agent data. Native execution location has a separate private
ALS/cleanup scope, so ordinary later turns and child Sessions retain the persisted
directory even when optional output-declaration grants are unavailable. Canonical Git
path/branch and Session-derived ownership checks mint an opaque exact start binding for
a retained worktree; public metadata cannot supply that capability. The directory
reaches Project context, per-invocation Bash children, and relative file operations.
Known worktree Sessions require their private relay marker, and closed scopes refuse
late tool entry. Explicit MCP resource roots retain their configured meaning; this is
execution location, not a universal filesystem sandbox. Explicit `station-agent`
references in installed host contributions remain unavailable; this restriction does not
describe ordinary non-plugin chat or user-authored Layout actions. Tests cover
actor/Project isolation, duplicate delivery, final permission withdrawal, stale
installation/Agent identity, fixed bindings, public response certainty, and the real
host control surface.

## BrowserSessionService

**Intent and Interface.** A Browser pane and authorized Agent act on the same
server-owned page. `browser-service.ts` composes acquisition, session registry,
profile-specific host resolution, local-target permissions and live-surface
binding. `BrowserHostResolver`/`BrowserHost` in `browser-host.ts` are the host
seam; only the local server-Chromium adapter is implemented. The selected
Station may be remote from its viewer, but a peer Browser host and desktop CEF
adapter are not implemented by naming them in the contract.

**Ownership and authorization.** `browser-session-registry.ts` owns session
records, browser generations and bounded action history. Profiles are keyed by
canonical Project ID and principal under `browser/profiles/`, with separate
cookie jars/processes for the operator and each Project admin.
`BrowserService.removeProject` ends those processes, then deletes the profiles,
session records, local addresses and settings; `projectExists` keeps a deleted
Project's agents from opening a new one.
The [personal Station gate](../../../src-server/runtime/bootstrap/account-bound-device-gate.ts)
reserves Browser routes for the Station owner. A Project role alone cannot
reach them. Within the service, `browser-access.ts` checks drive rights for
the operator and active Project admins or owners, and scoped view rights for
the operator’s own current paired Device.
`actorOwnsSessionProfile` lets the operator see all profiles and restricts other
callers to their own. The personal-host gate is necessary, not authority by
itself. Internal credentials do not become human Pane authority.

**Composition and effects.** `runtime-routes.ts` mounts `/api/browser`,
`/api/browser-agent` and `/api/live-surfaces` on personal hosts.
`chromium-acquisition.ts` prefers installed browsers, otherwise requires
operator consent before fetching a pinned archive with size/SHA-256 and path
checks, shared with managed engine installs through
[`services/infra/pinned-artifact.ts`](../../../src-server/services/infra/pinned-artifact.ts). `hosts/chromium-server-host.ts` launches through `spawnOwnedChild`, with
an allowlisted environment, a private CDP pipe and the profile's egress proxy.
`egress-policy.ts` refuses known Station listeners and ordinary DNS names that
resolve to private addresses. Operator profiles otherwise have broad reach;
Project-admin profiles need operator-registered local targets for non-public
addresses. `browser-service.ts` composes the listener inventory, including
device helpers; an unreadable sibling registry does not establish all-host
listener coverage. This boundary does not isolate arbitrary same-OS-user code.

**Callers and lifecycle.** `BrowserPreviewWorkspacePane.tsx` resolves bound
Project identity and migrates legacy state; `browser-pane/BrowserPane.tsx` and
`browserPaneApi.ts` own the human workflow. The session's viewport, zoom and
appearance are registry-applied emulation shared by every viewer and Agent; the
pane sizes a page it just opened from a narrow stage once and announces changes
it did not make ([decision](../../decisions/browser-viewport-is-shared-fit-is-per-viewer.md)).
**Inline browser activity** places the same browser beside its qualified
transcript calls. The
[turn projection](../../../src-ui/src/components/chat/BrowserTurnActivity.tsx) owns one
activity per execution thread, turn and browser session from loaded messages
and the current stream. The active viewer has a stable transcript-tail owner;
new browser calls update its action strip without remounting the canvas.
Completed activity becomes a compact historical summary. Distinct terminal
results retain their source-event identity and ordinary tool/approval controls.
The conversation boundary supplies the Station request scope; exact session
selection also requires the Project,
principal and conversation binding. Inline and floating placements share
`float-over-chat/BrowserSessionSurface.tsx`, including input, page dialogs and
navigation. Existing source-visibility arbitration suppresses duplicate viewers.
Settled activities summarize tool history without inventing historical frames;
recording remains explicit. The [delivery plan](../../plans/browser-activity-inline.md)
names the owners, limitations and verification cases.
`BrowserTabs.tsx` persists bounded,
ordered exact-session references through the pane wrapper, and discovers popup
sessions. The Chromium host adopts the actual popup target and original request;
the registry records its opener and profile without retargeting an Agent. Human
search inference remains in the UI; history/title observations are generation
scoped and do not confer authority. The built-in
`station-browser-mcp-server.ts` registers `station-control-browser-tools.ts`;
`browser-agent.ts` re-derives the verified caller, and
`browserAgentMayUse` in `browser-agent-authority.ts` is the one check of which
sessions an Agent may use, for its tools, captures and recordings: those of its
own chat. The same file mints the exact Project/profile grant consumed by
`BrowserAutomation`. Hover, pointer drag, native select and color-scheme
emulation use that same authority path and record attributable actions. Select
runs prototype-based DOM access in an isolated world; it does not grant general
page evaluation. Select is hit-tested and respects inherited fieldset disability.
Human claims clear existing snapshot refs, including after hand-back; snapshots
overlapping any human hold or lacking a bound lease produce no usable refs.
Media requests are audited when sent, including interrupted requests. The
live-surface binder restores the saved human appearance on human claims. The current [Browser Agent decision](../../decisions/browser-agent-actions-and-bound-channel.md)
records the authority constraints and Codex's bound channel, now the
default-off **Codex browser and device tools** setting (`codexBoundTools`).
`codex-bound-tool-channel.ts` fences calls to the Session's current stream and
turn; `codex-bound-request.ts` carries in-process proof through the HTTP
bounded-body replacement. With that setting on, `createCodexBoundToolServer`
also serves the Station Control catalog at `bound` and the adapter mints no
header token; the resume cursor's `boundCatalog` says whether a resumed thread
holds that catalog. ACP remains unavailable without independent binding.
Control operations capture a lease fence and check it around asynchronous steps. JavaScript evaluation additionally needs the
Project's default-off permission; timeout/preemption does not undo an effect
already sent to Chromium. Closing a viewer only stops its capture subscription.
Host exit/restart produces `needs-reopen`, and old-generation live surfaces are
unregistered. Idle host shutdown runs after its last live target closes,
not merely when nobody watches.
`browser-live-surfaces.ts` also owns per-generation page tools: a JavaScript
dialog opened while a person holds the lease is held in
`ChromiumScreencastProducer` for that person (answered through
`POST /api/browser/sessions/:id/dialog`, never by an Agent, which is refused
`dialog-open` meanwhile); dialogs under an Agent or no holder are answered
automatically, and a held dialog is dismissed when the person's control
ends. `browser-console-log.ts` keeps a bounded in-memory console per browser
generation (a person's to read; agents have no route or tool for it), and
the registry's `captureScreenshot` serves the pane's screenshot, one capture
in flight per session.

Browser artifacts also bind `browser-network-log.ts`,
which retains bounded, redacted request metadata in memory per generation.
`browser-pick.ts` inspects a viewport point in an isolated world and captures
an optional target PNG crop after checking page identity. The Browser pane's
annotation overlay maps pointer positions to the target viewport; its file
intake passes the image and JSON description to the selected conversation's
existing attachment staging owner. For image-only engines, the receiver commits
the same parsed provenance as labeled draft data with the images, preserving
current text and refusing a stale target, authority, capability or oversized
saved draft. `useChatInput.browserIntake.test.tsx` exercises that real receiver,
file conversion and staging service, including cancellation and upload retry.
Closing the artifact editor after commit does not invalidate draft-owned uploads.
A person can capture a bounded WebM through
`browser-human-recording.ts`, save it locally, or stage four sampled frames with untrusted provenance in chat. A Task-bound person recording pins the workspace at start and can publish through the Task clip store after rechecks. Human and Task Browser capture share a runtime recording limiter. The separate Task recorder described below accepts a bound Agent call.

**Evidence and limits.** Synthetic tests include `chromium-acquisition.test.ts`,
`browser-session-registry.test.ts`, `egress-policy.test.ts`,
`browser-live-surfaces.test.ts`, `browser-agent-authority.store.test.ts`,
`browser-pane-page.routes.test.ts`, `BrowserPane.test.tsx` and
`BrowserPane.pageTools.test.tsx`; real-host suites are separate
`.real.test.ts` files.
Synthetic PASS is not browser-version compatibility, hostile-page completeness,
Windows process-tree cleanup, mobile viewing or release evidence. Keep
`desktop-cef`/peer-host plans and the ADR's original research distinct from the
current [Browser guide](../../guides/browser-workspace.md).

**Do not reintroduce:** profiles keyed only by slug or shared across principals;
caller identity supplied as tool arguments; a live claim from a saved Pane
reference; Chromium launched without its egress policy; or unlimited-history,
instant-cancellation or all-platform claims inferred from a fixture.

## Shared live surface

**Intent and Interface.** `packages/contracts/src/live-surface.ts` defines the
binary frame/state records and typed input. `producer.ts` defines the frame and
dispatch adapter; `registry.ts` registers a producer with its authorizer, hub
and read-only lease. A live surface is not a placement Surface or a second
Project authorization system. Browser and Device callers supply their own
view/input/control decisions; absent authority fails closed.

**Agent feedback.** Device automation publishes accepted tap/swipe geometry in
the producer's shown-pixel input space, including rotation, and publishes
non-spatial keyboard/app activity without input text, URLs or app identifiers.
Both require a personal host (Browser experience, formerly a Feature Preview)
and the current surface/control fence. The hub retains at most twelve events per kind of feedback. The existing
frames route negotiates `agentActions=2` for activity plus geometry; version 1
keeps its old geometry-only payload. A viewer falls back to version 1 only when
the host returns HTTP 400 with `invalid-request` and either names
`agentActions` or omits the field name (older hosts). The UI expires
geometry after 700 ms and activity after 2.5 seconds, using the server-relative
age so reconnecting does not replay old feedback. The Device pane's menu and
command palette share action records and retire their scope when focus leaves.

**State and ordering.** `surface-hub.ts` fans one producer out to viewers with
one pending frame per viewer, latest-frame replacement, acknowledgments and
adaptive delivery. Those rules are for images. A producer may follow a picture
with one sharp still of it: same header, more pixels. The hub offers it only to
viewers that take stills (screens, not recorders), ask for more pixels, aren't
saving data and aren't behind; the next picture replaces it. An `h264` viewer (#4418) takes
access units in order from a bounded queue (32 units or 4 MiB), starts at a
keyframe, and on overflow drops the queue and waits for the next one. It never
receives a delta before a keyframe. The hub asks the producer for a keyframe
(at most every 500 ms hub-wide; a request inside that window is deferred, not
dropped) and tells it which encodings its viewers take. A viewer that overflows
three times within 10 s, or receives a keyframe larger than the queue bound,
is switched to images for the rest of its stream, so one slow viewer cannot
keep forcing keyframes on every viewer. Capture starts with the first viewer and stops at zero;
session lifetime remains with its Browser/Device owner. `control-lease.ts`
allows one controller: current-epoch human input can preempt an Agent, while
an Agent cannot preempt a live human. A person's `keep-alive` lease request
extends only their own current hold at the current epoch, never claims, and
is capped by `maxHumanHoldMs` from their last real input. Epoch identifies
controller succession;
the separate fence changes on release/expiry as well, so reclaiming cannot
resurrect old work. The registry serializes and fences input, cancels held
buttons/keys on handoff, and marks a timed-out dispatch wedged until it settles.
A producer may refuse an event for a reason the viewer can act on
(`LiveSurfaceInputRefusal`; today the Browser's `page-dialog-open`, while a
page dialog waits for its person), which reaches the viewer as that code
rather than `dispatch-failed`. Any other producer error is logged (surface,
input kind and type, bounded cause; never key or text) and reaches the viewer
as `dispatch-failed`. The event that failed may already have applied, so the
canvas says the input may not have reached the page and sends nothing again.
Retry is offered only for a batch the host refused before dispatching any of it
(`surface-busy`), kept whole as one gesture with the control epoch it was made
at, and dropped when control changes hands. The registry cannot cancel an arbitrary producer effect already in flight.

Human viewers lazily register an authenticated input source through the existing
lease route. `useLiveSurface` captures that source and transport for teardown;
the registry seals the retiring source before cancelling its held input on the
serialized dispatch chain. A newer source's press is preserved. Failed neutral
cleanup retains held-input custody and fences further input until whole-surface
cleanup succeeds. Registration refusal or an invalid source drops pending input;
only a later user action registers again, without replaying refused events.
Replacing the transport also reconnects frames. See the
[wire and recovery contract](../../reference/browser-and-devices.md#agent-authority-and-human-input).

Task Browser recordings are owned by the runtime and bound to the selected
Browser generation. Runtime shutdown disposes the recorder before stopping the
Browser; unregistering the generation also cancels and joins its recordings.
The recorder stops its encoder and removes staging before cleanup settles, and
reports cleanup failure instead of treating a timed-out wait as success.

**Real adapters and callers.** `browser-live-surfaces.ts` binds each live
browser generation to `ChromiumScreencastProducer` and its profile authorizer.
`DeviceSessionService` binds `DeviceLiveSurfaceProducer` to host-qualified
simulator/emulator sessions and device-share authorization. Device video and
input have separate liveness: iOS uses MJPEG. Android passes H.264 access
units to viewers that decode them (parameter sets prepended to each IDR,
forgotten on a new encoder session). Every Android frame (H.264 unit, ffmpeg
JPEG, polled PNG) declares one size, the encoded picture (the SPS size once
known, even when the encoder downscales below the screenshot's size) fitted
to the stream params, whatever resolution its body has; viewers draw it
scaled to that box, so a tap from any viewer lands on the same device point. Server-side ffmpeg
decoding runs only while an image viewer is attached; otherwise image viewers
get a labelled PNG-poll fallback. A successful Device dispatch means
the hub socket accepted bytes, not that the application applied them; an iOS
`fold` input is the exception, settled by the helper's correlated reply. A
foldable reports its hinge, stand and lit display as producer `fold` status,
and iOS video follows the lit display's own panel stream. The
shared live-surface Agent grant path admits both Browser and Device tools through
independently minted, in-process grants. Device grants recheck the bound caller,
operator opt-in, host/device identity and current Project/device shares; a bare
principal or client-supplied object cannot authorize a surface.

`routes/live-surface.ts` serves one authenticated frame response per viewer and
separate input/lease requests. `?codec=h264` asks for access units; a producer
without them sends images. `?fold=1` asks for a foldable's `fold` state and
display-tagged frames; without it a viewer gets the records a released shell
validates, and a host older than the key is asked again without it. A refused frames request names the key it was
refused for (`field`): a key the route knows, `stream-params`, or `unknown`,
never the caller's own query text. It rechecks stream authorization; a transient
busy authorizer is distinct from denial and retains a prior allow only within
a bounded grace. `useLiveSurface.ts` suspends hidden viewers, reconnects, and
coalesces input through one in-flight POST. It lazily registers a per-viewer
input source on the first input. Target,
transport or viewer retirement seals that source and queues cancellation behind
prior dispatch. The registry rejects sealed and foreign source IDs at queued
dispatch and cancels only source-owned presses, preserving newer same-person
input. Failed neutral cleanup retains its pressed snapshot and fences further
input until a whole-surface cleanup succeeds. Legacy batches remain accepted;
the current viewer does not silently fall back when registration is unavailable.
Frame streams remain separate from source registration and open only with a
slot from `liveSurfaceStreamAdmission.ts`: two per origin, shared across tabs
through Web Locks (per page where Web Locks is missing), so input and lease
requests keep a connection; a viewer past the cap reads `queued`. A viewer
asks for H.264 only from a loopback Station, in a secure context with
WebCodecs, and falls back to images when the browser refuses the profile, the
host refuses the codec (400 `invalid-request` naming `codec`, or naming no key,
which is all a host older than the key can send), or the hub switches the
viewer to images. The page remembers each such decline per target for its
session (`liveSurfaceH264Declines`), so a reconnect or reopened pane asks for
images instead of falling behind again.
`liveSurfaceVideoDecoder.ts` configures from the keyframe's SPS, decodes in
order, resets on error, and resets when 30 units are pending; the canvas then
reconnects for a keyframe (at most every 2 s, deferring rather than dropping a
request), and after three failures with no picture between them switches the
viewer to images.
`LiveSurfaceCanvas.tsx` is used by the Browser pane, Device pane and
float-over-chat. The codec it draws is a `data-codec` diagnostic on its root,
not shown. It owns the one viewer for
every surface kind: viewer-only zoom (`liveSurfaceZoom.ts`, a CSS transform
whose client rect the pointer mapping already reads), touch presses held back
until they are not a pinch, and immersive mode (`useImmersive.ts`, the same
element over the viewport, with the Fullscreen API where it is granted; while
active it marks itself `data-escape-owner`, so Escape leaves full screen and
the app's own Escape shortcuts yield). The
shared chrome is `LiveSurfaceViewerControls.tsx`; below 480 pixels wide it is
one row with a More controls panel. A surface kind extends the full-screen bar
only through `renderImmersiveActions(api)` (kept in the row) and
`renderImmersiveMenu(api)` (behind More controls when compact), for example a
browser's address and navigation or a device's stand picker and fold
settings. A host may also pass a `projection` that draws the frame (and may
set its fit aspect) and maps points back to it; the Device pane, its
full-screen view and its float use one to draw a foldable's display. Such a
host reads the surface's producer status through `onProducerStatus`, which
keeps reporting in immersive mode, where `renderHeader` is not mounted. When the origin, surface ID or
Project context changes, the viewer discards queued input and ignores
responses from the previous target. This does not yet bind the queue to a
credential generation; [input safety](../../plans/live-surface-input-safety.md)
records the requirements for its redesign.
Shown-source tracking avoids
duplicating the same pane in its floater, but there is no single multiplexed
frame transport across all visible viewers. The admission cap meets
[ADR 0018](../../adr/0018-sse-is-the-realtime-transport-because-resume-rides-last-event-id.md)'s
input-slot requirement over HTTP/1.1 when at most one view-scoped event stream
is open; see its 2026-11-02 amendment for the measurement and the case it
leaves open.

**Evidence and limits.** `services/live-surface/__tests__/registry.test.ts`,
`control-lease.test.ts`, `surface-hub.test.ts`,
`routes/__tests__/live-surface.routes.test.ts`,
`runtime-routes-live-surface.test.ts` and `LiveSurfaceCanvas.test.tsx` exercise
synthetic producers, authorization, fencing and viewer lifecycle.
`liveSurfaceInputHeadroom.browser.test.ts` measures input under frame load in
a real browser over HTTP/1.1, and `liveSurfaceVideoDecoder.browser.test.ts`
decodes a recorded emulator stream with the browser's WebCodecs. Device
producer and session-route fixtures remain distinct from physical application
control. Do not infer input effect, device/app identity, relay throughput or
native platform parity from a decoded frame or an accepted socket write.

## MobileDeviceHost

**Purpose and boundary.** [LocalMobileDeviceHost](../../../src-server/services/mobile-device/mobile-device-host.ts)
is Station's typed adapter to a simulator/emulator helper. It supports inventory,
a single PNG capture, boot, stream attachment and shutdown through fixed routes;
it does not forward arbitrary helper paths or shell commands. Physical phones
are excluded from this inventory. The [contract](../../../packages/contracts/src/mobile-device.ts)
and [SDK](../../../packages/sdk/src/mobile-device.ts) carry host-qualified device
identities and bounded responses.

**Composition and authority.** The personal runtime builds a
[device-host resolver](../../../src-server/services/devices/device-host-resolver.ts)
for a configured local endpoint, an already-consented managed helper, or an
operator-managed SSH host. Hosted tenant execution does not mount this path.
Resolving a connection may start a consented helper; helper installation and
process ownership remain with the toolchain/host services. Managed device tools
resolve Node.js 24 or later and its matching npm through
[device-tool-runtime.ts](../../../src-server/services/devices/toolchain/device-tool-runtime.ts):
the first Node on PATH, else the archive Node running Station.
Missing prerequisites block device setup with guidance; the desktop's private
Node runs bundled Station services and is never selected. There is no peer Station device
transport merely because the resolver is extensible.

[Mobile-device routes](../../../src-server/routes/mobile-device.ts) check current
request authority and device access before calling the helper, then recheck
currentness before publishing. The operator can use all devices. The service
can filter devices shared with a Project for admins and owners, but the
personal Station gate reserves `/api/mobile-devices` for the Station owner.
Capture, start and open require device `drive` access. Power-off and
ending the session for everyone require operator authority. The outer pairing
scope gate separately requires terminal authority for mutation routes.

**Lifecycle and failure.** [DeviceSessionService](../../../src-server/services/devices/device-session-service.ts)
owns one in-memory session/live surface per host/device. Starting a cold device
returns `starting` while boot continues; inventory carries progress or the last
start error. Opening a running simulator can attach its stream helper and
rechecks authority before surface registration. A viewer closing detaches only
that viewer. With no viewers the idle grace eventually ends the session;
ending a session leaves the device running, while power-off ends the session
and asks the helper to shut it down. Helper exit or an observed device stop
ends sessions; an unavailable inventory is not proof of a stop. A restart does
not restore live session/control authority from saved Pane data.

The helper adapter validates targets, checks fresh membership for capture,
refuses redirects, and bounds response size, image metadata and request/body
waits. Capture is a snapshot, not evidence of app identity or ongoing readiness.
The separate [Device producer](../../../src-server/services/devices/device-live-surface-producer.ts)
feeds the shared live-surface path. The Tools drawer uses its own typed
[service](../../../src-server/services/devices/device-tools.ts), device
access and control-conflict checks; it is not a generic extension of capture.
[DeviceAutomation](../../../src-server/services/devices/device-automation.ts) binds
local and configured SSH-host station-control device tools to their exact host's
session, producer and the shared lease, retaining one ownership ledger.
[Agent routes](../../../src-server/routes/device-agent.ts) re-derive a bound caller;
[device grants](../../../src-server/services/devices/device-agent-authority.ts)
recheck recorded owner/Project, current role, and per-device shares. Human takeover
fences agent input; grants are rechecked per event, and each operation releases
control after the last overlapping call by that agent finishes. Pointer/key
holds must finish within one input batch; incomplete gestures and unsupported
kinds are refused before delivery. Input batches are serialized; observations
may overlap. Failed dispatch cancels held input by releasing its fence.
Input reports the post-completion lease.
Between calls an in-memory record keeps each device with the chat that last used
it; `chatState` says whether that chat's Agent is replying, silent or deleted.
Another chat's Agent is refused `device-in-use`, a person never is.
Live device tools require the operator Agent access opt-in;
closing for everyone additionally requires operator standing and creator identity.
Open observes without claiming input. Its optional reveal intent is scoped to
principal/Project/conversation, bounded and reauthorized before delivery through
`mobile-device.ts`. `AgentDeviceReveal.tsx` consumes fresh intents only in the
active matching chat through canonical region composition. Only explicit intents
can reveal a pane; bounded per-authority/Project/conversation history preserves
handled requests across chat remounts in the same tab. Queued reveal is distinct from proven display.
Remote host removal/replacement invalidates grants; no local fallback is used.

**Evidence.** `mobile-device-host.test.ts`, `mobile-device.routes.test.ts`,
`device-live-surface-producer.test.ts` and SDK tests exercise helper fixtures,
authorization and lifecycle. They do not establish a physical-device journey,
SSH host readiness, decoder compatibility or application effects. The
[operator guide](../../guides/mobile-device-workspace.md) owns setup and controls.

## ComputerAccessService

**Purpose and boundary.** [ComputerAccessService](../../../src-server/services/computer/computer-access-service.ts)
(`src-server/services/computer`) lets one bound, operator-started Agent
Session observe and optionally act on one native window the operator chose.
It drives a user-installed Cua Driver only through
[bounded runtimes](../../../src-server/services/computer/cua-driver-runtime.ts)
whose capability manifest names that `{pid, window_id}` with display capture
off; the operator-only discovery runtime lists windows and reads permissions
with no capture or input tool. Station builds every driver call in the
[window driver](../../../src-server/services/computer/computer-window-driver.ts);
there is no generic tool or command pass-through.

**Composition and authority.** Personal hosts compose it beside the device
routes. [Operator routes](../../../src-server/routes/computer-access.ts)
require the operator in person; [agent routes](../../../src-server/routes/computer-agent.ts)
re-derive a bound operator caller on every call and refuse restricted-network
Sessions. The [host probe](../../../src-server/services/computer/computer-host.ts)
blocks hosted runtimes, non-interactive sessions, Wayland, missing or unsafe
drivers and old versions, and never executes the driver while the opt-in is
off. One window has one owner; approval re-lists the window and refuses a
process with several windows, and every Agent action re-checks that.

**Lifecycle and failure.** A binding registers a
[live-surface producer](../../../src-server/services/computer/computer-live-surface-producer.ts)
on the shared registry; viewers and the Agent use separate driver session
labels. Agent input claims the shared lease and checks it, the binding and
its expiry after the last await before each send. Window loss, driver exit,
expiry, revocation, disabling and registry disposal end the binding;
nothing is persisted except the opt-in.

**Evidence.** `computer-access-service.test.ts`, `computer-driver.test.ts`,
`computer-access.routes.test.ts` and `ComputerAccessSection.test.tsx` use a
scripted driver. They do not establish behavior against a real desktop; see
the [operator guide](../../guides/computer-access.md).

## Personal Board authoring

The same personal Layout route family also serves subject-bound Project layouts
(#2996). `layoutSubject` derives Project subjects, including implicit subjects on
legacy Project-owned records. Personal records stay outside Project storage;
[policy admission](../../../src-server/services/layouts/personal-layout-policy.ts)
checks current Project access and both primary/alternative plugin renderers on
writes and reads. Clone creates a new identity without changing the source;
template opening binds a response only. Shared layout writes and promotion use
`manage-layouts`, while policy changes use `manage-extensions`. See the
[contract and evidence owners](../../reference/contracts.md#personal-project-layouts-2996).

Personal Boards are principal-owned Layouts. The [authoring service](../../../src-server/services/layouts/personal-board-authoring.ts)
uses the existing owned Layout store and a [shared operation queue](../../../src-server/services/layouts/personal-layout-operation.ts)
for edits, proposals, deletion and promotion. Queue identity uses principal ID,
not display name. Saved definitions and pending proposals occupy separate config
fields; a whole-record revision precondition is checked inside the storage
mutation. Apply saves exactly the reviewed definition and clears the proposal.
This serializes one running Station process over its store; it is not a claim
of cross-process coordination.

The [personal routes](../../../src-server/routes/me/personal-layouts.ts) resolve the
request's authenticated principal. Behind the `pane-apps` preview,
`POST /api/me/layouts/from-plugin-pane` adds a visible installed plugin pane
that needs no project as one such Board, idempotently, recording
`config.paneApp`.
`POST /api/me/layouts/from-plugin-layout` does the same for an installed plugin
layout that needs no repository (#5462), and `POST /api/me/layouts/reorder`
stores the order the caller's Boards list in, per person, beside them (#5463).
`GET .../from-plugin-pane/boards` and `POST .../from-plugin-pane/remove` name
and delete the caller's unchanged pane apps after the plugin is removed
([helper](../../../src-server/services/layouts/plugin-pane-app-boards.ts)).
Agent tools can list,
read and propose through
[dedicated tools](../../../src-server/tools/station-control-personal-board-tools.ts)
and the canonical SDK transport. Agent-originated requests cannot publish.
The [runtime schema](../../../packages/sdk/src/personal-board.ts) bounds section
kinds, count, sizing, text and URL schemes. Generic Layout writes cannot replace
reserved dashboard fields. Promotion refuses unpublished proposals.

The [visual authoring host](../../../src-ui/src/views/personal-board/PersonalBoardWorkspace.tsx)
and [shared dashboard renderer](../../../src-ui/src/views/personal-board/PersonalBoardDashboard.tsx)
serve editing and preview in Main, while `LayoutRenderer` supports the same saved
content in docked Boards and promoted Project Layouts. Legacy Layout tabs are
retained. Live sections read scoped Task, attention, recent-work and Project
queries; the Board persists configuration rather than copies of their records.

The preview-gated [Apps library](../../../src-ui/src/views/apps/AppsLibrary.tsx)
is a discovery and metadata surface over the existing personal-layout queries
and mutations. The sidebar owns its entry and canonical Board navigation;
[details editing](../../../src-ui/src/views/apps/AppDetailsDialog.tsx) sends only
name, icon and description. It does not replace dashboard configuration or plugin
hosting. The existing layout routes retain owner and plugin authority.

See [Personal Boards](../../user/personal-boards.md) and the
[SDK contract](../../reference/sdk.md#personal-board-authoring). Route tests cover
ownership, revision conflicts, publication, rename and move. Browser journeys
cover desktop/phone authoring, live Task visibility, persistence and explicit
proposal Apply. These are controlled runtime journeys, not physical multi-device
or external Agent-provider evidence.

## Custom appearance

A person's own palette and CSS ([decision](../../decisions/custom-appearance.md)).
The [contract](../../../packages/contracts/src/custom-appearance.ts) owns the
shapes, the CSS text check, the contrast rules and the stable hook selectors.
The [personal route](../../../src-server/routes/me/custom-appearance.ts) resolves
the request principal and refuses agents every step but read and propose; the
[store](../../../src-server/services/identity/custom-appearance.ts) keeps one
revisioned document per person. Agents use
[`get_appearance` and `propose_appearance`](../../../src-server/tools/station-control-appearance-tools.ts).
In the browser, the [controller](../../../src-ui/src/lib/custom-appearance/controller.ts)
adopts the palette and the [sanitized](../../../src-ui/src/lib/custom-appearance/sanitize-css.ts)
CSS, suspends the CSS while a [decision surface](../../../src-ui/src/lib/custom-appearance/decision-surfaces.ts)
is mounted and caches it for pre-paint; [previews](../../../src-ui/src/lib/custom-appearance/preview.ts)
run under the [keep bar](../../../src-ui/src/lib/custom-appearance/keep-bar.ts).
[Backgrounds](../../user/appearance.md#background) use bundled scenes or
bounded embedded raster images through the protected
[visual sheet](../../../src-ui/src/lib/custom-appearance/visual-css.ts).
Appearance studio adds advanced style controls, person-owned saved themes
and versioned portable JSON packs. The store shares one atomic owner lock while library revisions
remain independent. The [studio editor](../../../src-ui/src/pages/AppearanceStudio.tsx)
uses scoped SDK queries and protected previews. The
[inline card](../../../src-ui/src/components/chat/AppearanceProposalCard.tsx)
reuses those previews with exact proposal/Session/Station checks; bounded
proposal references are retained through EventStore excerpts/spill and the
canonical transcript projection. Visual styling pauses with CSS on decisions.
Evidence: [route tests](../../../src-server/routes/me/__tests__/custom-appearance.routes.test.ts)
and the [Chromium suite](../../../src-ui/src/__tests__/custom-appearance.browser.test.ts).

## Personal Work Board

**Purpose and interface.** Work Board stores typed references to existing work
plus a title, camera, pin layout/order, revision, and one undo snapshot. The
[store](../../../src-server/services/spatial-board/spatial-board-store.ts) accepts
revision-checked mutations. The
[resolver](../../../src-server/services/spatial-board/spatial-board-resolver.ts)
asks existing owners about pinned references; it cannot discover arbitrary work
or make a copied title, receipt, or status authoritative.

**Composition and limits.** Runtime mounts this store only outside hosted-tenant
execution and persists it in the Station home. Session/run resolution uses the
request's principal; the Board is not a separate grant to read its references.
The [Pane](../../../src-ui/src/workspace-panes/SpatialBoardWorkspacePane.tsx)
uses the public SDK and only displays resolutions matching its loaded Board
revision. Both queries refetch when the Pane mounts and may display cached data
while fetching. A conflict invalidates both observations without replaying the
write. Cleanup checks the Board revision and resolves only the exact pinned
references named by the request using the same request-bound owner resolver.
It refuses the whole selection if any result is other than missing. The
store checks the revision again before removing pins. Linked work remains
owned by its source, so it can change after the cleanup observation.

**Follow the evidence.** The [user guide](../../user/work-board.md) describes
controls and recovery. [SDK mutations](../../../packages/sdk/src/spatial-board.ts),
[routes](../../../src-server/routes/spatial-board.ts), and
[owner resolution tests](../../../src-server/services/spatial-board/__tests__/spatial-board-owner-resolver.test.ts)
show the request and storage boundaries. Mounted component tests do not prove
pointer geometry, contrast, or a physical touch-device journey.

## TerminalView

[TerminalView](../../../packages/sdk/src/terminal-view/TerminalView.tsx) is the
public `@kontourai/station-sdk/terminal-view` entry. It renders any
[`TerminalViewSession`](../../../packages/sdk/src/terminal-view/session.ts) and
owns no transport. Its [controller](../../../packages/sdk/src/terminal-view/controller.ts)
keeps React out of the frame loop: input, visibility, the renderer and the
screen-reader mirror live there, and React subscribes to a snapshot.

The [engine](../../../packages/sdk/src/terminal-view/engine/terminal-engine.ts)
wraps the vendored libghostty-vt module (Ghostty v1.4.0,
[built reproducibly](../../../scripts/ghostty-vt/build-wasm.mjs)) inside a Web
Worker. Only render-state rows marked dirty cross to the UI thread, named by
stable row ids; the [host](../../../packages/sdk/src/terminal-view/engine/engine-host.ts)
holds one frame in flight until the UI acknowledges it and sends none while
hidden. Replayed journal output updates the screen with the reply writer and
bell detached, parsed at the size the journal recorded for it (#4625). A session handed to a mounted view resets the emulator to a
fresh terminal before its replay, so a reattach draws its history once. Keys
the view does not keep, ⌘ chords on a Mac and Ctrl+Shift letters elsewhere,
are left to the page. Its theme observer and the app's root-theme store share
[`rootThemeSignature`](../../../packages/sdk/src/theme-signature.ts), which skips
geometry-only style writes, and an unchanged palette is not re-sent. The [WebGL2 renderer](../../../packages/sdk/src/terminal-view/render/webgl2-renderer.ts)
draws instanced rectangles and atlas glyphs, survives context loss and
releases its context while hidden; a [canvas 2D renderer](../../../packages/sdk/src/terminal-view/render/canvas2d-renderer.ts)
is the fallback. [Box drawing](../../../packages/sdk/src/terminal-view/render/box-drawing.ts)
is drawn at cell size rather than taken from a font.

**Code and evidence.** The [ABI test](../../../packages/sdk/src/__tests__/terminal-view/ghostty-vt-abi.test.ts)
pins the revision and SHA-256 and checks every struct offset and enum value
Station uses against the module's `ghostty_type_json()`. The
[engine test](../../../packages/sdk/src/__tests__/terminal-view/terminal-engine.test.ts)
runs the real module headlessly: rows and styles, encoders, replies detached
during replay, the mirror after cursor-addressed redraws, find, selection and
OSC 8. The [boundary test](../../../packages/sdk/src/__tests__/terminal-view/import-boundary.test.ts)
keeps the Coding layout on the public entry. The
[controller test](../../../packages/sdk/src/__tests__/terminal-view/controller.test.ts)
covers replay once after a reattach, replay at recorded sizes through the real
engine, and the keys left to the page.
**Do not reintroduce:** a second emulator, terminal state in React render,
replies written during replay, a replay drawn over an earlier attachment's
screen, or a Coding import of terminal internals.
