# First-release design: Projects

Status: agreed design; delivery in progress under [#5386](https://github.com/kontourai/station/issues/5386). GitHub owns live delivery state.

Part of the [first-release design](first-release.md). The numbered changes on each screen are the acceptance criteria for the slices that deliver them. Slice numbers refer to [the execution plan](../plans/first-release-ui.md).

A project becomes one page with Overview, Tasks and Files tabs, and its chats are listed in Chats. Creating one no longer starts with picking a layout, and apps can be added as project views.

## What is wrong today

These observations describe the fresh install reviewed on 2026-11-21. See the [execution plan](../plans/first-release-ui.md) for the changes they prompted.

- Making a project means learning "layout" first. The dialog asks for a Starter layout and offers "Browse all" before any project exists, and a Browse-all choice is not shown in the form. Create and apply-layout are two separate requests, which is why "Retry layout" and "Continue creation" exist.
- A bad Git URL breaks the dialog. The form is replaced by "Operation: <uuid> / Check operation / Try again in a moment", and Retry, Cancel and "Choose another source" are hidden in a ⋯ menu. Nothing validates the URL, and the Create button renders empty while pending.
- "Provider" means the Git host in this dialog, which collides with the new vocabulary. The GitHub picker also shows raw ISO timestamps and a login.
- One project has two homes. The project page has Overview, Room, Tasks, Files and connections, and Settings. The layouts (Coding, Tasks) replace that page entirely. New chat lives only in Coding, and it asks about the wrong project.
- The sidebar row has no menu, only a hover drag handle, and keyboard reorder did nothing. The Room contradicts itself: the sidebar shows #general while the Overview says "The room has not been opened yet".
- Project settings has 14 rail items (20 with previews), with near-duplicates and dead ends. Model, Models and effort, New chats and Agents all set what a new chat uses. Workspace, Chat workspace and Sources overlap. Schedules is blank because its rail item is never filtered. Pull requests tells a git project to add a repository when the repo has no remote. Save models are mixed.
- The same family of things is called Layout, Workspace view, Starter layout, Board, Apps and Pane. Review renders in a column about 140px wide. Session Board is offered on a project with no Builder run, where it opens an empty board. The Flow console has no inbound link.
- Task status contradicts itself: one chat shows as "Delivery unconfirmed" under Needs you and "Done" under Just finished. Share is disabled with no visible reason. Boards are called "Apps", "+" creates an inline "Untitled Board" before you choose anything, and a template opens a full editor before any dashboard.

## Agreed structure

- The sidebar lists Projects (icon, name, attention count, and a menu on hover or right-click). Apps sit below Projects, and project rows never expand into them. Only the project you are in expands, and it shows its views, then its channels. Amended while building: chats are listed on the Chats page and in the dock, not under a project.
- A project is one page with a bar of tabs: Overview, Tasks, app views, Files, a plus, and Settings.
- Overview has a composer scoped to the project (Chat or Task), Waiting on you, In progress, and Recent chats. The aside shows the folder, "New chats start on", and Views.
- A project's chats open in the chat workspace, which keeps the pane rail.
- Tasks is one view that merges today's Tasks section and Tasks layout. Lanes are task status.
- Files holds the folder and repositories, documents and knowledge, and the Library when it graduates.
- Settings has General, Workspace, Chat defaults, Tools and Views, plus Pull requests only with a git remote and People only when the project is shared.
- A task page has one status button, the engine, branch, an attention line, Share with its reason, and tabs for Overview, Chat, Plan and Details.
- A View is a named arrangement inside a project: Tasks and any of your apps added as a view. It replaces Layout, Workspace view and Starter layout. A Pane is one piece inside a view. A Board is only the Board and List presentation of the Tasks view.
- In New Project the Git host is "Clone from GitHub, GitLab or URL", never "provider".

## Before and after

| Task | Today | Agreed |
| --- | --- | --- |
| New project, blank | 3 clicks, 1 decision (+, name, Create) | Same: 3 clicks, 1 decision |
| New project, existing folder | About 6 clicks, about 5 decisions (+, From a repository, Use an existing folder, path, starter, Create) | 4 clicks, 2 decisions (+, A folder, pick suggestion, Create). The name comes from the folder. |
| New project, Git URL | About 9 clicks, 8 to 10 decisions | 5 clicks, 3 decisions (+, Clone from Git, URL, paste, Create). The name comes from the repo. |
| Start a chat in a project | 3 (row, Coding chip, New chat), and it asks about the wrong project | 1 (row, type, Start) |
| See what a project needs from you | Home list, or Project then Tasks section | The sidebar Tasks count (1), or Overview "Waiting on you" |
| Change a project's default model | Row, Settings, Model (plus Models and effort, plus New chats), Save | Row menu, Project settings, Chat defaults, Save. One page, not three. |

## Screens

### `projects-01` New project

On a phone: A bottom sheet. The three source choices stack until one is picked, then compact to icon tiles. Targets are 44px. The foot hint takes its own line above Cancel and Create project. Amended while building: beside the buttons it wrapped to four lines at phone width.

1. **One name field with the icon badge beside it. The separate icon sub-form is gone.** Today an optional emoji opens a whole panel. _(layout; slice 3.1)_
2. **"Where does the work live?" offers three equal choices: Start empty, A folder, Clone from Git.** Today's Blank vs "From a repository" then split again into Git vs folder. The folder case is the common one and sat two levels deep. A client of a remote Station offers Start empty and Clone from Git only, as today; with neither a folder nor clone authority the question is not asked. Amended while building: choosing a folder needs a local Station, and remote folder picking is not specified. _(layout; slice 3.1)_
3. **No Starter layout and no Browse all. Every project opens with Chats and Tasks.** Users met "layout" before they had a project. Backend check: built-in views can exist without a per-project apply. _(layout, backend check first; slice 3.1)_
4. **"More options" holds the description and Runs on.** It already holds them. "Default environment" is renamed to the Home page's "Runs on". _(copy; slice 3.1)_
5. **Create is always labelled "Create project". The foot hint says what opens.** Today the button renders empty while pending. Until slice 3.3 adds the Chats and Tasks tabs, the hint reads "Opens the project's Overview", and slice 3.3 restores "Opens ready to chat, with a Tasks board". Amended while building: a project made in slice 3.1 opens its Overview and has no Chats view or Tasks board until slice 3.3. _(copy; slice 3.1)_

### `projects-02` New project from a folder

On a phone: The source tiles collapse to three icon buttons. Autocomplete is narrowed to the field.

1. **The folder field is the only new input. Autocomplete is kept, with a "Git" tag instead of MATCH or FOLDER.** Autocomplete works well today. _(layout; slice 3.1)_
2. **"Browse…" keeps the folder browser.** The folder browser works well today. _(layout; slice 3.1)_
3. **A detection line reads "Git repository · branch main · 3 uncommitted changes".** It replaces the git-aware "Recommended starter" with a fact the user cares about. The change count is a new git status count from the server and needs a backend check. A folder that is not a Git repository reads "Not a Git repository" (with "· has Git repositories inside" when it holds some), and a path that does not exist reads "That folder doesn't exist on <Station>" under the field. Amended while building: the design specified only the Git line, and the server already answers the other cases. _(server work, backend check first; slice 3.1)_
4. **The name is filled from the folder ("Taken from the folder name until you edit it").** Today's hint "Follows the working directory" shows even on the Blank path, where it means nothing. _(copy; slice 3.1)_
5. **The foot says "Station works in this folder. No files are moved or copied."** It answers the first worry about pointing an app at your code. Amended 2026-12-24: "No files are moved or copied", because Station does copy the chats other tools have in the folder; a switch above the foot says so and turns it off. _(copy; slice 3.1)_

More options for a folder holds the description and Runs on, as in `projects-01`; "How chats use the folder" is set in Project settings › Workspace (`projects-14`). Amended while building: render 02's summary named a setting New Project does not offer.

### `projects-03` New project, clone failed

On a phone: The same sheet, with the source choices compacted to icon tiles and the error block below the URL. It is the longest sheet. Amended while building: render 03-mobile shows the choices stacked, which contradicts `projects-01`; the record wins.

1. **"Clone from: GitHub · GitLab · URL" chips.** Replaces "Choose a repository source" and "Provider". It frees "provider" for model providers. _(copy; slice 3.1)_
2. **A malformed URL is caught before any request ("That doesn't look like a Git URL"; no screen is specified).** Nothing checks the URL today. This is UI only. _(new screen state; slice 3.1)_
3. **A failure stays on the form, attached to the URL, with a plain reason, "Use a folder instead" and "Details".** The operation id lives under Details. Today the form is replaced by "Operation: <uuid>" and polls a 404, and Retry is hidden in a menu. Mapping the 400 error to a plain reason needs a backend check. Amended while building: the clone record does not say why it failed, so the form does not guess. A refusal shows the server's own sentence; a failed clone reads "Station couldn't clone this repository." with the record under Details. _(new screen state, backend check first; slice 3.1)_
4. **The footer says "Nothing was created" and the primary button is "Try again".** Today you cannot tell whether a project exists. _(copy; slice 3.1)_

### `projects-04` New project, creating

On a phone: No separate phone layout is specified. It is the same sheet as New project.

1. **The header names the project and the source.** _(copy; slice 3.2)_
2. **Three steps for Clone from Git: Check the repository, Clone (spinner and elapsed time), Create the project.** Amended while building [#5431](https://github.com/kontourai/station/issues/5431). Built-in views need no per-project apply (slice 3.3), so the fourth step had no work. _(new screen state; slice 3.2)_
3. **"Cancel clone" ends the clone and removes the partial copy.** The Close button is hidden while setup runs (see [#4027](https://github.com/kontourai/station/issues/4027)). _(layout; slice 3.2)_
4. **The hint says "Keep this window open until setup finishes. If it closes early, New project offers to finish the setup next time."** Creation is driven by the browser today, and the saved recovery reopens the dialog. _(copy; slice 3.2)_
5. **Not specified for the first release: "Close this window, Station keeps going."** It needs the server to run the whole sequence (acquire, create, views) as one tracked operation, with the project appearing in the sidebar when done. _(server work, new screen state; slice 3.2)_

### `projects-05` New project, recovery

1. **The same step list, with what succeeded ticked and the one unfinished step explained.** Keeps the recovery panel, which works, but replaces "Saved setup… Starter: Tasks / Check setup / Retry layout" with plain steps. _(copy, layout; slice 3.2)_
2. **Primary "Finish setup", plus "Open project anyway". "Set this aside" stays as a link.** The same actions as today, named for what they do. _(copy; slice 3.2)_
3. **Recovery covers an interrupted clone or a project creation that Station could not confirm.** An interrupted clone leaves no reusable checkout. Reuse for earlier verified checkouts stays in Project settings. _(backend check first; slice 3.2)_

#### Round 1 amendment

On the phone, recovery reads and tabs from **Finish setup** to the secondary
action and then **Set this aside**. The final link has a 44 px touch target.
The interrupted form puts **Try again** before **Use a folder instead**. A
saved clone that is still running shows the same hint and **Cancel clone**
control as a new clone. While cancellation is pending, the button says
**Stopping…**. The dialog then returns to the source form with the confirmed
cancellation notice.

The selected search row uses the shared selection background and an edge.
Its title and supporting text stay legible against that background. A partially
available source has one **Partial** chip above the results. Both search palettes show
named Projects for unscoped results and omit the repeated Project name for
results scoped to one Project. The step list uses the shared status glyphs.
An unconfirmed creation shows a neutral diamond labeled **Not confirmed** and
indents the connection warning with the step detail. The × glyph means
**Didn't finish** where Station knows the step failed.

Round 1 records these six copy decisions.

- The clone finished before it could be stopped. No project was created.
- Station couldn't confirm the clone stopped.
- The original project is no longer available.
- Select project
- Checking saved setup
- No matching work in this project / No matching work on this Station

The follow-up records the matching search titles, scope, widening action and
signed-out message.

- Search project
- All projects
- Search all projects
- Sign in to search Tasks and messages.

### `projects-06` Brand new project

On a phone: The project bar becomes a scrolling tab strip with Settings as a tab. The Add view control is desktop-only. The aside cards stack under the main column.

1. **A project bar: identity and branch, then view tabs Overview, Tasks, app views, Files, a plus, and Settings. Chats lives at `/chats` (owner ruling #5954, amended: the sidebar lists no chats).** One home instead of the project page versus layouts. The toolbar's "Acme Web / Coding ▾" switcher becomes visible tabs. _(layout; slice 3.3)_
2. **The composer is scoped to the project and focused ("What should we do in Docs Site?"), with a Chat or Task switch.** Fixes today's composer asking about another project. Task routes to the existing task-shaping flow. UI only. _(new screen state; slice 3.4)_
3. **"Docs Site is ready": three real next steps. The list goes away after the first chat or task.** Replaces "Add repository" (already added), the unopened Room and the "Open workspace" disclosure. _(layout; slice 3.4)_
4. **The Folder card shows where, the branch, changes, and how chats use the folder.** _(layout; slice 3.4)_
5. **The "New chats start on" card shows engine and model, provider and account, and approvals, with Change.** It makes the default visible, which Home lacks. The default drifts today. _(layout; slice 3.4)_
6. **A "Project created" toast where the landing does not say so.** A Project that opens on its Overview is confirmed by the ready card (item 3), so no toast covers the aside cards' actions there. A Project created from a chat draft or opened on a settings section gets the toast. UI only. Never shown on phone, where it would cover the cards. _(new screen state; slice 3.4)_
7. **In the sidebar, the new project is expanded to its views.** Channels appear after the Room exists, when the project is shared, or when this Station serves the enabled Room coordinator preview. _(layout; slice 3.3)_

### `projects-07` Project overview

On a phone: Single column: the composer first, then the lists, then the aside cards. Dark theme holds with no hard-coded colours except brand tile tints.

1. **"Waiting on you": one approval row with Review.** This graduates the project-overview preview's waiting-on-you grouping. _(layout; slice 3.4)_
2. **"In progress" shows tasks and chats, and each row shows one status.** Fixes the mixed "Delivery unconfirmed" and "Done" rows. _(layout; slice 3.4)_
3. **Recent chats show a "Why it failed" link.** Consistent with the new Home. _(layout; slice 3.4)_
4. **"Changes: 2 files changed".** The operator’s Folder card lists the count when the git status read succeeds. _(server work, backend check first; slice 3.4)_
5. **The Views card links to Add view.** It replaces "Open workspace", then "+ Add layout" or "+ Add pane". _(layout; slice 3.4)_
6. **The sidebar Tasks row carries the attention count.** Today it is a badge on the project row only. _(layout; slice 3.4)_

### `projects-08` Sidebar row menu

On a phone: The drawer is open and the menu is a bottom sheet with 48px rows. Long-press opens it. Move up and Move down reorder the projects on touch.

1. **A hovered row shows a ⋯ button, and right-click opens the same menu.** Every action already exists elsewhere. UI only. _(new screen state; slice 3.5)_
2. **The menu has New chat in project, New task, Rename, Change icon, Project settings, Copy folder path, Move up and down, Archive, and Delete.** The row menu is available to the operator. _(new screen state; slice 3.5)_
3. **The open project expands to Overview and Tasks, followed by its channels and chats.** The Tasks row carries its attention count. Task rooms open from their Tasks. _(layout; slice 3.3)_
4. **Docs Site is collapsed: name only, with the expand chevron on hover.** When no project is open, every row is collapsed. The current project expands automatically. A chevron click expands another row until navigation. _(layout; slice 3.3)_

### `projects-09` Chat workspace, adding a pane

On a phone: Chat is full width. Panes become a chip strip (Chat, Files, Changes, Terminal, +), each opening full screen. The chooser is a bottom sheet (Browser, File preview).

1. **The old Coding layout opens the project-filtered Chats workspace.** The chat workspace keeps the rail (owner ruling #5954). _(copy; slice 3.3)_
2. **The pane rail keeps Files, Changes and Terminal. The plus opens the chooser.** The chooser works well today. _(layout; slice 3.6)_
3. **The Add a pane chooser is a compact list with state on the right (Showing, In rail, Add).** Replaces a two-column grid of colour blocks where every item said "Available". _(layout; slice 3.6)_
4. **The phone and emulator pane is offered when the Device developer loop preview is on. Basis, Trust and Readiness appear with Developer tools. Trust and Readiness also need their own preview. Plugin preview appears by default for projects with a plugin manifest.** The phone pane needs a preview turned on and a connected device host, which most first users lack. "Devices with access" on the Station page means something that signs in to Station, so a link there would mislead. Basis is internal, and Plugin preview applies only in a project that is itself a plugin being developed. _(unclassified; slice 3.6)_
5. **"Diff" is renamed "Changes".** A plain word for the same thing. _(copy; slice 3.6)_

### `projects-10` Tasks view

On a phone: A segmented lane picker with counts, one lane at a time (swipe). The card flags are unchanged.

1. **The lanes are task status: To do, In progress, In review, Done. Blocked, Canceled and Backlog sit on a shelf.** Placement comes from stored status through `taskBoardPlacement`. Stored `triage` reads Backlog. Agent activity and pull request state appear on the card, so a pull request update cannot contradict the Task’s status button. _(layout; slice 3.7)_
2. **"Waiting on you" is a flag on a card, not a lane.** It comes from session attention, so a card is in one lane only. _(layout; slice 3.7)_
3. **"Last message may not have arrived · Check" is the old "Delivery unconfirmed" as a quiet flag.** It no longer competes with status. _(layout; slice 3.7)_
4. **The PR chip reads "PR #12 · Ready to merge" using the provider-derived rung words. It replaces the reference in the footer and is available without a preview.** _(layout; slice 3.7)_
5. **The Board and List switch is kept, and a "Needs you" filter chip is added. Refresh Tasks is removed.** The board refreshes on changes to a Task-bound session and when the window regains focus. _(layout; slice 3.7)_
6. **One Tasks view replaces the Tasks section and the Tasks layout.** Today the same thing exists twice. _(layout; slice 3.7)_

### `projects-11` Add view menu

On a phone: The view tabs scroll. "+" is hidden on phone, and adding views is a desktop task (no phone layout is specified).

1. **"+" on the view tabs opens "Views in Acme Web": Tasks and added app views, then "Add one of your apps" and "Find apps with a project view".** Knowledge Docs and Enterprise are offered. Only eligible apps offer a Project view. The menu omits per-view scope copy. It is the same menu as in Apps. Reordering and hiding views moved to Settings › Views. Today Add Layout offers Session Board, which stays empty without a Builder run, and offers Coding and Tasks as if optional. Review and Session Board are not offered. _(new screen state; slice 3.9)_

### `projects-12` Task page

On a phone: The status button goes full width (44px), with Share and ⋯ beside it. Tabs scroll. The approval card stays first.

1. **One status button ("● In progress ▾") offers only allowed transitions. The line under the title adds the agent state ("Waiting on you") separately.** Done and Canceled have static status chips. Mark done and Cancel ask first. _(layout; slice 3.8)_
2. **On the operator Task page, a disabled Share explains why and offers the available fix.** The reason uses the sharing enablement, access refusal and publication reads. The reason opens next to Share. Member Tasks have no Share control. _(copy; slice 3.8)_

   | Sharing read | What Share offers |
   | --- | --- |
   | Checking | Wait for the reads |
   | Enablement unsupported | Update Station |
   | Enablement unavailable | "Sharing isn't available from here." · **Sharing settings** (`/settings?view=system&highlight=project-sharing`) |
   | Sharing off, direct enablement | Project settings › People |
   | Sharing off, operator sign-in | Sign in through a verified HTTP or HTTPS link |
   | Sharing off, passkey required | Project settings › People |
   | Task publication missing | This Task can't be shared |
   | Publication unavailable | Retry |
   | Publication loaded | Share or revoke sharing |

3. **The pending approval comes first, with Deny, Allow once and the "Allow for this session" menu, as in `chat-14`.** The thing waiting on you is the first thing you should see on the task. _(layout; slice 3.8)_
4. **Goal and Done when come from the Plan. The editable checklist is kept, and "Edit plan" goes to Plan.** _(layout; slice 3.8)_
5. **Activity replaces the empty slots "Blockers: None recorded" and "Ready to review: Nothing kept yet".** Today the task page gives its space to slots that are usually empty. _(layout; slice 3.8)_
6. **Tabs are Overview, Chat, Plan and Details. "Work chats" folds into a "Linked chats" card. "Conversation" is renamed "Chat".** Capability path, supervision, automation runs and preview-gated verification live in Details. _(layout, copy; slice 3.8)_

### `projects-13` Project settings: Chat defaults

On a phone: Navigation pushes: a list of sections, then a detail page with "‹ Settings". Discard and Save are sticky.

1. **The rail has 5 sections always and 2 conditional (Pull requests when a git remote exists, People for a shared Project or a caller who can share it).** Enabled previews appear in a Previews group. Down from 14 items, or 20 with previews. _(layout; slice 3.10)_
2. **Agent sets the project's default agent and says which engine runs it.** Today Model, Models and effort, New chats and Agents are separate sections that all set what a new chat uses. _(layout; slice 3.11)_
3. **Provider and account are read-only for outside engines, with a link to Customize › Engines › Codex.** The account in use is per engine, for the whole Station. Only Station's own engine has a per-project provider, which the notice at the bottom explains. _(copy; slice 3.11)_
4. **Model sets the default model. "Use the last model I picked instead" sets the default to follow your last pick.** _(layout; slice 3.11)_
5. **Approvals sets the default approval mode.** “Use the last mode I picked instead” follows the stored last-used choice. _(layout; slice 3.11)_
6. **"Agents offered" is the allowlist, collapsed to one row.** Today it is a 12-row checklist. _(layout; slice 3.11)_
7. **Unsaved changes with Discard and Save: one draft bar uses the shared write outcome.** Actions such as adding or removing views and archiving apply when confirmed. Today Pull requests auto-saves while the others do not. _(layout; slice 3.11)_
8. **Effort is not shown.** Only preview-gated coordinator and task effort settings exist. _(unclassified; slice 3.11)_

### `projects-14` Project settings: Workspace

1. **Folder: path, Browse, and a git line (branch, remote).** _(layout; slice 3.10)_
2. **"Runs on" is the old "Default environment".** The same thing is called a computer elsewhere in Station. This setting chooses which computer runs the work. _(copy; slice 3.10)_
3. **"How chats use the folder" has three plain options: Station default, the folder directly, or a separate copy per chat.** The Station default option names what that is today. It replaces "Execution environment: Use the Station default (currently: the current checkout)". _(copy; slice 3.10)_
4. **The Files tab holds Folder and repositories, Library, and Knowledge.** Browse files opens the Files pane in Chats. Today the same panel appears twice. _(layout; slice 3.12)_

### `projects-15` Project settings: General

1. **Name and icon, Description, and Instructions for agents.** The Description is display text. The one-line Goal and the Instructions reach new chats and Tasks. Station’s engine receives legacy rules until the operator saves Copy them here or Dismiss. Copy adds those rules to the visible draft. _(layout; slice 3.10)_
2. **Archive and Delete, with the existing Removes and Keeps preview shown inline.** Today's delete preview is honest, so it is kept and shown before the click. _(layout; slice 3.10)_

### `projects-16` Project settings: Views

On a phone: Remove leaves the row, reached by tapping the row. The grip and toggle stay at 44px.

1. **The list is the project's tabs in tab order, and says hidden views stay installed.** Today it is a bare "Coding · coding ×" list with "Add Layout". _(layout; slice 3.9)_
2. **Overview and Files are built-in pages: "Always shown", with no grip and no toggle.** _(layout; slice 3.9)_
3. **Tasks has a drag grip and a Shown or Hidden toggle.** `ProjectConfig.views` stores the order and hidden view slugs. On phone, tap the row for Move up, Move down and Remove when available. The switch keeps a 44px touch target. The per-project hidden flag needs a backend check. _(layout, backend check first; slice 3.9)_
4. **App views say where they come from ("From your app Knowledge Docs · this project only"), with a toggle and Remove.** Remove takes the view out of this project only. The app stays in the sidebar. The per-project hidden flag needs a backend check. _(new screen state, backend check first; slice 3.9)_
5. **"Add one of your apps" opens the same list as the "+" on the project tabs.** _(layout; slice 3.9)_

### `projects-18` Project settings on a phone

On a phone: This screen is phone only.

1. **Project settings on phone is a list: each row is the section with its current value ("Codex · GPT · ask before commands").** Today's phone view is a select-based section picker. Rows that show the current value save a tap. _(layout; slice 3.10)_

## Feature calls

| Feature | Call | Reason |
| --- | --- | --- |
| Project Library | Turn on by default | Moves into the Files tab. It has real server code, an upload service and an agent tool, and its empty state has a way out. It needs more tests first. |
| Project overview tasks and waiting-on-you dot | Turn on by default | Merged. Its next-step grouping and PR chips power the new Overview and the sidebar Tasks count. Its "Overview and notifications" settings stay hidden. |
| Setup recommendations card | Remove | It writes "Brief" into the description, which collides with the real Brief. Dismissal is per browser. |
| Task Review tab | Hide for the first release | It depends on capture sessions and a second preview, and the code-review panel has no tests. Revisit as the detail of the In review lane. |
| Project Brief | Turn on by default | Becomes "Instructions for agents" under General. It is injected into new sessions, but the server also checks the preview, so it needs a server change. |
| Project Memory | Hide for the first release | It overlaps Project knowledge and private memory. It needs the knowledge story first. |
| Models and effort section | Remove | It has a hard-coded engine list and a free-text model box. Effort folds into Chat defaults once it is a real per-model setting. |
| Project Usage | Hide for the first release | Token rollups are real, but cost is unpriced except for Bedrock. Usage belongs in Customize › Providers first. |
| Project coordinator | Hide for the first release | A large subsystem with almost no tests. It lives in #general, which v1 hides. |
| Pause and Archive | Turn on by default | Graduate Archive only and keep Pause hidden. Archive solves sidebar clutter. The preview gates only starting a hold. A held Project's chats refuse turns and its schedules wait with the preview off too, so the held banner, Resume, Unarchive and the Archived toggle always show for a hold that exists. |
| Project Schedules | Hide for the first release | Rows cannot be edited or deleted after creation. Fix the rail item that shows with the preview off, which causes the blank page. Project-scoped automation belongs in Automations with a project filter. |
| Apps library | Remove | Superseded by the Apps destination (Discover, Library and Updates). Apps appear in projects through "+ Add view". |
| Starter layout and Browse all in New Project | Remove | Chats and Tasks are always there. Apps are added later as views from the plus. |
| Recovery panel | Keep | Simplified to a step list. It is honest and survives reload. |
| Folder autocomplete and folder browser | Keep | They work. |
| GitHub and GitLab repo pickers | Simplify | No ISO timestamps or login. Host chips instead of "provider". |
| Room and channels | Keep in the sidebar | `#general` shows once the Room exists, the project is shared, or the coordinator preview is on. |
| Invite people button | Hide for the first release | Hidden with the Room. |
| Coding layout | Replaced by the chat workspace | Old Coding addresses open project-filtered Chats. |
| Tasks section and Tasks layout | Simplify | Merged into one Tasks view. |
| Review layout | Remove | Removed from v1. It renders in a 140px column. Task review status lives in the In review lane. |
| Session Board | Hide for the first release | Only with a Builder run, as now. Drop it from the Add view catalogue. |
| Flow console | Keep its deep-link page | Its address stays for the inbox’s gate items and Inspect, which link there. |
| Panes: Basis, Plugin preview, Trust and Readiness | Hide for the first release | Hidden from the default chooser. They are internal or context-only. |
| Phone and emulator pane | Hide for the first release | It needs a connected device host most first users lack. It also collides with Station › Devices with access. |
| Files and connections, Sources | Keep | Kept as the Files tab and removed from Settings. They were the same panel twice. |
| Project knowledge "Index directory" | Keep | Kept in Files. Fix the count mismatch ("Indexed 4" with a header showing 0). |
| Project search | Keep | Scoped to the project. Today it returned other projects. |
| Pull requests section | Simplify | Shown only with a git remote. With no remote it says "No remote: push this repo to GitHub or GitLab to use pull requests". |
| People and access | Keep | For the operator, shown only when sharing is set up. |
| Task Work chats tab | Simplify | Merged into the Overview "Linked chats" card. Today it is an empty select. |
| "Plugin preview" pane name | Keep | It appears only in a project that is itself a plugin being developed. "Plugin" stays the packaging and developer word. |
| Boards (create flow, templates, Daily brief) | Remove | The [Personal Boards decision](../decisions/personal-boards.md) keeps private Project customization separate from changing shared tabs. |

## New work

| Work | Kind | Note |
| --- | --- | --- |
| New Project three-way source, name from folder or repo | new screen state | Also layout. |
| No starter layout; Chats and Tasks always present | backend check first | New server data, or a default apply on create. Confirm built-in views can exist without a per-project apply. |
| One Create that sequences clone, create, views with a step list | new screen state | Specified as true today: the window must stay open. |
| "Close the window, Station keeps going" | server work | The server runs acquire, create and views as one operation. No screen is specified. Also a new UI state. |
| Git URL pre-check and plain failure reason | backend check first | New UI state plus mapping the server error. Confirm what the 400 body carries. |
| "Start empty": where the empty workspace lives | backend check first | Confirm whether a project can have no folder. The change is copy. |
| Uncommitted change count | server work | New git status count. Needs a backend check. |
| Project bar with view tabs | layout | Medium risk: the layout renderer becomes a child of the project page. |
| Project-scoped composer with Chat or Task | new screen state | Uses the existing create-task and task-shaping flows. |
| Sidebar row menu; children are views | new screen state | UI only. Reorder must work by keyboard. |
| Settings: 5 plus 2 sections, one save model | layout | Also copy. Merges Model, New chats and Agents into Chat defaults. |
| Provider and account read-only for outside engines | copy | Correct today. A per-project account would be new server data and is not proposed. |
| Task lanes by status, attention as a flag | layout | The derivations exist. |
| Share disabled reason | backend check first | Copy plus mapping the refusal cause. Confirm the specific causes. |
| Pane chooser list | layout |  |
| Graduations: Library, Overview, Brief, Archive | layout | Flag flips plus tests. Brief needs its server gate lifted. Library needs tests. |
| Schedules rail leak fix | copy | A tiny logic fix. |
| Chat: "make a project for ~/code/x" | chat tool | New tool that proposes creating a project. Projects are read-only to agents today. The person confirms in the dialog. |
| Chat: "make Codex the default here" | chat tool | New tool that proposes a project update. No project update tool exists. |
| Add view menu (your apps) | layout | A regroup. Project layouts and plugin layouts in projects exist today. |
| Project settings › Views | new screen state | Also layout. The per-project hidden flag needs a backend check. |

## Decisions taken during design

- A per-project provider + account is real only for Station's own engine. For Claude Code and Codex it is shown read-only with a link to Customize › Engines.
- Considered: moving Starter layout into More options. Chosen: removing it, because people met "layout" before they had a project.
- The Review layout is removed for v1 because it renders broken.
- "You can close this window, Station keeps going" was removed from the creating screen because creation is driven by the browser today. Keeping it going after the window closes is listed as new work.
- The phone and emulator pane is hidden for v1. "Device" now means something that signs in to Station, and the pane needs hardware most first users will not have.
- Considered: keeping "Find existing checkouts" in New Project's clone path. Chosen: leaving it in Project settings, because it adds a manual decision to the 3-decision clone path and A folder already reaches a checkout on disk. Slice 3.2 decided recovery does not offer reuse because an interrupted clone leaves nothing reusable.
- The Boards screens were removed. The earlier plan to rename them as apps was superseded by #7155.
- Project settings › Views has its own screen in this record.
