# What's new

Nightly publications record what changed since the previous ship on that channel. This page is generated from the [deploy ledger](https://github.com/kontourai/station/blob/main/docs/reference/deploy-ledger.md). It lists up to 8 of the newest slices that carry a changelog. One slice covers every channel that shipped the same commit with the same feature and fix lines. The ledger keeps the gate result, the workflow run, and every older row.

## 2026-12-20

Nightly desktop `0.2.0-nightly.20261220.1` · Nightly for Android `0.2.0-nightly.20261220.1` · Nightly npm package `0.13.0-nightly.20261220.50665699296`

[`a0d5f8c`](https://github.com/kontourai/station/commit/a0d5f8c99b2b6df828086a18c1c2fcb42796ddf5)

### Features

- [#6729](https://github.com/kontourai/station/pull/6729) feat(projects): unify project settings, views and files
- [#6728](https://github.com/kontourai/station/pull/6728) feat(projects): unify Tasks and redesign the Task workspace

### Fixes

- [#6767](https://github.com/kontourai/station/pull/6767) fix(settings): keep saved Project defaults visible when refresh fails
- [#6749](https://github.com/kontourai/station/pull/6749) fix(ui): clear the Gallery findings every pull request inherits from #6139
- [#6762](https://github.com/kontourai/station/pull/6762) fix(tasks): give the phone New task button a 44px target
- [#6715](https://github.com/kontourai/station/pull/6715) fix(ui): name the device in hand and the Station's computer per platform, and ratchet hardcoded nouns
- [#6757](https://github.com/kontourai/station/pull/6757) fix(gallery): isolate Factory rehearsal checkouts across capture attempts
- [#6750](https://github.com/kontourai/station/pull/6750) fix(cli): explain how to reopen an identified Station when its private listener is off
- [#6743](https://github.com/kontourai/station/pull/6743) fix(orchestration): preserve an unknown outcome when a terminal write fails
- [#6736](https://github.com/kontourai/station/pull/6736) fix(platform): protect offline restores and redact partial diagnostic logs
- [#6741](https://github.com/kontourai/station/pull/6741) fix(projects): protect concurrent edits on deletion and avoid false Task room warnings
- [#6747](https://github.com/kontourai/station/pull/6747) fix(desktop): keep Node module resolution inside the staged server
- [#6700](https://github.com/kontourai/station/pull/6700) fix(chat): polish the phone chat and composers, and add Station tools for chats behind a preview
- [#6738](https://github.com/kontourai/station/pull/6738) fix(chat): keep continuation drafts on the current Station and recover a failed open
- [#6739](https://github.com/kontourai/station/pull/6739) fix(orchestration): distinguish unanswerable requests from approval waits

## 2026-12-20

Nightly desktop `0.2.0-nightly.20261220` · Nightly for Android `0.2.0-nightly.20261220` · Nightly npm package `0.13.0-nightly.20261220.50594559530`

[`cf0b8c9`](https://github.com/kontourai/station/commit/cf0b8c9d486f25c093492042757cf830505411ea)

### Features

- [#6719](https://github.com/kontourai/station/pull/6719) feat(fleet): show where delegated tasks run in Inbox, Chat and Usage
- [#6711](https://github.com/kontourai/station/pull/6711) feat(cli): reach a pinned local Station only over its pinned listener, and mint station open links there
- [#6706](https://github.com/kontourai/station/pull/6706) feat(chat): word tool calls the same on every engine and headline reasoning
- [#6139](https://github.com/kontourai/station/pull/6139) feat(ui): first-release project navigation, row menu, phone pane chooser and Overview (Phase 3 part 2)
- [#6717](https://github.com/kontourai/station/pull/6717) feat(chat): cite chat text into replies, with chips, comments and native phone menus
- [#6714](https://github.com/kontourai/station/pull/6714) feat(fleet): show Station health and make task setup easy to find
- [#6698](https://github.com/kontourai/station/pull/6698) feat(desktop): terminals, voice and uploads over the pinned local listener

### Fixes

- [#6732](https://github.com/kontourai/station/pull/6732) fix(ui): steady the rebuilt Project Overview and desktop chat on reopen, and reuse event-store statements
- [#6737](https://github.com/kontourai/station/pull/6737) fix(orchestration): recheck queued restart continuations before sending
- [#6720](https://github.com/kontourai/station/pull/6720) fix(chat): make read-only tasks recognizable before opening them
- [#6731](https://github.com/kontourai/station/pull/6731) fix(chat): cite visual replies, localize the Cite label, lead Android's selection menu
- [#6723](https://github.com/kontourai/station/pull/6723) fix(ui): keep the room toolbar inside phone width with a 44px More actions target
- [#6710](https://github.com/kontourai/station/pull/6710) fix(approvals): restore session grants and tidy every approval surface
- [#6722](https://github.com/kontourai/station/pull/6722) fix(previews): stop four previews' admitted work after switch-off and record thirteen reviews
- [#6718](https://github.com/kontourai/station/pull/6718) fix(chat): keep a reopened phone chat still, and repair four failing or flaky tests
- [#6716](https://github.com/kontourai/station/pull/6716) fix(delegation): show paired tasks their sender can read
- [#6713](https://github.com/kontourai/station/pull/6713) fix(ui): give every keyframe one owner and drop dead motion CSS

## 2026-12-19

Nightly desktop `0.2.0-nightly.20261219.1` · Nightly for Android `0.2.0-nightly.20261219.1` · Nightly npm package `0.13.0-nightly.20261219.50526017127`

[`2be655a`](https://github.com/kontourai/station/commit/2be655a8d10562069a4e1ba4d06ae8e83110c523)

### Features

- [#6696](https://github.com/kontourai/station/pull/6696) feat(chat): mention chats with @ and retire the Reference chat row
- [#6131](https://github.com/kontourai/station/pull/6131) feat(ui): first-release new projects, Task search, Inbox and bell, plain refusals (Phase 3/4 part 1)

### Fixes

- [#6708](https://github.com/kontourai/station/pull/6708) fix(ui): let the Working orbit move in rows, chips and cards
- [#6703](https://github.com/kontourai/station/pull/6703) fix(chat): stop an Escape the composer consumed from reaching outer handlers (#6692)
- [#6702](https://github.com/kontourai/station/pull/6702) fix(settings): hide Log requests in chat on hosted Stations
- [#6699](https://github.com/kontourai/station/pull/6699) fix(ci): give fast-checks plans dense in process-heavy files more shards (#6693)

## 2026-12-19

Nightly desktop `0.2.0-nightly.20261219` · Nightly for Android `0.2.0-nightly.20261219` · Nightly npm package `0.13.0-nightly.20261219.50466135784`

[`7f1a1d2`](https://github.com/kontourai/station/commit/7f1a1d2a8a8cb4d66bbe38f98d37134644132a35)

### Features

- [#6689](https://github.com/kontourai/station/pull/6689) feat(desktop): use the Station already running on this computer over the pinned listener
- [#6685](https://github.com/kontourai/station/pull/6685) feat(previews): carry out the December 18 owner decisions on five previews
- [#6626](https://github.com/kontourai/station/pull/6626) feat(chat): reference pull requests with # in the composer (Feature Preview)
- [#6639](https://github.com/kontourai/station/pull/6639) feat(desktop): let installed apps request microphone activity reminders and offer Meeting Notes 1.2.0
- [#6683](https://github.com/kontourai/station/pull/6683) feat(security): pinned local listener and host enrollment behind a preview
- [#6680](https://github.com/kontourai/station/pull/6680) feat(knowledge): explore source links and refine scoped recall
- [#6385](https://github.com/kontourai/station/pull/6385) feat(sharing): preserve reading position, share typing and manage Task agent requests

### Fixes

- [#6695](https://github.com/kontourai/station/pull/6695) fix(examples): let the repository graph export and import this repository
- [#6681](https://github.com/kontourai/station/pull/6681) fix(ci): let a sole maintainer approve first-paint growth on their own PR
- [#6651](https://github.com/kontourai/station/pull/6651) fix: close 41 validated backlog issues in one combined change

## 2026-12-19

Nightly desktop `0.2.0-nightly.20261218.3` · Nightly for Android `0.2.0-nightly.20261218.3`

[`da32af5`](https://github.com/kontourai/station/commit/da32af57f62a085d6d90c8d6fdc3f604577aa044)

### Features

- [#6357](https://github.com/kontourai/station/pull/6357) feat(sharing): add opt-in Task presence and shared answer review
- [#6575](https://github.com/kontourai/station/pull/6575) feat(chat): bring the shared Agent & model picker to compact replies
- [#6593](https://github.com/kontourai/station/pull/6593) feat: replay reviewed Open Factory benchmark cases and compare model runs
- [#6669](https://github.com/kontourai/station/pull/6669) feat(tasks): rehearse Open Factory Blueprints with operator-only human gates
- [#6592](https://github.com/kontourai/station/pull/6592) feat: review and exchange Open Factory benchmark cases from done Tasks
- [#6616](https://github.com/kontourai/station/pull/6616) feat(chat): rank composer menu results and detect /, @, # at the caret
- [#6324](https://github.com/kontourai/station/pull/6324) feat(fleet): review connections, place Project work and resume chats on their Station
- [#6649](https://github.com/kontourai/station/pull/6649) feat(runtime): record VoltAgent framework route hits and own the Hono app type

### Fixes

- [#6670](https://github.com/kontourai/station/pull/6670) fix(previews): correct eight preview reviews' defects and record their decisions
- [#6673](https://github.com/kontourai/station/pull/6673) fix(ci): install Python for node-pty builds in Playwright jobs
- [#6652](https://github.com/kontourai/station/pull/6652) fix(server): isolate Station credentials from child workloads and sandboxed commands
- [#6570](https://github.com/kontourai/station/pull/6570) fix(apps): show installed app icons and setup actions
- [#6664](https://github.com/kontourai/station/pull/6664) fix(previews): correct five preview defects and record their reviews
- [#6611](https://github.com/kontourai/station/pull/6611) fix(chat): admit read_conversation for the reference link the composer sends
- [#6663](https://github.com/kontourai/station/pull/6663) fix: fully close six validated backlog issues (round 2)

## 2026-12-18

Nightly npm package `0.13.0-nightly.20261218.50407217821`

[`da32af5`](https://github.com/kontourai/station/commit/da32af57f62a085d6d90c8d6fdc3f604577aa044)

### Features

- [#6357](https://github.com/kontourai/station/pull/6357) feat(sharing): add opt-in Task presence and shared answer review

## 2026-12-18

Nightly npm package `0.13.0-nightly.20261218.50369460729`

[`bc29961`](https://github.com/kontourai/station/commit/bc299611b562db0044070b9e56faa37365bcee66)

### Features

- [#6575](https://github.com/kontourai/station/pull/6575) feat(chat): bring the shared Agent & model picker to compact replies
- [#6593](https://github.com/kontourai/station/pull/6593) feat: replay reviewed Open Factory benchmark cases and compare model runs
- [#6669](https://github.com/kontourai/station/pull/6669) feat(tasks): rehearse Open Factory Blueprints with operator-only human gates
- [#6592](https://github.com/kontourai/station/pull/6592) feat: review and exchange Open Factory benchmark cases from done Tasks
- [#6616](https://github.com/kontourai/station/pull/6616) feat(chat): rank composer menu results and detect /, @, # at the caret
- [#6324](https://github.com/kontourai/station/pull/6324) feat(fleet): review connections, place Project work and resume chats on their Station
- [#6649](https://github.com/kontourai/station/pull/6649) feat(runtime): record VoltAgent framework route hits and own the Hono app type

### Fixes

- [#6670](https://github.com/kontourai/station/pull/6670) fix(previews): correct eight preview reviews' defects and record their decisions
- [#6673](https://github.com/kontourai/station/pull/6673) fix(ci): install Python for node-pty builds in Playwright jobs
- [#6652](https://github.com/kontourai/station/pull/6652) fix(server): isolate Station credentials from child workloads and sandboxed commands
- [#6570](https://github.com/kontourai/station/pull/6570) fix(apps): show installed app icons and setup actions
- [#6664](https://github.com/kontourai/station/pull/6664) fix(previews): correct five preview defects and record their reviews
- [#6611](https://github.com/kontourai/station/pull/6611) fix(chat): admit read_conversation for the reference link the composer sends
- [#6663](https://github.com/kontourai/station/pull/6663) fix: fully close six validated backlog issues (round 2)

## 2026-12-18

Nightly desktop `0.2.0-nightly.20261218.1` · Nightly for Android `0.2.0-nightly.20261218.1`

[`595ecb4`](https://github.com/kontourai/station/commit/595ecb4cb12922b010a1c7277c62126d3f50693d)

### Features

- [#6589](https://github.com/kontourai/station/pull/6589) feat(orbit): customize dashboards, dock chat and organize sidebar pins
- [#6594](https://github.com/kontourai/station/pull/6594) feat(projects): inspect Open Factory 0.2.0 declarations from a Project checkout
- [#6562](https://github.com/kontourai/station/pull/6562) feat(ui): group actionable alerts and follow Appearance motion preferences
- [#6576](https://github.com/kontourai/station/pull/6576) feat(plugins): follow signed publisher updates with verified recovery
- [#6599](https://github.com/kontourai/station/pull/6599) feat(desktop): coordinate app and local server updates after confirmation
- [#6571](https://github.com/kontourai/station/pull/6571) feat(plugins): let trusted apps read a personal MCP resource
- [#6546](https://github.com/kontourai/station/pull/6546) feat(sharing): verify Task handoffs across reviewers, teams and Stations
- [#6586](https://github.com/kontourai/station/pull/6586) feat(dev): walk through a Station review using Open Factory 0.2.0
- [#6138](https://github.com/kontourai/station/pull/6138) feat(automation): set up and follow new issue and pull request triggers in Settings and the Task view, behind a preview (#5869)
- [#6579](https://github.com/kontourai/station/pull/6579) feat(previews): graduate workload budgets and fix trust and recovery blockers
- [#6545](https://github.com/kontourai/station/pull/6545) feat(connect): guide remote access, improve phone pairing and remember verified devices
- [#6568](https://github.com/kontourai/station/pull/6568) feat(appearance): add theme-aware backgrounds and protect text over photos
- [#6577](https://github.com/kontourai/station/pull/6577) feat(desktop): update signed local servers with idle or confirmed restarts
- [#6524](https://github.com/kontourai/station/pull/6524) feat(tasks): import issues and review updates for GitHub, Jira and Linear
- [#6536](https://github.com/kontourai/station/pull/6536) feat(ui): show live speech activity and agent identity in Station Voice calls
- [#6566](https://github.com/kontourai/station/pull/6566) feat(knowledge): improve scoped search and benchmark retrieval against KiroCrew
- [#6569](https://github.com/kontourai/station/pull/6569) feat(scheduler): wake one-time jobs on time and verify rehearsal runs
- [#6548](https://github.com/kontourai/station/pull/6548) feat(orbit): give recurring work a dedicated chat, run reports and a schedule
- [#6541](https://github.com/kontourai/station/pull/6541) feat(station): support native Windows room copies, moves and transfer controllers
- [#6544](https://github.com/kontourai/station/pull/6544) feat(server): reserve safe idle restarts for desktop-managed Stations
- [#6543](https://github.com/kontourai/station/pull/6543) feat(plugins): offer Project Board for offline installation
- [#6539](https://github.com/kontourai/station/pull/6539) feat(desktop): restore the local Station home after an interrupted host update
- [#6458](https://github.com/kontourai/station/pull/6458) feat(knowledge): search across sources and review chat corrections and routines
- [#6535](https://github.com/kontourai/station/pull/6535) feat(ui): preview a decision-first Notifications inbox with project grouping
- [#6467](https://github.com/kontourai/station/pull/6467) feat(station): keep room sends local and verify moves between paired Stations
- [#6501](https://github.com/kontourai/station/pull/6501) feat(desktop): verify and stage signed host updates without replacing the running host
- [#6534](https://github.com/kontourai/station/pull/6534) feat(ui): talk about a live Browser or Device view while driving it
- [#6332](https://github.com/kontourai/station/pull/6332) feat(memory): control first-turn recall, review chat memories and protect room boundaries
- [#6459](https://github.com/kontourai/station/pull/6459) feat(review): accept an exact shared Task answer and reopen it after handoff
- [#6498](https://github.com/kontourai/station/pull/6498) feat(desktop): offer local setup at first launch and theme-aware workspace backgrounds
- [#6463](https://github.com/kontourai/station/pull/6463) feat(rooms): inspect Project chat Agents and review Task team invitations
- [#6462](https://github.com/kontourai/station/pull/6462) feat(native): upgrade to Tauri 2.13 and preview Project sites, badges and tray actions

### Fixes

- [#6660](https://github.com/kontourai/station/pull/6660) fix(copilot): send composed ambient context once
- [#6656](https://github.com/kontourai/station/pull/6656) fix(desktop): explain when a newer Station home prevents startup
- [#6659](https://github.com/kontourai/station/pull/6659) fix(android): raise the native library ceiling for embedded UI growth
- [#6641](https://github.com/kontourai/station/pull/6641) fix(cli): create Windows instance state with private permissions atomically
- [#6646](https://github.com/kontourai/station/pull/6646) fix(ci): require complete dependency audits before closing incidents
- [#6636](https://github.com/kontourai/station/pull/6636) fix(apps): show separate installs and guide source changes in Discover
- [#6601](https://github.com/kontourai/station/pull/6601) fix(previews): retire Chat apps and correct Session waits, sign-in reads and preview controls
- [#6612](https://github.com/kontourai/station/pull/6612) fix(knowledge): improve scoped recall and speed up repeated searches
- [#6585](https://github.com/kontourai/station/pull/6585) fix(desktop): clear Project browser cookies and storage on macOS and Windows
- [#6598](https://github.com/kontourai/station/pull/6598) fix(release): find Tauri's versioned NSIS compiler in the Windows space proof
- [#6596](https://github.com/kontourai/station/pull/6596) fix(automation): show the actual GitHub event before confirming a rule
- [#6550](https://github.com/kontourai/station/pull/6550) fix(server): refuse full-access workspace starts without confinement
- [#6632](https://github.com/kontourai/station/pull/6632) fix(chat): repair main after the phone composer redesign
- [#6574](https://github.com/kontourai/station/pull/6574) fix(chat): compact the phone composer and surface project navigation in the header
- [#6564](https://github.com/kontourai/station/pull/6564) fix(tooling): check edits before commit and require real focused test results
- [#6578](https://github.com/kontourai/station/pull/6578) fix(chat): keep long model names clear of reply actions
- [#6573](https://github.com/kontourai/station/pull/6573) fix(ui): give phone addresses, live questions and docked devices more room
- [#6567](https://github.com/kontourai/station/pull/6567) fix(desktop): keep local apps on the supervised Station route
- [#6560](https://github.com/kontourai/station/pull/6560) fix(search): show matching messages first and keep your place when you return
- [#6561](https://github.com/kontourai/station/pull/6561) fix(native): update enrollment HPKE and retire withdrawn Rust packages
- [#6547](https://github.com/kontourai/station/pull/6547) fix(ui): focus Settings results, restore Project search focus and prevent WebKit reload stalls
- [#6549](https://github.com/kontourai/station/pull/6549) fix(desktop): simplify the tray around local server controls
- [#6540](https://github.com/kontourai/station/pull/6540) fix(visual-assistance): route dev questions and keep pointer hints out of answers
- [#6538](https://github.com/kontourai/station/pull/6538) fix(deps): remove the remaining Zod 3 dependency and expired exception
- [#6455](https://github.com/kontourai/station/pull/6455) fix: harden credential masking, inventory access and verification guardrails
- [#6537](https://github.com/kontourai/station/pull/6537) fix(deps): remove vulnerable VoltAgent telemetry and UUID resolutions
- [#6525](https://github.com/kontourai/station/pull/6525) fix(ui): simplify Appearance and account settings and automate preview and native checks
- [#6533](https://github.com/kontourai/station/pull/6533) fix(apps): align Discover sources and show mobile filter results
- [#6532](https://github.com/kontourai/station/pull/6532) fix(deps): resolve Babel’s semver 6 to 6.3.2
