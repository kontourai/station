# What's new

Nightly publications record what changed since the previous ship on that channel. This page is generated from the [deploy ledger](https://github.com/kontourai/station/blob/main/docs/reference/deploy-ledger.md). It lists up to 8 of the newest slices that carry a changelog. One slice covers every channel that shipped the same commit with the same feature and fix lines. The ledger keeps the gate result, the workflow run, and every older row.

## 2026-12-25

Nightly desktop `0.2.0-nightly.20261224.2`

[`6b1e2de`](https://github.com/kontourai/station/commit/6b1e2de72b4390d07dd4e423e3960857cfda899a)

### Features

- [#7041](https://github.com/kontourai/station/pull/7041) feat(devices): keep a device with the chat that is using it
- [#7020](https://github.com/kontourai/station/pull/7020) feat(changes): commit exactly what was shown, also in a chat's separate copy
- [#6822](https://github.com/kontourai/station/pull/6822) feat(ui): use Station's menu in more forms and set one rule for messages that appear
- [#6976](https://github.com/kontourai/station/pull/6976) feat(chat): say when a chat's model isn't the one you picked
- [#6846](https://github.com/kontourai/station/pull/6846) feat(ui): preview settings and bring checkout actions and CI into Chat Details
- [#6947](https://github.com/kontourai/station/pull/6947) feat(fleet): show how each machine is coping, and share it with consent
- [#6944](https://github.com/kontourai/station/pull/6944) feat(voice): test the microphone apart from transcription
- [#6940](https://github.com/kontourai/station/pull/6940) feat(chat): let a person rename a chat an engine runs
- [#6885](https://github.com/kontourai/station/pull/6885) feat(agents): name maintainers, suspend Agents and save Project teams
- [#6888](https://github.com/kontourai/station/pull/6888) feat(voice): choose where dictation goes and set it up from the microphone
- [#6819](https://github.com/kontourai/station/pull/6819) feat(tasks): run Open Factory Blueprints with local Agents and enforce Project review
- [#6816](https://github.com/kontourai/station/pull/6816) feat(chat): offer an editable follow-up or one-tap send across engines
- [#6823](https://github.com/kontourai/station/pull/6823) feat(chat): keep live reasoning and tool rows steady while a turn streams
- [#6845](https://github.com/kontourai/station/pull/6845) feat(previews): cap offered Feature Previews at 15, one in one out until then

### Fixes

- [#7038](https://github.com/kontourai/station/pull/7038) fix(projects): finish an interrupted New Project at the next start
- [#6986](https://github.com/kontourai/station/pull/6986) fix(settings): never save over an outside edit made at the same moment
- [#7012](https://github.com/kontourai/station/pull/7012) fix: start, open and save without a person's help
- [#7043](https://github.com/kontourai/station/pull/7043) fix(browser): keep every tab in use live, and make dragging work
- [#7011](https://github.com/kontourai/station/pull/7011) fix(server): keep Station answering when many windows open at once
- [#7017](https://github.com/kontourai/station/pull/7017) fix(tasks): keep what is typed in a Task's chat, and settle unanswered messages
- [#7021](https://github.com/kontourai/station/pull/7021) fix(plugins): keep what agents know of their chats when a plugin is updated or removed
- [#7002](https://github.com/kontourai/station/pull/7002) fix(chat): select only the chat a finger holds
- [#7013](https://github.com/kontourai/station/pull/7013) fix(skills): keep unsaved text, and give agents the current skills
- [#7018](https://github.com/kontourai/station/pull/7018) fix(ui): write counts and lists of names as whole sentences
- [#7019](https://github.com/kontourai/station/pull/7019) fix(telemetry): start usage reports with the day after the yes
- [#7009](https://github.com/kontourai/station/pull/7009) fix(coding): show every file of a project, and never open a branch another folder has open
- [#7039](https://github.com/kontourai/station/pull/7039) fix(runtime): start Station when an Agent's provider is out of reach
- [#7028](https://github.com/kontourai/station/pull/7028) fix(chat): keep files as long as their chat
- [#7010](https://github.com/kontourai/station/pull/7010) fix(connections): keep chats on another Station going, and refuse incomplete requests
- [#6997](https://github.com/kontourai/station/pull/6997) fix(ui): open a Project's files, changes and terminal again
- [#7006](https://github.com/kontourai/station/pull/7006) fix(settings): Reset Station settings no longer turns on copying chats from outside your Projects
- [#6988](https://github.com/kontourai/station/pull/6988) fix(ui): keep keyboard focus on a busy button and say how it ended
- [#6999](https://github.com/kontourai/station/pull/6999) fix(rooms): keep the draft and reconnect when access could not be checked
- [#7000](https://github.com/kontourai/station/pull/7000) fix(orchestration): list conversations while a session is streaming
- [#7005](https://github.com/kontourai/station/pull/7005) fix(chat): keep what is typed right after Enter
- [#6991](https://github.com/kontourai/station/pull/6991) fix(chat): say in words that a reply was stopped
- [#6998](https://github.com/kontourai/station/pull/6998) fix(tasks): bring Task plans back after a slow moment, and never show an unread plan as empty
- [#6849](https://github.com/kontourai/station/pull/6849) fix(ui): rework the Coding header, show a chat's Station tools, and steady scenes, calls and notices
- [#6996](https://github.com/kontourai/station/pull/6996) fix(ui): keep loaded parts on screen when another part lost its styles
- [#6993](https://github.com/kontourai/station/pull/6993) fix(chat): keep the chat page and top bar in place over the iPhone keyboard
- [#6995](https://github.com/kontourai/station/pull/6995) fix(room): keep the message box in view above notices and the iPhone keyboard
- [#6978](https://github.com/kontourai/station/pull/6978) fix(windows): run Station's own PowerShell programs with Windows' modules
- [#6994](https://github.com/kontourai/station/pull/6994) fix(storage): release a file lock even when the first attempt fails
- [#6990](https://github.com/kontourai/station/pull/6990) fix(fieldwork-review): follow Station's theme and give reviews room on a phone
- [#6987](https://github.com/kontourai/station/pull/6987) fix(ui): say a turned-off pane is turned off
- [#6989](https://github.com/kontourai/station/pull/6989) fix(ci): publish the server Nightly when no Mac was available
- [#6982](https://github.com/kontourai/station/pull/6982) fix(agents): say why an agent can't take shared requests and what to do
- [#6981](https://github.com/kontourai/station/pull/6981) fix(tools): start Station and apply settings while a tool server is silent
- [#6974](https://github.com/kontourai/station/pull/6974) fix(tasks): name review chats after the Task and show who has a sent comment
- [#6980](https://github.com/kontourai/station/pull/6980) fix(chat): keep the running answer whole when an earlier turn ends late
- [#6975](https://github.com/kontourai/station/pull/6975) fix(deps): show readable Survey and Fieldwork review labels
- [#6977](https://github.com/kontourai/station/pull/6977) fix(ui): bring failed parts back, with their styles, once Station returns
- [#6918](https://github.com/kontourai/station/pull/6918) fix(usage): explain what Detailed sends and keep amounts and receipts readable
- [#6979](https://github.com/kontourai/station/pull/6979) fix(chat): make phone chat selection boxes clear and easy to see
- [#6970](https://github.com/kontourai/station/pull/6970) fix(terminal): keep and scroll back at least 5,000 lines
- [#6971](https://github.com/kontourai/station/pull/6971) fix(chat): let a chat go on after its new engine refused to start
- [#6753](https://github.com/kontourai/station/pull/6753) fix(agents): preserve configuration and recover first chat after provider setup
- [#6972](https://github.com/kontourai/station/pull/6972) fix(deps): update Hono to 4.13.28
- [#6965](https://github.com/kontourai/station/pull/6965) fix(runtime): start Station while an engine or model server is silent
- [#6964](https://github.com/kontourai/station/pull/6964) fix(tasks): say when a Task's lead answers in Chat instead of in the comment
- [#6967](https://github.com/kontourai/station/pull/6967) fix(chat): keep the saved model while its list is unconfirmed
- [#6957](https://github.com/kontourai/station/pull/6957) fix(terminal): keep the newest output when saved history is off
- [#6966](https://github.com/kontourai/station/pull/6966) fix(hooks): let a push keep its place in the heavy-check queue
- [#6960](https://github.com/kontourai/station/pull/6960) fix(memory): send each stored step of a turn to the model once
- [#6963](https://github.com/kontourai/station/pull/6963) fix(knowledge): keep Save unavailable while a save runs and report every failure
- [#6962](https://github.com/kontourai/station/pull/6962) fix(room): fill the page when a room opens during the route slide
- [#6755](https://github.com/kontourai/station/pull/6755) fix(chat): keep the dock from stealing focus from linked automation runs
- [#6779](https://github.com/kontourai/station/pull/6779) fix(chat): keep phone sheet labels clear and explain when to queue
- [#6758](https://github.com/kontourai/station/pull/6758) fix(chat): keep unknown turn outcomes visible across restart
- [#6900](https://github.com/kontourai/station/pull/6900) fix(settings): reread stored settings after a reload and align Project views
- [#6844](https://github.com/kontourai/station/pull/6844) fix(tasks): keep subtask drafts and retries across Task views
- [#6752](https://github.com/kontourai/station/pull/6752) fix(tasks): keep confirmed room progress consistent on Home, Project Tasks and the Task header
- [#6744](https://github.com/kontourai/station/pull/6744) fix(plugins): protect plugin and Skill changes and clarify tool server review
- [#6896](https://github.com/kontourai/station/pull/6896) fix(monitoring): keep desktop search prompt and integration badges readable
- [#6907](https://github.com/kontourai/station/pull/6907) fix(chat): stop inviting messages to unchecked chats and tidy the Project picker
- [#6914](https://github.com/kontourai/station/pull/6914) fix(projects): show each usage price and withhold figures after a failed read
- [#6952](https://github.com/kontourai/station/pull/6952) fix(chat): fold the dock again when Escape closes a New chat that opened it
- [#6948](https://github.com/kontourai/station/pull/6948) fix(ui): keep device controls still while loading and stop Review denying a saved capture
- [#6890](https://github.com/kontourai/station/pull/6890) fix(shell): keep update and offline notices clear of controls and docks
- [#6804](https://github.com/kontourai/station/pull/6804) fix(chat): explain an unfinished response after a stream ends early
- [#6746](https://github.com/kontourai/station/pull/6746) fix(connections): preserve SSH destinations and keep saved Station actions reachable
- [#6904](https://github.com/kontourai/station/pull/6904) fix(coding): recover refused reviews and make Files and Task history dependable
- [#6911](https://github.com/kontourai/station/pull/6911) fix(telemetry): name usage destinations without claiming data is shared
- [#6946](https://github.com/kontourai/station/pull/6946) fix(desktop): say what is wrong with the Station on this computer
- [#6949](https://github.com/kontourai/station/pull/6949) fix(test): declare the local Open Factory engine start and update a browser stub
- [#6898](https://github.com/kontourai/station/pull/6898) fix(knowledge): give library recovery one owner and keep index storage results accurate
- [#6945](https://github.com/kontourai/station/pull/6945) fix(android): follow the theme with the status bar, ease Home's stale strip, keep the folder "i" beside the model, hide the chip scrollbar
- [#6754](https://github.com/kontourai/station/pull/6754) fix(automations): keep actions and run links on the right job and show Project holds
- [#6910](https://github.com/kontourai/station/pull/6910) fix(projects): focus the new Project's message box and keep Task header controls in place
- [#6938](https://github.com/kontourai/station/pull/6938) fix(chat): let a held chat row select on Android and keep a closed chat closed on Back
- [#6941](https://github.com/kontourai/station/pull/6941) fix(fieldwork-review): explain a review saved by a newer Fieldwork
- [#6928](https://github.com/kontourai/station/pull/6928) fix(cli): install the Linux service on Ubuntu 24.04 and newer
- [#6891](https://github.com/kontourai/station/pull/6891) fix(projects): offer New channel only to members who can edit
- [#6934](https://github.com/kontourai/station/pull/6934) fix(ui): keep Android's selection toolbar after a handle drag, and stop a stale dock bar over the chat
- [#6901](https://github.com/kontourai/station/pull/6901) fix(chat): keep the goal editor open after a refused save and Back on the working chat
- [#6742](https://github.com/kontourai/station/pull/6742) fix(evidence): bind Flow decisions to the right Session and readiness run
- [#6933](https://github.com/kontourai/station/pull/6933) fix(deps): update sanitize-html to 2.18.2
- [#6930](https://github.com/kontourai/station/pull/6930) fix(test): repair the checks that keep Main: Qualification red
- [#6847](https://github.com/kontourai/station/pull/6847) fix(ui): fit a failed Apps read in the collapsed sidebar and say why Settings can't load
- [#6734](https://github.com/kontourai/station/pull/6734) fix(notifications): protect snooze and keep replies and recovery actions usable
- [#6931](https://github.com/kontourai/station/pull/6931) fix(chat): never suggest the assistant's own words as your next prompt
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

## 2026-12-25

Nightly for Android `0.2.0-nightly.20261224.2`

[`6b1e2de`](https://github.com/kontourai/station/commit/6b1e2de72b4390d07dd4e423e3960857cfda899a)

### Features

- [#7041](https://github.com/kontourai/station/pull/7041) feat(devices): keep a device with the chat that is using it
- [#7020](https://github.com/kontourai/station/pull/7020) feat(changes): commit exactly what was shown, also in a chat's separate copy

### Fixes

- [#7038](https://github.com/kontourai/station/pull/7038) fix(projects): finish an interrupted New Project at the next start
- [#6986](https://github.com/kontourai/station/pull/6986) fix(settings): never save over an outside edit made at the same moment
- [#7012](https://github.com/kontourai/station/pull/7012) fix: start, open and save without a person's help
- [#7043](https://github.com/kontourai/station/pull/7043) fix(browser): keep every tab in use live, and make dragging work
- [#7011](https://github.com/kontourai/station/pull/7011) fix(server): keep Station answering when many windows open at once
- [#7017](https://github.com/kontourai/station/pull/7017) fix(tasks): keep what is typed in a Task's chat, and settle unanswered messages
- [#7021](https://github.com/kontourai/station/pull/7021) fix(plugins): keep what agents know of their chats when a plugin is updated or removed
- [#7002](https://github.com/kontourai/station/pull/7002) fix(chat): select only the chat a finger holds
- [#7013](https://github.com/kontourai/station/pull/7013) fix(skills): keep unsaved text, and give agents the current skills
- [#7018](https://github.com/kontourai/station/pull/7018) fix(ui): write counts and lists of names as whole sentences
- [#7019](https://github.com/kontourai/station/pull/7019) fix(telemetry): start usage reports with the day after the yes
- [#7009](https://github.com/kontourai/station/pull/7009) fix(coding): show every file of a project, and never open a branch another folder has open
- [#7039](https://github.com/kontourai/station/pull/7039) fix(runtime): start Station when an Agent's provider is out of reach
- [#7028](https://github.com/kontourai/station/pull/7028) fix(chat): keep files as long as their chat
- [#7010](https://github.com/kontourai/station/pull/7010) fix(connections): keep chats on another Station going, and refuse incomplete requests
- [#6997](https://github.com/kontourai/station/pull/6997) fix(ui): open a Project's files, changes and terminal again
- [#7006](https://github.com/kontourai/station/pull/7006) fix(settings): Reset Station settings no longer turns on copying chats from outside your Projects
- [#6988](https://github.com/kontourai/station/pull/6988) fix(ui): keep keyboard focus on a busy button and say how it ended
- [#6999](https://github.com/kontourai/station/pull/6999) fix(rooms): keep the draft and reconnect when access could not be checked
- [#7000](https://github.com/kontourai/station/pull/7000) fix(orchestration): list conversations while a session is streaming
- [#7005](https://github.com/kontourai/station/pull/7005) fix(chat): keep what is typed right after Enter
- [#6991](https://github.com/kontourai/station/pull/6991) fix(chat): say in words that a reply was stopped

## 2026-12-24

Nightly npm package `0.13.0-nightly.20261224.51684638884`

[`6b1e2de`](https://github.com/kontourai/station/commit/6b1e2de72b4390d07dd4e423e3960857cfda899a)

### Features

- [#7041](https://github.com/kontourai/station/pull/7041) feat(devices): keep a device with the chat that is using it
- [#7020](https://github.com/kontourai/station/pull/7020) feat(changes): commit exactly what was shown, also in a chat's separate copy

### Fixes

- [#7038](https://github.com/kontourai/station/pull/7038) fix(projects): finish an interrupted New Project at the next start
- [#6986](https://github.com/kontourai/station/pull/6986) fix(settings): never save over an outside edit made at the same moment
- [#7012](https://github.com/kontourai/station/pull/7012) fix: start, open and save without a person's help
- [#7043](https://github.com/kontourai/station/pull/7043) fix(browser): keep every tab in use live, and make dragging work
- [#7011](https://github.com/kontourai/station/pull/7011) fix(server): keep Station answering when many windows open at once
- [#7017](https://github.com/kontourai/station/pull/7017) fix(tasks): keep what is typed in a Task's chat, and settle unanswered messages
- [#7021](https://github.com/kontourai/station/pull/7021) fix(plugins): keep what agents know of their chats when a plugin is updated or removed
- [#7002](https://github.com/kontourai/station/pull/7002) fix(chat): select only the chat a finger holds
- [#7013](https://github.com/kontourai/station/pull/7013) fix(skills): keep unsaved text, and give agents the current skills

## 2026-12-24

Nightly npm package `0.13.0-nightly.20261224.51638834026`

[`d9037b2`](https://github.com/kontourai/station/commit/d9037b2ad79e33061ecab7dd41045a2feb041d56)

### Fixes

- [#7018](https://github.com/kontourai/station/pull/7018) fix(ui): write counts and lists of names as whole sentences
- [#7019](https://github.com/kontourai/station/pull/7019) fix(telemetry): start usage reports with the day after the yes
- [#7009](https://github.com/kontourai/station/pull/7009) fix(coding): show every file of a project, and never open a branch another folder has open
- [#7039](https://github.com/kontourai/station/pull/7039) fix(runtime): start Station when an Agent's provider is out of reach
- [#7028](https://github.com/kontourai/station/pull/7028) fix(chat): keep files as long as their chat

## 2026-12-24

Nightly npm package `0.13.0-nightly.20261224.51570259614`

[`6e1cb88`](https://github.com/kontourai/station/commit/6e1cb881eef8353ebcd839c78f135443443508f9)

### Fixes

- [#7010](https://github.com/kontourai/station/pull/7010) fix(connections): keep chats on another Station going, and refuse incomplete requests
- [#6997](https://github.com/kontourai/station/pull/6997) fix(ui): open a Project's files, changes and terminal again
- [#7006](https://github.com/kontourai/station/pull/7006) fix(settings): Reset Station settings no longer turns on copying chats from outside your Projects
- [#6988](https://github.com/kontourai/station/pull/6988) fix(ui): keep keyboard focus on a busy button and say how it ended
- [#6999](https://github.com/kontourai/station/pull/6999) fix(rooms): keep the draft and reconnect when access could not be checked
- [#7000](https://github.com/kontourai/station/pull/7000) fix(orchestration): list conversations while a session is streaming
- [#7005](https://github.com/kontourai/station/pull/7005) fix(chat): keep what is typed right after Enter
- [#6991](https://github.com/kontourai/station/pull/6991) fix(chat): say in words that a reply was stopped

## 2026-12-24

Nightly for Android `0.2.0-nightly.20261223.3`

[`f306278`](https://github.com/kontourai/station/commit/f30627821e03c451c6e297438bbc915643e5bca5)

### Features

- [#6822](https://github.com/kontourai/station/pull/6822) feat(ui): use Station's menu in more forms and set one rule for messages that appear
- [#6976](https://github.com/kontourai/station/pull/6976) feat(chat): say when a chat's model isn't the one you picked
- [#6846](https://github.com/kontourai/station/pull/6846) feat(ui): preview settings and bring checkout actions and CI into Chat Details
- [#6947](https://github.com/kontourai/station/pull/6947) feat(fleet): show how each machine is coping, and share it with consent
- [#6944](https://github.com/kontourai/station/pull/6944) feat(voice): test the microphone apart from transcription
- [#6940](https://github.com/kontourai/station/pull/6940) feat(chat): let a person rename a chat an engine runs
- [#6885](https://github.com/kontourai/station/pull/6885) feat(agents): name maintainers, suspend Agents and save Project teams
- [#6888](https://github.com/kontourai/station/pull/6888) feat(voice): choose where dictation goes and set it up from the microphone
- [#6819](https://github.com/kontourai/station/pull/6819) feat(tasks): run Open Factory Blueprints with local Agents and enforce Project review
- [#6816](https://github.com/kontourai/station/pull/6816) feat(chat): offer an editable follow-up or one-tap send across engines
- [#6823](https://github.com/kontourai/station/pull/6823) feat(chat): keep live reasoning and tool rows steady while a turn streams
- [#6845](https://github.com/kontourai/station/pull/6845) feat(previews): cap offered Feature Previews at 15, one in one out until then

### Fixes

- [#6998](https://github.com/kontourai/station/pull/6998) fix(tasks): bring Task plans back after a slow moment, and never show an unread plan as empty
- [#6849](https://github.com/kontourai/station/pull/6849) fix(ui): rework the Coding header, show a chat's Station tools, and steady scenes, calls and notices
- [#6996](https://github.com/kontourai/station/pull/6996) fix(ui): keep loaded parts on screen when another part lost its styles
- [#6993](https://github.com/kontourai/station/pull/6993) fix(chat): keep the chat page and top bar in place over the iPhone keyboard
- [#6995](https://github.com/kontourai/station/pull/6995) fix(room): keep the message box in view above notices and the iPhone keyboard
- [#6978](https://github.com/kontourai/station/pull/6978) fix(windows): run Station's own PowerShell programs with Windows' modules
- [#6994](https://github.com/kontourai/station/pull/6994) fix(storage): release a file lock even when the first attempt fails
- [#6990](https://github.com/kontourai/station/pull/6990) fix(fieldwork-review): follow Station's theme and give reviews room on a phone
- [#6987](https://github.com/kontourai/station/pull/6987) fix(ui): say a turned-off pane is turned off
- [#6989](https://github.com/kontourai/station/pull/6989) fix(ci): publish the server Nightly when no Mac was available
- [#6982](https://github.com/kontourai/station/pull/6982) fix(agents): say why an agent can't take shared requests and what to do
- [#6981](https://github.com/kontourai/station/pull/6981) fix(tools): start Station and apply settings while a tool server is silent
- [#6974](https://github.com/kontourai/station/pull/6974) fix(tasks): name review chats after the Task and show who has a sent comment
- [#6980](https://github.com/kontourai/station/pull/6980) fix(chat): keep the running answer whole when an earlier turn ends late
- [#6975](https://github.com/kontourai/station/pull/6975) fix(deps): show readable Survey and Fieldwork review labels
- [#6977](https://github.com/kontourai/station/pull/6977) fix(ui): bring failed parts back, with their styles, once Station returns
- [#6918](https://github.com/kontourai/station/pull/6918) fix(usage): explain what Detailed sends and keep amounts and receipts readable
- [#6979](https://github.com/kontourai/station/pull/6979) fix(chat): make phone chat selection boxes clear and easy to see
- [#6970](https://github.com/kontourai/station/pull/6970) fix(terminal): keep and scroll back at least 5,000 lines
- [#6971](https://github.com/kontourai/station/pull/6971) fix(chat): let a chat go on after its new engine refused to start
- [#6753](https://github.com/kontourai/station/pull/6753) fix(agents): preserve configuration and recover first chat after provider setup
- [#6972](https://github.com/kontourai/station/pull/6972) fix(deps): update Hono to 4.13.28
- [#6965](https://github.com/kontourai/station/pull/6965) fix(runtime): start Station while an engine or model server is silent
- [#6964](https://github.com/kontourai/station/pull/6964) fix(tasks): say when a Task's lead answers in Chat instead of in the comment
- [#6967](https://github.com/kontourai/station/pull/6967) fix(chat): keep the saved model while its list is unconfirmed
- [#6957](https://github.com/kontourai/station/pull/6957) fix(terminal): keep the newest output when saved history is off
- [#6966](https://github.com/kontourai/station/pull/6966) fix(hooks): let a push keep its place in the heavy-check queue
- [#6960](https://github.com/kontourai/station/pull/6960) fix(memory): send each stored step of a turn to the model once
- [#6963](https://github.com/kontourai/station/pull/6963) fix(knowledge): keep Save unavailable while a save runs and report every failure
- [#6962](https://github.com/kontourai/station/pull/6962) fix(room): fill the page when a room opens during the route slide
- [#6755](https://github.com/kontourai/station/pull/6755) fix(chat): keep the dock from stealing focus from linked automation runs
- [#6779](https://github.com/kontourai/station/pull/6779) fix(chat): keep phone sheet labels clear and explain when to queue
- [#6758](https://github.com/kontourai/station/pull/6758) fix(chat): keep unknown turn outcomes visible across restart
- [#6900](https://github.com/kontourai/station/pull/6900) fix(settings): reread stored settings after a reload and align Project views
- [#6844](https://github.com/kontourai/station/pull/6844) fix(tasks): keep subtask drafts and retries across Task views
- [#6752](https://github.com/kontourai/station/pull/6752) fix(tasks): keep confirmed room progress consistent on Home, Project Tasks and the Task header
- [#6744](https://github.com/kontourai/station/pull/6744) fix(plugins): protect plugin and Skill changes and clarify tool server review
- [#6896](https://github.com/kontourai/station/pull/6896) fix(monitoring): keep desktop search prompt and integration badges readable
- [#6907](https://github.com/kontourai/station/pull/6907) fix(chat): stop inviting messages to unchecked chats and tidy the Project picker
- [#6914](https://github.com/kontourai/station/pull/6914) fix(projects): show each usage price and withhold figures after a failed read
- [#6952](https://github.com/kontourai/station/pull/6952) fix(chat): fold the dock again when Escape closes a New chat that opened it
- [#6948](https://github.com/kontourai/station/pull/6948) fix(ui): keep device controls still while loading and stop Review denying a saved capture
- [#6890](https://github.com/kontourai/station/pull/6890) fix(shell): keep update and offline notices clear of controls and docks
- [#6804](https://github.com/kontourai/station/pull/6804) fix(chat): explain an unfinished response after a stream ends early
- [#6746](https://github.com/kontourai/station/pull/6746) fix(connections): preserve SSH destinations and keep saved Station actions reachable
- [#6904](https://github.com/kontourai/station/pull/6904) fix(coding): recover refused reviews and make Files and Task history dependable
- [#6911](https://github.com/kontourai/station/pull/6911) fix(telemetry): name usage destinations without claiming data is shared
- [#6946](https://github.com/kontourai/station/pull/6946) fix(desktop): say what is wrong with the Station on this computer
- [#6949](https://github.com/kontourai/station/pull/6949) fix(test): declare the local Open Factory engine start and update a browser stub
- [#6898](https://github.com/kontourai/station/pull/6898) fix(knowledge): give library recovery one owner and keep index storage results accurate
- [#6945](https://github.com/kontourai/station/pull/6945) fix(android): follow the theme with the status bar, ease Home's stale strip, keep the folder "i" beside the model, hide the chip scrollbar
- [#6754](https://github.com/kontourai/station/pull/6754) fix(automations): keep actions and run links on the right job and show Project holds
- [#6910](https://github.com/kontourai/station/pull/6910) fix(projects): focus the new Project's message box and keep Task header controls in place
- [#6938](https://github.com/kontourai/station/pull/6938) fix(chat): let a held chat row select on Android and keep a closed chat closed on Back
- [#6941](https://github.com/kontourai/station/pull/6941) fix(fieldwork-review): explain a review saved by a newer Fieldwork
- [#6928](https://github.com/kontourai/station/pull/6928) fix(cli): install the Linux service on Ubuntu 24.04 and newer
- [#6891](https://github.com/kontourai/station/pull/6891) fix(projects): offer New channel only to members who can edit
- [#6934](https://github.com/kontourai/station/pull/6934) fix(ui): keep Android's selection toolbar after a handle drag, and stop a stale dock bar over the chat
- [#6901](https://github.com/kontourai/station/pull/6901) fix(chat): keep the goal editor open after a refused save and Back on the working chat
- [#6742](https://github.com/kontourai/station/pull/6742) fix(evidence): bind Flow decisions to the right Session and readiness run
- [#6933](https://github.com/kontourai/station/pull/6933) fix(deps): update sanitize-html to 2.18.2
- [#6930](https://github.com/kontourai/station/pull/6930) fix(test): repair the checks that keep Main: Qualification red
- [#6847](https://github.com/kontourai/station/pull/6847) fix(ui): fit a failed Apps read in the collapsed sidebar and say why Settings can't load
- [#6734](https://github.com/kontourai/station/pull/6734) fix(notifications): protect snooze and keep replies and recovery actions usable
- [#6931](https://github.com/kontourai/station/pull/6931) fix(chat): never suggest the assistant's own words as your next prompt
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

## 2026-12-23

Nightly npm package `0.13.0-nightly.20261223.51464121655`

[`f306278`](https://github.com/kontourai/station/commit/f30627821e03c451c6e297438bbc915643e5bca5)

### Features

- [#6822](https://github.com/kontourai/station/pull/6822) feat(ui): use Station's menu in more forms and set one rule for messages that appear

### Fixes

- [#6998](https://github.com/kontourai/station/pull/6998) fix(tasks): bring Task plans back after a slow moment, and never show an unread plan as empty
- [#6849](https://github.com/kontourai/station/pull/6849) fix(ui): rework the Coding header, show a chat's Station tools, and steady scenes, calls and notices
- [#6996](https://github.com/kontourai/station/pull/6996) fix(ui): keep loaded parts on screen when another part lost its styles
- [#6993](https://github.com/kontourai/station/pull/6993) fix(chat): keep the chat page and top bar in place over the iPhone keyboard
- [#6995](https://github.com/kontourai/station/pull/6995) fix(room): keep the message box in view above notices and the iPhone keyboard
- [#6978](https://github.com/kontourai/station/pull/6978) fix(windows): run Station's own PowerShell programs with Windows' modules
- [#6994](https://github.com/kontourai/station/pull/6994) fix(storage): release a file lock even when the first attempt fails
- [#6990](https://github.com/kontourai/station/pull/6990) fix(fieldwork-review): follow Station's theme and give reviews room on a phone
- [#6987](https://github.com/kontourai/station/pull/6987) fix(ui): say a turned-off pane is turned off
- [#6989](https://github.com/kontourai/station/pull/6989) fix(ci): publish the server Nightly when no Mac was available

## 2026-12-23

Nightly npm package `0.13.0-nightly.20261223.51403784955`

[`3fef22e`](https://github.com/kontourai/station/commit/3fef22e0808f2de9fc6040c399e19ed91ab80d03)

### Features

- [#6976](https://github.com/kontourai/station/pull/6976) feat(chat): say when a chat's model isn't the one you picked
- [#6846](https://github.com/kontourai/station/pull/6846) feat(ui): preview settings and bring checkout actions and CI into Chat Details
- [#6947](https://github.com/kontourai/station/pull/6947) feat(fleet): show how each machine is coping, and share it with consent

### Fixes

- [#6982](https://github.com/kontourai/station/pull/6982) fix(agents): say why an agent can't take shared requests and what to do
- [#6981](https://github.com/kontourai/station/pull/6981) fix(tools): start Station and apply settings while a tool server is silent
- [#6974](https://github.com/kontourai/station/pull/6974) fix(tasks): name review chats after the Task and show who has a sent comment
- [#6980](https://github.com/kontourai/station/pull/6980) fix(chat): keep the running answer whole when an earlier turn ends late
- [#6975](https://github.com/kontourai/station/pull/6975) fix(deps): show readable Survey and Fieldwork review labels
- [#6977](https://github.com/kontourai/station/pull/6977) fix(ui): bring failed parts back, with their styles, once Station returns
- [#6918](https://github.com/kontourai/station/pull/6918) fix(usage): explain what Detailed sends and keep amounts and receipts readable
- [#6979](https://github.com/kontourai/station/pull/6979) fix(chat): make phone chat selection boxes clear and easy to see
- [#6970](https://github.com/kontourai/station/pull/6970) fix(terminal): keep and scroll back at least 5,000 lines
- [#6971](https://github.com/kontourai/station/pull/6971) fix(chat): let a chat go on after its new engine refused to start
