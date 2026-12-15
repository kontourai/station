# What's new

Nightly publications record what changed since the previous ship on that channel. This page is generated from the [deploy ledger](https://github.com/kontourai/station/blob/main/docs/reference/deploy-ledger.md). It lists up to 8 of the newest slices that carry a changelog. One slice covers every channel that shipped the same commit with the same feature and fix lines. The ledger keeps the gate result, the workflow run, and every older row.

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

## 2026-12-12

Nightly desktop `0.2.0-nightly.20261212` · Nightly for Android `0.2.0-nightly.20261212`

[`1b81b48`](https://github.com/kontourai/station/commit/1b81b48aac6e1345c50cc96451157ce030dbea62)

### Features

- [#6297](https://github.com/kontourai/station/pull/6297) feat(tasks): retain verified revisions for prepared remote work
- [#6300](https://github.com/kontourai/station/pull/6300) feat(previews): graduate Continue after restart, Visual skills and Inbox Task questions
- [#6296](https://github.com/kontourai/station/pull/6296) feat(tasks): show retained remote delegation attempts
- [#6299](https://github.com/kontourai/station/pull/6299) feat(session-control): say when a waited-on Session is blocked on a person
- [#6295](https://github.com/kontourai/station/pull/6295) feat(previews): require a lifecycle record and review date for every Feature Preview
- [#6104](https://github.com/kontourai/station/pull/6104) feat(ui): first-release Agents, Skills and tool servers, and Automations (Phase 5 part 2)
- [#6254](https://github.com/kontourai/station/pull/6254) feat(orchestration): recover peer delegation after restart
- [#6262](https://github.com/kontourai/station/pull/6262) feat(chat): attach turn patch line comments (UI refresh closeout)
- [#6261](https://github.com/kontourai/station/pull/6261) feat(chat): customizable reply signature (UI refresh closeout)
- [#6156](https://github.com/kontourai/station/pull/6156) feat(plugins): add Ops Cockpit reference plugin and SDK work-lane projections
- [#6155](https://github.com/kontourai/station/pull/6155) feat(plugins): wire consented channel adapters, trigger/template discovery, and knowledge boundary

### Fixes

- [#6308](https://github.com/kontourai/station/pull/6308) fix(tasks): confirm delivered room answers after a lost receipt
- [#6298](https://github.com/kontourai/station/pull/6298) fix(ui): keep Station switching available during recovery
- [#6309](https://github.com/kontourai/station/pull/6309) fix(chat): retry a failed read marker when the pane is reopened
- [#6290](https://github.com/kontourai/station/pull/6290) fix(chat): keep reconnect fallback in the composer status area
- [#6272](https://github.com/kontourai/station/pull/6272) fix(ui): enforce sentence case in Station copy (UI refresh closeout)
- [#6275](https://github.com/kontourai/station/pull/6275) fix(ui): keep the desktop New Chat location in view (UI refresh closeout)
- [#6283](https://github.com/kontourai/station/pull/6283) fix(ui): close Usage presentation gaps (UI refresh closeout)
- [#6282](https://github.com/kontourai/station/pull/6282) fix(ui): unify work status and header copy (UI refresh closeout)
- [#6291](https://github.com/kontourai/station/pull/6291) fix(delegation): apply the parallel-writer policy to conversations agents start
- [#6277](https://github.com/kontourai/station/pull/6277) fix(chat): fill out Details and Setup (UI refresh closeout)
- [#6278](https://github.com/kontourai/station/pull/6278) fix(ci): don't charge first-paint assets that start early only some of the time
- [#6268](https://github.com/kontourai/station/pull/6268) fix(e2e): preserve cold Home starts and palette queries
- [#6274](https://github.com/kontourai/station/pull/6274) fix(devices): refresh Android helper dependencies and discovery
- [#6266](https://github.com/kontourai/station/pull/6266) fix(e2e): skip occupied Station ports on macOS
- [#6221](https://github.com/kontourai/station/pull/6221) fix(chat): repair Claude task notices (UI refresh closeout)
- [#6267](https://github.com/kontourai/station/pull/6267) fix(e2e): recover missing Activity replies and honor Room rate limits
- [#6222](https://github.com/kontourai/station/pull/6222) fix(ui): one Agent & model name, ungated, with a copy ratchet (UI refresh 3.1) (UI refresh closeout)
- [#6230](https://github.com/kontourai/station/pull/6230) fix(ui): close Settings overview and Permissions gaps (UI refresh closeout)
- [#6219](https://github.com/kontourai/station/pull/6219) fix(ui): close chip, alert and text size gaps (UI refresh closeout)
- [#6220](https://github.com/kontourai/station/pull/6220) fix(orchestration): preserve unconfirmed peer delegation attempts
- [#6256](https://github.com/kontourai/station/pull/6256) fix(chat): link delegation results and report capped subagent replies (UI refresh closeout)
- [#6259](https://github.com/kontourai/station/pull/6259) fix(chat): restore compact mobile drafts while reading
- [#6253](https://github.com/kontourai/station/pull/6253) fix(chat): keep live update retries running after reader errors
- [#6250](https://github.com/kontourai/station/pull/6250) fix(e2e): land Task, custody, and browser follow-ups
- [#6224](https://github.com/kontourai/station/pull/6224) fix(agents): report missing Ollama capabilities (UI refresh closeout)
- [#6223](https://github.com/kontourai/station/pull/6223) fix(pairing): close pairing and deduplicate device status (UI refresh closeout)
- [#6218](https://github.com/kontourai/station/pull/6218) fix(chat): open tool groups inline (UI refresh closeout)
- [#6159](https://github.com/kontourai/station/pull/6159) fix(chat): refine the Chat workspace preview
- [#6217](https://github.com/kontourai/station/pull/6217) fix(boards): keep Board names when moving into Projects
- [#6158](https://github.com/kontourai/station/pull/6158) fix(e2e): preserve focus in cold Settings and chat journeys
