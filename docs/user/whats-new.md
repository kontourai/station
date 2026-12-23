# What's new

Nightly publications record what changed since the previous ship on that channel. This page is generated from the [deploy ledger](https://github.com/kontourai/station/blob/main/docs/reference/deploy-ledger.md). It lists up to 8 of the newest slices that carry a changelog. One slice covers every channel that shipped the same commit with the same feature and fix lines. The ledger keeps the gate result, the workflow run, and every older row.

## 2026-12-22

Nightly npm package `0.13.0-nightly.20261222.51186375134`

[`af981b9`](https://github.com/kontourai/station/commit/af981b9186527945fae1c459e2da42a43ad75bee)

### Features

- [#6819](https://github.com/kontourai/station/pull/6819) feat(tasks): run Open Factory Blueprints with local Agents and enforce Project review

### Fixes

- [#6813](https://github.com/kontourai/station/pull/6813) fix(ios): raise the keyboard after a native Cite (private WebKit hook)
- [#6925](https://github.com/kontourai/station/pull/6925) fix(deps): resolve the December 22 dependency advisories
- [#6923](https://github.com/kontourai/station/pull/6923) fix(ui): keep an open overflow menu in place when its rows change
- [#6781](https://github.com/kontourai/station/pull/6781) fix: simplify mobile chat and recover provider setup after install
- [#6929](https://github.com/kontourai/station/pull/6929) fix(settings): separate the Permissions cards and correct two stale browser tests
- [#6905](https://github.com/kontourai/station/pull/6905) fix(chat): open changed files beside the chat and return phone Back to it
- [#6894](https://github.com/kontourai/station/pull/6894) fix(review): apply bulk decisions only to the changes you confirmed
- [#6909](https://github.com/kontourai/station/pull/6909) fix(plugins): finish activating a plugin when a setting changes meanwhile
- [#6892](https://github.com/kontourai/station/pull/6892) fix(projects): keep phone settings fields and draft actions clear of each other and the dock
- [#6852](https://github.com/kontourai/station/pull/6852) fix(settings): keep the Computer access switch's state word beside it on phones
- [#6735](https://github.com/kontourai/station/pull/6735) fix(identity): recover from browser revocation and preserve passkey decisions
- [#6765](https://github.com/kontourai/station/pull/6765) fix(ui): keep phone account actions visible and named beside pane titles
- [#6893](https://github.com/kontourai/station/pull/6893) fix(ui): make field hint text readable and drop unused startup styles
- [#6922](https://github.com/kontourai/station/pull/6922) fix(ci): repair the Blacksmith migration and add one switch back to GitHub
- [#6889](https://github.com/kontourai/station/pull/6889) fix(ui): explain how to open File Preview and Basis when a source is needed
- [#6812](https://github.com/kontourai/station/pull/6812) fix(knowledge): show the matching line and enlarge phone file selection

## 2026-12-22

Nightly npm package `0.13.0-nightly.20261222.51120196131`

[`ea3adc4`](https://github.com/kontourai/station/commit/ea3adc4675343b33105e024f102ed57bc4127c65)

### Features

- [#6816](https://github.com/kontourai/station/pull/6816) feat(chat): offer an editable follow-up or one-tap send across engines
- [#6823](https://github.com/kontourai/station/pull/6823) feat(chat): keep live reasoning and tool rows steady while a turn streams
- [#6845](https://github.com/kontourai/station/pull/6845) feat(previews): cap offered Feature Previews at 15, one in one out until then

### Fixes

- [#6884](https://github.com/kontourai/station/pull/6884) fix(notifications): preserve lock-screen privacy when changing alerts
- [#6792](https://github.com/kontourai/station/pull/6792) fix(projects): keep phone Task controls readable and restore focus after Delete
- [#6887](https://github.com/kontourai/station/pull/6887) fix(approvals): wrap long titles and size the identity disclosure
- [#6886](https://github.com/kontourai/station/pull/6886) fix(knowledge): simplify source details and keep import recovery instructions visible
- [#6784](https://github.com/kontourai/station/pull/6784) fix(chat): stop logging cancelled conversation reads as server failures
- [#6809](https://github.com/kontourai/station/pull/6809) fix(tasks): show current run availability and keep worktree branches readable
- [#6853](https://github.com/kontourai/station/pull/6853) fix(ui): show reported costs and distinguish missing usage in Chat inventory
- [#6881](https://github.com/kontourai/station/pull/6881) fix(usage): keep totals on empty receipt pages and clarify missing coverage
- [#6793](https://github.com/kontourai/station/pull/6793) fix(settings): validate delegation grants and explain Autopilot limits
- [#6740](https://github.com/kontourai/station/pull/6740) fix(sharing): preserve guest replies, recover room presence and clarify revocation
- [#6827](https://github.com/kontourai/station/pull/6827) fix(fleet): make connections actionable and allow authorized replies to delegated tasks
- [#6850](https://github.com/kontourai/station/pull/6850) fix(deps): use patched parse5 8.1.1 for Bearing
- [#6817](https://github.com/kontourai/station/pull/6817) fix(chat): preserve saved prompts through storage failures and tab changes
- [#6794](https://github.com/kontourai/station/pull/6794) fix(orchestration): preserve queue keys and distinguish disconnects and busy restores
- [#6843](https://github.com/kontourai/station/pull/6843) fix(ci): allow a bounded cold Windows guard compile during setup
- [#6776](https://github.com/kontourai/station/pull/6776) fix(voice): make Manage speech services easier to tap
- [#6848](https://github.com/kontourai/station/pull/6848) fix(chat): make Usage readable and preserve small reported costs
- [#6805](https://github.com/kontourai/station/pull/6805) fix(chat): keep search and scope readable in narrow Chats columns
- [#6764](https://github.com/kontourai/station/pull/6764) fix(projects): finish deletion when Library cleanup fails
- [#6761](https://github.com/kontourai/station/pull/6761) fix(chat): save the last edit before switching conversations
- [#6815](https://github.com/kontourai/station/pull/6815) fix(projects): recover missing Task checkouts safely on Windows
- [#6810](https://github.com/kontourai/station/pull/6810) fix(chat): keep Cite after an iOS handle drag, keep the toolbar up with the keyboard, and keep table cells apart
- [#6745](https://github.com/kontourai/station/pull/6745) fix(ui): preserve Project pane selection and Work Board edits across workspace changes
- [#6751](https://github.com/kontourai/station/pull/6751) fix(coding): protect unresolved merges and keep checkout review accurate
- [#6766](https://github.com/kontourai/station/pull/6766) fix(runtime): publish the matching durable cancellation after Stop closes the relay
- [#6783](https://github.com/kontourai/station/pull/6783) fix(chat): restore access to running tasks and Station Agent cache details

## 2026-12-22

Nightly desktop `0.2.0-nightly.20261222` · Nightly for Android `0.2.0-nightly.20261222`

[`eec52f1`](https://github.com/kontourai/station/commit/eec52f174ce7e2ef6e4eadf3b3b6acec9e6407c0)

### Features

- [#6788](https://github.com/kontourai/station/pull/6788) feat(computer): add operator-approved Computer access through Cua Driver

### Fixes

- [#6775](https://github.com/kontourai/station/pull/6775) fix(usage): preserve saved views across tabs and guard unsaved Insights edits
- [#6821](https://github.com/kontourai/station/pull/6821) fix(ui): move pull-to-refresh to the top of Home and soften the gesture
- [#6748](https://github.com/kontourai/station/pull/6748) fix(knowledge): preserve drafts, deduplicate memory decisions and withdraw stale access
- [#6785](https://github.com/kontourai/station/pull/6785) fix(mobile): lead the sample with the conversation and keep controls clear of system bars
- [#6777](https://github.com/kontourai/station/pull/6777) fix(projects): count retained Tasks by slug and ID before deletion
- [#6769](https://github.com/kontourai/station/pull/6769) fix(projects): keep settings panel anchors unique and focus the labelled heading
- [#6780](https://github.com/kontourai/station/pull/6780) fix(settings): show confirmed usage sharing choices and retry status in place

## 2026-12-22

Nightly npm package `0.13.0-nightly.20261222.50948579470`

[`eec52f1`](https://github.com/kontourai/station/commit/eec52f174ce7e2ef6e4eadf3b3b6acec9e6407c0)

### Fixes

- [#6775](https://github.com/kontourai/station/pull/6775) fix(usage): preserve saved views across tabs and guard unsaved Insights edits
- [#6821](https://github.com/kontourai/station/pull/6821) fix(ui): move pull-to-refresh to the top of Home and soften the gesture
- [#6748](https://github.com/kontourai/station/pull/6748) fix(knowledge): preserve drafts, deduplicate memory decisions and withdraw stale access

## 2026-12-21

Nightly npm package `0.13.0-nightly.20261221.50880611351`

[`63d6405`](https://github.com/kontourai/station/commit/63d6405436ff695dbbf1cd6006fbf0bddc84e0fb)

### Features

- [#6788](https://github.com/kontourai/station/pull/6788) feat(computer): add operator-approved Computer access through Cua Driver

### Fixes

- [#6785](https://github.com/kontourai/station/pull/6785) fix(mobile): lead the sample with the conversation and keep controls clear of system bars
- [#6777](https://github.com/kontourai/station/pull/6777) fix(projects): count retained Tasks by slug and ID before deletion
- [#6769](https://github.com/kontourai/station/pull/6769) fix(projects): keep settings panel anchors unique and focus the labelled heading
- [#6780](https://github.com/kontourai/station/pull/6780) fix(settings): show confirmed usage sharing choices and retry status in place

## 2026-12-21

Nightly desktop `0.2.0-nightly.20261221.1` · Nightly for Android `0.2.0-nightly.20261221.1` · Nightly npm package `0.13.0-nightly.20261221.50772375716`

[`9be4dd4`](https://github.com/kontourai/station/commit/9be4dd43a69d2cdc2e53f7982546a229518f55a0)

### Features

- [#6796](https://github.com/kontourai/station/pull/6796) feat(desktop): use the pinned local listener for native reads and plugin assets
- [#6795](https://github.com/kontourai/station/pull/6795) feat(scripts): allow a bounded seed deadline for busy server scenarios

## 2026-12-21

Nightly desktop `0.2.0-nightly.20261221` · Nightly for Android `0.2.0-nightly.20261221` · Nightly npm package `0.13.0-nightly.20261221.50715898295`

[`0512e95`](https://github.com/kontourai/station/commit/0512e9553f49b619eb4b748ff83474a7556904f8)

### Features

- [#6782](https://github.com/kontourai/station/pull/6782) feat(chat): show Claude's summarized thinking and word OpenCode's execute

### Fixes

- [#6789](https://github.com/kontourai/station/pull/6789) fix(chat): show a cited passage once and raise the keyboard after Cite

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
