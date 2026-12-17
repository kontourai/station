# What's new

Nightly publications record what changed since the previous ship on that channel. This page is generated from the [deploy ledger](https://github.com/kontourai/station/blob/main/docs/reference/deploy-ledger.md). It lists up to 8 of the newest slices that carry a changelog. One slice covers every channel that shipped the same commit with the same feature and fix lines. The ledger keeps the gate result, the workflow run, and every older row.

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

## 2026-12-16

Nightly npm package `0.13.0-nightly.20261216.49731097603`

[`5fc2f15`](https://github.com/kontourai/station/commit/5fc2f15765eddd30ae19b2617d78db5247024152)

### Features

- [#6349](https://github.com/kontourai/station/pull/6349) feat(sharing): let contributors ask and refine an approved local agent on a shared Task
- [#6519](https://github.com/kontourai/station/pull/6519) feat(apps): showcase five external workflows and make examples opt-in
- [#6443](https://github.com/kontourai/station/pull/6443) feat(ui): add opt-in Station Voice calls and speech services
- [#6341](https://github.com/kontourai/station/pull/6341) feat(mcp): connect clients to conversations across paired Stations
- [#6068](https://github.com/kontourai/station/pull/6068) feat(desktop): load a pinned custom frontend build per device (#6060)
- [#6470](https://github.com/kontourai/station/pull/6470) feat(telemetry): compare usage periods and preview opt-in installation outcomes

### Fixes

- [#6518](https://github.com/kontourai/station/pull/6518) fix(native): update JSON, URL, TLS roots and async dependencies
- [#6522](https://github.com/kontourai/station/pull/6522) fix(release): verify Linux packages without rpm2cpio failures
- [#6514](https://github.com/kontourai/station/pull/6514) fix(ci): retain dependency audit failures when scheduled scans are late
- [#6515](https://github.com/kontourai/station/pull/6515) fix(devices): align setup, sharing and Device lab on phones and desktop
- [#6507](https://github.com/kontourai/station/pull/6507) fix(deps): remove legacy tar and got from build tooling

## 2026-12-16

Nightly npm package `0.13.0-nightly.20261216.49693917781`

[`eba43d5`](https://github.com/kontourai/station/commit/eba43d5071ac04b2e071ddbd188181f37df8598f)

### Features

- [#6377](https://github.com/kontourai/station/pull/6377) feat(search): find older chats by linked pull request
- [#6476](https://github.com/kontourai/station/pull/6476) feat(desktop): verify and install a local host outside the app bundle
- [#6465](https://github.com/kontourai/station/pull/6465) feat(ui): adapt chat and coding layouts to foldable touch screens
- [#6423](https://github.com/kontourai/station/pull/6423) feat(work): trace Tasks, PRs and chats through work and fleet graphs

### Fixes

- [#6503](https://github.com/kontourai/station/pull/6503) fix(release): restore Changesets versioning with pnpm and Biome
- [#6437](https://github.com/kontourai/station/pull/6437) fix(ui): keep Open chat selection stable and retry failed reads

## 2026-12-15

Nightly npm package `0.13.0-nightly.20261215.49603016283`

[`3f023c5`](https://github.com/kontourai/station/commit/3f023c50037bddfc2887ccf87b00969d3ea9473e)

### Features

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

- [#6471](https://github.com/kontourai/station/pull/6471) fix(chat): keep replies in their worktree and recover stalled connections and shell navigation
- [#6495](https://github.com/kontourai/station/pull/6495) fix(deps): resolve patched ws through the GitLab provider transport
- [#6472](https://github.com/kontourai/station/pull/6472) fix(ci): select inline browser fixtures and normalize UI importer paths
- [#6473](https://github.com/kontourai/station/pull/6473) fix(providers): protect saved check results, receipts and diagnostic logs
- [#6466](https://github.com/kontourai/station/pull/6466) fix(devices): keep Station Overview tappable and addresses readable on first open
- [#6496](https://github.com/kontourai/station/pull/6496) fix(desktop): update the Windows archive reader and native TLS and cookie dependencies
- [#6464](https://github.com/kontourai/station/pull/6464) fix(plugins): serve desktop bundles with correct media types and show pane recovery actions
- [#6457](https://github.com/kontourai/station/pull/6457) fix(devices): keep guest access and editing controls together across layouts

## 2026-12-15

Nightly desktop `0.2.0-nightly.20261215`

[`d9282b7`](https://github.com/kontourai/station/commit/d9282b789d307dd931064a397a64403c9ae559d7)

### Features

- [#6453](https://github.com/kontourai/station/pull/6453) feat(chat): confirm reviewed Buzz replies and prevent replay across restarts
- [#6450](https://github.com/kontourai/station/pull/6450) feat(sdk): support signed Task Plan reviews between headless clients
- [#6446](https://github.com/kontourai/station/pull/6446) feat(plugins): deliver approved tools to external engines through Station
- [#6442](https://github.com/kontourai/station/pull/6442) feat(release): sign the host’s minimum desktop client protocol
- [#6436](https://github.com/kontourai/station/pull/6436) feat(desktop): build a remote Station client without Node or the server
- [#6422](https://github.com/kontourai/station/pull/6422) feat(pull-requests): coordinate agent waits and open failed CI first on desktop and mobile
- [#6410](https://github.com/kontourai/station/pull/6410) feat(rooms): inspect the Agent behind a published answer
- [#6427](https://github.com/kontourai/station/pull/6427) feat(ui): guide live visual skill questions and let users add draft references
- [#6425](https://github.com/kontourai/station/pull/6425) feat(server): mirror Project rooms and safely continue work on paired Stations
- [#6413](https://github.com/kontourai/station/pull/6413) feat(sharing): review the Project audience before publishing a Task
- [#6391](https://github.com/kontourai/station/pull/6391) feat(settings): set up local accounts and see available sign-in methods in one place
- [#6428](https://github.com/kontourai/station/pull/6428) feat(devices): show Device lab usage by Project and account
- [#6402](https://github.com/kontourai/station/pull/6402) feat(rooms): turn a reviewed Agent answer into a Task proposal
- [#6412](https://github.com/kontourai/station/pull/6412) feat(learning): review lesson wording, source revision and audience before proposing
- [#6337](https://github.com/kontourai/station/pull/6337) feat(sharing): invite teammates from a private Task and bring them back to permitted work
- [#6320](https://github.com/kontourai/station/pull/6320) feat(knowledge): search scoped sources, connect live folders and resume standing routines

### Fixes

- [#6432](https://github.com/kontourai/station/pull/6432) fix(server): stop config watcher subscriptions accumulating during home writes
- [#6429](https://github.com/kontourai/station/pull/6429) fix(docs): validate generated pages before reporting stale reviews
- [#6358](https://github.com/kontourai/station/pull/6358) fix(sharing): simplify invitations and align guest and Device controls
- [#6388](https://github.com/kontourai/station/pull/6388) fix(chat): distinguish static PNG previews from interactive HTML replies
- [#6426](https://github.com/kontourai/station/pull/6426) fix(docs): validate guide examples and preview names and expose review gaps
- [#6342](https://github.com/kontourai/station/pull/6342) fix: report provider and Codex rule coverage accurately (UI refresh closeout)
- [#6361](https://github.com/kontourai/station/pull/6361) fix(ui): open empty chat panes on New chat and improve the first Task message
- [#4541](https://github.com/kontourai/station/pull/4541) fix(browser): recover failed reads and preserve Device selection and capture controls
- [#6376](https://github.com/kontourai/station/pull/6376) fix(attention): show one failure per chat and the provider’s reset time
- [#6419](https://github.com/kontourai/station/pull/6419) fix(ui): separate row actions, simplify skill imports and enforce phone layout checks
- [#6411](https://github.com/kontourai/station/pull/6411) fix(sdk): identify the initial turn for a published peer revision

## 2026-12-15

Nightly for Android `0.2.0-nightly.20261215` · Nightly npm package `0.13.0-nightly.20261215.49472946007`

[`d9282b7`](https://github.com/kontourai/station/commit/d9282b789d307dd931064a397a64403c9ae559d7)

### Features

- [#6453](https://github.com/kontourai/station/pull/6453) feat(chat): confirm reviewed Buzz replies and prevent replay across restarts
- [#6450](https://github.com/kontourai/station/pull/6450) feat(sdk): support signed Task Plan reviews between headless clients
- [#6446](https://github.com/kontourai/station/pull/6446) feat(plugins): deliver approved tools to external engines through Station
- [#6442](https://github.com/kontourai/station/pull/6442) feat(release): sign the host’s minimum desktop client protocol
- [#6436](https://github.com/kontourai/station/pull/6436) feat(desktop): build a remote Station client without Node or the server
- [#6422](https://github.com/kontourai/station/pull/6422) feat(pull-requests): coordinate agent waits and open failed CI first on desktop and mobile
- [#6410](https://github.com/kontourai/station/pull/6410) feat(rooms): inspect the Agent behind a published answer

### Fixes

- [#6432](https://github.com/kontourai/station/pull/6432) fix(server): stop config watcher subscriptions accumulating during home writes
- [#6429](https://github.com/kontourai/station/pull/6429) fix(docs): validate generated pages before reporting stale reviews
- [#6358](https://github.com/kontourai/station/pull/6358) fix(sharing): simplify invitations and align guest and Device controls

## 2026-12-14

Nightly for Android `0.2.0-nightly.20261214.1` · Nightly npm package `0.13.0-nightly.20261214.49335635062`

[`c03067e`](https://github.com/kontourai/station/commit/c03067ec646a3d5f9ef327d739623c86d5f905d0)

### Features

- [#6427](https://github.com/kontourai/station/pull/6427) feat(ui): guide live visual skill questions and let users add draft references
- [#6425](https://github.com/kontourai/station/pull/6425) feat(server): mirror Project rooms and safely continue work on paired Stations
- [#6413](https://github.com/kontourai/station/pull/6413) feat(sharing): review the Project audience before publishing a Task
- [#6391](https://github.com/kontourai/station/pull/6391) feat(settings): set up local accounts and see available sign-in methods in one place
- [#6428](https://github.com/kontourai/station/pull/6428) feat(devices): show Device lab usage by Project and account
- [#6402](https://github.com/kontourai/station/pull/6402) feat(rooms): turn a reviewed Agent answer into a Task proposal
- [#6412](https://github.com/kontourai/station/pull/6412) feat(learning): review lesson wording, source revision and audience before proposing
- [#6337](https://github.com/kontourai/station/pull/6337) feat(sharing): invite teammates from a private Task and bring them back to permitted work
- [#6320](https://github.com/kontourai/station/pull/6320) feat(knowledge): search scoped sources, connect live folders and resume standing routines

### Fixes

- [#6388](https://github.com/kontourai/station/pull/6388) fix(chat): distinguish static PNG previews from interactive HTML replies
- [#6426](https://github.com/kontourai/station/pull/6426) fix(docs): validate guide examples and preview names and expose review gaps
- [#6342](https://github.com/kontourai/station/pull/6342) fix: report provider and Codex rule coverage accurately (UI refresh closeout)
- [#6361](https://github.com/kontourai/station/pull/6361) fix(ui): open empty chat panes on New chat and improve the first Task message
- [#4541](https://github.com/kontourai/station/pull/4541) fix(browser): recover failed reads and preserve Device selection and capture controls
- [#6376](https://github.com/kontourai/station/pull/6376) fix(attention): show one failure per chat and the provider’s reset time
- [#6419](https://github.com/kontourai/station/pull/6419) fix(ui): separate row actions, simplify skill imports and enforce phone layout checks
- [#6411](https://github.com/kontourai/station/pull/6411) fix(sdk): identify the initial turn for a published peer revision
