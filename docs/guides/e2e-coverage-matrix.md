# E2E Coverage Matrix

Reading map for the primary app surfaces and their Playwright evidence. The
full coverage gate is `npm run verify:e2e:full`; it runs the promoted product,
first-run, Starter clean-install, live smoke, extended, screenshot, and Android
buckets. The
product bucket itself is `npm run test:e2e:product`, which runs the promoted
cross-surface suite through `scripts/run-e2e-suite.mjs` against a temporary
`./station` instance.

`tests/e2e-manifest.mjs` is the source of truth for spec ownership. Every
top-level and Android Playwright spec must be assigned to exactly one bucket:
`product`, `first-run`, `starter-clean-install`, `smoke-live`, `extended`,
`screenshot`, `quarantine`, or `android`. Product, first-run, Starter
clean-install, smoke-live, extended, screenshot, and Android buckets are run
through `scripts/run-e2e-suite.mjs`; Android selects a separate Playwright project.
[Extended CI](../../.github/workflows/ci-extended.yml)'s Full Playwright Coverage job and the local `npm run verify` gate both use
the full contract, so new specs must update this manifest before they can stay
green.

Admission is claim-based, not feature-count-based: keep a Playwright test only
when the claim requires a real browser, packaged boundary, or end-to-end user
journey. API-only contracts move to route/service/SDK integration coverage.
Tests that can pass when their required UI is absent are vacuous and must be
repaired or removed. Surface maintenance uses four outcomes: keep, split, move
down with replacement, or remove as vacuous.

## Core Nav

This table routes to representative browser assertions. It is not a claim that
any surface has complete coverage or that the latest run passed. Specs combine
real application calls with fixture responses; inspect the named test and its
intercepts before extending its evidence to a backend or provider.

