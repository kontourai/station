# Personal Boards

A Personal Board is your dashboard across Projects on one Station. It belongs to
your signed-in identity, so devices connected as that person see the same saved
Board. Its live sections read work you can access; saving a Board does not copy
Tasks, approvals or conversations into it.

## Browse Apps

Enable **Apps library** in **Settings → Advanced → Feature previews**, then
choose **Your apps** in the **Apps** section. On a phone, open the
navigation drawer first. Expand the rail to see **Your apps**. Use
**Discover** to add apps. Turning the preview off closes Apps and removes
**Your apps**. Your Boards and their details stay under **Apps**, and Apps
stays closed when you turn the preview on again.

The Apps launcher searches your personal layouts by name, description, address
and plugin. **Your Boards** lists records without a plugin source; **Plugin
layouts** lists records with a plugin source. Each tile shows the saved icon,
name and description. Open a tile to use its existing Board or Layout tabs.
**Details** edits its name, icon and description without replacing its sections
or panes. Your details draft stays open when the window switches between phone
and desktop layouts. If you leave with unsaved details, **Cancel** keeps the
editor and **Discard** closes it without saving. Closing Apps after a child dialog
returns keyboard focus to its launcher.

To keep a private copy, open **Details → Inspect saved content**. Select
and copy the text in **Saved dashboard** or **Unpublished proposal**. These
read-only JSON fields keep notes, links and filters separate from live results.
A proposal can exist on its own. Opening it here never applies it. Store copies
privately and delete them yourself when you no longer need them.

Station checks your access each time you open the section. If the Layout
changes owners, the Project changes or access is refused, close Details and
check the refreshed library. A missing plugin does not prevent you from
copying an accessible dashboard. You can still use the original
`/boards/<slug>` link while the Board belongs to you.

**Delete** asks for confirmation. If the open Board has unsaved edits, Station
asks whether to discard them before deleting it. Cancel keeps the Board and draft;
confirming the discard deletes the Board and returns the underlying page to Home.
If you go Back while deletion finishes, Station keeps that newer page and closes
the confirmation after the delete succeeds.

**New Board** asks for a name before creation, then opens the existing editor
with the starter choices below. A refused save keeps the form and its error.
After an interrupted create, refresh the library and inspect it before retrying.
The library uses the same signed-in owner and plugin permissions as the sidebar.
It does not install plugins or offer another person's Boards. Turning the
preview off hides the launcher; saved Boards and the existing sidebar actions
remain available.

## Create and edit

Choose **New Board** in the Apps launcher (see Browse Apps above); the command
palette has no entry for it. Rename a Board from its row's **⋯** menu in **Apps** (on a phone, open
the navigation drawer first; on the collapsed rail, expand the sidebar first).
**Apps** has no **+**: **Discover** finds apps to add. Only the Station's
operator can add, update, configure or remove apps. Use the Station computer
or the operator's own paired device with Standard access. If you're signed
in as a member, you can't send a request through **Ask to add** in Discover
or Library yet. Give the operator the app's Git URL directly.

Start with
**Daily brief**, **Project watch**, **Review desk**, or **Start blank**. Project
watch asks you to choose an available Project first.

If the Project list cannot load, choose **Retry Projects**. Retrying keeps your
Board draft and its selected Project filters. If a saved Project is no longer
available, its filter shows **Selected Project unavailable**. Choose another
Project or **All available Projects** to change the filter.

In the sidebar, a failed **Apps** read shows one row with **Retry**. The
collapsed rail shows a warning mark instead; select it to retry. The row
offers no Retry when the failure is a refusal that trying again cannot change
(missing access, for example). If a refresh fails, the Apps already listed
stay in place. Choose **Refresh** if available. When the Station button says
**Offline**, the heading shows the age of saved rows, such as **As of 4:52 PM**.
If **Projects** shows the same time, it appears only once. The list loads
again when Station answers.

Use **Edit Board** to change its name and description, add or remove sections,
and choose half or full width. Under **Sections**, each row previews its
width. Select a title to open its fields. Drag a grip to move a section, tap it and choose a position, or focus it
and use the arrow keys. Live sections can show
Tasks, items that need you, recent Station work, or available Projects. New
attention sections start with the title **Needs you**. You can edit the title.
Task, attention and recent-work sections can filter by Project; list sections have an
item limit. Notes contain your own text. Links accept Station paths and HTTP or
HTTPS addresses.

**Preview** shows the draft with real live data. It does not save it. Choose
**Save Board** when ready, or **Cancel** to retain the existing Board. Leaving
with unsaved edits asks whether to discard them. Narrow panes and phone screens
stack the sections vertically.

Task and attention sections refresh about every ten seconds. Recent work
shares the session list: live stream updates invalidate it, with a 60-second
safety poll even while the stream is connected. Project sections refresh about
every fifteen seconds. Failed reads show Retry rather than an empty success. Attention can
report that an underlying source is unavailable. Links open the owning feature;
review and approve requests there. A Flow gate item links to its run console only
while this device's Flow preview is on. A Board never approves work on your behalf.

