# Getting Started

Run Station on your computer and connect an agent such as Claude Code or Codex.
This guide covers installation, your first chat and Project, connecting a phone,
and keeping Station updated. To share a Project with someone, read the
[sharing setup and current limits](https://github.com/kontourai/station/blob/main/docs/guides/deployment-authentication.md).

## Quickstart

This walkthrough goes from a fresh install to a Task you can answer from your
phone. Follow it as the Station owner. If someone invited you to a Project,
open their invitation to see the work they shared. Your Inbox shows mentions
of you in your Projects.

### 1. Install and open Station

[Install Nightly](#install-nightly) on the computer that will run Station.
Open the app or the single-use sign-in link the installer prints.

If the desktop app shows **Welcome to Station**, choose where to work.

- **Set up on this computer** downloads and verifies Station after you
  confirm. You need an internet connection for this step. Save your work
  before choosing **Restart Station**. If you choose **Later**, you can
  still use **Connect a Station** to pair with another computer. Reopen
  the app when you're ready to start your local Station. It runs while
  the app is open and stops when you quit.
- **Connect to a Station** uses an address, sign-in link or pairing code.
- **Skip for now** leaves the app open without installing a local Station.
  To return, choose **Set up on this computer** in the tray or under
  **Settings → General**. If Settings opens on Overview, look under
  **Your Stations**.

This screen is available in desktop builds with the local setup preview.
To change **Local setup preview on this device**, open setup from Settings
or the tray. You can also choose **Manage Station → Stations you can open**
from the Station menu and select **Set up on this computer**.

If Station already runs on this computer as a background service, for
example one you installed with the CLI, the app can use it instead. This
needs **Private connection for the Station app** turned on in that
Station's **Settings → Advanced → Host options** (see
[Private connection for the Station app](settings.md#private-connection-for-the-station-app)). The first screen then
offers **Use the Station already running on this computer** in place of
**Set up on this computer**. Choosing it connects without an address or code,
and the app appears under that Station's devices, where you can remove it.
**Manage Stations → Connect a Station** offers the same choice later. The
app offers a running Station only when it can confirm that the Station's
process is the one that registered and that it holds this Station's identity
key. Otherwise it shows why, such as a Station that stopped or is too old,
and connects to nothing. Terminals, voice and file uploads work over this
connection. Voice there is speech only, without Station tools, as it is
for the desktop app's own local Station.

### 2. Connect an agent

On Home, Station lists the coding engines it found on this computer. Choose
**Add** beside one you are signed in to, or **Connect something else** to see
every engine. To run Station’s own agent on a local or hosted model, open
**Customize → Providers** and choose **Add provider**. Startup can register
supported CLIs and their default Agents; check their readiness before starting
work. The [Connections guide](https://github.com/kontourai/station/blob/main/docs/guides/connections.md#add-an-engine)
lists the engines Station knows by name, and [Supported engines](engines.md)
describes each one. For an existing Codex account, follow
[First chat with Codex](#first-chat-with-codex).

### 3. Ask something small

Type a request such as “Give me three questions to check before I review a
documentation change. Use no tools.” Choose **Start** to open a direct chat,
then read the answer. If an approval or question appears, inspect it before
responding. To inspect the recorded inputs, open the answer’s **⋯** menu and
choose **About this answer**.

### 4. Open a Project and create a Task

Choose **New Project** on Home. Pick **A folder** to use one already on the
computer, or **Clone from Git** for a repository. Open the Project and choose
**New Task**, describe the idea and choose **Start**. The agent proposes a
title, a goal and a checklist; choose **Create Task** on the proposal, then
**Open Task**.
[Start Your First Task](#start-your-first-task) explains what creating a Task
does, and what it leaves to you.

### 5. Ask an agent inside the Task

Open **Chat** in the Task. Choose **Ask an agent**, pick the Agent
you want to do the work and write your request. Agents that can't answer now
come last in the list, with the reason.
Choose **Preview brief** to see the saved text the request will include.
If it changes before you send, choose **Use updated brief** or **Leave out brief**.
Send the request. The Task moves from **To do** to **In progress**. If the Agent
needs approval, review it on the Task’s **Overview** or in **Inbox**. Return to
**Chat** to read the answer or reply in the same thread. **Chats** on
**Overview** lists the conversations attached to the Task.

Agents asked in Tasks share the Project's folder, so only one of them works in
it at a time. If another agent is busy there, Station names its Task, sends
nothing and keeps your text. Send again when that agent has finished.

### 6. Answer from your phone

Open the Station menu (the Station name at the top of the computer’s window)
and choose **Connect a device**. It shows a QR code, the app it opens (for
example **Opens Station Nightly**), and a pairing code. Scan the QR code with
the phone’s Camera app: the Station app opens and asks you to confirm. Without
the app, open the address shown under the code in the phone’s browser and type
the code there. When the computer has no address a phone can reach, the dialog
says so instead of showing a code; [Connect your phone](#connect-your-phone)
has the address options. Open the Task on the phone, write a reply and send
it; the room on the computer shows it.

### How a turn works

```text
Write a request and choose Start or Send
                    ↓
The selected Agent runs one turn in a Session
                    ↓
It may ask you a question or request approval
                    ↓
Station shows the answer, stop, or failure
```

A follow-up can add another turn to the same Session. See the
[visual walkthroughs](https://github.com/kontourai/station/blob/main/docs/learn/walkthroughs.md)
for Gallery captures of the interface. The
[Learn Station atlas](https://github.com/kontourai/station/blob/main/docs/learn/README.md)
explains how the parts fit together.

## First chat with Codex

If Codex is installed and signed in on this computer, you can use that account
without adding a model API key:

1. Start Station using one of the paths below. For a source checkout, follow
   the [README commands](https://github.com/kontourai/station/blob/main/README.md#run-from-source-macos-linux) and open
   the single-use sign-in link printed by `./station start`.
2. Open **Customize** (the sparkle icon at the bottom of the sidebar) →
   **Engines** → **Codex**. Confirm the account is signed in.
   **Check connection** sends a short message using your model allowance.
3. An empty Home guides you through choosing an agent and optionally adding
   files. **View available agents** opens the agent list; **Set up an agent
   engine** opens **Customize → Engines** when no agent is runnable. On Home, open the Agent/model control beside **Start**. Choose
   **Agent**, then **Codex**, write a request, and choose **Start**. You can start without a Project. The detected Codex Agent is
   enough; creating a custom Agent is optional.
4. Choose **New Project** on Home. **Start empty** makes an empty folder called
   like the Project in **Station**, a folder in your home folder. The line under
   **Name** shows where it goes, and **Change** picks another place. Choose
   **A folder** to use one already on the Station host: Station fills the name
   from the folder and says when it is a Git repository, on which branch and how
   many changes are uncommitted. Choose **Clone from Git** to clone a repository:
   pick **URL** to paste an HTTPS or SSH URL, or **GitHub** or **GitLab** to
   browse with a signed-in account on the Station host. Station suggests a name
   until you edit it. If the Station host has no Git, New Project says so first.
   Choose **Create project** and watch the clone progress.
   **Cancel clone** stops the clone and cleans up the partial checkout. If setup
   is interrupted, reopen **New project** and choose **Finish setup**. Station
   rechecks the clone before creation and retains its source and exact commit.
   For a folder or a clone, **Copy chats from other tools** says that Station
   copies the full text of chats you have there with Claude Code, Codex and
   other tools. Turn it off before you create the Project to keep them out.
   The new Project opens with its message box ready to type in. Add documents
   or connected tools in **Files**. See
   [repository setup and recovery](https://github.com/kontourai/station/blob/main/docs/guides/connections.md#start-a-project-from-a-repository)
   and [document import](https://github.com/kontourai/station/blob/main/docs/guides/knowledge.md#import-documents-from-your-computer).
   From a chat draft, open its Project picker and choose **Create project**.
   Enter a name for a blank Project or choose what to start with. Station
   selects the created Project and keeps the draft ready to send.
5. To talk to the built-in **Station Assistant** using the same Codex account,
   open **Settings → General → Built-in agent engine → Change…**, choose
   **Codex**, choose **Use this engine**, then **Save**. Open the Agent/model control beside **Start** or **Send**. Under **Agent**,
   select **Station Assistant**. Ask it to list your projects to exercise a read-only
   Station tool as well as chat.

For a customized Codex Agent, open **Customize → Agents → New agent → Use a
connected engine**, enter a name, select **Codex**, and choose its model and Project.
In **Tools**, choose **Station** to add read-only controls; expand the row to
inspect the selection. Save with **Create agent**, then choose it in a new chat.
Codex receives your instructions with the first message in each new chat, at
the same priority as that message. (An Agent that has Station controls also gets Station's own guidance on using them in that first message, unless its **Station instructions** switch on the Tools tab is off.) You can edit or clear them before saving. See the [Agents guide](https://github.com/kontourai/station/blob/main/docs/guides/agent-configuration.md#mcp-tool-configuration)
for tool selection and approval details.

To browse a Project folder, open the Project’s **Files** tab and choose
**Browse files**. The list opens beside the page, or full screen on a phone.
**Add a pane**, then **Files** does the same. If its row says **In rail**,
select it to show the existing pane. If the folder is missing, choose **Select
workspace**, set **Workspace → Folder** in Project settings, then choose
**Save**. Select a file to preview it. If the preview replaces the tree,
choose **Up to Files** to return to the selected file. On a phone, **Back**
leaves the docked file browser. If the tree stays visible, you can hide the
preview alongside it.

If the folder has no history yet, **Changes** offers **Track changes**. The card
says how many files are saved and what stays out: files that often hold secrets,
such as `.env` or a private key, very large files, and what your `.gitignore`
names. One press saves exactly that and shows what your agents change from then
on. If the folder looks different by then, the card shows it again first. A
password in an ordinary file isn't recognized and is saved too.

Station keeps the history in this folder. If you sync or share the folder,
you also sync or share its history. An upload includes the first snapshot.
Until you save another commit, **Stop tracking** moves the history to a dated
folder named `.station-history-…` and leaves your files in place.

If the computer has no Git, **Changes** offers **Install Git** and goes on by
itself once it is there. It says beforehand what else is downloaded or accepted.
It never asks for your computer's password: the system's own window does, or you
run the command yourself.

If the computer has no GitHub tool (`gh`), the list of your GitHub repositories
offers **Set up GitHub**. Station fetches GitHub's own tool for itself, then you
sign in. If you have the tool already or install it later, Station uses yours.
To sign out, open **Customize → Engines** and look under **Tools on** your computer.

With the copy Station fetched, Station itself can clone and push. Agents can't use
that sign-in in their own commands, such as a `git push` of theirs over HTTPS. If
they should, install [GitHub's tool](https://cli.github.com/) yourself and sign in
once more.

Use **Changes** to inspect a Git diff and **Terminal** for a shell. Open
either from **Files → Add a pane** or the dock’s pane chooser. In a Coding
layout on a phone, the picker at the start of the header lists its panes.

Check that the Agent can both answer a question about a file and run a
Station tool before you rely on it for work.

To commit from **Changes**, tick the files you want, write a message, then
choose **Commit**. The list holds everything that differs from the last commit,
staged or not. A new file that may hold a secret starts unticked. A file you
untick stays unticked until you reload the page. If the folder changed after the
list was shown, nothing is committed and the new list appears.

For [Jujutsu](https://github.com/jj-vcs/jj) workspaces, Station shows **jj**
in the branch selector. When jj shares a checkout with Git, **Changes** shows
the Git diff. In a standalone jj workspace, open **Terminal** and run
`jj status` or `jj diff` to review your work. Station can recognize the
workspace even if the jj command is unavailable.

Use jj to commit, switch and push, or ask an agent. Start chats in the folder
itself. A separate Git copy would leave out the jj workspace.

If Terminal loses its connection, it keeps its output visible and offers
**Reconnect terminal**. Commands typed while disconnected are not sent or
replayed. Reconnecting can reattach a retained shell; restarting Station may
end that process and open a new shell with the same tab identity. On a phone,
the terminal also offers **Ctrl+C**, **Tab**, and command-history arrows.

New installations start without importing conversations outside your Projects.
To include those later, turn on **Conversations outside projects** in Settings.
Existing installations retain their choice and previously imported history. **Reset
Station settings** turns this off.

## Inspect what a chat used

Open **Details** from the chat header (or press ⌘I) and expand **Work**. A chat
that runs on another Station keeps its work there, and Work says so. Pick a group,
then **View details** on an item to read the authored message, attachment
metadata, or recorded tool result. **Recorded origin** identifies the Session,
turn and event. **Open session** opens the surrounding work.

Under **Produced**, open the file’s actions and choose **Open**. If the folder
still has the delivered version, Station can open it beside the chat. If the
file changed, moved or disappeared, the window offers the copy kept with the
chat and **Download**. Download web pages to view them. If no copy is
available, the window explains what happened. For a declared pull or merge
request, choose **Inspect output**. An assessed answer’s **Basis** chip opens
Work scoped to that answer.

To see how much of the model's context window a chat has used, read the meter
beside Send under the message box, or choose **⋯** then **Usage** in the
phone chat header, which names the share used. Either opens the chat's
**Usage** view.

## MCP app previews in chat

In Station's web client, a completed MCP call can show its declared app directly
below the tool row. No layout pin is needed. The integration must still be
connected and permit rendering, and its current tool definition must declare a
UI resource. Station's own inventory and Basis Apps use shipped resources and
can mount when Codex owns the default Agent without a Station-engine connection.
Inventory App data publication is currently unavailable; frame mounting does not
change that limitation.
The result itself needs only the standard MCP content envelope. Reloading and
opening the saved conversation mounts its retained preview again; Station does
not call the tool or start a disconnected third-party server to display it.

App membership is cached for five minutes. New declarations may wait for a
stale query to refetch on mount or focus; reload to refresh the catalog. Read-only
paired devices may discover and view previews.

The Codex adapter preserves complete MCP results with canonical server/tool
identity. Claude-provider MCP calls cannot mount: their output is summarized to
text and their flattened names lack unambiguous server identity. ACP and managed
engines have not been qualified. Ordinary calls keep their rows and batching.
Sample and offline views outside the connected workspace keep ordinary rows
without app lookup. Unknown or disconnected integrations add no app card. Result UI metadata alone
cannot mount an app or authorize a resource read.

The preview follows your theme and labels interactions as unavailable. App tool
calls, resource reads, messages and links are refused in transcript previews.
Fullscreen and model-context notes are not supported there yet. Native shells
continue to refuse scripted MCP frames; use the web client for these previews.
See the [host design](https://github.com/kontourai/station/blob/main/docs/design/mcp-ui-host.md#transcript-previews) for the
capability boundary and remaining work.

## Connect your phone

Your computer runs Station and the agents. Your phone connects to it to read
replies, continue chats, and review work. Start on your computer:

1. Install and launch Station there using the options below.
2. Open the Station menu (the Station name at the top of the computer’s
   window) and choose **Connect a device**. Station opens straight to a QR
   code and a pairing code on a reachable HTTPS address, and lists any other
   HTTPS addresses to switch to. Under the QR code it says which phone app the
   code opens (**Opens Station** or **Opens Station Nightly**); **Change**
   picks the other one. A Nightly computer, and a browser on a Nightly
   Station, start on Station Nightly. **Station menu → Manage Station →
   Devices with access → Connect** opens the same screen.
   Any of your own paired devices with full access can do this. If your
   organization's policy allows only this computer to connect, these are
   turned off and say so.
3. On the phone, scan the QR code with the **Camera** app and tap the Station
   link it shows. The Station app opens and asks you to confirm. A new phone's
   welcome screen explains these steps first, then offers **Enter a pairing
   code**: type the code and the Station address shown under the QR code.
   Station's own scanner (**Scan a QR code**) and **Find nearby Stations** are
   below it. Keep the computer running.
4. The phone says what it may do on the Station. It is listed under **Devices
   with access** on the computer (and in the desktop tray), where **Remove**
   ends its access.

Every device you approve is yours unless you say otherwise. A phone that
signed in through Tailscale with a sign-in that isn't known as yours asks
**Whose device is this?**: **This is my device**, or that person's device.
Their device uses Station as them, with only the Projects they're added to.
Station remembers the answer for that sign-in. This computer's own Tailscale
sign-in asks nothing while nobody else ever used this Station.

After an update, **Needs you** may ask **Is <sign-in> you?**, once for each
Tailscale sign-in that devices, chats or automations came under. **It's me**
makes all of them yours at once. Until you answer you can read those chats but
not write in them. Once Tailscale on this computer has answered, a device under
that sign-in opens none of your Projects until you answer; one with limited
access waits even before that. **Somebody else's** asks once more: Station then
treats that sign-in as another person, its chats leave your list, and its
automations stay but don't run. Nothing is deleted. If somebody else uses this
Station, or somebody connected through Tailscale while Station can't tell which
Tailscale sign-in this computer has, **Devices with access** may also ask about
a device you connected with a code: **This is my device**.

Scanning a pairing code on the phone needs a reachable HTTPS address, such as
the computer's Tailscale HTTPS address, which Station lists first when it is
configured. Both devices still need access to that address. On a personal
Station, a computer without such an address says why instead of asking you
to type one. When Tailscale is installed and signed in on the
computer and the phone, choose **Make reachable on my tailnet**: Station shares
itself on your tailnet on a free HTTPS port, checks the address, and shows the
code. **More options → Stop sharing on my tailnet** undoes it. See
[Connections](https://github.com/kontourai/station/blob/main/docs/guides/connections.md#make-this-station-reachable-from-connect-a-device).

For local network access, turn on **Let nearby devices find this Station** on
the computer (the Station page, under **Devices with access**), then choose
**Find nearby Stations** on the native phone
app (on the welcome screen it is under **More ways to connect**). Discovery is
off by default and shows names and local addresses without
granting access. The desktop app accepts only local connections, so it can
appear nearby only when it has one HTTPS Tailscale address and the **Dynamic
HTTPS routes** setting is on under **Settings → Advanced → Host options**.
Your phone must be on your tailnet to connect to that address. If the computer
says it can't be reached directly, scan its QR code or enter a pairing code. If nothing is found, the phone
lists why: the computer isn't advertising, it only accepts local connections,
the phone is on a different or guest Wi-Fi, or you reach it only over Tailscale,
which local discovery can't see. Select the intended computer, confirm the exact
address and any unencrypted HTTP warning and request access. On the computer,
review the request and type the six digits shown on the phone. Android
versions before Android 14 offer QR and manual address entry instead. Browser
clients do not browse the local network. Choose **Enter Station address** to
type an address when discovery is unavailable or finds nothing.

The Windows and macOS desktop apps can also **Find nearby Stations** when the
selected Station has **Desktop nearby discovery** turned on under
**Settings → Host options**. It is off by default; without it,
the desktop app does not show the option and keeps QR and address entry. After
turning it on, reopen the Stations dialog. On macOS, allow Station when the
system asks for local network access.

If an exchange loses its response or cannot save approved access, Station holds
the attempt instead of sending the one-time proof again. Choose **Connect again** to
send a fresh request; approving it replaces any access the held attempt left
behind, so you don't need to remove anything on the computer first. For a
pairing code, create a new code on the computer.

A new phone shows the connection welcome until you save a real Station.
A saved Station that is offline or needs access keeps its connection recovery
controls instead. In the phone app, choose **look around a sample** to explore
with sample data before connecting. The sample uses local data.

Station's phone apps are not in public app stores yet. Android builds reach
testers in a Google Play internal testing group and iOS builds reach invited
TestFlight testers. Without one of those, open the Station's reachable address
(see below) in your phone's browser. Type or scan the code from your computer,
or choose **No code? Ask for access** to ask someone at the computer to approve
this browser.

A browser opened with the computer's one-time sign-in link can create
invitations and manage the devices with access. Choose Read-only, Standard or
Full device access under **More options** before creating the invitation. When
the phone requests access, review the device and type the six digits shown on
the phone. The same approval applies when you make the Station reachable on
your tailnet. Cancel an unused invitation to prevent it being redeemed.
Removing a device ends access it already received. It also ends what the
device prepared that nobody has used yet: invitations it created, requests it
approved that have not finished pairing, and tokens it made. Devices it
approved stay with their person; remove them separately if they should go
too.

On a personal Station, a paired phone that also opens the same Station
through Tailscale can read your personal chats over either connection.
Choose **Linked history** in History or Station, review the device and
account, then choose **Link history on this device**. **Unlink history**
removes this view and keeps the originals.

From a terminal, run `station-nightly environment offer` on the computer
running Station Nightly, whether the desktop app or `station-nightly start`
started it (or `./station environment offer` from a source checkout). This
prints a single-use invitation with Standard access. Add `--tailscale` to
publish this Station privately on your tailnet so a phone there can reach it;
if another app already uses HTTPS port 443, it picks another port and says
which. Use `--scope=orchestration:read` for read-only access or
`--require-approval` to review the recipient before granting access.

A browser that arrives without an invitation can choose **No code? Ask for
access** (a web page asks only from the Station's own address; from another
address it points you there).
Approve that request in a trusted session or with the displayed command on the
Station host. Bare host-approval commands discover the running Station in the
selected local home before consulting saved Station defaults, so a saved remote
Station does not override that local instance. Use the same home and channel
that started Station; a remote host requires running the command there, such
as over SSH.

The address in that invitation must be reachable from your phone. `localhost`
means the device you are using, so a computer’s localhost address does not reach
it from a physical phone. Use the reachable address shown in the pairing flow;
see [Connections](https://github.com/kontourai/station/blob/main/docs/guides/connections.md)
for remote access. A pairing code grants access; it does not create a network route.

If you have no Station yet, install and open it on your computer using the
options below. The phone's connection manager offers **Scan a QR code**,
**Enter a pairing code** and **Connect a Station** for a Station’s address. Broker route setup is a
separate advanced option. You can start with an ordinary chat; custom Agents,
remote tasks, and layouts are optional.

## Preferences across devices

Open **Settings → General → Your account** and use **New chats (all engines)**
to set your default for engines that support Station approval modes. Set an
engine override on the same page or use **Save as my … default** in the chat’s
approval picker. Check the box, then choose a mode or save the current one.
**My default** marks your saved choice. Saving **Default** clears your override.
Full access requires confirmation. A timed Autopilot grant stays separate.

New chats use the first applicable choice in this order. Chat choice → Agent
default → Project default → your engine override → your all-engines default →
Station default → engine settings. Existing chats and unattended jobs keep their
settings. Device grants and Station policy still control what may execute.

Appearance, chat display, answer delivery, diff preferences and model-picker
choices follow the same signed-in person across devices connected to this
Station. They are saved as you change them, and other clients refresh on focus
or reconnect. If this browser still holds older portable choices your account
lacks, **Import previous preferences** brings them over. **Use
default** removes a personal display choice; choosing **Default** for a
new-chat approval mode returns it to the Agent, Station or engine setting.

While offline, changes wait on this page and are not saved yet. Keep the page
open until saving finishes. If Station's answer gets lost, the row says **Still
saving…** while Station finds out by itself and sends the choice again if it has
to. If another device chose something else in the meantime, that choice stays and
the row says so. A choice that isn't saved says so on its own row, with **Try
again** beside it.

Microphone/output providers, push permission, haptics, keyboard behavior and
shortcuts, screen layout and device access stay on the device. Settings labels
which scope owns a choice. If your Device is not linked to a person, preferences
remain local. Different Stations keep separate account preferences.

The approval chip shows the known mode, including **Full access**, **Auto** or
**Ask**. **Default** means the engine's own settings apply and its active mode
has not been confirmed.
For Codex, inherited settings resolve to a supported mode when the reported approval policy and sandbox match. Otherwise, the picker describes the engine default as your own Codex settings. If you set
none, no command Codex runs uses the network or writes outside the chat's
folder and temporary directories without asking; it may ask before other
writes too. Codex's web search and MCP tools are not commands and are not
covered by this. Open the picker to see the source, the confirmed mode and whether a request takes
effect next turn or requires restarting the session. A Claude chat started in a
chosen mode by someone who may grant full access can switch to full access on
its next turn. A chat left on Claude's own settings, or one that started before
this was available, gets full access on its next turn too: Station relaunches
Claude Code first and resumes the same conversation. A chat that is waiting on
you or still running background work, or one on a Station running as root
outside a sandbox, needs a restart.

If someone else started all or part of a chat, you may be able to read it
as the Station owner but you can't send or approve anything there. You can
still deny a request. Start a new chat to continue the work.

## Read recent conversations offline

In the browser, open **Settings › Privacy & sharing** and turn on **Read chats
without a connection**. It starts off. Then open conversations while connected to save
text from their most recent history read: at most 20 conversations, 10 recent
turns per conversation, 256 KiB per conversation and 2 MiB in total. Copies expire
after 24 hours or a build change. Tools, reasoning, attachments and provider
recovery state are excluded. A running answer is captured after its history is
read again; this is not a continuous backup.

Message text can contain pasted secrets. These local IndexedDB copies have no
additional encryption, and anyone using this browser profile can read them
while offline. Enable this only on a device where that trade-off is acceptable.
Turning the switch off removes the local text; **Clear** below it removes the
copies and leaves the switch on. Signing out,
changing credential authority or account, or switching Station also clears the
copies. A build change also turns saving off with the expired copies, so enable it
again after an update. Reachability failures leave saved copies and the saving
preference intact. If the browser cannot read offline storage, Station hides
the previously displayed copies. Choose **Retry** to read them again without
reconnecting or clearing them.

A browser reload while the Station route is unavailable shows a separate, read-only reader with a **Read-only
copy saved** timestamp. If you lose connectivity in an already open workspace,
open the Station menu at the **Offline** button and choose **Read saved copies**.
**Back to workspace** keeps drafts and the existing outbox available. Reconnecting leaves the reader, verifies live access and uses
server data. Local copies never enter the live transcript or authorize actions.

### When a browser loses access

If someone removes this browser's access, its open Station pages close and ask
you to reconnect. The browser then clears what it saved from that Station:
Project names, cached lists, offline copies and pane layouts. Other Stations and
your own settings stay. If no page was open at the time, this happens the next
time the browser opens that Station.

Text you were typing to a Task or Project room does not come back when you
reconnect. Station leaves it out of sight in that tab, kept for whoever was
signed in, so the next person to sign in there never sees it. Close the tab to
clear it.

A chat draft keeps the words you typed, but anything you had quoted from that
Station — terminal output with its folder, a comment on a change or part of an
answer — is removed when its access is removed. A draft that was only such a
quote goes with it. Files, chats and pull requests you picked into the text
stay, with their paths and titles. The same goes for **Saved drafts**, which also
keep the files you attached.

If Station can't yet say whether this browser still has access, the page shows
**Checking access** and nothing is cleared. When access still holds, the page
comes back as it was. If the check takes more than a few seconds, choose **Try
again**, or **Sign in** on a Station with accounts.

If only your account was signed out, the page shows **Sign in again**. **Sign
in** opens a new tab. Once you are signed in, return to the first tab: the page
and anything you typed are still there.

If someone else signs in to this browser, every open page of that Station
reloads for them, whether or not it was asking for a sign-in. What you were
typing to a Task or Project room stays in its tab for you. If you sign in again
yourself, your other tabs stay as they are.

After one successful web-worker installation on HTTPS or localhost, the app
shell can load offline. An initial visit without any cached shell still needs a
network connection. Only the local text reader bypasses live access verification;
ordinary protected query caches remain quarantined on a cold offline start. A
small identifier-only session index is persisted under the normal 24-hour,
build and authority rules, rather than caching provider recovery state or titles
taken from prompts. Native shells already bundle their app assets; the browser
service-worker cache is not installed there.

## Ways To Run Station Today

Station is open source and under active development. Check the
[release list](https://github.com/kontourai/station/releases) for current
artifacts. Desktop updater channel tags and npm packages are separate from
the signed portable release rings used by the installer below.

| Path | Platforms | Use it when |
| --- | --- | --- |
| Run from source | macOS, Linux | You want the current `main` branch and are comfortable with a Node.js checkout. Follow the [developer guide](https://github.com/kontourai/station/blob/main/docs/guides/development.md#local-runtime). |
| Nightly server install | macOS, Linux, Windows (x64) | You want the newest signed `main` build as a local server you open in a browser. Use the one-line [Nightly install](#install-nightly). |
| Nightly desktop build | macOS (Apple silicon), Windows (x64), Linux (x64) | You want a native app for testing. Download it from the [Nightly desktop pre-release](https://github.com/kontourai/station/releases/tag/nightly-desktop); see [Nightly desktop downloads](#nightly-desktop-downloads). |

From the first Stable release on, [Install Or Upgrade](#install-or-upgrade) is
the one-command install for macOS, Linux and Windows. The remaining sections cover that install and the first-run UI.

## Install Nightly

Nightly is built from `main` and published as signed prebuilt server
archives. On macOS or Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/kontourai/station/main/install.sh | STATION_CHANNEL=nightly sh
```

On Windows, in PowerShell:

```powershell
$env:STATION_CHANNEL = 'nightly'; irm https://raw.githubusercontent.com/kontourai/station/main/install.ps1 | iex
```

`STATION_CHANNEL=nightly` is enough: the installer reads the rolling
[`portable-nightly`](https://github.com/kontourai/station/releases/tag/portable-nightly)
manifest, verifies its Ed25519 signature against the keys pinned in the
script, and checks the size and SHA-256 of the archive it selects for this
host. Nothing unsigned is installed. It needs `curl` and `tar` on macOS and
Linux; with no Node.js 24 on the host it downloads a pinned, digest-checked
Node.js only to verify and extract. Neither a GitHub login nor a build is
needed.

The install lives under `~/.station/installs/nightly`, keeps its data in
`~/.station/instances/nightly`, and owns the `station-nightly` launcher
(`~/.local/bin/station-nightly`, or `station-nightly.cmd` on Windows). Open
the single-use sign-in link printed when it finishes. For later launches on
macOS/Linux, use one command:

```bash
~/.local/bin/station-nightly start
```

On Windows, in PowerShell:

```powershell
& "$env:USERPROFILE\.local\bin\station-nightly.cmd" start
```

The default browser address is `http://localhost:38000`; use the sign-in link when access is requested.
Run the same install command again to upgrade. Replace `start` with
`--version` in the launch command to see the installed build. Set
`STATION_INSTALL_PUBLIC_MANIFEST_URL` to install from a different signed
manifest instead. The Station Nightly desktop app uses the same ports and
data directory; the installer refuses to share them silently (see
[channel identity and coexistence](https://github.com/kontourai/station/blob/main/docs/guides/release-channel-ports.md)).

Each Nightly's own `install.sh` and `install.ps1` are also attached to its
immutable `v<version>` release, next to its archives.

### Nightly desktop downloads

Each Nightly desktop publication also uploads its installers under fixed
names, so these links normally serve the newest published build (each
replacement deletes the old file first, so a download at that moment, or
after a failed upload until the next build, can briefly find nothing):

- macOS (Apple silicon):
  `https://github.com/kontourai/station/releases/download/nightly-desktop/station-nightly-macos-aarch64.dmg`
- Windows (x64):
  `https://github.com/kontourai/station/releases/download/nightly-desktop/station-nightly-windows-x86_64-setup.exe`
- Ubuntu or Debian (x64) uses the [DEB package](https://github.com/kontourai/station/releases/download/nightly-desktop/station-nightly-linux-x86_64.deb).
- Fedora and other RPM distributions (x64) use the [RPM package](https://github.com/kontourai/station/releases/download/nightly-desktop/station-nightly-linux-x86_64.rpm).
- For a portable Linux download (x64), get the [AppImage](https://github.com/kontourai/station/releases/download/nightly-desktop/station-nightly-linux-x86_64.AppImage).
  Make it executable with `chmod +x station-nightly-linux-x86_64.AppImage` and run it.

To update a DEB or RPM installation, install the newer package.
The AppImage uses the signed in-app updater.

The release also carries the same builds under versioned names
(`station-<version>-…`), and versioned downloads of earlier builds; older
ones may be removed once 30 newer builds have been published. Its `SHA256SUMS` lists
the newest build's downloads under both names. Download it next to the
installer and check it, for example
`shasum -a 256 --ignore-missing -c SHA256SUMS` on macOS,
`sha256sum --ignore-missing -c SHA256SUMS` on Linux, or compare
`(Get-FileHash <file>).Hash` on Windows. A mismatch right after a new build
is published means the two files are from different builds; download both
again.

The Windows installer is not publisher-signed yet
([#3591](https://github.com/kontourai/station/issues/3591)). This applies to
the Nightly installer and to the Windows MSI on tagged
[releases](https://github.com/kontourai/station/releases)
(`station-v<version>-windows-x86_64.msi`), whose release records it as
unsigned. When you run the downloaded installer, Microsoft Defender
SmartScreen therefore shows
"Windows protected your PC" with an unknown publisher; choose **More info**,
then **Run anyway**. On Windows 11 with Smart App Control turned on, Windows
can block the unsigned installer with no such option. The app's own updates
are verified with Station's updater signing key.

## Before You Install

The installer needs `curl` and `tar` on macOS and Linux, and nothing beyond
Windows itself on Windows. Station brings its own Node.js 24.x. You need no GitHub
account, no developer tools and no build.

Station runs on macOS and Linux (x64 and arm64) and on Windows (x64). On Linux
it needs glibc, so Alpine is not supported.

## Install Or Upgrade

On macOS or Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/kontourai/station/main/install.sh | sh
```

On Windows, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/kontourai/station/main/install.ps1 | iex
```

This installs the newest Stable release and starts it. The installer reads the
release's signed manifest, checks its signature against the keys inside the
script, and checks the size and SHA-256 of the download. Nothing unsigned is
installed. Until the first Stable release is published, it says so and installs
nothing; it never installs Nightly instead. [Nightly](#install-nightly) is a
separate choice.

If something is missing, such as the network or a download for your computer,
the installer ends with one sentence that says what to do.

Stable installs under `~/.station/installs/stable`, keeps its data in
`~/.station/instances/stable`, and owns the `station` launcher in
`~/.local/bin` (`station.cmd` on Windows). Open `http://localhost:18000` after
the command completes. Run the same command again, or `station upgrade`, to get
the next release.

To install an exact version, put it in front of `sh`:

```bash
curl -fsSL https://raw.githubusercontent.com/kontourai/station/main/install.sh | STATION_VERSION=v0.2.0 sh
```

A later upgrade moves on to newer releases from there. Going back to an older
version also needs `STATION_INSTALL_ALLOW_ROLLBACK=1`.

Stable and Nightly are the supported channels. The installer refuses the
retired `STATION_CHANNEL=beta` and `STATION_CHANNEL=preview` values. To try a
release candidate, use `STATION_VERSION=vX.Y.Z-rc.N`; it installs as Stable with
the base version. See the
[release-candidate procedure](https://github.com/kontourai/station/blob/main/docs/guides/release-rings.md#publish-a-release-candidate)
and the [archive install guide](https://github.com/kontourai/station/blob/main/docs/guides/release-channel-ports.md#prebuilt-archives)
for upgrades and service limits.

### Stable desktop downloads

From the first Stable release on, these links always serve the newest one:

- macOS, Apple silicon:
  `https://github.com/kontourai/station/releases/download/stable-desktop/station-macos-aarch64.dmg`
- macOS, Intel:
  `https://github.com/kontourai/station/releases/download/stable-desktop/station-macos-x86_64.dmg`
- Windows (x64):
  `https://github.com/kontourai/station/releases/download/stable-desktop/station-windows-x86_64.msi`
- Ubuntu or Debian (x64):
  `https://github.com/kontourai/station/releases/download/stable-desktop/station-linux-x86_64.deb`
- Fedora and other RPM distributions (x64):
  `https://github.com/kontourai/station/releases/download/stable-desktop/station-linux-x86_64.rpm`
- Other Linux (x64), AppImage:
  `https://github.com/kontourai/station/releases/download/stable-desktop/station-linux-x86_64.AppImage`

`SHA256SUMS` on the same release lists all of them.

## Choose A Provider Or Engine

Two kinds of connection can power an agent. A **Provider** is a local
or hosted model service that Station's own engine runs inference on. An
**Engine** is an installed agent CLI, or a custom engine you connected, that
runs its own agent loop.

1. Open **Customize**.
2. Under **Providers** choose a detected service or **Add provider**;
   under **Engines** choose a detected engine or **Add engine**. On first
   run, Home lists the engines Station found, and a found engine that is not
   connected shows **Add**. Nothing is connected until you choose it; **Add**
   connects the Engine and creates its External agent in one action.
3. Follow its setup action until it reports **Ready**.

For OpenAI's model service, supply its API key. A custom server may use another
supported authentication method or need no key. **Add provider** opens a
catalogue grouped by service: pick the way in, add the key (or the address, or
the region for Amazon Bedrock), and choose **Check and add**. Nothing is saved
until the check passes, so a key the provider refuses leaves no half-made
provider behind. If the provider lists no models, the check may send one small,
potentially billable test message using the default model. When the check
passes, the page says what was proved and which engines can use the provider.
A hub or proxy that answers for many models, such as CLIProxyAPI or LiteLLM, is
the first choice there: see [how to run an engine through
one](https://github.com/kontourai/station/blob/main/docs/guides/connections.md#route-an-engine-through-a-model-proxy).
Only the Station operator can run the check. A saved provider that stops working
shows what is wrong on its own page, with a place to paste a new key that is
checked the same way before it replaces the old one.

Read the accompanying evidence too. A saved connection or a live model catalog
does not prove that a chat turn completed. An explicit one-turn smoke supplies
that narrower proof and can incur provider charges; opening Customize or
New Chat does not run it.

For a credential-free first path, use a supported local model service and then
return to **Customize → Providers**. Startup can register detected Claude Code, Codex, and
Muse engines and their default Agents; on a personal Station it also
registers GitHub Copilot (SDK) when `copilot` is on `PATH`. An engine you explicitly removed is
not automatically added again. Registration does not prove that the engine is
signed in or ready. The discovery screen also offers other local suggestions
that you can choose to configure. The
[Connections guide](https://github.com/kontourai/station/blob/main/docs/guides/connections.md)
lists current integrations and their exact setup steps.

Choose the simplest path for what you want to do:

| You want to… | Start with… |
| --- | --- |
| Keep inference on this machine | A local provider and a Station agent |
| Use an existing agent engine | A supported Engine and its External agent |
| Use a hosted model through Station | A hosted provider and a Station agent |

## Change the agent or model in a reply

Open **Agent & model** in a reply to browse agents, their provider sections,
and each model's available options. **Favorites** includes recent and saved
models from other agents. A pick on the current route applies from your next
message. A pick on a different route asks you to confirm before switching.
The switch sends your draft, or a short catch-up request if your draft is empty.
Select **Details** to see what carries over. To check or change approvals,
use the control at the bottom of the picker.

If the model you chose is no longer offered, a line above the message box says
so and names the model used instead. If Station could not check the list, the
line says your choice is kept. When a different model answered than the one
asked for, the chat says so once, above the first such reply.

## Start Your First Chat

Home and the chat dock use the same start composer. On Home it sits under
**What would you like to do?**. **New chat** opens it in the chat dock as a
draft, like an empty chat: the dock opens if it was collapsed, a quiet line
names where the chat will start (for example **Start a chat in Pulse on
studio-mac**) until you write something, and the composer sits where a reply
would. Write what you want done
and choose **Start**. You needn't wait for the page: pressed early, **Start**
runs as soon as Station is ready, also after it was away for some minutes. The
box says **Starts when Station is ready** and offers **Cancel**; you can go to
another page meanwhile. After ten minutes or a reload, choose **Start now**.
If files are missing after a reload, attach them again or choose
**Start without it** or **Start without them**.
What you type while the chat opens goes into its message box.
What you have typed but not started is still there after a reload, for up to a
week; attached files are not, and the box names them. You do not need to choose anything first; the controls
show what **Start** will use:

- **Run settings** shows the Agent’s icon, the model it will use, and any
  effort you chose, such as **Opus · High**. A model reached through a
  provider shows its own name (**GLM-5.4** for `zai-coding-plan/GLM-5.4`).
  When a model has no name of its own, Station makes one from its ID, such
  as **Claude Opus 5.5** for `claude-opus-5-5`. If the names don’t fit,
  tap the Agent icon to see the full selection. If no Agent is selected,
  tap the person icon, then **Agent** in **Run settings**. Select the model
  to open **Agent & model**. The picker shows that Agent’s
  models in **Favorites**, **Recent**,
  and **All**. Search covers the whole engine. Favorites from other engines
  stay saved and the picker counts them below the list.
  **Effort** shows the levels the selected model reports. **Speed** appears
  when the model offers more than one speed. Changing a setting keeps the
  picker open. The reset names what it restores, such as **Use project default**.
- The **project** control in the start heading shows its name, or **Without a project**.
  Open it to choose a project. Each project shows its Git repository, or without one
  the folder its chats run in. For a linked checkout, that is its resolved
  execution root. An unavailable location states why Station cannot start
  there; a folder not checked yet is marked **Not checked** and the start
  checks it. A project with no folder
  can be chosen too. Its chats run in your home folder, or, for an ACP
  engine, in that engine's own Working Directory or else a private folder
  Station makes for the chat; the chip and list say which. A Codex chat in
  Codex's sandbox never runs in your home folder: it gets a private folder.
- A chat **Without a project** runs in a private folder Station makes for
  that chat, not in your whole home folder. On Windows, new chat folders live
  under `~/.station-workspaces/<Station home hash>/`; other platforms keep
  them inside Station's data folder. Windows workspace files need their own
  backup and retention policy; a Station home archive does not include them.
  To run such
  chats in your home folder instead, set **Settings › Agent runs › Chats
  without a project** to **Home folder** (a sandboxed Codex chat still gets
  a private folder). The setting applies to new chats; a chat that already
  ran keeps its folder.
- On a phone, tap **+** then **Attach files**. The microphone stays beside
  **+**. On a computer, use the paperclip. You can also paste or drop a file.
- Open **+** on a phone or **⋯** on a computer for **Use a visual skill**
  (in New Chat, once a visual skill is installed) and, in a browser,
  [**Copy link to this draft**](#start-from-a-prompt-link).

To start one request on several models, open **Run settings** in the chat
dock and choose **Add model** next to **Model**.
In a worktree Project on this Station, you can pick up to four models for
the same request. If the current branch has no commit, make a first commit
to use **Add model**.
Station starts them in order. Each accepted chat must confirm its own
worktree before Station starts another. Each chat bills separately. If you
pick permissions, Add model only offers engines that can use them. Reloading
the page drops any starts Station has yet to send and shows no notice.
For models that offer thinking effort, choose the effort before adding the
model. You can choose the same model again with a different effort. The
chat list and header show the model for each compared chat while its tab is open.

Choose **Send and start another** to keep the start composer open after a
send. On a phone, find the action under
**⋯**. Press **Command+Shift+Enter** on macOS or **Ctrl+Shift+Enter** elsewhere.
The next draft keeps the Project, Agent, models, and effort choices. Files,
context, and a Full access pick start fresh. Auto resets if any selected engine
has a more restrictive default. Starting stops dictation. The draft and
receiving chat stay read-only while Station answers. If you leave during a
start, Station tells you where to find the message.

The start heading includes a clickable **Project** name. **Or start without a
project** clears it. Home and New Chat use the same composer and pickers;
**Runs on <Station>** is the last line of the message box.

To add your first destination, open **Station → Other Stations** and choose
**Connect for tasks**, then ask the receiving Station’s operator to approve.
On a personal Station, a local desktop or launcher sign-in can also connect a
destination. Once a second Station exists, **Runs on → Manage fleet** opens
the same setup. **Open another Station**
lets you switch from this device. Choose **Return to New Chat** to resume
your draft.

When another Station is available, **Runs on <Station>** opens **Where this work
runs**. **Online** means the expected Station answered. A greyed-out Station
shows why you can’t choose it. Choose a Station, then its Agent and model
in **Run settings**. On a personal Station, choose a Project from the paired
Station’s own list, or **start without a project**. **Start** opens a
chat tab that reads and replies to the conversation on the chosen Station.
Messages use that Station’s providers and credits. Full access, folder
selection, mentions, offline copies and local integrations are unavailable over
relay. Older held chats require a confirmed **Reconnect chat** before
continuing.
A monitor icon and the Station name appear in the header. Replies, files,
Stop and approval answers use that Station. A refused message offers **Retry**
and **Edit**. If delivery is uncertain, use **Check** before sending a
changed copy. Station keeps the original pending message.

To continue an existing chat on a paired Station, wait for its reply and
any queued messages to finish. Choose **Agent** in **Run settings** and select
the other Station. In **Continue elsewhere**, pick an engine and Project,
then choose **Continue on <Station>**. If the chat changes during the check,
review the latest reply and try again.

The new chat starts with a text copy of recent messages. Its first request
is your draft or a short catch-up request. The original chat, files and
provider credentials stay here. The picker lists uncommitted changes and
unpushed commits. Commit and push first if you need them on the other machine.
You can also
[share the last turn’s patch as context](https://github.com/kontourai/station/blob/main/docs/user/workspace-checkpoints.md#share-a-patch-with-a-paired-station).
Review it for private data before including it. The other checkout stays unchanged.

If Station can't confirm the handoff, **Retry safely** reuses the same request.
To move a chat, the two Stations need a task connection. If you already
sign in directly, look for **Connect for tasks** on the saved Station.
The receiving Station must approve the connection. The moved chat stays
on the connection between Stations.
New chats can still use your direct sign-in.

Full access, choosing a folder, mentions, offline copies and local skill or
workspace integrations are unavailable on a relayed chat. Where paired chats
are not served, saved text and drafts stay visible. An older held chat offers **Reconnect
chat**; confirm the Station before continuing.

Choose the destination’s Project explicitly; Station does not match Projects
between computers by name. Remote Tasks keep their separate execution consent.

On a hosted Station, or for SSH destinations, **Start** opens
**Run on a Station**. Review the destination and Project, then choose
**Run task**. Use **Open task** in the confirmation to follow the results
from the sending Station. Your existing chat stays on its original Station.
With no other Station to choose, **Runs on** is plain text.

The Project page opens on **Overview**. **Room** is shared discussion with
people in that Project, in named channels starting with `#general`; choose the
channel name to switch, and people who can edit can add, rename or archive
channels. React to a message with an emoji, and tap a reaction to add or take
back yours. You can edit or delete your own messages (press ↑ in an empty
composer to edit your last one); a deleted message leaves "Message deleted" so
replies still make sense. When the connection breaks, your messages wait in the
channel and go by themselves, in their order. One that Station didn't take, or
that was waiting when you closed the window, stays there on this device until you
retry or discard it. Only you see it. Use **Bring an Agent** for an explicit request whose answer returns
to the channel. The Agent you ask in `#general` answers, proposes Tasks
you can start from a card, or passes your message to a running Task. The Agent
posts each Task's result back in the channel
([Coordinator in #general](settings.md#coordinator-in-general)). Direct Agent conversations stay in the chat
dock. **Tasks** groups work by status in Board and List; **Files**
holds the Project's context. To change where new Agent work starts, open the
workspace controls under Project settings. A local folder is execution
configuration rather than the Project's identity.

With [Pull request agent feedback](settings.md#pull-request-agent-feedback) on, Chats shows a chip
for known linked pull requests. Select it to open a pull request beside Chat.
Use the pull request status picker to find chats with failing checks, awaiting
review, ready to land or merged pull requests. The Task page and Tasks view show the state of kept pull requests on their own chips. The
[Linked pull requests preview](settings.md#developer-tools) shows that chip as a
state icon and number, and lets the Chats search and Search find a chat by its
pull request's number, URL or title. Chats filters the loaded list. Use
Search to include older local chats. For results in one Project, choose
**Search** in its view bar or tap **Search project** beside the tabs on a phone.
When several pull requests are linked, the matching one appears first.

Choose **All Tasks** on Home or in command search to see open Tasks across
Projects. **Needs you** shows Tasks with an open request for you in the
bell. Those Tasks come first. Choose **Waiting** for blocked Tasks and
Tasks ready for review when no agent is working and nobody has asked
you to act. Search by title or filter by Project and state.
**All states** includes done and canceled Tasks. The
count includes every matching Task, even before you choose **Show more**.
Select a title to open the Task. If you have no Tasks yet, **Choose a Project**
opens the new Task form in the Project you select. If there are no Projects
you can use, start with **New Project**.

On a personal Station with the **Work map** preview enabled, **Follow-ups**
on All Tasks opens your saved reminders and linked work. Choose a Project
first to use its saved grouping. Choose **Open room** for a Task’s
conversation or **Plan** for the goal and decisions.

With **Work map** on, choose **Review blocked Tasks…** from an answer’s
actions in Project chat or from All Tasks. Choose one or two Projects.
Station checks the first 50 Tasks in each and marks incomplete results.
Open a Task to check the recorded blocker in its conversation.

On a standard Station, **What can I unblock?** starts with the most chats
waiting. Expand **Suggested by** to see the package and revision. Change
**Ranking** to **Oldest wait first** or **No ranking** to make your own
choice. A saved view keeps its own ranking. If the
[optional package](https://github.com/kontourai/station/blob/main/docs/guides/distribution-profiles.md#offer-a-review-order)
is missing, you can still inspect the Tasks and choose a ranking.

**Ranking** proposes a Task in each Project using the recorded wait time
or the number of readable chats waiting on a linked change. Tasks without
enough evidence stay separate in the grouped view. **Presentation** switches
between groups and a compact list using the same result. Neither choice
starts a model turn, assigns work or grants access. Choose **Refresh** to
read current work again.

You can close the answer without saving. **Save as my view** keeps the
Project references and display choices under your account. Each visit checks
access and reads the work again. To keep another arrangement, change the
settings and choose **Save a private copy**. A separate installed app opens
on its own. If it disappears, you can still inspect the Tasks in your view.

Choose **Graph** to trace the selected item. Follow a parent or subtask to
refocus the graph, open a linked conversation, or select a PR to review it
when the review pane is available. Tracker and knowledge links find related
work. A private follow-up stays with its author when they open the shared room.

In chat History, **Outline** jumps between nearby user turns. **Timing** shows
the selected turn and its recorded tool calls on a common time scale. The
offset below each duration is measured from the turn start. Select a call to
seek its recorded result, or its start if the result is missing. Unknown
durations include calls without a confirmed end. These are replay timestamps,
so they can include delivery delays.

- In **Follow-ups**, choose **All work** and group by **Tracker item** to see
  references alongside ready GitHub issues from the Project's configured board.
  **Start Task**
  opens the active Task for that issue in this Project or creates one. If another
  Project has the open Task, Station tells you and leaves you on the map.
  If Station can’t copy the description and comments, it warns you and opens
  the new Task. Follow the issue link there to read the original. Browsing
  creates no Tasks.
  A pasted Jira or Linear URL is a reference. To import a verified issue,
  [connect the board in Project Tasks](#connect-jira-cloud-or-linear).
- Choose **Pull requests** and group by repository or PR stack. The map uses
  local observations. Refresh reads Station again. Open the PR for a current
  review when status is unavailable or old.
- For a completed answer on the current Station, open **More answer actions**
  and choose **Keep follow-up**. For a chat on another Station, open that
  Station first. You can also choose **Add follow-up** in **Follow-ups**. Review
  the next action before saving. The owner and resume text are private
  notes. Saving them does not assign work or send a message.
- In **All Tasks**, open **Follow-ups** with **All Projects** selected.
  Choose **Notifications** to opt into alerts or a
  daily summary. Completed reminders remain in activity. Open the item under
  **All work** to edit or reopen one.

In **Tasks**, use **Board** or **List** to see To do, In progress, In review
and Done. Open a shelf for Blocked, Backlog or Canceled. On a phone, swipe or
choose a lane. **Needs you** filters either view to Tasks waiting on you, and
opens a shelf that holds one.
The view refreshes when Task-bound sessions change and when you return to the
window.

Open a Task to see its current status and the Agent’s activity. The status menu
offers the moves available from that status. Marking a Task done or canceling it
asks for confirmation. Right-click a Task on the board or list, or press
Shift+F10 on it, for the same moves under **Move to**, its next step and **Copy
link**. **Overview** shows the plan’s
goal and checklist, and beside them the one thing that is next:

- **Ask an agent**, while nobody is working on the Task.
- The agent at work, what it is doing, **Open chat** and **Stop**.
- Its question, to answer in place, or **See the request** for an approval.
  When several agents are on the Task, the one that needs you comes first.
- What came of it: answers, files and pull requests.

On a phone this comes first as soon as an agent is on the Task. **Chats** lists
the Task's conversations; choose **Link a chat** to add one. **Chat**
opens the Task discussion. Use **Edit plan** to change the shared Plan and
**Details** to see workspace and run information. On the operator page, select
**Share** to see how to share the Task or what setup is needed.

Expand the Project in the sidebar to see its views and channels. A Task's
room opens from that Task. Use **Chats** for conversations grouped by Project.

**Overview** starts a chat or helps you shape a Task in that Project.
**Waiting on you** shows work that needs your review. **In progress** shows
running chats and Tasks, including Tasks landing changes. **Recent chats**
shows the last five conversations and links directly to failures. Use the
**Tasks** view for the rest of the Project's work.

The **Folder** card on the operator's Overview shows the workspace path and
the latest successful Git status. **New chats start on** shows the current
chat defaults. **Views** lets you open or add a Project view. Expand the
Project in the sidebar to see its attention count beside **Tasks**.

Choosing on a chip starts nothing, and Station remembers it. An Agent is
remembered only once it can start, and for each project and for **No project** on this browser and
Station access, and the Model for each Agent. Home always starts in
**No project**, and the project you pick on its chip holds in this browser tab,
for this Station access, until you reload the page; opening a Project elsewhere
never changes it, and the chat dock does not follow it. Anywhere, the dock's own
new chat opens on the project last chosen in the dock (its chip, or the Project
you last opened), and its chip shows which.
Runtime options such as reasoning effort stay with the Model choice for this
browser tab only; they are not remembered after it. A choice you make stays on
both surfaces for this browser tab, even if another chat later runs on a
different Model, until you change it or choose the picker's **Use …** reset,
which names the default it returns to. Station does not start a chat on a Model
its engine does not offer: a default that an engine advertising its own model
list left out is skipped, and a kept choice that list no longer contains is
refused at **Start** with the message kept, so you can choose another.

Project settings keeps one draft across **General**, **Workspace**, **Chat
defaults**, **Tools**, **Views** and **Pull requests**. Choose **Save** to apply
it. **People**, **Memory**, adding or removing a view, and deleting the Project
have their own actions, which do not wait for **Save**. For
[Shared Task agents](https://github.com/kontourai/station/blob/main/docs/guides/agent-configuration.md#inspect-shared-task-models),
**Create agent** saves a separate Project Agent immediately and leaves your
default Agent unchanged. Background refreshes preserve unsaved edits.
Clearing **Workspace → Folder** and saving disconnects the folder from the
Project. Its files stay on disk. A Project that requires worktree isolation
still needs a valid Git directory.
If the current branch has no commit, make a first commit and Start comes
back on its own so you can start the chat in a separate copy.

Set how a Project's new chats start in Project settings → **Chat defaults**.
**Model** applies wherever the chat's Agent offers it, ahead of your last pick
on this device. **Use the last model I picked instead** starts on the model your
last chat there started with for the same Agent. If there is none, or that model
is no longer offered, the Project's model or the usual default applies and the
Model chip's tooltip says why.

**Approvals** can be **Station default**, **Ask first**, **Auto** or **Full
access**. **Use the last mode I picked instead** follows your last chat there.
Full access is only reused when you can grant it. Otherwise the **Approvals**
choice applies. A Project mode applies below the Agent's own mode and replaces
your personal default for that engine. The composer's permissions button shows
the requested mode. Open it to see where the mode came from or choose this
chat's mode before you start. **Default** uses the engine's saved permissions.
The active mode is confirmed after startup.

Until Station has loaded your projects, the chips show placeholders and
**Start** waits, so a start never runs in a project Station has guessed. If
the project list cannot be read, the composer says so instead. A
chat started from Home opens in the project its chip shows, **No project** until
you pick one, so that project's default Agent and Model apply.
With no Agent ready at all, **Start** still works: Station uses working
defaults, waits for discovery, and carries your original request into the
conversation. An already-ready engine can be prepared through the existing
idempotent setup path; installed, unconnected apps can be connected when
needed. Explicitly disabled apps remain disabled. A missing account,
permission, or working target is shown at the point where it is needed,
without claiming preparation succeeded. If the Agent Home chose cannot start,
the chat dock says so and shows the composer with your message, rather than
starting another Agent. If what Home sent cannot be read, or its Model is
no longer offered, the dock says so and keeps your message for you to choose
again.

Home keeps your message while you work. **Start** from Home removes the text
it sent once the chat has started, and keeps anything you typed while it
started. If you close the dock's draft instead, the message comes back to Home
as you left it in the dock, the same way as a draft from setup (below). If no
chat dock is open to take it, Home keeps the message and says so.

In the chat dock, the **New chat** button (on a phone also the conversation-plus icon of the closed dock),
**⌘T**, and the floating button in the phone's Chats list open the same composer.
Text you leave there without starting comes back the next time you open New chat
for the same Project.
**Explore agents** remains available for deliberate customization.

Setup from Home continues in the chat dock. When you choose **Connect**,
**Set up**, **Edit agent**, or **Use a visual skill** on Home, your message,
project, Agent and Model move into the chat dock's composer, which opens the
setup page or the skills list; Home says your draft moved. Closing that draft
or cancelling the setup return brings its edited message back without
overwriting newer Home text. A waiting draft offers **Restore your earlier
draft** (a swap, so neither message is lost) or **Discard it**. In personal
Home, that return stays with the verified Station and access it came from,
even if it arrives after you switch. Waiting drafts can survive a reload when
tab storage is available and you return with the same access. They do not
survive closing the tab, and blocked or failed storage can prevent reload
recovery. If Station cannot verify your
access, waiting drafts stay only in that Home view and may be lost when you
leave or reload. Older drafts saved without their original context remain
untouched but are not restored: signing in does not establish who wrote them,
and there is no recovery control for them yet.
**Enable** prepares an Agent in place on either surface.

Context handed to a new chat, such as a prepared request from a plugin page,
shows as a chip above the text box; tap it to leave it out. With no message,
**Start** puts the context in the new chat's composer for you to review and
send. With a message, Station sends your message, a blank line, then the
context.

**Fork from here** is not a new start. It opens a small picker, the same one
**Continue with another agent** uses: choose the Agent (the current one is
selected) and model, then **Fork with …** opens a new chat from that answer
and leaves this chat as it is.

To try a message again, use its actions. On an answer, **Regenerate** forks
the chat just before the message that asked for it and sends that message
again, attachments included, in the fork. On your message, **Edit and resend**
opens the same kind of fork with the message in the composer, for you to change
and send. Both use the message's Agent and keep the original chat and answer
unchanged. If that Agent cannot run, the fork's Agent list opens instead. On a
phone, **Edit and resend** is in the message's sheet and **Regenerate** is a row
of the answer's sheet. For the message that started a chat, both start a new
chat with the same Agent and Project. When earlier messages have no completed
answer to fork from, neither is offered; **New chat from this message** remains.

### Start from a prompt link

A prompt link is an address on your Station that opens a new chat draft with
the request already written. Use one to keep a request in a note, a ticket or
a pull request comment, or to hand it to someone who uses the same Station. A link only fills the draft: you read it
and press **Start**.

To make one, write the request on Home or in New Chat, then choose **⋯ → Copy
link to this draft**. The link carries the text and the draft’s Project. The
Agent, the Model choice and attached files stay with your draft, so whoever
opens the link starts on their own choices. You can also write a link by hand,
URL-encoding each value:

```text
https://<your Station>/#prompt=Fix%20the%20failing%20build
https://<your Station>/#prompt=Review%20the%20diff&project=<project>
```

| Key | Meaning |
| --- | --- |
| `prompt` | The draft text, up to 8,000 characters. Longer text is refused, not shortened. |
| `project` | A Project on this Station: the name in its address, after `/projects/`. |

The link’s contents come after the `#`, which a browser keeps to itself: the
text is not sent to the Station when the page loads, so it does not appear in
request logs. It is still in the link wherever you paste it.

When a link opens:

- Characters that hide or reorder text are removed: direction overrides,
  zero-width spaces, tag and control characters, and joiners that join nothing.
  More than two blank lines in a row become two, and a very long run of spaces
  becomes one. Station says when it changed the text. Read the whole draft
  before you start it: a link can come from anyone.
- A draft of more than two lines comes with a notice of how many lines it has,
  because the draft box shows only the first ones until you scroll. When text
  was also removed, the one notice says both.
- A Project this Station can’t find is left out, and Station says so.
- A draft you already have open is kept. Clear it and open the link again to
  use the link’s text.
- The link leaves the address as soon as the page reads it, so reloading or
  going Back doesn’t fill a draft again.

A link works for a browser that is signed in to the Station it names. The
desktop and phone apps don’t open prompt links.

### Draft a private review

On a personal Station, turn on **Work map** in **Settings → Advanced →
Feature previews**. Open **All Tasks → More review actions (⋯) → Draft review…** to
start without a chat or model. Choose **Check suggestion** to see whether
your Station offers a ranking. Inspect the question, author and version.
**Copy ranking** changes only the order. You can choose a ranking yourself
even when the package is missing. Set **When** to **Weekly** separately if
you want to record a weekly preference.

Or open the actions on your own sent chat message and choose **Draft review…**.
Try “Put customer-impacting blockers first, leave out internal tooling and
show it to me every Monday.” Check the three proposed choices. Station matches
a few phrases locally and ignores other wording. Sending the original chat
message is a normal model turn. Opening the draft adds no turn.
Customer impact and internal tooling need a source. Unknowns stay visible.

For a weekly digest, try “A weekly digest with a check of the evidence.”
Review **Weekly** and **Evidence review Skill**. Keep source notes in chat.
The draft stores the two choices. It cannot summarize notes, approve
publication or schedule a reminder. Use [Automations](automations.md)
separately for a reminder.

1. Change any choice. To revise just one later, try “Use the evidence reviewer”
   or “Show a grouped list” from another message.
2. Choose **Review changes**. Switch **Example** to check missing access or
   an empty Project. The examples use sample data. **Back** lets you correct
   the choices. **Cancel** lets you discard them.
3. **Save inactive** keeps one private draft on this Station. It grants
   nothing, installs no Skills and schedules no work. Turning off Work map
   hides the draft and keeps it for when you return.
4. Reopen from **All Tasks → More review actions (⋯)**.
   **Restore previous draft** previews the last
   saved choices. Review and save to finish. After an interrupted save, retry
   the same choices. If another device saved first, choose **Compare latest**
   and check the differences.

Choose **Preview draft → Ranking and view** to copy a sentence with just the
ranking and destination. This works with oldest block or most waiting chats
first. Nothing is sent automatically. On their own Station the recipient can
use the sentence in chat or open **Draft review…** under **More review actions** and
select those choices directly. The sentence carries no package, Project,
agent, tool, filter, schedule or list presentation.

With a saved ranking, choose **Preview draft → Try on live Tasks…** and
select a Project. This uses only the ranking and list presentation. The
draft stays inactive. You can return to it with **Back to draft**.

### Use the Chat workspace preview

Turn on **Chat workspace** in **Settings → Advanced → Feature previews**.
In the chat header, **More** lists what you do to a chat most under **This
chat**, such as **Details**, **Rename** and **Jump to a turn…**, and groups the
rest under **Agent**, **Continue elsewhere** and **View**. On a phone each
group opens from its own row. **Continue elsewhere** offers **New chat from
here** once the chat has an answer, and Project chats can offer **Turn into
Task** there.
**Rename** gives the chat a name of your own, up to 80 characters. It stays
through later turns and shows on your other devices. Clear the name and save to
go back to the automatic title. **Rename** is missing when the chat runs in
another app or on another Station. You can also rename a chat in Chat history.
**Mark done** moves the chat to Settled and **Reopen** brings it back. **Mark done** is not offered while the
chat is working or waiting on you.

In **Work**, choose **Whole chat** or **Latest answer**. Under **Produced**,
choose **Open** to read a file or **View details** to see its metadata.
In a Project chat, **Keep in Task** saves the answer that produced the item
when that answer is available. It leaves the file in its original location.
Under **Before handoff**, you can open files from earlier sessions. **Keep in Task**
is unavailable there. Open a file under **Changed files**
to see its turns. Select a tool outcome or a message count to find the related
turn. With only part of the history open, **4+** means at least four
and a dash means none are visible yet.

In **Jump to a turn…**, choose **First new message** to return to the
first new prompt or reply since you last had this chat in focus. Station
remembers up to 12 recent chats in this window. Reloading clears those
positions. If the last visit falls outside the loaded history, choose
**Load earlier** when available. A question or request opens its review sheet.

**Replies** pairs answers with their prompts. Choose either to jump there.
**Files** groups [observed changes](https://github.com/kontourai/station/blob/main/docs/user/workspace-checkpoints.md) by path, including
renames. Each view uses the loaded turns. You can keep reading while new
messages arrive.

On desktop, Chats shows the inbox and open chat side by side. On phones, pick
a chat from the list and use Back to return.

Choose the project or **No project** in the expanded chat header to open
**Chat scope**. It shows the Station, project, agent, provider, model and
access when known. **Loading project…** means Station is still checking.
**Project unavailable** means it could not confirm the project.

Open **Details** for the chat. It opens short: when the chat started, its
engine and model, its folder (with **Open in Chats** when the Chat workspace
preview is off, and **Open files**), its branch and changed files, then one
line each for **Agents**, where the chat came from and **Chat
inventory**, then **Setup**, **Usage** and **Work** folded.
Each folded section shows its main figure on its line: the bound account,
the account's week left (or this chat's tokens), and failing checks or the
chat's pull requests. Unfold a section to keep it open on this device.
**Setup** shows the chat's agent, model, effort and approvals, that its
account is the engine's (change it in **Engines**), its tool servers with
**Manage tool servers**, and links to **Settings › Chat**. **Usage** shows the context, the
account's limits, tokens by agent with delegated work included, and engine
history. **Work** lists checks on linked pull requests, delegated work, what
the chat produced and the files its answers changed. **Copy chat ID**,
**Copy session ID** and **Copy folder path** are in the chat's menu. In Chats the inspector also holds **Files**, **Changes** and
**Terminal**. From an answer with a
recorded patch, choose **Open turn patch** to review it under Changes.

**Checks** in Work shows GitHub pull requests and GitLab merge requests with
their reported CI status; open a title to visit the change. Empty Checks and
**Where it came from** blocks stay out of the way. **Customize**, at the end of Details, lets
you hide or reorder these blocks on this device: drag a block by its grip, tap
the grip and choose a position, or focus the grip and use the arrow keys.

**Context** in Usage shows the current engine’s window. **Usage** keeps turns
and tokens by engine across the chat, including when you return to an earlier
engine. A missing reading means the engine hasn’t reported it. In **Engine
history**, use the session range to revisit older sessions, three at a time.
Model changes within a session and subagent activity cover recent turns.

Use **Open files** to browse the chat’s checkout. In the desktop app, when
this Station runs locally, **Open in** also offers the system file manager
and supported editors found in standard install locations. Confirm the
folder in the desktop prompt. Remote Stations keep file browsing in Station.

**Project remote base** shows how many commits the checkout is ahead of and
behind the repository's locally recorded `origin` default branch. The
comparison is unavailable when Station cannot resolve that branch in the
Project repository.

To change engines, open **Run settings**, choose **Agent**, and select an Agent
that uses the engine you want. **Switch agent** explains what carries over and
what starts fresh. Confirm the change and send your next message when you are
ready. On a Station from before December 21, 2026 with **Stage chat Agent
changes** off, you change the destination model in **Switch agent**, and
confirming starts the switch right away. Use **/model** to pick a model on the
current engine.

### Open a side chat

You can ask about the work in a chat without adding to that chat. With **Chat
workspace** enabled, choose **Open a side chat** in the chat header's **More**
menu under **Continue elsewhere**; the row appears once the chat has a finished
reply. The composer's **+** menu offers the action when **Chat workspace** is
off. Station opens an empty side chat with
the same Agent, in the same Project (a side chat never goes to another
Project), and you ask your question there. There is no slash
command for it yet.

A side chat is a fork of the chat at its last finished reply, made the way
**Fork from here** makes one, so it knows what that chat said up to then. It is
saved as an ordinary fork is, with an ordinary fork's title (**Fork of …**). It
does not see a reply still being written, and it needs one finished reply to
start from. When the chat's messages are on screen and none is finished, the
menu row is disabled and says **No finished reply yet**. For a chat whose
messages the dock has not loaded (an older one reopened) the row may be offered,
and Station decides: it forks at the latest finished reply, and says so when
there is none. Your first message there re-reads the chat's text, which costs about as
much as that chat's history; a very long chat is read in part, so a side chat
can miss its oldest messages. Opening the side chat appends nothing to the chat
you asked from, and does not touch its messages, title, times or archive state.
Station writes no fact about it to that chat either, so deleting an unsent side
chat leaves nothing of it there. A side chat is not offered inside a side chat,
which cannot have one of its own, and not in a chat until Station has said
whether it is one. A chat has at most 50 side chats.

The side chat takes the chat's place on screen. **Back to …** in its header
returns to the chat it was asked from. On a phone with **Chat workspace** off,
choose **Back to parent chat** in the chat's **⋯** sheet. The return action is
also available when you reopen an older side chat from a link.

Home, the Inbox and the legacy **Open chat** picker show a side chat in the
status group for its own work. With **Chat workspace** on, the chat palette
lists it beneath its parent when both chats are visible.
Closing a side chat
closes its tab, exactly as closing any fork's tab does, and it stays in the list. A side chat with nothing sent in it stays listed until you delete it,
like any unsent fork, and Home does not list it until something is sent in it.
To delete a side chat, choose **Delete chat…** in its row's **⋯** menu. The chat
it was asked from is not changed. What someone
who reads a side chat can see of its chat is what a reader of any fork can see of
its source.

Some engines can also forget part of a chat in place. Where the running engine
says it can (Kiro's agent service, Grok Build), your message's actions include **Rewind
conversation to here**. After you confirm, the agent no longer sees that message
or anything after it. The messages stay in the chat, dimmed and marked
**Rewound**, and a line says how many files the engine restored, when it says.
This is not a checkpoint restore; only files the engine restores itself change.
It is refused while a turn runs, and for a message from before the engine last
restarted; the dialog says why. On Grok Build, if you changed a file since that
message that the rewind would restore, nothing is rewound and the dialog names
the file.

The usage disclosure ends after your usage decision.
Closing preparation prevents a late response from starting work. The request stays
in the Home field while that Home view remains mounted and through the temporary
setup-return flow; changing Stations or authorization ends that flow.

When creating an agent, choose **Use a provider** for Station's engine
or **Use a connected engine** for Claude Code, Codex, or another connected
engine. Those engines run on the computer hosting your Station, including when
you use a phone.
An agent's setup warning names that agent; other ready agents can still run.

You can start from Home without deciding about usage numbers. A card under the
message field asks once: **Send nothing** or **Send the daily report**. Nothing is
marked beforehand, and nothing is sent until you choose. Closing the card with ×
decides nothing, and it does not come back; the choice stays in **Settings →
Privacy & sharing → Usage numbers**. If you said yes when the report was still
called “anonymous”, Station asks once more. A Station started from a terminal also
prints how to choose. After the card, Home can offer
to import your Codex prompts as skills when Station finds a Codex prompts folder
on the computer it runs on (**Import…**, or × to leave it), then a tip about apps
with **Discover apps**. Each card shows once.

Once you connect to a new Station, you start on Home. Under the message
field it lists the coding engines Station found on the
computer it runs on, each with the one step it needs. An engine that is installed
but signed out says so and has a **Sign in** button. For Claude Code and Codex it
starts the engine's own sign-in on that computer: approve it in your browser (for
Claude Code, paste the code it shows) and the sheet closes by itself once the
engine says you are signed in. The sheet also gives the engine's own command
(`claude auth login`, `codex login`) to run in a terminal on that computer;
Station checks again on its own. For another engine Station can sign in itself,
the button opens that engine's sign-in sheet. **Add** appears for one Station
found but has not connected (for Claude Code or Codex it opens the Add page for
that engine, which goes on to its sign-in). Claude Code and Codex also show the
share of the week's allowance left, when your provider reports it. An engine whose sign-in
Station cannot check says **Sign-in not checked** and is never shown as signed
in. Station changes nothing until you choose a step.

If your provider can already run a chat and the engines listed are off or
waiting to be added, Home says **Ready to chat**. Type a message and choose
**Start**. You can add an engine later. If nothing can run and every engine
listed is off, Home asks you to turn one on.

With no engine installed and no way to start a chat, Home shows **Pick what
will do the work** above three cards, **Claude Code**, **Codex** and **Station's own
engine**, with none picked for you. **Start** waits, and says so beside it:
"Choose an engine above to start". The message you type stays in the field.
**Install Claude Code** and **Install Codex** open a dialog on Home (a sheet
from the bottom edge on a phone) that shows the exact command Station will run
on the computer it runs on. **Install** starts it. **Close** hides the dialog
and leaves the install running; the card then reads **Installing Claude Code…**
and opens it again. **Stop installation** ends it. If the installer fails, the
dialog says why and offers the next steps (for example **Get Node.js**, **Try
again** or **Choose another engine**), with what the installer printed under
them; **Try again** returns to the command and **Install**. When the installer
finishes, Home looks for the engine again, whether the dialog is open or not,
adds it, and opens its **Sign in** by itself. **Start** waits until the engine is
ready, and your message stays in the field. If you open Home after an install
that finished while Home was closed, the engine is listed with **Add**, which goes
on to the same sign-in. If the installer
finishes but Station doesn’t find the engine yet, the dialog and the card say
so, with **Check again**; if it still isn’t found, restart Station. Station says
that only when its look found the program missing. If the look could not be made,
or Station can’t reach the host to ask whether you may install, the card says
**Station couldn’t check this install on** the computer’s name, with **Try
again**, and never that the engine isn’t found. If Station can’t read its own
engine settings (two earlier reads of them are stuck), the card says **Station
couldn’t read its engine settings. Restart Station if this keeps happening.**
and still offers **Try again**. Leaving Home and coming back
during the look shows its result when it arrives. Only the
Station operator, from the Station computer or one of their own paired devices,
can start, watch or stop an install. On any other device the card shows
the command to run on that computer, with **Copy command**, and no install
button. **Station's own engine** needs nothing installed: **Connect a provider**
opens the page for adding a provider, where a key goes in a secure field. Under
the composer, **Already installed one? Check again** looks for the engines
again (if Station could not make that look, it says so beside the links), and **See every engine Station supports** opens Customize → Engines.
Where a Station's own engine already runs chats, Home keeps its usual
arrangement instead.

With engines installed but none signed in, **Start** reads **Sign in and start**.
You can cancel while the sign-in window loads. Switching Stations during that
step closes the window and keeps your draft. If you finish signing in, Station
sends your message on the selected engine once it can run. That engine also becomes the
default for new chats, as the line under the message says, unless Station
already has one. The message is sent only to what you asked for: if, once you are
signed in, that engine is on a different connection or Station, the page is now
connected to another Station, or chats on it run on a saved account rather than
the one you signed in, the message stays in the field and Station says why. The
account is read once more just before the chat starts, and the first send itself
carries the account you signed in to, so a saved account that became the one chats
run on, or a sign-in kept somewhere else, stops the send even if it changes after
that read. The
default for new chats is set only once Station has accepted the message on that
engine; if it refused it, never answered it, or it was not started, the default stays as
it was. If another sign-in is already running for the engine, the sheet says
so and leaves it alone. Closing the sheet, however it closes, stops the
sign-in it started. For Claude Code the sheet also asks for the code Claude's
sign-in page shows after you approve: paste it in the masked field and choose
**Finish sign-in**. The code goes only to Claude's own sign-in on that computer
and is never kept with your message. A connection that keeps its sign-in in a
folder of its own (including a separate credential store) is not signed in from here, and the sheet says so, and how to
sign in the way that connection was set up, instead of offering a command that
would sign in another account. One that goes through a saved proxy, or whose custom
settings give the engine a key of its own, is not signed in from here either, because its
chats do not use the engine's own sign-in; the sheet says which and points to the engine's own
account under **Runs through**. A device that may not sign engines in is told so
in the sheet. **Use** on an engine whose sign-in Station cannot check starts
with it instead, without a sign-in; a chat that fails says why. **Cancel** closes
the sheet, stops the sign-in and leaves your message where it was.

Use **Add a project** or **Connect something else** to continue setup.
Below these links, **Change default** appears once Station has saved a default
and you have at least one Agent to choose from. It opens the same **New chats
start on** picker as Customize. Choosing an Agent saves it and moves the
**Default for new chats** tag to its engine’s row. A default with no listed row to carry the tag (Station's own
assistant, for example) is named under the links instead as "New chats start on"
and its name, with ", which can't start right now" when it cannot start. While the
list is loading or could not be read, Home says nothing about the default.

**About you** is optional and lives in **Settings**. Each choice saves as you make
it, and **Clear answers** removes them. Station adds what you pick
to the context of chats on its own engine. Unanswered questions add no profile,
and external engines build their own context.

Opening the composer or changing a chip starts no conversation or engine;
**Start** opens the conversation and submits the message once. With no
remembered Agent, the composer uses the project’s **Default agent**, then the
current layout default, then this Station’s **Default for new chats**. In a
project, the Agent you last used there comes right after the project’s default,
on every device. If only one engine is ready, Station uses it and, once it has
checked its sign-in, records it as the default. If several are ready and nothing says
which, **Start** asks who should do it. Without a project, your answer becomes the default
once your message is in. An engine signed in later does
not change it, and the agent menu tags it.

A message goes to no other Agent than the one the box names. An Agent you
picked, the one you used last and a saved default stay named when they can't
start: the line under the message says "Codex isn't available right now.", and
the setup card says why under **Details**. **Start** then opens the agent list, keeps your
message and sends nothing until you choose. If only one other is ready, it
stands first in that list. The line goes once the Agent is back. If the one you
used last is no longer on this Station and a default is saved, an empty box
shows the default instead. In a project, an Agent the project doesn't offer
doesn't count.

On a computer, an empty chat pane opens straight to **New chat**. In a
full-screen layout such as Coding, Escape keeps that starting draft in place.
In the dock, Escape folds the empty dock back to its toolbar. Going to another
page keeps it open, with your text and files, for the Project you wrote them for.
Choose another Project in the box to move it there.

If you opened a draft yourself, Escape or Back closes it. On a computer, the
dock folds again if New chat opened it. Opening another chat leaves the draft, and collapsing the dock keeps it. On a phone the
draft opens full screen. Closing it restores the previous dock size.
Starting the chat keeps it full screen. Drop files anywhere on the draft to attach them. **New chat**
while a draft is open returns you to it. To resume earlier work, choose it in
the dock’s chat list.

On a phone, the dock starts at **Chats** unless you open a specific
conversation. An open conversation or initial draft stays visible when the
layout changes. A conversation opens full screen. **Restore chat size** in the
chat bar returns it to where it was before: the bar it opened from, or the size
you had left it at. **Full screen chat** grows it back or opens it directly
from the collapsed bar. Drag the bar to resize it: it rests at about half the
screen, about three quarters, or full screen, and a quick flick down closes it.
The menu drawer lists places and Projects.
The chat bar’s **Chats** button returns to the work list. Search opens from the magnifier. Your search, list position and
unsent message stay in place when switching back to a conversation. Collapsing a conversation keeps its title in the bar. Tap the title to resume it.
Use the floating **New chat** button in Chats, or the compose icon in the chat bar, which is there on a collapsed dock and beside an open chat. The three-dot menu holds chat actions, including **Details**:
the chat's engine and folder, its agents, inventory,
setup, usage and work, in one scroll. The chat's state and pending messages
stay in the chat list and the message box, and its copy actions in the
three-dot menu. On a personal Station, the owner can turn on **Station tools
in chats** under **Settings → Permissions and safety**. With that setting on,
Setup shows which Station tools the chat has or why it has none, with a link
to the Agent's tools. In the coding inspector,
use the section picker beside the close button to switch between **Details**
and the available workspace views (**Files**, **Changes**, **Terminal**). On a computer, a wide dock
shows the same panel beside the transcript, and a narrower one puts it behind
a chip in the dock header. The app header keeps connection health, the drawer, and the Station switcher above the dock in full screen. **Projects** has the same add control
for creating a project, including a short first-project prompt when empty.

In **Details**, **With delegated work** combines recorded tokens and
costs for the conversation and its children. The weekly limit belongs to the
engine account shown above the bar. It covers that account across chats.
If the provider supplies a reset time, it appears below the bar. Switching
engines can change that allowance while earlier work stays in the chat totals.
For a chat on another Station, open **Usage** on that Station to check its
account limits. A matching connection name here can refer to a different account.

On a phone, scroll to the top of Home or Chats and pull down. Release when the
ring fills. You can also use **Refresh chats** in **Actions for Chats**. Home
keeps itself up to date.

The header shows when a refresh starts and when it succeeds. On a phone and
in the dock, an icon shows that status. If a refresh fails, saved rows stay
visible, and the first heading says how old they are (**As of 4:52 PM**).
Chats offers **Refresh** when you can try again. Home retries automatically.
While the Station button says **Offline**,
you’ll see just the time. The lists refresh when Station answers again.

Each chat appears once in Chats, under the group its status puts it in. When
this device sent a message whose delivery Station can't confirm, the row keeps that status and adds **Last message may not have arrived** with **Check**,
which asks Station once and says what it found. It never sends the message again.

With **Chat workspace** enabled in Settings → Advanced → Feature previews,
open **Chats** in the sidebar to see every chat in a list beside the
conversation. The menus under its search set the scope and status. Press Ctrl+O
(Command+O on Mac) to open the chat palette. In the dock, the Chats toggle opens
a column beside the conversation or a full-height list in narrow spaces. Drag
the column divider to resize it. On phones, **Back to chats** opens the grouped
list with the saved status filter.

In **Chats**, look for the monitor icon and Station name to see where remote
work runs. **Task** marks delegated work. Open it to see the result.

- **Task output** shows the replies returned to the sending Station.
- On a personal Station, you can open the receiving Station’s
  conversation if you have access. Reply in the same chat. A lock means
  this connection can only read the conversation. To see the original task
  status and session ID, open **Details** and look under **Task**.

The task keeps its original outcome. Approvals and questions have separate
permissions.

Open **Monitoring → Usage → Delegated runs**.
Choose **Runs on** to filter by Station or **Group by** to compare Stations,
outcomes or days. A task counts once even if you continue it. Check the Station
that ran it for token and cost details.

Delegated work folds under its recorded parent.
Expand the subtask count to read the children; children that need you stay
visible. Authorized work chats appear under their Task, including independent
Agent requests and linked conversations. A chat associated with several Tasks
stays separate. Select a Task to reveal Overview or a work chat to read its
conversation. Running counts include actual chats, not the Task's status. **Filter
chats** shows one project or Station and stays selected on this device. Until you
choose, it follows the project whose page you are on and shows all work anywhere
else. **Always <name>** keeps a project across pages, and **All work** stays
selected as you navigate. On a computer the filter is inside the search field. While
it hides anything, its name stands there with an **×** that shows everything again.
If work needs you outside the filter, the list says how many: choose **Show**, or
**Show all** on a phone. The list goes on as you scroll. On a computer, search also
finds words inside messages and says when more chats match in other projects.
Each card shows the title above its project, and a low dock shows one line for each
chat. Read the status and time on the right. Click a task row to open it, or expand its work-chat count to see the linked
conversations. Hover an agent icon to read its name. A row's **⋯** menu renames the
chat where you may. Chats kept as files, such as those an agent had over the API, are
in the list by their own date. You can read or delete them, but not continue them. To
browse chats from a side dock, open **More dock actions** and choose **Open chat…**.
The picker opens over the current dock placement.

Tasks in **Needs you** show the
Project first and explain what needs your attention. Choose **View questions**
to load the open questions, then **Reply** or **Review choices** to go to that
question in **Plan**. Choose **View reviews** to open a specific thread or
the Task's **Review** tab. On a Station without Task review, **Review** opens
the Task overview. Opening a request leaves it in **Needs you** until
the Task reports a change.

For a team automation, only the assigned reviewer can answer its question.
Sign in directly on a device with management access. If **Chats** warns
that Task questions may be missing, **Needs you** can undercount them.
Choose **Try again** to refresh the list. Other Tasks remain available.

Choose **Snooze** to come back later. On a phone, swipe left for the same
buttons. **Mark reviewed** hides the current failed pull request checks on
this device. A new failure brings the Task back. Neither action changes the
Task's status or history.

Each row's **⋯** menu holds its actions in one order: **Open chat**, **Mark
done** (or **Reopen** once it is done), **Snooze** with its choices (In 1 hour,
This evening, Tomorrow morning, Next week, each with the time it ends; **Wake
now** once snoozed), and **Discard draft** when the row has a draft. On a phone
the same actions are in the row's Details sheet. On a computer, right-click
anywhere on the row, or press Shift+F10 while it has focus, for the same actions
and to close an open chat. When the item has a browser link, you can also choose
**Open in a new tab** or **Copy link**. Right-click a chat title to open its
**More** menu. Use Shift+right-click for the browser's menu.

Enable **Inbox row actions preview** under Settings → Advanced → Developer
tools to pin a row, see its details, and copy its chat, session, or task ID. The
Pinned section stays at the top of Chats. Your pins sync across your devices.
Station picks up existing pins from this browser automatically. Pins of
third-party sessions and of work on another Station stay on this device. Pinning a snoozed row wakes it.

On mobile, hold a row to select just that chat, even if others were selected.
Tap other rows to add or remove them. You can also start with **Select
conversations** in **Actions for Chats**. The bottom tray offers **Snooze**, **Mark done**, and **Pin** or
**Unpin** for the selection when the Inbox row actions preview is on. **More**
holds the rest: **Delete…** for the selected chats and, with one row selected,
**Details** and, with the preview on, copying its ID. Use **Filter chats**
for Station, Project and status. On narrow phones, Search and Filter are in
**Actions for Chats**. With **Chat workspace** enabled in Settings → Advanced →
Feature previews, swipe left to reveal Snooze and Mark done. The row follows your
finger and snaps open when released. Only one row's actions stay revealed.
**Snooze** opens duration choices, and **Mark done** puts the conversation away.
Swiping itself never runs an action. Mark done leaves running work and history intact.
Choose **Undo** in the toast, or press **⌘Z** / **Ctrl+Z** outside an editor
while the toast is shown; a **Mark done** on several selected rows has one
Undo for all of them. After the toast has gone, search the chat list for the
conversation, find it under **Marked done** in the results, and choose
**Reopen** from its menu.
On a personal Station, open the chat list menu and choose **Review chats**. Pick up to ten open chats across
your projects. Your current chat is left out. Filter a page by title or
project, or go to the next page.

- **Preview text** shows titles, projects and dates. Choose excerpts to see
  recent messages and include up to two short passages per chat. **Add to
  draft** appends the displayed text to your open chat. Review it before
  sending. The agent receives only what you send. Links in excerpts give
  it no additional chat access.
- **Review cleanup** checks whether each chat finished. You can require
  evidence of a merged pull request or a removed worktree and branch.
  Review what will stay open, then confirm the count, for example **Mark 2 done**. Work in progress,
  unanswered questions, approvals, unfinished child tasks and missing
  evidence keep a chat open. **Undo** reopens the chats this review
  marked done if their status is unchanged. Nothing is sent or deleted.

On older Stations with the Open and Settled inbox preview off, Mark done
is saved on this device, like Snooze. A changed status, a
changed attention kind, or newer activity outside a running turn brings the
conversation back; streaming progress during the same running turn does not.
A turn the engine opens on its own, such as its reply when background work
finishes, does not bring it back unless that turn fails, stops or needs you.
Hidden **Third-party** sessions stay hidden through external updates until you
reopen them or bring them into Station.

To bring a chat back early, choose **Wake now** in Chats or in the Inbox. There
is one snooze: made on
Home, in Chats or in the Inbox, it takes the chat or Task out of **Needs you**
everywhere and on all your devices, and waking it anywhere brings it back. An
approval, question, failure or stop also wakes the chat; a finished answer does
not. Until then the chat sends nothing to your phone or computer and is off the
phone's activity card. If you lose connection, your
choice takes effect here and syncs when you reconnect. A newer choice on
Station wins.

Snoozes of third-party sessions and of work on another Station stay on this
device. Their menu says **Snooze on this device until**.
Other tabs of this browser share local snoozes. If the browser cannot save a
choice, it still holds for this page session.

**Discard draft** deletes an unstarted server Draft across devices. It first
offers **Undo** for eight seconds and announces **Draft will be discarded**.
The Undo button replaces the row's discard shortcut; the Details sheet also
shows the pending message. Undo keeps
the Draft; leaving that control or switching Station or account also cancels
the pending deletion. After the window, Station asks the server to discard it
and shows any refusal. On a touch row, the message appears below the row’s
actions. On a row whose chat holds text you typed on this device but did not
send, **Discard draft** clears that text; its toast offers **Undo** (or
**⌘Z** / **Ctrl+Z**), which puts the text back.
A slash command that runs, such as `/help` or `/new`, is not kept as a draft. One
that does not run (unknown, or refused) stays in the composer to correct.

Unfinished conversations stay **Open** after an Agent finishes a turn. Choose **Mark
done** when the conversation's work is done, or **Reopen** to bring it back. Closed
Tasks follow their existing close-on-merge setting. On a self-hosted Station,
[Pull request agent feedback](settings.md#settle-when-merged) can settle the
operator’s chat when its last linked pull request merges. Sending a message
reopens a settled conversation, as does a question, a failure or a stop. At
the end of the chat you can see when it was settled and choose **Reopen**.
Settlement syncs across your devices
and is separate from deletion. **Working** holds running and
monitoring chats and armed check-backs, which show **Waiting**; **Needs you** takes priority whenever input is owed.
Drafts appear as a pencil on the chat row in its current status. Collapse a
shelf to move it below expanded work. Shelf menus let you move sections up or
down, with that order saved on this device. **Settled** is last by default.
A search opens every shelf until you clear it.

**Mark done** settles your own conversations, so it
syncs across your devices. Work still running, or waiting for an answer from
you, cannot be settled yet: Mark done hides it on this browser instead, and
its notice says so ("Hidden on this device. It still needs you."). It comes
back when it next changes. On a **Third-party** session, Mark done hides it on all your devices, through
its updates, until you bring it into Station or search for it and choose
**Reopen**.
Sessions you dismissed on this browser before move to your hidden list once.
**Settled** and **Third-party** show the last seven days; choose **Show older**
for the rest. Search always finds everything.

The sidebar is quiet. **New chat** comes first. It starts the same chat the
dock's own New chat does, and opens Chat when no dock is showing. **Home**,
**Chats** and **Automations** sit above your Projects, with any item you pin from
Customize under them. **Chats** counts the chats that need you. It opens the Chats
page when **Chat workspace** is on, and otherwise the chat dock at its list. A
dock on the left or right has no list: choose **Open chat…** from its **⋯** menu.
By default, **Apps** follows Projects, with an icon for each
app and **Discover** last. A fresh install has only Discover and reads "Apps you add
get their own screen here." **Customize** and **Settings** are labelled rows
pinned to the bottom. **Customize** carries a dot when one of its items needs
you. Your initials beside Settings open a summary of your access with **My
access**, **Profile**, **Ask Station for help** and **Open settings**.
The phone drawer has the same rows, with Customize and Settings at its bottom,
and its New chat closes the drawer and puts focus in the chat's composer.
Select a project to see its configured views as child rows. Use Up/Down inside
the view list, or the header's Layout picker, to change views. The header's
sidebar button collapses the desktop map to a rail of icons, one for each row
above; clicking a project icon opens its views without navigating first.
Conversations and composer drafts stay in the chat dock and its inbox (⌘D).

With the **Orbit** preview on, **Pin to sidebar** adds an agent to
**Orbit agents**. Pins from Customize appear under **Shortcuts**. These
sections appear when you pin something. Select a heading to collapse or
expand its section. Use the heading’s **⋯** menu to move a section up or
down, including **Projects** and **Apps**. Station remembers the layout
on this device. The icon rail shows all the rows in your chosen order.

To keep a Customize item one click away, open **Customize** and press the pin on
its card (**Pin Providers to sidebar**). The item becomes a row of its own in the
sidebar with its own dot when it needs you. Its **⋯** (or a
right-click, or the context-menu key) offers **Unpin from sidebar**, **Move up** and
**Move down** in a small menu that floats over the rows below it, and the item's page has **Unpin from sidebar** in its header. Pins
belong to your account, so they follow you to your other devices. Without an
account on this device the pin is unavailable and says why.

Selecting a project in the sidebar opens its workspace and makes it the default
for new chats. An existing chat stays with its original project. Choose a
different Project in the new-chat composer before starting a conversation.
The next sidebar project selection updates that default again.

To give a project an icon, open its settings and choose the icon beside its
name under **Basic info**. Station suggests artwork it finds in the project
folder, such as a favicon, app icon or logo. A repository without a custom
icon uses detected artwork automatically. You can also upload a PNG, JPEG, WebP or ICO image of up to 128 KB,
type an emoji or short symbol, or choose **No icon**, then **Save**. The New
Project dialog offers the same choices. Clearing a custom icon restores detected
artwork; **No icon** hides it. Choose **Use detected icon** in Settings to
restore automatic detection. Links and file paths are not accepted
as icons; if a project's existing icon can't be shown any more, such as one
saved as a link before that, its settings say so and ask you to choose a new
one. The icon appears beside the project in
the sidebar, the project switcher, Home and chat rows, their details, and on
the project page. Without one, those rows show the project's colour (the
phone's chat list shows a folder instead) and the project page shows its
initials. A row for work on another Station shows
neither, since its project belongs to that Station.

### Prepare a visual skill

Choose **⋯** then **Use a visual skill** in the start composer to browse
installed visual skills, including when only one Agent is ready. A card describes its purpose, example and owning plugin. Choose
a card and fill its text or choice inputs, then choose an Agent, Model and
workspace. This prepares an unsent chat. Attach any required files using the
ordinary composer, assign files to the named roles when shown, and send
explicitly to start. Stations that expose inventory without execution support
show previews and refuse starts.

Guided mode keeps preparation above the conversation. After starting, select
the skill title to see its inputs, expected outputs, history and stage actions.
Alongside chat places it beside the conversation on wide screens and above it
on phones. Chat mode keeps the same conversation with a compact skill header.
Questions, approvals, transcript, artifacts and Stop keep their ordinary
conversation controls when switching modes. Declared outputs are expectations;
actual results appear when the Agent produces them.

Guided and Alongside chat show eligible questions one at a time.
On a phone, choose **Answer** to open the question. For a group, **Next**
checks the current answer. **Back** lets you change it. **Review** shows
the whole editable group. Only **Send** sends the answers. A single question
needs no review step. Switch to Chat for the full form without losing your
draft. Private questions and tool requests keep their usual controls.
If the Agent asks in plain text, reply in chat.

The prepared selection, scalar inputs and inert composer file-role choices
persist with the selected Station's scoped chat draft. Reload restores a bounded
display preview; Send checks the current installed source again. A failed, busy
or offline send retains that selection and
never queues it for automatic replay. A changed source requires a new review.
Use **Remove unsent visual skill** to deliberately return to ordinary chat.
**Prepare another stage in this conversation** binds a new unsent preparation
to the current recorded stage; sending still requires the same source to be
available. **Browse apps** opens Apps › Discover while retaining the picker
inputs and choices. Return or browser Back refetches the inventory and setup;
it never installs a plugin or starts the skill automatically.

A source can declare other named stages or a rich view. Preparing a named stage
keeps this conversation and checks the same installed package. **Open declared
rich view** uses its existing workspace pane occurrence and isolated host;
when the pane, source or permission is unavailable, the guided controls remain
available. Rich views can answer current nonsecret question rounds and prepare
an unsent next stage. Secret questions and tool approvals use the ordinary
conversation controls.


### Station status, updates, and alerts

Open the Station control in the toolbar, then **Station details**, for connection
repair, pairing requests, local-service recovery, and recovered-copy information.
On the full-screen mobile chat surface, tap the Station indicator to open details.
These local facts remain readable when the selected Station is unavailable.
Blocking work restrictions also appear in the workspace. Recovered-copy warnings
stay available until the underlying condition clears; restoring a copy does not
transfer execution authority.

The sidebar **Updates** control opens one panel for the app and connected server.
Their actions remain separate. The desktop app update includes its built-in
server; a separately installed server keeps its own update and restart steps.
The app's download policy is in the panel; server policies remain in Settings.

Toasts report short outcomes. Hovering, focusing, or opening their details pauses
the reading time, as does leaving the app. A desktop shows two at a time and a phone
one; the rest wait behind one row, **{n} more · View all**, with **Dismiss all**.
Station keeps no list of past alerts. What needs you later has its own entry in
**Inbox**, such as a failed chat or a message that was not sent.

### See what needs you

Open **Inbox** with the bell and **Open inbox**, or search for it. It has three
parts:

- **Needs you:** approvals and questions first, then what failed or stopped.
  You answer a request right there. Each failed chat, repeatedly failing
  automation or unsent message has its own row. If a restart stopped several
  chats, they share a row. **Show** lists them, and the number counts each
  chat. A question an agent left on a Task stands here too, and
  so do your automations while Station can't run them.
- **Working now:** what is running, with **Stop**. On a phone it is one line
  that you can open.
- **Finished:** what is done and what came of it, such as "6 files changed". What
  failed and is over is here too, with a warning mark and its time. A
  dot marks a chat you have not opened yet, on any of your devices.

The number on the bell is the number of things under **Needs you**. A failed
chat leaves it when you open it, continue it or mark it done. Chats that failed
before you updated to this version are listed apart and are not counted. A
question on a Task counts until it is answered.

Right-click a row, or hold it on a touch screen, for **Mark done** and the
snooze choices. With **Swipe actions** on, a phone also shows them when you
swipe a row to the left. Marking a finished entry done also marks its chat as
opened, so it leaves Home and your other devices. **Undo** brings both back.

A snoozed entry waits behind one line, such as **2 snoozed**, and is not
counted. **Wake now** brings it back early.

Choose a Project beside the heading to see only its entries; Station remembers
the choice on this device. The search in the top bar finds entries by title,
text and Project, snoozed ones too.

If something new arrives while you are on a list, its rows stay where they are
and the heading offers **Show 1 new**. An entry that is over, for example because
you answered it elsewhere, leaves once you are no longer on the list. On a large
screen the entry you choose opens between the two lists.

**Notification settings** are behind the gear, on a phone in the **⋯** menu.

A chat stands here once, however many things are open in it. Its card names each
of them, and every request keeps its own text and buttons. Choose the chat's name
to open it. While Station can't be reached, you can go on writing an answer; you
can send it, or allow and deny requests, once it is back.

If a message could not be sent, this device keeps the text and shows why.
Choose **Open chat** to see the message in context. When available, **Send now**
retries the message without sending a second copy. **Discard** removes it from
this device. While Station checks whether a message arrived, you can wait.

### Finish setup and return

When no Agent can respond, the chat dock's new chat shows a setup card above your message.
It lists each Agent with its status and repair, and offers engine setup, a
provider and **Check again**. Each Agent's **Details** holds its
reason and any installation steps,
commands, and links supplied by that engine’s integration. Commands are shown
for you to run; opening a guide does not install software. Install engines on
the computer running Station, including when using Station from a phone.
Claude, Codex and Muse account management opens their existing in-UI sign-in flow;
other integrations retain their own authorization instructions.

If New Chat offers **Connect**, **Set up**, **Edit agent**, or **Open
Customize**, use that action to open the owning setup page in Customize. The picker steps
aside and collapses the chat dock while keeping your chosen workspace, Agent,
Model, and selected context.
Use **Return to New Chat** in the inline setup notice when finished, **Cancel
return** to stay, or browser Back to return to the page you left. Station rechecks setup before selection;
that manual return sends no message. For a written Home goal, readiness of the
selected agent returns you automatically and resumes the original request after
revalidation. A failed read keeps the request unsent. If a choice was removed or
access changed, choose an available option.

**Cancel return**, opening a fresh New Chat, navigating elsewhere, changing
Stations or authorization, and reloading the page end this temporary return
flow. Connection changes you already saved remain saved.

### Keep a scheduled-job draft through setup

If Add Job needs an agent, use its setup action. Station prefers repairing an
existing eligible agent's provider or configuration; it offers agent
creation when none exists. The dialog keeps its name, instructions, schedule,
provider and other fields while the setup page is open. Browser Back or the
return action restores that draft; verified readiness returns automatically.
An existing job waits for its selected agent to be ready before returning.
The job is saved only when you submit it. Changing Station or access, cancelling
the return, or reloading ends this temporary draft journey.

Opening a page through app navigation reveals that page instead of
leaving it under maximized chat. On a phone, chat collapses so the destination
can use the screen. Explicit maximized conversation links still
open chat at their requested size, and the prior chat size remains available
when you return to the conversation.

### Read child-work outcomes

Child-work cards distinguish **Returned result**, **Provider summary**,
**Child message**, and **Provider error**. Older text may show that its source
was not recorded. A summary or transcript handle alone does not establish a
returned result. An existing completion notice is corrected when a later
structured tool return arrives from the same Station and child.

A background shell command an engine started (or a monitor watching one) is
not a subagent: its card shows a terminal mark, the command line and, once it
ends, its exit code, and a group counts it as a background command.

Every background-task row expands to its full title, status, start and end
times, and, for a tool, which tool ran and a one-line summary of its input.

The background-task sheet shows recent tasks only (its footer says so). Older tool rows and
closed-chat history can be omitted; counts marked **shown** describe retained
rows. Closing a chat does not stop its child work. Open its chat from the inbox to inspect the
Session history available from that Station. Missing snapshot evidence keeps an
outcome unresolved rather than declaring success.

### Send a follow-up while an engine works

For a running Codex subagent that supports direct instructions, expand its
card and use **Send to** that subagent. Station shows those instructions and
their delivery status separately from the engine transcript: sent, **Not
sent**, or **May have reached the agent**. Sending requires permission to continue the
chat and an operator or device grant that can operate it. If delivery is
unconfirmed, **Check** looks the saved instruction up in the subagent's history
and never sends it again; Station will not automatically send a new instruction.
Once the saved one is resolved, you can submit a new instruction if the
subagent is still eligible. Some Codex
subagents cannot accept direct instructions. Older Stations need an update to
offer this control.
In the subagent's own chat (**Open chat**), each sent instruction is a message in
its transcript, marked **Steer**, with the same delivery status. One the engine
recorded sits at that prompt and appears once; one it has not recorded yet
follows the latest messages. An instruction sent by someone else, or from
another app, names its sender or app. **Show later instructions** at the end of
the transcript reads instructions beyond the first ten. An unconfirmed
instruction you sent is the last message, with **Check if it arrived**, and
**Discard** in its **⋯** menu.

Keep typing during a turn. **Queue** holds your message until the turn finishes,
and **Steer** delivers it into the running turn when the engine supports it. Tap
the crossing-arrows mode button before **Send** to switch for this chat, or set
your account default under **Settings → Your account**. A Station-managed turn takes the steer at its
next safe boundary. An ACP engine with interrupting steering stops the running
step before continuing with your instruction. A steer appears with an outline
while waiting for acknowledgement.

Select the count in the message box to open **Waiting**, the list of messages
that have not gone yet. Use the grip to move a
message, tap its text to edit it, or swipe left to reveal the trash icon. The
More button reveals the same action. On a supported running turn, the green
arrow on a queued text message steers with that message. **Stop** remains
separate.
You can attach files or dictate during a turn. In the parent chat, Steer carries text only, so a
message with files is queued: Station keeps the files with it and sends them
when the turn ends, and the pending row names them. On a Station that cannot
hold files yet, they wait in the draft, which says why, until you send it after
the turn ends.

If the engine stops offering the model a waiting message asked for, Station does
not send it on another one. The chat's status says how many messages are waiting
and leads to **Choose a model**, above the same list. The nearest model is
selected there. Use it for all waiting messages or only the first. New messages
wait behind it. To drop a message instead, cancel it. If the model comes back,
the messages go by themselves. With Station's own engine they also wait while
the model's provider can't be reached, for example when Ollama isn't running.
Nothing is sent meanwhile, and they go by themselves once it answers.

If Station can't send a message at all, the status says **1 message wasn't sent**
instead, and the list shows it first, with the reason and what you can do.
Pressing **Not sent** in a list of chats, on Home or in the Inbox leads straight
to that message.
When available, **Send now** puts the refused message at the end of the queue.
If the engine needs a new chat, the message goes there without its files.
The list names the files so you can attach them again.

The app attempts to save a text message on this device before sending it. If
the write fails or times out, it sends without that saved row and keeps the
saved draft. If the app closes or
the connection drops before Station answers, the app asks Station what happened
at its next launch or reconnect: a message Station never received is sent once,
with the same identity, and one Station may have started is kept and marked,
never sent twice. If Station accepts the reconnect send into its inbox, the local outbox
settles that row. If a later delivery lookup finds it queued, the local row
remains for inspection. A message with attachments or a visual skill keeps its draft
until Station answers instead.

You can go on writing while Station restarts for an update. A text message waits in the
chat and goes out once, by itself, when Station is back. A message that needs a part this
page never loaded, such as one with a quote, returns to the box and says so. So does a
message with files, which come back with it. If the update replaced the page itself, the
words stay in the box and the notice offers **Reload**. When another part of the page is
missing for that reason, one notice says that Station was updated and offers
**Reload Station**. Station always asks before a reload you press, as text you
haven’t sent may be lost.

If Station cannot confirm delivery after three automatic checks, the row shows
**May have reached the agent** and pauses those checks. **Check if it arrived**
shows what Station knows without resending the message. While delivery is
uncertain, **More delivery actions** can offer **Copy message** and **Discard…**.
Discard removes the saved row after you confirm.

If Station confirms it never received the message, the chat shows **Not sent**.
If **Send now** is available on that message, select it to send the same message
again without creating a second copy.

Once Station confirms a turn started, a late network error does not queue that
message again.

Until the agent has a message, its bubble is outlined rather than filled. On
the way there it shows no text, only a small mark beside the bubble (hover it,
or use a screen reader, for its words):

- a turning ring while it is **Sending**, also while another open window of the
  app is sending it; the outline is dimmed
- a check once Station has **Received** it. The mark's label adds **Safe to
  close the app** when Station keeps running without the app, or **Keep the app
  open** when the app's own Station stops with it. The composer's status pill
  says **Starting** at the same time.
- once the agent has it, the bubble fills and the check fades out

When something needs your attention instead, the bubble opens one short line:

- **Sends when connected**: kept on this device until Station can be reached.
  Home can't start a new chat then: the text stays in its box, whose last line
  says so and offers **Try again**
- **No answer yet. Resends only if it never arrived.**, after a send that got no
  answer: when Station can be reached it is asked about the message, which is
  sent once only if it never arrived. There is nothing to press
- **Waits for the unsent message above**: messages in a chat go in order, so a
  message waits until an earlier one that was not sent is sent or discarded
- **Waits for its own Station**, for a message written for another Station
- **Not sent**. When available, **Send now** retries the same message.
  **Discard** removes it. To edit a queued message in place, choose **Edit**
  from its **⋯** menu when offered. If you need to answer a question first,
  choose **See the question**
- When a queued message offers **Send again**, pressing it sends the same
  text and files as a new message. To change the text first, choose **Edit**
  in the message’s **⋯** menu, then **Send now** when ready. If Station can’t
  tell which provider to use, follow the instructions on the message instead
- **May have reached the agent**, with **Check if it arrived**, which asks
  Station again and never resends
- **Not confirmed**, for a message this device sent with no answer from Station
  (for example a send that was stopped)

A message that may have reached the agent, or got no answer, is never discarded
automatically:
**Discard…**, in the **⋯** menu on the message or in **Waiting**, states the
risk and removes it from every open window only after **I checked, discard it**.
The unconfirmed message does not hold back later messages.

The chat status says **Needs you** for both questions and tool permissions. Approval takes priority when both wait. Background work keeps
its count and elapsed time visible after the main turn ends. Elapsed time uses
words such as **2m 1s**.

Quiet turns show elapsed silence without guessing that an engine retried. Retry
status appears only when the engine reports it. The **Drafts** icon opens **Saved
drafts** (also Ctrl/Cmd+S in the composer). Save a copy of an unsent prompt,
including attachments and quoted context, then choose it from any chat on this
device to put it in that chat's composer. Saving leaves the current message in
place; restoring replaces the destination composer's content without sending it.
Drafts are stored in this browser or app on this device, not synced to other
devices, and belong to the person who wrote them. Older ones are marked **From
before the update**. Each keeps up to five images and lists any dropped or unreadable ones.
Delete one with the bin beside it; **Undo** puts it back.

If you see **Draft not saved** or **Storage on this device is full**, delete saved
drafts you no longer need. The message and attachments stay in the composer and
your other saved prompts stay unchanged. Then choose **Save current prompt** again
before closing the chat. The trash icon clears the current message. Hold or
focus either icon to read its label.

If you use several tabs, finish saving in one before editing in another.
Editing or clearing a message keeps drafts already saved in other chats.
Reopen **Saved drafts** to see prompts saved in another tab. Station can’t
merge edits made at the same time.

Choose **Settings › Chat › Return in chat** to change
Return behavior on this device. Touch devices default to a new line; desktop
Return sends. Shift+Return adds a line and Ctrl/Cmd+Return sends.

### Mention project files and earlier chats

Type `@` to mention a file, a folder or another chat. You can type it anywhere
in the message, including after an opening bracket or quote. The menu shows
**Files** from the chat's project folder, when it has one, and **Chats** with
their title, project and how recently they changed. The closest matches come
first, and files your `.gitignore` excludes, such as dependencies and build
output, are not offered. Chats whose names match come before chats whose
messages mention what you typed. Choose a result with the arrow keys and
Return, or tap it. A message can contain up to 64 file or folder mentions. A
chat you cannot add, such as one already mentioned, stays in the list with the
reason under its title.
### Reference project files and earlier conversations

To browse the Project's folder, open its **Files** tab and choose **Browse
files**. Station opens the Files pane in **Chats** for that Project. On personal
Stations, **Add files** or **Add a folder** puts files in the Project's
[Library](concepts.md#library), alongside files kept by its Tasks. To index
searchable material, use **Knowledge** on the Files tab.

In a project chat, type `@` followed by part of a file or folder path, then
choose a result. A message can contain up to 64 file or folder mentions.
Station keeps a compact chip in the draft. When you send the message, it
expands a file selection to a quoted full path within the selected workspace. Saved drafts retain the chip. If the
workspace changes, or you reconnect or re-pair with different access, Station
refuses to send the stale reference until you remove it or return to its
original scope.

#### Reference a pull request

Type `#` in a project chat's reply to pick a pull request.
The pull requests linked to this chat come first, then the repository's
recent ones. Type words to search titles (on GitLab, only the recent list), or a number such as `#4242` to find
an older pull request. Arrow keys move through the list; Enter or Tab
chooses. The draft shows a chip, and the sent message links to the pull
request's page. A GitLab merge request reads `!4242` rather than `#4242`. When the chat is not linked to that pull request yet, Station
offers **Link** so it appears in the chat's pull requests; **Not now** leaves
it unlinked. The menu says so when the project has no repository remote or
no supported forge. Each search reads the repository through the host's
`gh` or `glab` login.


#### Cite part of a message

Select text in an answer and choose **Cite** to quote it in your reply. With a
mouse, **Cite** appears beside the selection. In the Station phone apps it is
in the selection menu, next to Copy. In a phone browser, **Cite selection**
appears above the message box. The quote appears where your cursor was as a
numbered marker, such as “1, with a chip above the message box showing the
quoted words, and the cursor stays after it so you can keep typing. A reply can cite up to 16 passages.

You can also cite your own messages, tool output and text in a visual reply,
and tap a quote chip to
add a comment for the agent or go to where the text came from. Its × removes
it.
The sent message shows each quote as a card with your comment. Choose a card
to jump back to the original text, which is highlighted for a moment. If the
text has changed since, Station shows its message and says so.

The composer's **+** menu groups what you can do from the message box: add to
the message (**Mention a file or chat**, which types `@`, and **Commands**), work in the chat's project
(**Open terminal** opens a shell in the bottom dock, where this chat works;
**Open in Chats** opens the chat on the Chats page, filtered to its project,
where its panels sit beside it; **Delegate…**), and change the
conversation (**Continue with another agent…**, **Reset agent context…**). An
unavailable row says why. With the Chat workspace preview on, the chat and its
panels already sit side by side, so **Open in Chats** is not offered. A plugin
layout that owns the chat keeps its own **Open in** entry.
With that preview on, a computer has a right and a bottom panel on every page;
the two buttons at the top right show and hide them. In **Chats** they work with
the open chat's project. A terminal stays in the folder it was opened in when you
pick another chat: its tab names the project, and it offers to open one here.
**Changed files** and **Task context** are in the
chat header's **⋯** menu. Choose a changed file to open it beside the chat, or
over the chat on a phone, where **Back** returns to the conversation.

A chat can work in a separate copy of the Project's folder. **Files**,
**Changes** and **Terminal** beside it then work in that copy too, also while
the chat is folded away, and so do Commit, Push and pull requests. The line
**In this chat's separate copy** says so. With no chat open they work in the
Project's folder. A commit message or a comment on a line that you haven't
finished stays with the folder you wrote it for. If the copy was deleted, the pane says that instead of
showing another folder. Beside an old conversation that never ran in a copy they
work in the Project's folder and say so. Before a new chat's first message they
work in the Project's folder too and say so. If the chat then gets a copy, a
terminal you had open keeps running under **Project (1)**. Beside a chat that runs on another computer they
say so, because its files are there.

A mentioned chat shows `↗` before its title in the draft. Tap its chip to open
that chat, or its × to remove it. With a mouse, you can also drag a
conversation's row from the inbox into the composer. By touch, type `@` or
choose **Mention a file or chat** from the **+** menu instead: holding a row
selects it or opens its Details. The Chats list covers the 100 most recent chats
returned for your access. A message can
contain at most eight conversation references. Station
sends a link to the selected conversation, plus one line naming its id and
asking the receiving Agent to read it with the `read_conversation` tool; it
never copies that conversation's transcript into the prompt. An Agent with
Station Control can then page through that conversation because you
referenced it; see
[reading a referenced conversation](https://github.com/kontourai/station/blob/main/docs/guides/self-configuring-agent.md#reading-a-referenced-conversation). Titles are displayed as plain text, and the link is
generated from Station's conversation identity. The `@` menu only offers source
metadata allowed by the current access. At send time, Station checks the
reference's captured Station and access scope. If that scope
changes before send, Station refuses it instead of silently resolving it under
the new account. Hosted/shared destinations do not offer chats in the `@`
menu until the server can prove that exposing the source title and link
to that destination is permitted.

## Use a skill

Open **Customize › Skills** and search **Your skills** by name or description.
Select a skill for its instructions, source and other details. Choose
**Readable** for formatted Markdown or **Source** for the original text.
The source label identifies where Station loaded the skill.

Choose **Use**, fill any required inputs, and select an Agent. Blank optional
inputs use their declared defaults. **Preview instructions** shows the message
with those values applied. **Start chat** opens a new chat and sends that
message using the Agent's configured tools and permissions.

To add a published skill, choose **Browse**, select it and review its
instructions before choosing **Add to my skills**. **New skill › Import a .md
file** imports standalone Markdown and reports the outcome of each file.
Open an imported skill from its result to review and use it. Import copies the
skill's Markdown. Load plugin packages through **Apps › Library**. A
front-matter block Station cannot read as a skill header is removed from the
imported body. Its description is kept when it is a single line of plain
text of at most 1,024 characters.

When the Station's computer has saved Codex prompts, **Import from Codex…**
lists them with nothing selected. Tick the ones you want and choose
**Import**. A prompt whose name matches one of your skills, or another prompt
in the list, asks for a new name in its row. Station copies each prompt into a
new skill: the prompt's `description` becomes the skill's description, and the
rest of its front matter is left out. Placeholders such as `$1`, `$ARGUMENTS`
or `$NAME` are copied as written; Station's own inputs use `{{name}}`, so edit
the skill if you want Station to ask for them. Station imports up to 32 prompts
at a time and leaves the Codex files unchanged. **Undo import** removes the
skills the import created, until you close the import window. Only the Station
operator can import from Codex. **Import from Codex…** is not offered when the
Codex home or its prompts folder is a symbolic link, as in some dotfiles
setups.

For a writable skill, **Edit skill** opens its definition and command settings.
**Back to overview** asks before discarding unsaved edits. Package-owned or
plugin-served skills show the server's read-only reason and keep editing
unavailable.

## Start Your First Task

Open **Tasks** in a Project and choose **New task**, or choose **New task**
from the Project’s sidebar menu. Enter a title and choose **Create**. This
adds the Task to the list and leaves the title field ready for the next one.
The agent waits until you start work. **More** lets you add a plan and
choose from the Project’s agents. Folding these options keeps your changes.

To work out the plan with an agent first, follow these steps.

1. Choose **More**, then open **Task options** (⋯) and choose **Plan in chat**. Review the draft before sending it. Use the chat’s Project control or **Run settings** to change the Agent, Model or Approval settings.
2. Refine the idea in chat, or accept an immediate proposal for a clear one-liner.
3. Choose **Create Task** on the proposal to keep its plan and link the chat, or **Not now** to go on without a Task. You stay in the chat; **Open Task** on the card leads to the Task. Accepting does not assign an Agent or start an execution Session. The Task lists the chat under **Chats**, where you can unlink it.
4. To start work, [ask an agent inside the Task](#5-ask-an-agent-inside-the-task). You can choose a different Agent from the one that proposed it.

In new chats and New Task conversations, drop an image onto the composer or paste
a screenshot into the text field (Ctrl/Cmd+V on desktop). On a phone, use **Attach** to choose an image. In the Android app
you can also share images from another app to Station, then pick a
conversation or **New chat** in a project. Review its thumbnail and remove it
before sending if needed; tap a thumbnail to see the image full size. **Attach**
always adds more files. If you send while a file is still uploading, the
message waits and goes once the upload finishes; a failed upload offers Retry.
The existing Task room, Project channels and agent-thread replies accept
images the same way, including messages with only an image; their room composer also retains **Paste image** on supported touch devices. You can attach up to five files, 5 MiB
each and 15 MiB combined. Keep unsent local files in the open draft; reloading
does not restore them. A file stays as long as the chat or Task it belongs to; in
a Project channel, as long as its message stands. When the computer Station runs
on is almost full, new files are refused until there is space again. If a Project channel
pauses attachments while its file store is repaired, it says so; remove the
files and your text still sends.

On a phone, tap an image to open the full-screen preview. Swipe left or right
while the image fits the screen, or tap the chevrons below the image. Pinch to
zoom and drag to pan. Open **⋯** for fit, actual size, and zoom controls. Use
the download icon to save the current image.

An existing chat can become a Task through **Make this a Task** in its More menu.
The **Add to Task** picker also offers **Make this a Task** for an answer or input.
**Make this a Task** prepares shaping in the same chat without clearing your
unsent text or staged files. If a turn is running, the shaping request waits as
a follow-up. Navigating away or changing Station while the request is being
prepared cancels it. Type any focus or refinement as your next message. New
Task mode stays on through clarifying questions and reloads until you accept a
proposal or choose **Stop shaping this Task** in the chat’s More menu. No Task
is created until acceptance.

To keep one chat as your personal agent, the Station operator turns on **Coordinator chat** in Settings → Agent runs, then you choose **Make this Houston** in the chat's More menu. Home then pins it with **Talk to Houston**, and Station tells it when your work needs you, fails or finishes. See [Houston](https://github.com/kontourai/station/blob/main/docs/user/houston.md).

### Bring an issue into your backlog

On a personal Station, open a local **Project → Tasks → Import issue**. The
Station operator can browse open issues from the Project’s GitHub origin
using the host’s signed-in GitHub CLI. This works without a GitHub Projects board.

Search by words, issue number, or a plain GitHub issue URL. Try `label:P1` or
**Assigned to me**. The **Save search** pin keeps the query on this device for this
Project and account. Choose a result to review its description.
Issue descriptions and Task proposals render Markdown, including read-only
checklists. Remote images stay unloaded. Open the issue number to see the original.

- **Add to backlog** creates a Task with the issue link, description excerpt
  and recent comments. It starts no agent. **Open Task** returns to work
  already linked to that issue.
- **Discuss in chat** opens an editable draft. Keep the opening line to
  remember the issue in this chat. When you send the draft, the agent
  checks the issue and Project, recommends a next step and explains why.
  It can ask a question, check for duplicates, suggest a first slice or
  recommend dropping the idea. Supply the details if it cannot read the link.
- **Customize how the agent helps** lets you change those instructions,
  remove them or add your own. You can reuse text-only saved prompts
  up to 1,200 characters long.
  **Save for this Project** keeps your choices for this account on this device.
  To undo them, choose **Restore defaults** and save again.
- Review the goal, checklist and first step. If the proposal omits the
  original issue or names a different one, choose whether to link the original
  or create without a link. Ask for a correction if the plan itself is wrong.
  Only **Create Task** accepts a proposal. One open Task can use the issue
  as its primary source.
- To keep a second link, choose **Attach to an existing Task**.
  This leaves the Task’s primary issue unchanged.

For another tracker, paste a plain HTTPS link without a query or fragment.
You can attach it or prepare a draft. Add the issue details yourself.
To import the issue itself, [connect Jira Cloud or Linear](#connect-jira-cloud-or-linear)
and use **Trackers**.

Import leaves GitHub unchanged. The separate
[Task tracker follow-ups](settings.md#task-tracker-follow-ups) setting can bring new comments and check results into the Task brief.
For multiple proposed Tasks, the [Project coordinator](settings.md#coordinator-in-general)
can also review a list of work with you in `#general`.

### Send an update to GitHub

On a personal Station, as the operator, open a Task created from a verified
GitHub issue and go to **Details → Written to the issue**.

1. Choose a comment, Task link, kept pull requests, completed Task summary
   or status label. A Task link posts a comment linking back to the Station Task.
   Enter the HTTPS address your team uses to reach Station. The link grants no access.
2. Select **Review GitHub update**. Check the open issue, the GitHub account
   and the text. **View source** shows the Markdown behind a post. Anyone
   who can read the issue can see what you post.
3. Choose **Send to GitHub** or **Cancel**. Each update needs a new review.
   Editing the Task alone sends nothing.

Status updates require a matching `status:` label, such as `status:ready`.
Station leaves unrelated labels alone. **Triage** and **Canceled** stay local.
If Station offers **Record skipped update**, you can keep the reason in
the history without sending anything. For an unconfirmed update, check the
issue before doing anything else. Station blocks another copy.

### Connect Jira Cloud or Linear

1. On a personal Station, in a local **Project → Tasks**, select **Trackers**. Choose
   **Jira** or **Linear**. Set up the account on the host or an owner device
   with permission to manage access.
2. For Jira Cloud, enter the site (for example `acme.atlassian.net`), project
   key, Atlassian email and an API token for that site. For Linear, enter the
   workspace slug from the URL, team key and a personal API key. Use **Get a
   key** for the provider’s settings. Choose **Connect**. Check the name and
   board before continuing. Each Station owner can connect one board per
   provider per Project. The host needs an unlocked OS keyring.
3. **Browse**, search title words, or paste a key or canonical link. Review
   the issue, assignees and destination Project. **Add Task** copies the title
   and up to 12,000 characters of the description into Station. It opens the
   existing open Task in this Project if you already imported the issue.
   Anyone who can read the shared Task can see the imported material.
4. Leave the connection read-only or open **Trackers → Settings**. Enable
   reviewed comments to post individual kept GitHub PR links or approve and
   post a completed Task’s summary. For Task links, supply the HTTPS origin
   where your team opens Station. Map the current and desired statuses to
   different workflow states to enable moves. **Save** changes only Station.
5. Open **Task → Plan → Review issue** and check the issue. Confirm each
   outgoing change separately. The issue can only move through provider
   transitions that Station can verify. A completed Task with kept PRs needs
   all of them verified merged before sharing a result or moving to Done.
   Check **Details → Written to the issue** for attempts. Retry a refused
   change from the review. If delivery is uncertain, inspect the issue
   directly. Station blocks a repeat to avoid duplicate posts.

There is no background polling or automatic write on a Task change. To remove
a credential, choose **Disconnect** in the board settings and confirm. This
keeps the Task, plan, links and history. Revoke the API key with the provider
if it is no longer needed.

### Work with a linked Task

On a Project's Tasks board, a GitHub issue offers **Start Task**. It copies the
issue's description and latest comments into a new Task and links back to the
issue; if the issue already has an open Task, Station opens that Task instead.

After reload, an accepted card offers **Open Task**. The complete accepted proposal becomes the Task's plan. If saving the plan fails after creation, the proposal shows a recovery error: retry **Create Task** to finish saving the same Task.

The Task opens on **Overview**, where you can read its goal, checklist and
Activity. **Plan** holds the one text that says what to do. If a Task was made
with a description only, that stands there until somebody changes it; the first
change makes it the plan. An agent that starts on the Task reads the same text. Choose **Chat** to open the Task room. Press Enter to send, or
Shift+Enter for a new line. On a phone, Return adds a line and the round send
button sends. You can write the next message while one is being sent; a reload
keeps it. If Station doesn't take a message, its text comes back into the box
with the reason.
If Station doesn't answer, it keeps trying for ten minutes, and never posts a
message twice. A reply in an agent's thread works the same way.
An unsent draft is kept for each room and thread in this tab. Losing the
connection does not clear it. Messages from one person within a few minutes share one name and avatar, a divider marks each day,
and agents have square avatars where people have round ones. New messages
follow the newest message while you are at the bottom; if you scroll up, the
room keeps your place, marks where new messages start, and **N new messages**
returns you to the latest. **Load earlier messages** appears above the visible
history. A Project channel keeps the latest 500 messages in view: at that point
it says so instead of offering more, and when new messages unload older ones,
a note says so above **Load earlier messages**. A failed agent request stays in the room
with **Retry** and **Open run**. When you ask an agent, the latest saved brief is included by default.
Clear **Include brief** to leave it out of the request. Long replies ending in a
question mark open in full. Choose **Show less** to fold one.

Choose **Keep** on an agent answer to save it on **Overview**. Look under
**What came of it so far** while work continues, **Waiting for review** during
review, or **What came of it** when the Task is done.

A leading … means you’re reading the end. Expand the preview to read the whole
answer, including any progress notes. **Inspect evidence** opens the record for
that answer. **Open full run** takes you to its conversation.

A test result in the text is the agent’s report. **No claim linked** means
nobody has linked a supporting claim to that answer. For the source and any
linked claim, open **Details → Answer details**. With Task review enabled,
check **Details → Verification evidence** separately for recorded reviews and gates.

**Details → History** shows where the Task was and for how long, who had it,
and who changed what. Everybody who can read the Task sees the earlier text.
History can group consecutive Plan edits by the same person on the same device
for up to 30 minutes. If a plan exceeds 12,000 characters, Station skips the
second copy and says so in the entry. An entry identifies the sign-in used
for a change. It cannot prove who was at the keyboard. To remove text that
shouldn’t be there, open **⋯** on that entry and choose **Remove this text…**.

For engines that can resume, idle agent threads remain available after restarting
Station. Ended or replaced runs still require a new agent request.

Create Tasks from a Project; Home no longer offers a first-task card.
Existing guided starter links keep their focused title entry and dispatch receipt. If the Agent is unavailable, Station
shows the setup reason without creating a Task. If a start has an uncertain
outcome, inspect that Task rather than creating another to retry it.

When an Agent reports a plan, its row under **Working now** on Home shows how
many steps are done (**3/5**) and a thin bar, except for work on another
Station. A running Task also shows the step it is on (**Step 4 of 5**) on its
board card and Project task row. Home refreshes the plan every few seconds. On
those two, **Earlier turn** means the latest available plan predates the current
turn, and **Canceled** or **Failed** follows the step when a turn ends with steps
open.
Without a plan there is no bar. The count comes from the Agent and never
marks a Task done or satisfies a gate.

Task status alone does not establish that work passed a gate. Read the run and
review evidence. The [Starter Work guide](https://github.com/kontourai/station/blob/main/docs/guides/starter-work.md) explains
how Station preserves the same work identity through retries and response loss.

<a id="review-activity-without-changing-your-place"></a>

## Read Child Conversations

With the Chat workspace preview on, choose **Map** in **Chats** to see which
chats started other work. Expand a Project to follow the lines. On a computer,
select a chat or sub-agent to see its details and open it. On a phone, tap the
indented row to open it. Choose **List** to return to the usual layout.
Station remembers your choice on this device. Both views use the same filters.

If a connected Station stops answering, **Offline** shows when it was last
seen. Previously visible titles can stay dimmed while the map is open. They
cannot be opened until the Station answers. After a reload, an unreachable
Station has only its name. If access changes, its old titles disappear.

Open **Agents** from the chat menu or the status above the composer. The
panel follows the open chat. On a phone it opens as a sheet. Agents that
need your answer appear first, with their children indented below them.
The three latest results are visible. Choose **older results** to see more.
Tool calls stay in the transcript. The **Work** inspector also lists running
commands and monitors.

A **Delegated chat** opens as its own conversation. You can reply there
when you have access. A **Sub-agent** runs inside the parent chat. Its
**Stop** button appears only if the engine can stop it independently.
Choose **Open parent** to return. If a Codex sub-agent cannot take a direct
message and you have its parent open for writing, **Ask through parent**
sends your words with the sub-agent’s name to the
parent as a visible message. The parent decides whether to pass it on.
A busy parent may queue the message. Its existing draft and files stay put.

Choose a sub-agent in **Agents**, or **Open chat** on a subagent card, to read its
transcript in the chat pane, laid out like any chat: the subagent's prompt,
then its tool calls and answers. The title becomes **Parent chat / Subagent**;
choose an ancestor to return to that chat without losing its draft or reading
position. Escape returns one level. On a phone, the title names the subagent
and the line under it names the parent chat; use the back button or swipe
from the left edge. The reader opens on the
latest messages; earlier ones load as you scroll up. A running child that
accepts instructions has a message composer. When its active turn accepts
images, use the paperclip or paste a screenshot, then choose **Send**.
You can send an image on its own. Other child transcripts stay readable and
refresh while running.

If a tool result has no recorded text, the reader says **Text output unavailable.**
This does not mean the tool produced no output.

Use **Home** or the inbox to find work. Notification and session links open
that session in Chat, including attached records and sessions whose Agent
was deleted. Older Activity links still work: a session link opens its reader,
and a collection link opens the inbox. There is no separate Activity page or
Quick review pane. Action operations are under **Developer → Monitoring**,
linked from **Settings → Advanced → Developer tools**.

## See Conversations Started Outside Station

The **inbox** also lists Claude Code, Codex, Grok and OpenCode conversations
you ran in a terminal or another app on this machine. Station reads them; it
never controls them. These conversations do not raise Station sounds, popups,
desktop notifications or mobile alerts, and do not appear on mobile activity
cards. A new conversation you continue in Station has its ordinary alerts.
Deleting one removes only Station's copy; the original stays in its own tool.
Copied chats whose folder belongs to several Projects are not deleted with the
others of a Project. Delete them one by one.
Station looks in four places:

- Claude Code transcripts under `projects` in `CLAUDE_CONFIG_DIR`, or
  `~/.claude` when that is not set.
- Codex sessions under `sessions` in `CODEX_HOME`, or `~/.codex` when that is
  not set, and in every other Codex home Station itself runs Codex in: the
  Codex connection's config home, its Station app home, and each credential
  profile's home. Continuing a conversation runs Codex in the home it was
  found in, with that home's account and, for a profile, its settings. A
  conversation copied by hand into two of them is listed once per copy,
  since the copies can go on separately.
- Grok Build sessions under `sessions` in `GROK_HOME`, or `~/.grok` when that
  is not set. A Grok session appears once it has a prompt. A subagent's own
  session is not listed separately, and neither is a Grok chat you started in
  Station, which is already there.
- OpenCode's session database, `opencode.db` or `opencode-<channel>.db` (for
  example `opencode-stable.db`), in `opencode` under `XDG_DATA_HOME`, or
  `~/.local/share/opencode` when that is not set. Station reads both OpenCode
  1.x and OpenCode 2.x databases. Beside an OpenCode 2.x database, an
  `opencode-next.db` is read only for sessions OpenCode 2.x does not hold: a
  session it copied is shown as OpenCode 2.x has it, archived or deleted
  there included. Once OpenCode's upgrade has finished, only sessions
  created in `opencode-next.db` after it are listed from that file, since
  OpenCode copies it only once. A file in the OpenCode preview format, which
  Station cannot read, is skipped. Station opens each database read-only and lists top-level
  OpenCode sessions you have sent a message in; subagent sessions and
  archived sessions are left out. A message appears once OpenCode has
  finished writing it. Later messages wait for an unfinished OpenCode
  compaction; if one is still unfinished after 15 minutes (OpenCode stopped
  partway and the conversation was not reopened), Station logs one warning
  naming the conversation, once per Station run. Conversations Station
  itself runs through an OpenCode connection are not listed a second time.
  Older OpenCode releases kept sessions as JSON files under `storage`;
  Station does not read those, and current OpenCode moves them into the
  database when it starts. If an OpenCode update changes the database
  layout, Station stops reading it and
  logs one warning instead of guessing. A conversation Station already listed
  from an OpenCode 1.x database stops updating once OpenCode 2.x converts that
  database; its earlier messages stay in history.

With `STATION_EXTERNAL_ACP_SESSIONS=1` set before Station starts, the inbox
also lists the sessions an ACP engine you added under **Customize → Engines** reports
itself, for an engine that offers a session list (Antigravity, Factory Droid,
Hermes and Cursor do; Kiro does not). This is off by default. Station asks for
the list when it checks the engine, about every five minutes, so it starts no
extra engine process, and a new session can take that long to appear. Only
the session's folder and Project are shown: ACP's one way to read a session's
messages also resumes it inside the engine, so Station does not read them, and
these sessions cannot be continued in Station. Grok and OpenCode sessions are
read from their own stores as above, not from this list, and Station's own
sessions and capability checks are left out.

`STATION_EXTERNAL_CLAUDE_SOURCE_ROOT`, `STATION_EXTERNAL_CODEX_SOURCE_ROOT`,
`STATION_EXTERNAL_GROK_SOURCE_ROOT` and `STATION_EXTERNAL_OPENCODE_SOURCE_ROOT`
point Station at a different folder (for OpenCode, the folder holding the
database). With `STATION_EXTERNAL_CODEX_SOURCE_ROOT` set, that folder is the
only Codex home Station reads. By default, Station waits at least two seconds
between checks and backs off to twelve seconds when nothing changes. It
reads a few transcripts per source at a time and yields between batches. Discovery can find up to 128
recently changed conversations per place (each Codex home is its own place,
up to 512 Codex conversations in all, the default home first). Previous
imports stay in history. A conversation outside the discovery limit becomes
eligible for new messages when it moves back into the limit. Conversations Station has not listed before appear only after it
finishes restoring its own sessions at startup; if that restore fails, already
listed conversations keep updating but new ones wait until Station restarts.

Each conversation is filed under a Project by the folder it ran in:

1. A Project whose folder contains that folder. When two Projects share the
   folder, the inbox names both rather than picking one.
2. Otherwise, a Project whose folder is in the same git repository. Every
   worktree of the repository counts, so a conversation in
   `../station-worktrees/fix-login` or another tool's worktree folder files
   under the Project on the main checkout. A Project on a subfolder of the
   repository takes that same subfolder in every worktree.
3. Otherwise, **No project**. These conversations have no Project assignment.

Rows can show a folder mark and the folder's own name when you chose a working
folder without a Project. In a folder Station made for the chat they say nothing
about it; the chat's Details say **No project**. The label provides folder context and leaves Project membership
unchanged. A reopened delegated chat can show **CLI (reported)**
when Station's accepted start receipt records a CLI caller.

While you work in a Project chat, a notice above the message box can tell
you that another chat or Task is working in the same folder. Choose the
Agent's name to open that chat or Task. Choose **2 more**, for example,
to see the other entries. **Somebody else** means Station has kept the
details private. It can stand for several chats or Tasks.

You can keep typing and send your message. If both Agents might change the
same files, check the other work first. The notice clears when Station
refreshes the list and there’s no other work to show. Even without a
notice, another program could still be changing files.

When a Project gives each chat a separate copy (a Git worktree), Station keeps
that worktree and its branch until you discard them. Open the chat's details and choose
**Discard** on the **Worktree** row. Station first says which files and commits
are saved nowhere else, with the names of the files. It doesn't list installed
packages, build output or logs, which go as well. Commits made while no branch
was checked out stay in Git, hidden under `refs/station/left`. Discarding removes the folder and the branch, and the chat cannot
continue afterwards. If you already deleted the folder, **Discard** can clear
Git's record of it and remove the branch. Station cannot tell whether the
missing folder held uncommitted changes. If you already removed the folder,
Git's record, and the branch, choose **Clear record** in **Discard**. Station
checks again that all three are gone and closes the record without changing Git.

Once Station records a discard, the Workspace row shows **Worktree discarded**
and the composer says the chat cannot continue. The removed folder's path is
no longer available to copy. Station does not discard while a turn is running in the
worktree or while another folder has its branch checked out. If a discard
cannot finish, for example because a file in the folder is open in another
program, Station says what to check and the row reads **Discard did not
finish**. If part of a folder is left after an unfinished discard, Station
shows you its path. You can remove the leftover yourself, then discard again.

If something else is at that path, choose **Leave folder, discard branch**.
Use it for a folder you want to keep, a link or file, or another checkout.
Station keeps the path and Git's worktree record. It removes the chat's branch
only at the commit shown and only while no other folder has it checked out.
If the branch is already gone, choose **Leave folder and finish**. Finish or
abort a rebase that uses the branch. If a bisect uses the branch, finish or
reset it, then discard again. If a checkout
of the chat's branch starts during the discard, Station restores the branch
when it is still absent. The Workspace row says when the folder or branch
was kept.

Git can keep submodule repositories for a worktree even after you
deinitialize the submodules or delete the worktree folder. Station keeps
those repositories and blocks the discard until you remove the worktree
with Git. Before doing so, check the submodules for uncommitted changes,
local branches, unpushed commits, and stashes. Save anything you need outside the worktree.
When you are ready to remove the folder and its submodule repositories, run
the following from a terminal, using your repository and worktree paths.

```bash
git -C "/path/to/repository" worktree remove --force "/path/to/worktree"
```

Open **Discard** again to remove the chat's branch and record the discard.

While the folder is present, **Kept worktrees** labels a worktree
**Kept for submodules** if cleanup preserved its submodule repositories.
The list also explains when Git settings blocked cleanup or Station could
not check for changes.

When an agent hands work to another agent that gets a separate copy, Station
removes the copy's folder at the end, but only if every file in it is saved.
Its commits stay on their branch. You then see, for example, **1 commit is on a
branch of its own** under the finished agent in the chat's **Agents**
list, and in that agent's own chat under **Details**. **Show changes** shows
what the branch has that the base branch doesn't, and the branch's name to copy.
With several branches it lists them first. Station deletes such a branch
by itself only when the base branch has all its commits. In the branch list,
these branches are together at the end, by the chat they come from and the day.
The folder of a finished Task stays longer, because the Task shows its changes
from there. It goes when the Task finishes with its commits pushed or on another
branch, such as the base. If you push them later, reopen the Task and finish it
once more.

If a file isn't saved, the folder stays and Station says so at the same places
and in **Kept worktrees**, for example **2 files aren’t saved anywhere else**.
Installed packages, build output and logs don't count. A file you or an agent
wrote that Git ignores does, such as `.env`, and Station names it. A folder called
`build`, `dist`, `out`, `obj`, `target`, `coverage` or `vendor` is build output only when a
file such as `package.json` shows that a tool made it. Even then, a document, picture or
video in the first five counts, unless it's a copy of a committed file. So does any
file that the agent named in its answer, wherever it is. For a file the agent
handed over, Station counts the chat’s copy as saved only if it matches the
file exactly and has no expiry date. If attachments never expire and the chat
has no copy, Station tries to save the unchanged file before removing the folder.
A file that a Git filter converts, such as an encrypted one, always keeps the
folder. So does a
Git repository that somebody made inside it, also among installed packages. A program
that still writes into the copy at the very moment its folder goes can lose what
it wrote. Open the agent's chat to continue with the work, or choose **Discard** when
you don't need it. Discard first says what you'd lose, and which build folders go too.

Task dispatch can refuse when the previous folder is gone but Git still has
its submodule repositories, the worktree is locked, or its parent folder
is unavailable. **Project Tasks → List → Details** shows the previous
worktree path after a refused dispatch. If the parent is unavailable, Details
also shows its path. If this folder is on a drive or network share, reconnect it.
Create it again only if you deleted it, since Station will then forget the
previous Task worktree. Then dispatch again. If Git
holds submodule data, save it before using the removal command above. If the
worktree is locked, reconnect its drive. Otherwise, if you are ready to remove
its Git record, unlock it with `git worktree unlock` using the shown path.
Then dispatch the Task again.

If the Project folder has uncommitted changes, **Details** lists up to three
changed files and how many more there are. Commit or discard the changes in
Git, then dispatch again.

A complete checkout can still be used while it is locked in Git. Discard
shows the lock and any reason Git recorded. Unlock with
`git worktree unlock` before discarding the checkout.

If Git did not finish creating the Task's worktree, Station leaves it in place.
Check the folder for anything you want to keep. When you are ready, remove it
with Git and dispatch again. Use the worktree path shown in Details.

```bash
git -C "/path/to/repository" worktree remove --force --force "/path/to/worktree"
```

You can also open **Project settings → Chat workspace → Kept worktrees** to
see which chats have kept folders and the size of each folder Station can
check. The list appears once there is one. Station measures one folder in the
background at a time.
It rotates across Projects and starts with the least recently active chat in
each. Sizes are estimates. Shared storage can change how much space removal
frees. **At least** shows the amount Station counted before reaching a limit or
after skipping entries. **Size unknown** means Station could not read the
folder. Use **Retry worktree sizes** to recheck an unknown or unmeasured folder.
A running turn pauses measurement, and the open list checks again after the
turn ends.
From the list you can open a chat or discard its worktree. Other linked
checkouts leave out Project folders, checkouts where chats run directly,
and checkouts assigned to Tasks that have yet to start. For paths with
[safe command characters](https://github.com/kontourai/station/blob/main/docs/reference/api.md#kept-project-worktrees), the
personal Station's owner can copy a Git command to run on the Station computer.

A conversation keeps its Project after its worktree is removed. If its Project
is deleted while other Projects remain, it moves to **No project**. A conversation inside a git submodule
of a worktree outside the Project folder also lands in **No project**: Station
follows the submodule's own `.git`, which belongs to a different repository.

If a conversation ran in a folder on a network drive that has stopped
responding, Station can't tell which Project it belongs to. A conversation
Station has already filed keeps its Project. A new one is listed under
**No project**, and Station tries the folder again about once a minute. Once
the drive responds, the conversation moves to its Project.

Station copies what it reads into its own history and search index, so a
conversation stays in history and in search after the original transcript is
gone. On a personal Station you can open these conversations on your own
paired devices with session read access. Sharing the Project doesn't give
members access to these chats.

To stop reading conversations from folders outside your Projects, turn off
**Conversations outside projects** in **Settings → Advanced** (under Host options), then **Save**
(`attachedSessionsOutsideProjects` in the Station configuration). Station stops on its
next check, including for conversations it already lists: new messages in
them no longer arrive. What it already read stays in history, in search and
readable from your paired devices; turning the setting off removes nothing.

Conversations inside a Project are read whatever that setting says. To keep
them out, turn off **Copy chats from other tools** in **Project settings →
Chat defaults**, then **Save**. It covers the Project's folder and every worktree of
its repository. Where one Project's folder lies inside another's, the inner
Project decides; where two Projects share a folder, one that has it off is
enough. Turning copying off keeps the chats Station already copied.

After saving, the Station operator can choose **Delete…** below the switch
when there are copies to remove. Check the Project and count before confirming.
The originals stay in the other tools. Station keeps chats someone continued
here, chats other work needs and chats from folders shared by several Projects.
The page shows how many Station has deleted and whether any are waiting.
You can leave the page. Station retries busy chats and resumes after a restart.

Turning copying back on stops the remaining deletions. Station can copy the
chats again, including what was written meanwhile. Turning copying on requires
the same permission as choosing the Project's folder. You can still import a
single conversation under **Third-party history**.

While at least one Project has it off, Station reads a conversation outside
your Projects only once it is sure where it belongs. Until then it waits and
looks again by itself:

- A folder doesn't answer, or no longer exists.
- A `.git` entry in the folder or above it can't be followed. In a Git submodule
  outside your Projects that never changes, so those conversations are not read.
- The folder of the Project that has it off is gone. Conversations in other
  repositories outside your Projects then wait until it is back or the Project
  is removed.

Conversations already listed under another Project go on.

A hosted Station never reads conversations outside your Projects. It reads the
ones inside a Project, but no account can open them there.

### Browse older third-party conversations

Turn on **Browse other tools’ history** in **Settings → Advanced → Host
options → Third-party history**, then turn on each engine Station may read
([details](settings.md#third-party-history)).
In the Chats list, open **Filter chats** and choose **Import from other tools…**. Choose an engine to
browse older pages, or search the recent results by engine or folder. Every
engine is listed; one you have not turned on says where to turn it on, and
**All engines** reads only the engines that are on. Open a conversation to read its text from the provider's local
store. Browsing leaves its transcript with the provider. ACP entries from the
optional external session list show metadata only.

Choose **Import conversation** to save the transcript in Station. You can
cancel and resume from the saved progress. After import, **Open saved
conversation** opens the same reader that the inbox uses. Claude Code and
Codex keep their usual **Continue in Station** behavior. Grok and OpenCode
transcripts stay read only.

Station follows sources with a known write time automatically for 30 minutes
after their last change. New writes make an older
conversation eligible again. Existing imported history stays available.
The archive uses each provider's discovery cap and reports when results are
partial. Claude's preview starts near the end of large transcripts, with
**Read from the beginning** available. Import starts at the beginning of an
archive that Station has never saved.

## Continue an Attached Session

Open an attached terminal Session from the **inbox**. It reads like any chat. To
continue it in Station, press **Continue in Station** next to where it says it started;
no message is needed. If you typed one, it is sent there once the
continuation opens, and pressing Send continues the same way. Claude and Codex create independent child
Sessions; the original terminal Session can keep running.

If the conversation is still mid-turn in its terminal, Station says **Still
running in Claude Code. Continuing now forks it** instead of continuing.
Mid-turn means its latest turn has not finished and Station saw it written in
the last five minutes: for Claude Code, its transcript or a subagent's (while
the conversation's own transcript changed in the last two hours); for Codex, the
latest record Station imported. A single command that runs silently for longer
than five minutes is not seen as running. Choose **Not now** and continue once
it finishes, or **Continue anyway** to fork it now. A fork does not see anything the terminal Session writes afterwards.
Station cannot stop the terminal Session for you. To hand the conversation over
completely, finish or quit it in the terminal first. OpenCode and Grok
conversations are read only: the message box shows why it is unavailable.
Codex continues from the latest completed turn Station has observed, so wait
for one if the message box is unavailable.

The continuation starts in the folder the conversation ran in. Its actual
confinement depends on the Session's access grant and the engine's enforcement;
a continuation granted Full access can run with host authority. The working
folder alone is not a sandbox guarantee. Station checks the folder again when
you continue:

- A conversation filed under a Project continues under that Project. This
  includes one in a worktree outside the Project folder: it continues in that
  worktree. Station refuses if the worktree was removed or replaced, or if its
  `.git` does not lead back to the Project's repository.
- A conversation under **No project** continues as a **No project** chat
  in its own folder, after you confirm that choice. Its access grant still
  determines confinement as described above. This is allowed
  only for a folder inside your home folder. Station refuses your home folder
  itself, every folder outside it (system folders included), any hidden
  folder directly in your home folder and everything in it (such as `.ssh`,
  `.aws` or `.config`), `Library` on macOS and `AppData` on Windows, the
  system temporary folder, and Station's own data folder. It also refuses
  when the folder shown reaches another folder through a symbolic link
  inside your home folder. To
  continue such a conversation, add a Project for that folder or its
  repository: **Add a project for this folder instead** in the confirmation
  opens New project with the folder already chosen. Station does not move a conversation into another Project's folder,
  because its history refers to files in the folder it ran in.

A hosted Station does not continue conversations outside your Projects.

An attached Session remains read only. Continuing opens a Station-owned child.
If Station cannot confirm the result, use the offered retry for that same
operation. Engine and configuration problems appear with their setup reason.
A continuation receipt confirms admission, not completion of the work.

The continuation runs as the engine's own Agent on this Station, the one New
Chat sets up for Claude Code or Codex. That is what lets it open as a chat in
the dock and take your next messages there. Those messages keep working in
the conversation's own folder, including a folder inside the Project or a
worktree, never the Project folder instead. If Station has no Agent for that
engine, the continuation is still created and you continue it from
**Chat**; the dock says why it cannot open it.

See [continuation and recovery details](https://github.com/kontourai/station/blob/main/docs/guides/starter-work.md#continue-an-attached-session).

If Home can’t read work on another Station, it says so beside **Needs you**,
shows the work it has here, and tries again by itself.

## Arrange Work You Already Own

In a Project, select **Files**, then **Add a pane** and **Work Board** to arrange exact
references to current work. It does not replace Home or create a new route.
See [Work Board](work-board.md) for pinning, keyboard controls, recovery, and
the meaning of linked-work states.

## Inspect Approval And Review Evidence

Open approval requests in **Inbox** and independent-review receipts
in the Project's **Review** layout. Inspecting a request does not approve or deny
it. Home no longer offers starter inspection cards.

In **Review**, open a proposed change to approve or reject it. The next waiting
change then opens by itself. Changes are approved only one at a time.
**Reject all** rejects only the changes counted in its confirmation. If the list changes or cannot refresh while the confirmation is
open, cancel and review the list again. A decision Station cannot confirm is
reported there, with whether the change is still pending.

Reading a receipt does not satisfy a gate. See
[how the inspection keeps the exact target](https://github.com/kontourai/station/blob/main/docs/guides/starter-work.md#inspect-approval-and-review-evidence).

## Read Home At A Glance

Under the message box, Home answers three questions in order: what needs you,
where to pick up, and how it has been going. Each thing is listed once.

- **Needs you** lists what asks something of you: questions, approvals, devices
  that want access, chats and automations that failed, and an engine that must
  be signed in again. **Sign in** does that right there. Its number is the
  one on the bell, and the numbers beside the Projects and Chats are parts of
  it. Each row has one button that leads there; Home never allows anything
  itself. If a chat on another Station waits, a quiet line under the list says
  how many and leads there. A paired Station that can't be reached is named
  beside the heading until it answers again.
- **Working now** lists what is running and for how long.
- **Finished** appears when a chat finished something you have not opened yet.
  It names the newest three, with how many files changed where the engine
  reports that. Open a chat on any of your devices and its line leaves. Chats
  you stopped and chats an automation started are not listed here, and a chat
  that failed is under **Needs you**.
- **Your projects** shows, for each Project, the turns recorded on each of the
  last 14 days, its open Tasks and what you last worked on. A Task that is
  blocked or ready for review is **waiting**; the number leads to the Tasks.
  **Continue** opens that work. Chats without a Project have a row of their own.
- **The last 14 days** shows the tokens of each day by engine, the cost engines
  reported, and how the latest runs of each automation ended. An estimated cost
  stands beside the reported one, unless you turned off **Show estimates** in
  Usage. Different currencies are never added together.

A long list shows five rows and **Show all**. Right-click a row, or hold it on
a phone, for its menu. Point at, touch or use the arrow keys on the tokens chart
to read one day; **Show tables** turns both charts into tables.

Idle, older, snoozed and done chats are in **Chats**. A Project's Tasks open
from its count of open Tasks. On a wide window the parts stand side by side.

Station says when it has no answer: **No usage recorded**, **No tokens
reported** or **not loaded**, never zero. If only some turns reported usage, the
chart says how many. When something could not be read, Home says so beside its
name and reads it again until it answers; you don't need to press anything.

If you were invited to a Project, Home shows what you can do there. **For you**
lists messages that mention you. **Shared with you** lists each Project, whether
its channels have something new, and the first three of its open Tasks.
**Your chats** comes last, with your three newest chats and a way to all of them.
Without a chat of your own it isn't there.

## Run A Scheduled Readiness Check

An automation that runs in a chat can use any agent, including agents that use an engine
such as Claude Code or Codex, when your Station supports it (see
[Automations](https://github.com/kontourai/station/blob/main/docs/user/automations.md)). The older output-file run needs an agent with
a provider (Station's engine); if none is ready, the form offers **Set
up a scheduled-job agent** to open agent creation; choose **Use a model
connection** there.

Create and inspect scheduled jobs in **Automations**. Home no longer creates a
starter check. Existing `station-starter-check` jobs and their receipts remain
available; removing the Home card does not change their enabled state. A
completed run means it ran, not that its findings passed a gate.

## When Something Goes Wrong

An access refusal names the Station to reconnect to or says it did not accept the
message. Your draft stays editable. **Check** is for an unanswered send;
a refusal does not mean delivery is uncertain. Unknown technical errors use a
short recovery message, with diagnostics in Details where available.

The session reader and coding tabs use the same reply controls as the dock.
Chats search, snooze, Mark done and Undo work across desktop and mobile layouts.

When you open a shared Task as a guest, a dot on **Chat** signals a new
message while you read the plan. Choose **New messages** or press **End**
with the message list focused to reach the last loaded message. It stays
in view as formatting finishes. Scroll up to keep reading earlier messages.
In a long Chat, use **Load more messages** at
the bottom. Messages on later pages can only signal activity once loaded.
If a page fails to load, choose **Retry**. The messages you already loaded
stay visible.

Each prompt under **Ask Station** in the help menu, such as **Check my
Station**, starts a new chat with the built-in **Station Assistant**. When the
Station Assistant can't start, for example because its engine is signed out, the
prompt opens as a draft that says what it needs. Nothing is sent to another agent.

Open the help menu and choose **Troubleshoot with an agent**, or search the
command palette for **Troubleshoot an issue**. It is also under Settings →
Diagnostics.

Where Station shows an error, a **Troubleshoot** action starts the same
conversation with that error already attached:

- a view that stopped working (under **More actions** when Station refused
  the view), and an error notification;
- a pane that is temporarily unavailable, and a layout tab Station can't show
  (when Station could not read its installed plugins, the tab offers
  **Retry** instead);
- an engine that isn't connected, and an agent that can't run;
- a local Station that stopped or failed when **Restart Station** isn't
  offered;
- a reply that failed (**Troubleshoot this**);
- a reply you rated thumbs-down, through **This looks like a Station bug**.
  Your rating is saved as usual; the bug report isn't added to it.

The assistant receives the page you were on (without anything after `?` or
`#`), the error's code and first line with known credential shapes, links and
file paths removed, and for a reply, the conversation and turn ids. It never
receives a stack trace. Troubleshooting runs on the Station you are connected
to; when the conversation isn't stored there, for example one that ran on a
paired Station, the assistant is told so and asks which Station ran it, since
this Station's logs and diagnostics don't cover it.

1. Describe what went wrong in your own words and choose **Start
   troubleshooting**. You can paste or drop screenshots into the chat.
2. The Station Assistant asks for the steps that reproduce the problem and
   which app and build you saw it in, then investigates with Station's own
   tools.
3. It offers to fix the problem, file it, both, or neither. A fix changes
   configuration only through Station's approval prompts, after you agree. It
   will not restart the Station it runs in; it gives you the steps instead.
4. To file, it shows the complete redacted report first and waits for your
   yes. It posts the issue itself only when you're the Station owner using
   this computer or one of your own devices with full access, and this
   computer's GitHub CLI can label issues in kontourai/station. Otherwise it
   gives you a prefilled link to submit as yourself.

These are instructions the assistant follows, not checks Station enforces.
Read the report before you approve it.

The assistant can't read Station's server logs unless the Station owner grants
it access. If it asks, copy the relevant lines from Developer → Logs, or
download the diagnostics bundle from Settings → Diagnostics and paste the parts
that matter. Logs can contain conversation content.

If the Station Assistant has no engine, these entries open **Report a
problem** instead. The [design](https://github.com/kontourai/station/blob/main/docs/design/troubleshoot-in-app.md) covers the details.

### From a terminal

If the app itself won't open, run `station triage` in a terminal. It collects
bounded, redacted diagnostics into a private run folder, then starts Codex or
Claude, whichever is installed, as a troubleshooting conversation that follows
the same playbook. The agent keeps its usual approval prompts, so it asks
before it runs a command. It works from the run folder, Station's log folder
and commands such as `station doctor`, because Station may be down. It will not
stop or restart anything unless you say yes. To file, it prepares the report
with `station triage draft-report`, shows you the redacted text and waits for
your yes, then posts it or gives you a prefilled link.

Use `station triage --headless` for a read-only, one-shot diagnosis that saves
`diagnosis.md` and `issue-draft.md` instead. That is also what happens when
input or output is not a terminal. `station triage --context-only` collects the
diagnostics without starting an agent. See the
[CLI reference](https://github.com/kontourai/station/blob/main/docs/reference/cli.md#triage).

## Update, Stop, Or Uninstall

### Recovery boundaries

Use the recovery path that owns the thing you need to recover. The bundled
client's `station triage` gathers bounded, read-only artifacts; it cannot run a
local source doctor. Run `./station doctor` from a checkout (or portable
release) for host diagnostics. Installer rollback concerns a released program
candidate; `station home backup` and `station home restore` concern one inactive
runtime home and retain the replaced home. They are not interchangeable.

Run the installer again in the same channel to update safely in place. To stop
and start the stable local Station manually:

```bash
station stop
station start
```

To uninstall the stable program while preserving Projects, connections, Tasks,
and Sessions:

```bash
STATION_CHANNEL=stable "${STATION_ROOT:-$HOME/.station}/installs/stable/current/install.sh" uninstall
```

For Nightly, use that install's retained installer:

```bash
STATION_CHANNEL=nightly "${STATION_ROOT:-$HOME/.station}/installs/nightly/current/install.sh" uninstall
```
Add `--purge-data` only when you also intend to delete the selected channel's
home (`~/.station/instances/stable` or `~/.station/instances/nightly`). The installer accepts purge only
for a data root it created and marked; it preserves an unmarked pre-existing
directory for manual review.

## Next

- Read [Station concepts](concepts.md).
- Customize [keyboard shortcuts](../guides/keyboard-shortcuts.md).
- Find [settings you may not have found](settings.md), such as feature
  previews and developer tools, and learn how to [share an answer](sharing-answers.md).
- Review the [Station privacy policy](https://kontourai.io/privacy/station/).

## Inspect a learning source

Open the Memory page at `/developer/memory` (it has no entry in Developer's
list) and select a record from a personal Default File
Store, then choose **Inspect learning source**. If Developer is hidden, enable
developer tools in Settings. The inspector requires local access to the Station
that owns the store; remote pairing or an operator API credential alone is not
enough. Hosted Stations and tenant-scoped requests are not supported by this
personal-store inspection.

Open **Exact source and provenance** to see when the record was created,
updated and read, in your local time. Expand **Exact timestamps and digest**
to select and copy the original timestamps or the content digest.

**Refresh source** reads the record again. If the store was replaced, access
changed, or the source cannot be verified, Station withholds the old content.
Inspection leaves the source unchanged.

A record marked active is not evidence that a learning was activated. This view
shows source records only; candidate decisions, active learning revisions, and
observed effects require records from their respective owners. It offers no
promotion or retirement action.

## Return to a decision

Open the bell to see what needs you and what finished last. **Open inbox** opens
the [full list](#see-what-needs-you).

For an approval that Station can verify, the row shows the command. Expand a
clipped command with **Show all** before choosing **Allow once** or **Allow for
this session**. Session grants depend on the engine and your access. If Station
can’t load the full request, open the chat to review it. **Deny** remains
available for a verified request that can be declined. A confirmed answer stays
in place while you are on the list. Answer a local question by writing in its row.

Choose **Settings → Notifications → Show alerts** on each device. **Important only** keeps requests and failures. **Quiet** keeps
approvals and Undo. Sound settings are separate. Choose **Try an alert** to
see the default animation. Use **Change motion settings** to reduce motion
throughout Station or choose **Expressive** for a more playful success
checkmark; Expressive also animates page changes, dialogs and menus. Your device’s reduced-motion setting always takes priority.

Select an alert to open its destination or details. Use its button for actions
such as **Retry**. Choose **Review** to see a burst of updates together. Swipe
sideways or choose **×** to hide an alert. This minimizes Undo for the time
left. News of your chats and automations stays in the **Inbox**.

If a chat fails again in a new Session, its row shows the latest cause and
how many times the chat failed. For a usage or rate limit, it shows the reset
time when the provider reports one. **Mark done** clears the related failure
notifications together.

Use **Mark all done** beside **Finished** in the Inbox, or **Mark these done** in
the bell for the entries it shows. You can also mark a single entry done from its
row menu. The row says **Marking done…** while **Undo** or **⌘Z** can still take it
back. Reloading or closing the tab finishes it at once; what can't reach Station
then stays as it was. Changing Stations or accounts during that time cancels it. A failed chat and its matching failed turn
share a row, and an automation whose runs fail is one row that opens it.

A conversation’s Chats row also shows the request on one line when Station
can inspect one exact request and you can answer it. **Review** unfolds the
full request with **Deny**, **Allow once** and any **Allow for this session**
grants; answering keeps you where you are. Open the chat from its row to
review an approval when those controls are unavailable.

On a phone, the bell opens a sheet. Use the × to close it. With the Swipe
actions preview, swipe an update row to reveal its available actions. Use
**Snooze** to set work aside until later.

Look in the Inbox for the outcome of a
standalone task sent to a paired Station. Open the update to see the result.
A subtask that reports back to its parent stays with that conversation.

For a task that runs on a paired Station, the card shows **Allow** and **Deny**
for that Station's approval when your access here permits it. The paired Station
checks that the request is still open and makes the decision. When the paired
Station reports a question's exact request and your access permits it, the card
offers an **Answer on the paired Station** box whose **Send answer** reply is
bound to that question; otherwise the card says to answer it on that Station.

When the approval guardian asks you to review a call after repeated denials,
**Approval guardian** quotes its reason separately from the tool’s description.

A resolved or changed request must be inspected again from refreshed attention.
A request that cannot currently be answered remains visible without decision
buttons. If the decision cannot be confirmed, **Check request again** refreshes
its state before another attempt.