| Surface | Current spec owners | What to inspect |
| --- | --- | --- |
| Home / continuity rail | `task-first-home`, `root-route-restore`, `home-dashboard` (extended), `home-invited` (extended), `home-font-swap` (extended), `all-work` (extended), Android `mobile-layout`, `mobile-chat-composer` | Continuation, first steps, deep links, loading/retry state, mobile geometry, and composer reachability; many Home responses are mocked. `home-dashboard` runs Home’s board at 390, 834, 1440 and 2200 pixels in both themes: the order of its parts, each thing once, touch targets, tables and keyboard reading; its shape before its code, late and failed reads that move nothing and come back without a press, and a first run without a board. Delayed desktop continuation covers cold chat focus with expired prefetched layout metadata and preserves a newer same-URL New chat draft after the layout response; this is browser-fixture evidence, not physical mobile qualification. Cold Help chunk failure, Retry and Project-scoped launch run at 1280/390 pixels in both themes with service workers blocked for request interception, not service-worker offline qualification. Without Station Assistant, Help opens Engines and sends its question to no other Agent. At Pixel 7 size, Back from a file or pull request opened by a chat link, and from a changed file, returns to the chat, also after rotating for the links; this is Chromium emulation, not a phone's system Back. Delayed-font geometry/focus cases require local Arial and establish no font qualification when skipped. |
| First launch presentation | [`first-run-boot-presentation`](../../tests/first-run-boot-presentation.spec.ts) | Chromium only, a production build with fixture reads for a Station with no engine, provider or project, at 1440px and at 390px with each read held 400ms: one startup surface and one splash fade, the engine choice as the first Home layout, one page colour, and layout shift after reveal under 0.05. The engine cards keep their place while the code that knows the installer loads, and a device that may not install sees the command instead. The desktop and phone shells and their native splash are not covered. |
| Chat dock reader intent | `mobile-chat-composer` | At 390×844, hold the send response while Sending is visible, then use Chats to stay in the Inbox or open another conversation and type a draft. Release a canonical acceptance receipt, observe the original chat's stored identity promotion, and require the chosen URL, reader and other draft to remain unchanged. Chat switching checks the reading row and viewport offset in the newest window, cached virtualized history and after a cursor read restores a page displaced by Inbox prefetch. A real Chat summary link reveals an unmounted message without closing the reader. The Inbox menu preserves the revealed position and reveals a pending target loaded behind the Inbox; browser Back still goes to Inbox. Session exit keeps the reading row both in the open chat and after **Back to chat**, or shows the retained replies if that row is absent. The suite checks cancellation on leaving or covering a reader, retry after a failed read, cursor paging without `AbortSignal.any`, and replies completing behind Inbox or during a cursor read. Returning to the tail does not fetch older history on reopen. These are fixture-backed browser cases, not live-provider, physical-phone or reload recovery evidence. |
| Share one answer | [`answer-share-live`](../../tests/answer-share-live.spec.ts) (extended) | Share a fixture reply, copy the same link twice and open it as an unpaired reader. Verify the reader cannot manage shares. Check desktop and phone-width revocation, refusal on reopen and expiry of a separate link. |
| Rename an engine's chat | `chat-rename-engine` | Through a real Station and a controllable ACP engine at desktop size: rename from the chat header, see it in a second window of the same browser, keep it through a later turn and a reload, then empty the name and see the automatic title in both windows. Another device, a paired Station and a phone are not covered. |
| Chat send recovery | `mobile-chat-composer` | An unconfirmed send remains in **Waiting**. Chromium checks that its menu is a 44px target in a 375×667 half dock and in maximized 375×667 and 390×844 docks, that no Check is offered while Station looks by itself, and that **Discard…** asks first; long outbox text previews four lines at 390px and 1280px. These are fixture-backed browser checks, not live delivery or physical-keyboard evidence. |
| Projects | `project-lifecycle`, `project-forms`, `project-architecture`, `project-icons`, `coding-layout-plan-panel` | Create/edit/delete, focus in the new Project's message box after Create, phone Project tabs and view preferences, unsaved guards, failed saves, phone-sized form containment, why a worktree was kept and what its discard loses, and an icon set in settings reaching the sidebar, a Home row and the switcher through the live server |
| Project channels | `project-channel-navigation`, `project-room-message-actions`, `project-room-live`, `chat-dock-inbox-open` | Against a real Station: sidebar unread from the server's read markers, cleared for a second client on open; Up/Down/Enter; on a phone the channel list, a pushed full-screen channel, send, a thread page, Back keeping the list's place, no horizontal scroll at 390 and 360. Two paired clients on an isolated Station see reactions, edits and deletes (kept after reload) and download each other's files; an oversize file is refused in the composer; a second person is refused edit and delete (#4796, #4797, #4812). Ten channels ride one live connection; a dropped frame is backfilled from history; typing clears on stop and when the typist's stream closes; a mention reaches only the named person and opens the exact message; an Agent request's row comes from its record (#4798, #4799, #4800). The dock inbox opens a stored conversation with no open chat (#4814). |
| Coding terminal | `terminal-mobile-keyboard` | In Pixel 7 emulation on an isolated Station, a phone soft keyboard's input as Android sends it reaching a real shell (the command runs, deletions apply), a shell redrawn after another shell's tab hid it, and a long touch selecting without stopping the terminal; emulation is not physical-phone evidence |
| Settings / Customize | `settings`, `mobile-surface-sweep`, `project-architecture`, `registry` | Phone text size and reload with defaults and combined previews, Settings opening on Overview, topic navigation through the rail, Global find reaching Settings destinations, legacy links, scope captions, save/readback and discard guards, mobile controls and overflow, 44px Customize landing item sizes and hit areas at 390px, the Customize list holding exactly its six items and no Apps row, and the command palette → Apps |
| Reopening Station | [`boot-stability`](../../tests/boot-stability.spec.ts) | Chromium only. A first visit fills the persisted query cache, then a new document reopens the same address with fixture reads, and named app chunks, answering late. Layout Instability bounds the shift of the collapsed dock while Chat loads (Home, 1440px), of a phone Project Overview as its Tasks answer, of a desktop Project Overview after the splash leaves (its branch tag, Folder rows and New chats start on card arrive after the page shows), of a phone dock, chat workspace, transcript and composer reopening an open chat, of an open chat's conversation while its side panels load, and of an open desktop dock while the region bar's own controls show until Chat's code arrives; the probe waits out every visible placeholder before it reads. `STATION_BOOT_SURVEY=1` adds 16 captures for comparing builds and asserts only that each settles. Real reads, WebKit and the native shells are not covered. |
| Files of the start | [`start-files`](../../tests/start-files.spec.ts) | Built app with page fixtures. A page whose own stylesheet an update took reloads once; a start that offers its way out opens by itself once the file is there; the sign-in page asks for no file of the workspace; a Project's address asks for its page while the startup check is still loading |
| Start of Home | [`home-placeholder`](../../tests/home-placeholder.spec.ts) | Page fixtures in Chromium by default, or WebKit with `STATION_UI_JOURNEY_BROWSER=webkit`. The placeholder reserves space for the start box, sidebar rows and search pill at 1440, 390 and 320px. The sidebar snaps between widths. Home waits for a late file and opens when it arrives. A two-second outage during startup leaves Safe mode closed. Search offers Retry for an unrelated page and Reload Station for a changed build. Cancel keeps the draft. Confirming reload restores a working Search. This excludes Firefox and native apps. |
| Page transitions (Expressive motion) | [`route-view-transitions`](../../tests/route-view-transitions.spec.ts) (extended) | Chromium only, with the account's Expressive motion fixture-seeded: no view transition under System or Station Reduced motion, or under Expressive while the device reduces motion; under Expressive, only the route outlet animates while the sidebar and dock hold still, the captured frame is the departing page (including a hop to Home), Back is mirrored, a press mid-transition starts the next hop, a cold chunk cross-fades to its skeleton, and the 390px drawer swaps directly. WebKit and the native shells are not covered. |
| Agents | `agents-pane`, `agents-readiness-board`, `agents-editor-gates`, `agents-editor-roundtrip`, `agents-copy-existing`, `agents-new-model-turn`, `agents-new-cli-turn`, `agents-new-muse-echo-turn`, `default-agent-workflow` | Readiness, routed sections, persistence, creation and copy at desktop and phone widths. The editor round trip also reloads an API-seeded shared model list after an approval edit, with keyboard and touch inspection in both themes. It runs no shared inference. Copy and phone editor runs use a fixture provider. On a phone, canceling Delete restores focus. Confirming removes only the copy. With live updates delayed, Back to agents refreshes the list after a missing detail and retains a replacement under the same slug. The model-turn spec checks keyboard refusal without a write, automatic recovery after a provider save before live updates connect, and explicit retry in the same desktop draft. Desktop and phone open Chat without a reload, send one turn to a local Ollama fixture and reopen the saved reply after reload. Both also start with the Agent and its list marked as refreshing and live updates held, then reach Ready without Retry. An unavailable Agent offers no Chat action. With all offered Station and device previews on, disabling and restoring a saved Agent’s provider keeps an instruction edit intact through Save, the first reply and reload. A local ACP fixture checks switching engines and keeping instructions. Delayed, incomplete and failed inventory reads withhold Chat until the selected Agent can open a draft. The default workflow checks the reply picker’s Agent, provider and model, then simulates a refused follow-up and checks for Retry. External engine accounts have separate turn specs. |
| Skills | `skills`, `skills-command-surface` | Phone import after a refused request, per-file outcomes, reopening saved Markdown, create/edit/source labeling, command switches, variable resolution, test runs, read-only explanation, the retired playbook redirect, and the detail header's two-labelled-action cap at 1280 and 390 pixels |
| Child transcripts | `child-transcript-chat` | Chat-format child reader, ancestor breadcrumb, desktop/phone renders and legacy session URLs. Fixture browser evidence is separate from physical providers and native shells. |
| Catalogue pages and Apps › Discover | `registry`, `skills`, `connections-crud` | Layout browsing and lifecycle, the retired agent catalogue address opening Agents, and 44px Discover controls at 390px with More filters closed and open. Skills Browse opens an inert preview and pins Add on a phone. The Registry spec exercises the legacy links, reviewed Add, refused Add and confirmed Skill removal through the current surfaces. The Connections spec checks keyboard focus in the Add tool server dialog. |
| Connections | `connections-crud`, `guided-engine-setup`, `engine-sign-in-expired`, `first-start`, `connect-modal`, `connect-remote-auth-recovery`, `connect-reconnect-banner` | Model/runtime/tool-server setup, manual consent, connection repair, keyboard focus, and phone-sized dialogs. Guided engine setup uses fixture responses for installer review/cancel, detection refresh, connect and explicit Station-tool selection at phone and desktop widths in both themes, one installation from its first moment through a reload to Stop, and the progress of Station's own download after leaving its page, and every state of the tools below the engines; it does not qualify vendor installation or account sign-in. The expired sign-in runs against a stand-in Claude Code program in its own Station: signing in from the chat, then the refused message, cut-off work and waiting messages. The first start uses the same stand-in and a stand-in installer: from nothing installed to the first answer on a phone width, then one refused sign-in mended in the inbox. |
| Task review | `task-review` (extended) | Isolated Station comments, quote relocation, resolve/reopen, Send refusal, real Chromium capture and keyboard region pins; a seeded Task clip uses authorized reads and renders the list and player at 390 and 1440 pixels in both themes. The clip fixture does not record from a live Browser. A scripted ACP lead without the reply tools covers an ordinary Agent: the notice before sending, a comment sent while it works, the answer in Chat, reload, and opening the exact answer from desktop and a paired phone. The signed-in Claude reply variant is skipped and waits for a decision on a reply-only tool. PR-smoke admission remains unqualified. |
| Task review with a Device capture | `task-capture-evidence` (extended) | One Station follows a Device capture through a pinned comment, a scripted Agent's reply with a verified commit, a claimed receipt and the Screen, resolve and reload, sharing with a Viewer, withdrawal and restart. The Device and Agent are stand-ins. |
| Task draft recovery | `task-room-reload-recovery` | Isolated Station and paired-browser reload, explicit Restore, no saved draft once the box is emptied, exact message proposal/text/time retry when the page reloads before the answer, two messages that settle by themselves after lost answers, each posted once and in order, and 44px recovery actions at narrow width. Theme attributes are rendering fixtures; this does not qualify live Agents, native shells, public sharing or Basis reveal geometry. |
| Work a restart cut off | `restart-while-asked` (extended) | One Station of its own with a stand-in Claude Code program that asks a question. After a real restart with the chat on screen, the work stands once in the Inbox, the bell, Home and the list of chats, until somebody continues it or marks its row done. |
| A deleted chat | `chat-deleted-for-good` (extended) | One Station of its own with a stand-in Claude Code program. A chat did a Task's work, and the Task was renamed and moved. After the deletion no file and no table of the Station's folder has its name, message, file, result or answer, also after a new start; the Task keeps its history. |
| An automation a restart cut off | `automation-restart` (extended) | One Station of its own with a stand-in Claude Code program. Runs that asked something, worked, ran once or had no chat are cut off by real restarts: what each page says at 1440 and 390 pixels, one entry under Needs you through a second restart during Continue and after Mark done, and the result once Continue has finished. |
| Undo | `undo-finishes` | Browser checks read a Board, an app and an Inbox update back from Station after reload, tab close, Undo and a refused write. |
| Personal layouts | `personal-layouts` | Saved links and tabs, Apps library details, confirmed removal, Back during deletion and read-only inspection of a seeded dashboard and proposal. Desktop and narrow Chromium viewports. |
| Plugins | `plugin-update`, `plugin-preview`, `plugin-pane-sdk-context`, `related-panes`, `related-panes-frame`, `minimal-workspace-example`, `bundled-plugin-registry-lifecycle`, `workspace-pane-host-actions`, `layout-stack-parity`, `shell-safe-mode` | Update failure, retry and list refresh, permission denial, installed panes opening from Project Files and a contributed stack, a saved pane link after removal and reload, keyboard selection in the host action bar with intercepted execution, a plugin opening its own related panes directly and from Station's sandboxed frame, settings, removal, dialog containment, and plugin recovery with zero bundle requests after a failed Home module load. |
| Enterprise plugin example | `enterprise-pane-lifecycle` (extended) | Clean Station install with a real shared provider dependency, Project-issued Dashboard and Notes panes, durable Notes and unscoped namespace search using deterministic embeddings, and uninstall with both fresh and pre-existing dependency ownership |
| Automations (formerly Schedule) | `schedule`, `schedule-runs` | Cancellation, pending and refused saves, corrected name, time zone preservation, CRUD and Run now, Pause and Resume from the row menu, list order (active, then paused, by display name) and next-run text, the name link to the automation page (reached by Tab, 44px each way with its centre hitting the link, followed by Enter and by a pointer click, at 1440 and 390), run history, output, exact-run deep links by run id or log id, one Back from a qualified run link returning to the page it was followed from, and the proposal and prefilled form at desktop and phone widths. The full-height phone form keeps actions pinned and weekday controls at 44px. At Compact 125%, all six preset labels fit and each preset receives taps across 44px of height. At 320px the five cron fields fit in two rows with the full weekday range visible. At 1440px they fit on one row. The form flags 1-8 and accepts 1-7, including Sunday. At 320px a monitor opens probe details from the keyboard, keeps missing usage unknown after a refused resolution and shows reported zero tokens after retry against the same Task receipt. Restart then sends the observed job ID once and the page reads back zero usage without the earlier Task. |
| Monitoring | `monitoring` | Fixture history, search through a long record across Live mode changes, event filters, chips, time ranges, stable toolbar actions at desktop and phone widths, and sidebar/metric rendering; this does not establish telemetry producer completeness |