## Build through chat

Choose **Build with chat**. Station opens its new-chat picker without a Project
and offers the Board context as a removable draft. Choose Station Assistant
when its runtime is ready and your chat can use Station Control. The chat
uses `list_personal_boards`, `get_personal_board` and
`propose_personal_board` to prepare changes for your review. Use the visual
editor if those tools are unavailable.
For example:

> Make this my morning dashboard: pending decisions, active Tasks across my
> Projects, recent work, and a note reminding me to review the release.

The Agent can list and read Personal Boards, then propose a new dashboard or a
revision. It can use `get_personal_board` to inspect accepted section settings,
check for a stale revision, or validate a candidate before saving a proposal.
It cannot apply that proposal through the authoring tools. An existing
saved Board stays visible until you choose **Review proposal**, inspect the
preview, and choose **Apply Board**. You can edit the proposal before applying
it, or dismiss it. A newly proposed Board is marked **(draft)** in the sidebar.
Proposals appear in an open Board within about five seconds; the sidebar list
refreshes within about ten seconds.

Follow-up requests such as “put recent work first” or “show only this Project’s
Tasks” use the same proposal and review path. If the Board changed since the
Agent read it, Station refuses the stale proposal. Ask the Agent to reread it.

Conversation and Task board faces use separate `board_pin` tools. Those tools
pin cards to that conversation or Task; they do not build the Personal Boards
listed in the sidebar.

## Recover and organize

If another device or chat changes a Board while you are editing, your draft
stays visible and Save is blocked. **Reload current Board** lets you inspect the
new version after confirming whether to discard your draft. A lost save response
may have committed: refresh and inspect the Board before trying again.

The Board’s sidebar menu offers **Rename**, **Open in** a region, **Move to
project…**, and **Delete**. Moving makes it a Project Layout and removes the
personal copy. If an interrupted move leaves two copies and either was edited,
Station retains both and asks you to inspect them; retrying cannot discard the
newer contents. Apply or dismiss a pending proposal before moving; unpublished
content cannot travel into a Project. Saved dashboard sections and existing
Layout tabs render in Main, a docked region, and the destination Project.

With the **Plugin apps** preview on, the menu is an app's menu instead:
**Open**, **Open beside chat**, **Move up** and **Move down**, **Rename** and
**Remove…**. Your own Board keeps **Move to project…**; an installed app offers
**Add to a project as a view…** and **About** instead. Station keeps the order
you choose for you alone, across devices. **Remove…** asks first and offers
**Undo** like **Delete**; removing an installed app's Board leaves the app
installed.

Open **About** to check an installed app’s permissions and setup. If the
app needs a model, choose **Connect a model**. Adding a Project view keeps
your personal entry. The app controls where its records are saved.
For example, [Meeting Notes](https://github.com/kontourai/station/blob/main/docs/guides/plugins.md#kontour-ai) lets you
choose a store before saving the transcript.

After you confirm **Delete**, or choose a Project in **Move to project…**, the
Board leaves the sidebar and a notice offers **Undo**. **⌘Z** on macOS or
**Ctrl+Z** on Windows and Linux also undoes the latest one. Station deletes or
moves the Board only when the notice closes, so Undo leaves the saved Board as
it is, including edits made on another device in the meantime. The notice stays
while you point at it or it has focus. Deleting or moving the open Board returns
to Home; Undo returns to the Board if you are still there. Closing or reloading
the page before the notice closes gives up Undo and finishes the change. If you
switch Station first, the Board is kept. A refused delete or
move is reported with **Try again**, and the Board comes back.

Existing Boards with configured Layout tabs keep those tabs when you add a
dashboard. A plugin pane you added with **Add to my apps** (the **Plugin apps**
preview; see [plugins](https://github.com/kontourai/station/blob/main/docs/guides/plugins.md#let-a-pane-be-an-app-of-its-own))
is a Board with one tab that renders the pane and no Project. It is listed
under **Apps** like any Board and offers no **Build dashboard**, because the
screen is the plugin's. Removing that plugin also removes the app, unless you
renamed it or added tabs. Arbitrary plugin-pane composition still follows the existing Layout
and Workspace Pane contracts; the dashboard editor offers the bounded built-in
sections above. Instance-wide shared Boards are not part of this feature.

## Personal Project layout API

The [personal Project layout contract](https://github.com/kontourai/station/blob/main/docs/reference/contracts.md#personal-project-layouts-2996)
adds API operations for cloning a shared layout, saving it as a personal
template, and opening a template on an accessible Project without changing that
Project. These API operations are separate from the Board editor described
above; their Board UX is tracked in #2997. Project policy can hide a personal
layout without deleting it; its owner can still delete the hidden record through
the API. A subject-bound built-in surface type must already exist in the
Project's shared layouts. Moving a Board into a Project now requires that
Project's owner or admin layout-management permission.
