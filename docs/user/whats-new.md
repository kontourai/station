# What's new

Nightly publications record what changed since the previous ship on that channel. This page is generated from the [deploy ledger](https://github.com/kontourai/station/blob/main/docs/reference/deploy-ledger.md). It lists up to 8 of the newest slices that carry a changelog. One slice covers every channel that shipped the same commit with the same feature and fix lines. The ledger keeps the gate result, the workflow run, and every older row.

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

## 2026-12-14

Nightly desktop `0.2.0-nightly.20261214` · Nightly for Android `0.2.0-nightly.20261214` · Nightly npm package `0.13.0-nightly.20261214.49242641970`

[`b0c5401`](https://github.com/kontourai/station/commit/b0c5401ca91252b6f93580a72f6ab02303dd6dc8)

### Features

- [#6367](https://github.com/kontourai/station/pull/6367) feat(chat): resume and review a conversation in Work
- [#6350](https://github.com/kontourai/station/pull/6350) feat(server): coordinate room writers, idle restarts and remote Station checks
- [#6420](https://github.com/kontourai/station/pull/6420) feat(devices): guide local setup, reserve fresh devices and clarify session controls
- [#6390](https://github.com/kontourai/station/pull/6390) feat(tasks): show what each remote runner verified and when

### Fixes

- [#6345](https://github.com/kontourai/station/pull/6345) fix(ui): complete Settings overview and permissions (UI refresh closeout)
- [#6336](https://github.com/kontourai/station/pull/6336) fix(chat): preserve Fast mode and effort on replies (UI refresh closeout)
- [#6374](https://github.com/kontourai/station/pull/6374) fix(connect): clear the approval number when Stop waiting overlaps a poll
- [#6365](https://github.com/kontourai/station/pull/6365) fix(home): show when a provider can already start the first chat
- [#4548](https://github.com/kontourai/station/pull/4548) fix: isolate personal Home draft returns and verify palette navigation
- [#6407](https://github.com/kontourai/station/pull/6407) fix(worktrees): scope kept worktree lists and reuse Git scans

## 2026-12-13

Nightly desktop `0.2.0-nightly.20261213.1` · Nightly for Android `0.2.0-nightly.20261213.1` · Nightly npm package `0.13.0-nightly.20261213.49147044846`

[`8af5326`](https://github.com/kontourai/station/commit/8af5326b68cc7a6dc0dcc04918a501755fe6a3c7)

### Features

- [#6368](https://github.com/kontourai/station/pull/6368) feat(inbox): sync personal chat snoozes and wake on requests or failures
- [#6406](https://github.com/kontourai/station/pull/6406) feat(tasks): verify kept GitHub merges through Flow Agents
- [#5977](https://github.com/kontourai/station/pull/5977) feat(security): add HMAC-chained security audit log, live posture, and shell chain segmentation (Slice 2)
- [#6359](https://github.com/kontourai/station/pull/6359) feat(delegation): let a bound operator request a paired task at an exact commit
- [#6280](https://github.com/kontourai/station/pull/6280) feat(ui): choose a Project chat workspace (UI refresh closeout)

### Fixes

- [#6356](https://github.com/kontourai/station/pull/6356) fix(ui): refine Command bar results (UI refresh closeout)
- [#6288](https://github.com/kontourai/station/pull/6288) fix(chats): wrap titles and show the recorded Station
- [#6409](https://github.com/kontourai/station/pull/6409) fix(automation): retire triage questions when a budget cut leaves no next step
- [#6330](https://github.com/kontourai/station/pull/6330) fix(chat): clarify transcript outcomes and estimates (UI refresh closeout)
- [#6393](https://github.com/kontourai/station/pull/6393) fix(memory): use Corpus Store next.7 for Windows private roots
- [#6386](https://github.com/kontourai/station/pull/6386) fix(auth): complete browser sign-in through Station’s web proxy
- [#6381](https://github.com/kontourai/station/pull/6381) fix(auth): keep local sign-in available when an optional issuer stalls
- [#6379](https://github.com/kontourai/station/pull/6379) fix(codex): clear pending approvals when a bound tool call ends
- [#6378](https://github.com/kontourai/station/pull/6378) fix(tasks): keep delivered room answers from blocking later replies
- [#6334](https://github.com/kontourai/station/pull/6334) fix(ui): polish phone Chats and approvals (UI refresh closeout)
- [#6329](https://github.com/kontourai/station/pull/6329) fix(desktop): close the visible chat tab with Command-W (UI refresh closeout)
- [#6343](https://github.com/kontourai/station/pull/6343) fix(ui): simplify setup, Settings, chat recovery and touch controls across Station
- [#6360](https://github.com/kontourai/station/pull/6360) fix(ui): share package dialog ownership (UI refresh closeout)
- [#6355](https://github.com/kontourai/station/pull/6355) fix(ui): polish Registry and Chats recovery (UI refresh closeout)
- [#6351](https://github.com/kontourai/station/pull/6351) fix(ui): unify work status glyphs and copy (UI refresh closeout)
- [#6369](https://github.com/kontourai/station/pull/6369) fix(sharing): reuse answer links and recheck access on same-tab reopen
- [#6363](https://github.com/kontourai/station/pull/6363) fix(ci): restore the scheduled backlog audit after label drift
- [#6352](https://github.com/kontourai/station/pull/6352) fix(chat): close displaced Claude notice turns (UI refresh closeout)
- [#6347](https://github.com/kontourai/station/pull/6347) fix(agents): reject unsupported approval shapes before writing overrides
- [#6335](https://github.com/kontourai/station/pull/6335) fix(chat): preserve patch comment status across handoffs (UI refresh closeout)

## 2026-12-13

Nightly desktop `0.2.0-nightly.20261213` · Nightly for Android `0.2.0-nightly.20261213` · Nightly npm package `0.13.0-nightly.20261213.49060830276`

[`cbef60f`](https://github.com/kontourai/station/commit/cbef60fd7f8a740c9dbedfd23502a04cfc3884ab)

### Features

- [#6340](https://github.com/kontourai/station/pull/6340) feat(mcp): scope project activity and public catalog reads to OAuth grants
- [#6310](https://github.com/kontourai/station/pull/6310) feat(fleet): separate task access from Station switching and show host storage
- [#6319](https://github.com/kontourai/station/pull/6319) feat(station): manage local servers from the terminal, browser and tray and curate Swagger
- [#6315](https://github.com/kontourai/station/pull/6315) feat(chat): jump to new messages and review changes by file
- [#6311](https://github.com/kontourai/station/pull/6311) feat(settings): find previews by name and enabled status
- [#6302](https://github.com/kontourai/station/pull/6302) feat(ui): add desktop Back and Forward preview

### Fixes

- [#6346](https://github.com/kontourai/station/pull/6346) fix(chat): show Project remote base distance in Details (UI refresh closeout)
- [#6338](https://github.com/kontourai/station/pull/6338) fix(ui): close alert ratchet and Chat workspace copy gaps (UI refresh closeout)
- [#6339](https://github.com/kontourai/station/pull/6339) fix(mcp): accept server addresses and guide sign-in before agent attachment
- [#6333](https://github.com/kontourai/station/pull/6333) fix(ui): complete Monitoring Usage board (UI refresh closeout)
- [#6328](https://github.com/kontourai/station/pull/6328) fix: preserve source size ceilings across function moves (UI refresh closeout)
- [#6258](https://github.com/kontourai/station/pull/6258) fix(ui): hide warnings until the fact changes (UI refresh closeout)
- [#6331](https://github.com/kontourai/station/pull/6331) fix(ui): keep one main landmark during local Station management
- [#6327](https://github.com/kontourai/station/pull/6327) fix(chat): return to the right message and retry incomplete history
- [#6325](https://github.com/kontourai/station/pull/6325) fix(station): keep browser management local and allow offline restart cancellation
- [#6323](https://github.com/kontourai/station/pull/6323) fix(ui): match Station switcher and toolbar text to their accessible names
- [#6321](https://github.com/kontourai/station/pull/6321) fix(sharing): show Project access before inviting someone from a Task
- [#6322](https://github.com/kontourai/station/pull/6322) fix(agents): preserve saved shared models across editor changes