The [manifest](../../tests/e2e-manifest.mjs) assigns each spec's bucket and
execution class. The [coverage runner](../../scripts/run-e2e-coverage.mjs) runs
all seven non-quarantine buckets, records per-bucket results, and treats a
successful exit with no executed tests as `EMPTY`, not coverage. A timed-out
bucket and an account-disabled scenario remain distinct from passed evidence.
The runner requires POSIX process-group settlement. Its `android` bucket uses
the separate browser project; a bucket name alone is not an installed Android
app or physical-device receipt.

## Assessment

- The Starter clean-install bucket boots a runner-owned, freshly created home
  with provider discovery and inherited product/OTLP telemetry disabled. It
  exercises the first-run engine choice (no engine found, no provider), explicit model setup and real
  direct-chat Work without reading a
  developer's Station state or sending to an inherited endpoint. It no longer
  expects the retired Home scheduled-check card. Scheduler admission
  is covered at the service and ledger seams; host resource observations are
  diagnostic only and do not control product work.
- The app now has a promoted product Playwright gate covering primary nav,
  connections, registry, plugins, schedule run history, and orchestration/chat
  flows.
- Phase 0 of the full-coverage completion plan added manifest ownership so new
  specs cannot silently fall out of a bucket.
- The primary product surfaces now have surface-owned workflow lanes instead of
  relying on shell-only checks.
- Manifest validation refuses unassigned specs. Regressions can still slip
  through an assigned test with weak assertions, an untested failure case, or
  feature work that changes a UI contract without updating its owning lane.

## Priority Lanes

1. Keep the manifest audit green for new specs.
2. Expand screenshot and extended buckets when a surface gains visual or
   runtime-only behavior that is not suitable for the hermetic product gate.

## Coverage Standard

For each primary product surface, prefer one named Playwright lane with a clearly declared tier target:

1. `smoke`
   - page render
   - one key affordance
2. `partial`
   - one meaningful mutation or workflow
   - one user-visible success assertion
3. `full`
   - create
   - edit
   - delete or reset/remove
   - unsaved-change guard where applicable
   - one user-visible success assertion
   - one failure-path assertion

These tiers are authoring targets. Assign one only after checking the actual
assertions and the retained run; a spec filename or manifest entry is not
enough to label an entire surface `full`. The table above deliberately records
concrete owners and claim boundaries instead.
