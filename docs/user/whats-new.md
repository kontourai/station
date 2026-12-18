# What's new

Nightly publications record what changed since the previous ship on that channel. This page is generated from the [deploy ledger](https://github.com/kontourai/station/blob/main/docs/reference/deploy-ledger.md). It lists up to 8 of the newest slices that carry a changelog. One slice covers every channel that shipped the same commit with the same feature and fix lines. The ledger keeps the gate result, the workflow run, and every older row.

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

## 2026-12-18

Nightly npm package `0.13.0-nightly.20261218.50246286819`

[`595ecb4`](https://github.com/kontourai/station/commit/595ecb4cb12922b010a1c7277c62126d3f50693d)

### Features

- [#6589](https://github.com/kontourai/station/pull/6589) feat(orbit): customize dashboards, dock chat and organize sidebar pins
- [#6594](https://github.com/kontourai/station/pull/6594) feat(projects): inspect Open Factory 0.2.0 declarations from a Project checkout
- [#6562](https://github.com/kontourai/station/pull/6562) feat(ui): group actionable alerts and follow Appearance motion preferences
- [#6576](https://github.com/kontourai/station/pull/6576) feat(plugins): follow signed publisher updates with verified recovery

### Fixes

- [#6660](https://github.com/kontourai/station/pull/6660) fix(copilot): send composed ambient context once
- [#6656](https://github.com/kontourai/station/pull/6656) fix(desktop): explain when a newer Station home prevents startup
- [#6659](https://github.com/kontourai/station/pull/6659) fix(android): raise the native library ceiling for embedded UI growth
- [#6641](https://github.com/kontourai/station/pull/6641) fix(cli): create Windows instance state with private permissions atomically
- [#6646](https://github.com/kontourai/station/pull/6646) fix(ci): require complete dependency audits before closing incidents
- [#6636](https://github.com/kontourai/station/pull/6636) fix(apps): show separate installs and guide source changes in Discover
- [#6601](https://github.com/kontourai/station/pull/6601) fix(previews): retire Chat apps and correct Session waits, sign-in reads and preview controls

## 2026-12-18

Nightly npm package `0.13.0-nightly.20261218.50197274028`

[`62ef02f`](https://github.com/kontourai/station/commit/62ef02f832e6a111e8335b3e9d0871a1917d96d8)

### Fixes

- [#6612](https://github.com/kontourai/station/pull/6612) fix(knowledge): improve scoped recall and speed up repeated searches
- [#6585](https://github.com/kontourai/station/pull/6585) fix(desktop): clear Project browser cookies and storage on macOS and Windows
- [#6598](https://github.com/kontourai/station/pull/6598) fix(release): find Tauri's versioned NSIS compiler in the Windows space proof
- [#6596](https://github.com/kontourai/station/pull/6596) fix(automation): show the actual GitHub event before confirming a rule
- [#6550](https://github.com/kontourai/station/pull/6550) fix(server): refuse full-access workspace starts without confinement

## 2026-12-17

Nightly npm package `0.13.0-nightly.20261217.50162197277`

[`f0731fc`](https://github.com/kontourai/station/commit/f0731fc17ab58b70c9a71fae7d09e2e28188d2d8)

### Features

- [#6599](https://github.com/kontourai/station/pull/6599) feat(desktop): coordinate app and local server updates after confirmation
- [#6571](https://github.com/kontourai/station/pull/6571) feat(plugins): let trusted apps read a personal MCP resource
- [#6546](https://github.com/kontourai/station/pull/6546) feat(sharing): verify Task handoffs across reviewers, teams and Stations
- [#6586](https://github.com/kontourai/station/pull/6586) feat(dev): walk through a Station review using Open Factory 0.2.0

## 2026-12-17

Nightly npm package `0.13.0-nightly.20261217.50107332195`

[`24c7d22`](https://github.com/kontourai/station/commit/24c7d22170abe9a4ccbc23374bf26a7c2947fcba)

### Features

- [#6138](https://github.com/kontourai/station/pull/6138) feat(automation): set up and follow new issue and pull request triggers in Settings and the Task view, behind a preview (#5869)
- [#6579](https://github.com/kontourai/station/pull/6579) feat(previews): graduate workload budgets and fix trust and recovery blockers
- [#6545](https://github.com/kontourai/station/pull/6545) feat(connect): guide remote access, improve phone pairing and remember verified devices
- [#6568](https://github.com/kontourai/station/pull/6568) feat(appearance): add theme-aware backgrounds and protect text over photos
- [#6577](https://github.com/kontourai/station/pull/6577) feat(desktop): update signed local servers with idle or confirmed restarts
- [#6524](https://github.com/kontourai/station/pull/6524) feat(tasks): import issues and review updates for GitHub, Jira and Linear
- [#6536](https://github.com/kontourai/station/pull/6536) feat(ui): show live speech activity and agent identity in Station Voice calls
- [#6566](https://github.com/kontourai/station/pull/6566) feat(knowledge): improve scoped search and benchmark retrieval against KiroCrew
- [#6569](https://github.com/kontourai/station/pull/6569) feat(scheduler): wake one-time jobs on time and verify rehearsal runs

### Fixes

- [#6632](https://github.com/kontourai/station/pull/6632) fix(chat): repair main after the phone composer redesign
- [#6574](https://github.com/kontourai/station/pull/6574) fix(chat): compact the phone composer and surface project navigation in the header
- [#6564](https://github.com/kontourai/station/pull/6564) fix(tooling): check edits before commit and require real focused test results
- [#6578](https://github.com/kontourai/station/pull/6578) fix(chat): keep long model names clear of reply actions
- [#6573](https://github.com/kontourai/station/pull/6573) fix(ui): give phone addresses, live questions and docked devices more room

## 2026-12-17

Nightly npm package `0.13.0-nightly.20261217.49962521657`

[`d3352e5`](https://github.com/kontourai/station/commit/d3352e502910499d286e1079ab835c1b3589990e)

### Features

- [#6548](https://github.com/kontourai/station/pull/6548) feat(orbit): give recurring work a dedicated chat, run reports and a schedule
- [#6541](https://github.com/kontourai/station/pull/6541) feat(station): support native Windows room copies, moves and transfer controllers

### Fixes

- [#6567](https://github.com/kontourai/station/pull/6567) fix(desktop): keep local apps on the supervised Station route
- [#6560](https://github.com/kontourai/station/pull/6560) fix(search): show matching messages first and keep your place when you return
- [#6561](https://github.com/kontourai/station/pull/6561) fix(native): update enrollment HPKE and retire withdrawn Rust packages

## 2026-12-16

Nightly npm package `0.13.0-nightly.20261216.49914741743`

[`c902ded`](https://github.com/kontourai/station/commit/c902ded4f1998a5b1997b6f2845d1987cf45bf0f)

### Features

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

- [#6547](https://github.com/kontourai/station/pull/6547) fix(ui): focus Settings results, restore Project search focus and prevent WebKit reload stalls
- [#6549](https://github.com/kontourai/station/pull/6549) fix(desktop): simplify the tray around local server controls
- [#6540](https://github.com/kontourai/station/pull/6540) fix(visual-assistance): route dev questions and keep pointer hints out of answers
- [#6538](https://github.com/kontourai/station/pull/6538) fix(deps): remove the remaining Zod 3 dependency and expired exception
- [#6455](https://github.com/kontourai/station/pull/6455) fix: harden credential masking, inventory access and verification guardrails
- [#6537](https://github.com/kontourai/station/pull/6537) fix(deps): remove vulnerable VoltAgent telemetry and UUID resolutions
- [#6525](https://github.com/kontourai/station/pull/6525) fix(ui): simplify Appearance and account settings and automate preview and native checks
- [#6533](https://github.com/kontourai/station/pull/6533) fix(apps): align Discover sources and show mobile filter results
- [#6532](https://github.com/kontourai/station/pull/6532) fix(deps): resolve Babel’s semver 6 to 6.3.2

## 2026-12-16

Nightly desktop `0.2.0-nightly.20261216.1` · Nightly for Android `0.2.0-nightly.20261216.1`

[`5fc2f15`](https://github.com/kontourai/station/commit/5fc2f15765eddd30ae19b2617d78db5247024152)

### Features

- [#6349](https://github.com/kontourai/station/pull/6349) feat(sharing): let contributors ask and refine an approved local agent on a shared Task
- [#6519](https://github.com/kontourai/station/pull/6519) feat(apps): showcase five external workflows and make examples opt-in
- [#6443](https://github.com/kontourai/station/pull/6443) feat(ui): add opt-in Station Voice calls and speech services
- [#6341](https://github.com/kontourai/station/pull/6341) feat(mcp): connect clients to conversations across paired Stations
- [#6068](https://github.com/kontourai/station/pull/6068) feat(desktop): load a pinned custom frontend build per device (#6060)
- [#6470](https://github.com/kontourai/station/pull/6470) feat(telemetry): compare usage periods and preview opt-in installation outcomes
- [#6377](https://github.com/kontourai/station/pull/6377) feat(search): find older chats by linked pull request
- [#6476](https://github.com/kontourai/station/pull/6476) feat(desktop): verify and install a local host outside the app bundle
- [#6465](https://github.com/kontourai/station/pull/6465) feat(ui): adapt chat and coding layouts to foldable touch screens
- [#6423](https://github.com/kontourai/station/pull/6423) feat(work): trace Tasks, PRs and chats through work and fleet graphs
- [#6477](https://github.com/kontourai/station/pull/6477) feat(release): ship Linux desktop packages and reuse verified Windows dependencies
- [#6449](https://github.com/kontourai/station/pull/6449) feat(automations): require the assigned human reviewer for team triage runs
- [#6456](https://github.com/kontourai/station/pull/6456) feat(ui): open pending Task requests and review failed checks in Chats
- [#6460](https://github.com/kontourai/station/pull/6460) feat(apps): show plugin walkthroughs and ship the Kontour AI catalog
- [#6404](https://github.com/kontourai/station/pull/6404) feat(tasks): import Project issues directly or refine them in chat
- [#6452](https://github.com/kontourai/station/pull/6452) feat(learning): publish reviewed Task lessons to Project members with source access
- [#6373](https://github.com/kontourai/station/pull/6373) feat(ui): preview separate account, usage and access pages
- [#6439](https://github.com/kontourai/station/pull/6439) feat(devices): add cloud viewing, USB phone reservations and OS keychain storage
- [#6445](https://github.com/kontourai/station/pull/6445) feat(sharing): show who can see a Task before publishing it

### Fixes

- [#6518](https://github.com/kontourai/station/pull/6518) fix(native): update JSON, URL, TLS roots and async dependencies
- [#6522](https://github.com/kontourai/station/pull/6522) fix(release): verify Linux packages without rpm2cpio failures
- [#6514](https://github.com/kontourai/station/pull/6514) fix(ci): retain dependency audit failures when scheduled scans are late
- [#6515](https://github.com/kontourai/station/pull/6515) fix(devices): align setup, sharing and Device lab on phones and desktop
- [#6507](https://github.com/kontourai/station/pull/6507) fix(deps): remove legacy tar and got from build tooling
- [#6503](https://github.com/kontourai/station/pull/6503) fix(release): restore Changesets versioning with pnpm and Biome
- [#6437](https://github.com/kontourai/station/pull/6437) fix(ui): keep Open chat selection stable and retry failed reads
- [#6471](https://github.com/kontourai/station/pull/6471) fix(chat): keep replies in their worktree and recover stalled connections and shell navigation
- [#6495](https://github.com/kontourai/station/pull/6495) fix(deps): resolve patched ws through the GitLab provider transport
- [#6472](https://github.com/kontourai/station/pull/6472) fix(ci): select inline browser fixtures and normalize UI importer paths
- [#6473](https://github.com/kontourai/station/pull/6473) fix(providers): protect saved check results, receipts and diagnostic logs
- [#6466](https://github.com/kontourai/station/pull/6466) fix(devices): keep Station Overview tappable and addresses readable on first open
- [#6496](https://github.com/kontourai/station/pull/6496) fix(desktop): update the Windows archive reader and native TLS and cookie dependencies
- [#6464](https://github.com/kontourai/station/pull/6464) fix(plugins): serve desktop bundles with correct media types and show pane recovery actions
- [#6457](https://github.com/kontourai/station/pull/6457) fix(devices): keep guest access and editing controls together across layouts
