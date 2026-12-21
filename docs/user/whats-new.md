# What's new

Nightly publications record what changed since the previous ship on that channel. This page is generated from the [deploy ledger](https://github.com/kontourai/station/blob/main/docs/reference/deploy-ledger.md). It lists up to 8 of the newest slices that carry a changelog. One slice covers every channel that shipped the same commit with the same feature and fix lines. The ledger keeps the gate result, the workflow run, and every older row.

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
