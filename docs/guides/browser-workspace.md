# Browser workspace

The Browser pane shows a real Chromium page that runs on your Station host.
You, an Agent and other people with access can watch and drive the same
session. The page does not use your own browser's profile, cookies or
extensions.

Limits, refusal codes, network rules and evidence live in the
[Browser reference](../reference/browser-and-devices.md#browser).

## Before you start

- Use a personal Station and a Project. Hosted Stations do not offer the
  Browser.
- You need to be the Station operator, or an admin or owner of the Project.
  Contributors and viewers cannot open Browser sessions.
- Station uses Chrome, Edge or Chromium if it finds one. Otherwise the
  operator can approve a one-time Chromium download from the pane.

## Open a page

1. Open a **Browser** pane for the Project.
2. Type a URL, or plain words to search with DuckDuckGo, or pick a local
   server. Press Enter or the arrow button to open it. The operator shares
   local servers with a Project in **Settings → Advanced → Browser & devices**;
   until then the pane says where to share them. The page opens at your
   pane's size.
3. Use **Back**, **Forward** and **Reload** beside the address. On phones,
   open **⋯** for **Back** and **Forward**.
4. **New tab** opens another session. Closing a tab asks before ending
   its session. **Reopen tab** starts a new session at the last address.

Every tab that somebody watches or an agent works in stays live, also when they
are open on different devices. A tab nobody uses pauses after a minute, like a
background tab in any browser, and continues when you come back.

Links that open a new window appear as new tabs.

## The page's size

The page fits the screen of whoever is in control. Take control on your phone,
and it changes to its phone layout; turn the phone or go full screen, and it
follows. What you typed into a form stays. If taking control changes the
layout, your first tap only takes control, because everything moves under your
finger. The next tap counts.

Watching changes nothing: you see the whole page, scaled to your pane. While the
page doesn't fit your screen, **Fit to my screen** is in the bar. One press takes
control and fits the page. In a floating or inline view, the page fits the window
it is in, because the picture there may be small.

The page itself usually keeps its place when the layout changes. A box that scrolls
inside the page can shift, as when you resize any browser window.

On a touch screen, two fingers only zoom your own picture. They take no control.

A size somebody chose stays when control changes: a preset or a rotation
(**⋯ → View for everyone watching**), which also takes control, or a size an
agent set to test something.
**Fit to my screen** ends that. An agent that goes on after you gets back the
size it had set.

A phone preset only resizes the page. To test a real app on a simulator, use
the [Device pane](mobile-device-workspace.md).

## Agent authority and human input

The chip beside the address bar shows who is driving: **Agent**, **You**, or **You,
elsewhere** (another device of yours).

- Click or type on the page to take control. An Agent cannot take control
  away from you.
- Choose the chip, then **Hand back to agent** (or **Release control**) when
  you are done.
- Agents use the built-in `station-browser` tools. Every tool except
  `browser_status` asks for approval. In a Claude Session, answer **Allow the
  Station browser for this session** to approve the rest of that Session's
  browser calls at once.
- Agents cannot run JavaScript in your pages until someone allows it with
  **Let agents run JavaScript in this Project's pages** in **Settings →
  Advanced → Browser & devices**. Only allow it for pages you trust.
  Even then, Station refuses an agent's JavaScript on a blank tab (a new
  tab, or one you or an agent sent to `about:blank`), so the agent opens a
  page first. On Chrome 158, a script there that adds a sandboxed frame makes
  the browser quit, closing every tab in the pane. The refusal applies on
  every Chrome version, so an agent cannot write its own HTML into a blank
  tab to show it to you; it shows generated HTML with `html_preview` or
  `html_render` instead, where those tools are available.

Codex Agents get the same tools when the **Codex browser and device tools**
Feature Preview is on. See
[Agent tools and approvals](../reference/browser-and-devices.md#agent-authority-and-human-input)
for the full rules.

## Open a site on this device

With **Native Project browser** enabled in **Settings → Advanced → Feature
Previews**, open **More browser actions → Open site separately** in your
own live session. Confirm the HTTPS site. The separate window starts at the
site's home page. It leaves the shared page, sign-in and Agent controls alone.
Other viewers cannot see what you do in this window.

On macOS 14+, iOS 17+ and Windows with WebView2 101+, the device remembers
cookies separately for each Station connection, Project, user and site.
Close the separate window and choose **Clear local site data** from the
same menu to sign out locally. Linux clears the temporary store on close.
The option is unavailable on Android, the web, IP addresses and local hosts.
Sites that require a redirect to another origin for sign-in may not work.

## Browser activity in a conversation

On a phone-sized conversation, **Open browser** opens the latest live tab
bound to that conversation in a child pane. It isn't offered while that tab is
already on the screen. **Back to Chat** returns to the
conversation and leaves the tab running. If the full pane cannot open, the
chat offers a compact browser view. In the pane's **Sessions** list, toggle
**From this chat** to find tabs associated with the active chat.

On desktop, **Float over chat** in the Browser toolbar moves the same tab
into chat. Open the floating controls and choose **Open in Browser pane** to
move it back. Use the size buttons or drag the marked corner to resize just
the floating window. **Fit to my screen** uses this device's browser window
size and changes the page layout for everyone watching the session.

Enable **Inline browser activity** in **Settings → Advanced → Feature
previews** to try a browser view beside its tool calls. It is off by default.
The card uses the existing browser session, profile and control checks. It
does not open a second browser or grant an agent more access.

Browser actions for the same session share one card throughout the agent's
turn, including pauses for commentary or other tools. The live page and its
action strip stay together; the current action is highlighted. Tool results,
failures and pending approvals keep their normal controls in reading order.
The inline view follows an exact session named by those calls, and only when
the session belongs to the conversation and your Project profile. Missing
identity or unavailable access leaves the calls visible without choosing a
different browser. Losing access while the card is live removes the page and
offers **Retry**; a brief read failure keeps it. Conversation adapters without
matching Station authority do not offer the view.

With **Browser experience** also on, the card shows the same agent action
feedback as the panes. Turning either preview on or off takes effect in an
open chat without a reload and leaves the browser session running.

Use **Float** to keep watching while scrolling, **Bring back** to return to
the card, or **Open in pane** for the Browser workspace. These placements
show the same page and login. A visible pane takes precedence over the
inline view. Hiding a viewer ends its frame subscription, not its browser
session.

A card's **Take control**, **Release control** and **Full screen** actions use
the shared live-view controls. When a viewer disappears, it releases its own
held keys and buttons without ending the browser session or releasing another
viewer's newer input. If neutral cleanup fails, further input is refused until
cleanup succeeds; changing placement is not evidence that the page is ready.

A finished activity folds to a compact summary of its actions. Opening the
current session is separate from inspecting those results; it does not present
the current page as a historical screenshot. Recording is a separate, explicit action
with the existing [Browser recording](#record-a-task-walkthrough) controls
and limits. This preview does not automatically retain a per-turn screen
replay. See the [implementation plan](../plans/browser-activity-inline.md)
for the shared owners and promotion evidence.

## Capture and inspect a page

With **Browser artifacts** and [**Visual assistance**](visual-assistance.md)
enabled, choose **Ask → Share live view** to talk while using the page.
Use the microphone for dictation or the waveform for hands-free questions.
Each question includes up to four recent pictures. Use **Pause** before
entering private information. For a picture you can inspect before sending,
choose **Ask → ⋯ → Review a snapshot**.

Choose **Capture** (the camera icon on phones) beside the address bar for
**Screenshot** (Mod+Shift+S), **Annotate** and **Record**. Screenshot offers
Save, Copy and Attach to chat.
If annotation or recording is not enabled, its setup action opens Feature
previews; enable **Browser artifacts**, then return to the same session.

## The ⋯ menu

On phones, **Back** and **Forward** appear first in **⋯**. The following
groups are available on phones and desktops.

| Group | Items |
| --- | --- |
| View for everyone watching | **Zoom**, **Appearance**, **Viewport** (**Fit to my screen** or a preset), **Rotate viewport** |
| Inspect | **Console**, **Network** |
| Session | **Float over chat**, **Reload without cache**, **Stop loading**, **Sessions**, **Browser settings…**, **Close view** |
| (last, on its own) | **End for everyone** |

Some items need a Feature Preview in **Settings → Advanced → Feature
previews**: **Annotate**, **Record** and **Network** need **Browser
artifacts**; **Zoom**, **Appearance** and **Float over chat** need **Browser
experience**. See [Browser shortcuts](keyboard-shortcuts.md#browser-shortcuts).
On a touch screen the menu shows no keyboard shortcuts.

Every **View** item changes the one shared page that every viewer and agent
sees, and a pane says when someone else changed the page size. Your own pane
always fits the page to itself and a pinch zooms only your view; see
[the viewport decision](../decisions/browser-viewport-is-shared-fit-is-per-viewer.md).

**Full screen** is in the page's corner when you point at it, and in **⋯** on a
touch screen. A pinch zooms your view without zooming the page. See
[viewing a live surface](../reference/browser-and-devices.md#viewing-a-live-surface-zoom-full-screen-and-the-chat-floater).

- **Screenshot** saves or copies a PNG of the visible page, or attaches it to
  the active chat.
- **Annotate** lets you select an element or draw on the page. With
  [Draft references](../user/html-replies.md#draft-references) on, you can
  add a note in **What should change?** once you select or mark part of the
  page. Choose **Attach** to add the image and a JSON description, including
  your note, to the chat. Review the images and page data before sending.
- If the chat accepts images only, Station adds the capture description and
  any note as labeled data after your existing draft. If the combined text
  exceeds the saved-draft limit, nothing is attached. Save the image or use
  a chat that accepts files.
- **Record** captures a silent clip of up to 30 seconds. Save it as WebM,
  attach sampled frames to the chat, or add it to a Task.
- **Console** and **Network** show what the current page logged and
  requested. Network keeps no request bodies or headers.

## Capture a Screen for Task review

With the **Task review** preview on, open **Task → Review**, choose
**Capture** beside **Screens**, and pick a Browser session. Commit your
changes first: Station only captures when the Task workspace is clean.

An Agent bound to the Task can call `browser_capture_to_task` instead.
[Capture details and refusals](../reference/browser-and-devices.md#capture-a-screen-for-task-review)
cover storage and limits.

## Record a Task walkthrough

Choose **Capture → Record**, then **Stop recording**. If the chat is a Task's lead
Session and the Task workspace was clean when you started, **Add to Task
clips** saves the clip to the Task. An Agent can call
`browser_record_to_task`. Both need FFmpeg and the **Walkthroughs** preview.
See [Task clips](walkthroughs.md#record-a-task-clip).

## Profiles and network reach

Each Project has its own browser profile for the operator and for each
Project admin, so cookies and logins stay separate. The operator's profile
can reach local and private addresses. A Project admin's profile can reach
public sites and the local servers the operator shared with the Project.
Station's own ports are always blocked. See
[Profiles and network reach](../reference/browser-and-devices.md#profiles-and-network-reach).

Closing a Browser keeps its cookies and logins for the next one. Deleting the
Project closes its browsers and deletes every profile in it.

## Which chat may use a Browser

A Browser you open is yours: no agent can see or use it. The line under the
address says so. To let an agent help with the page, open the chat and press
**Let this chat use it**. While the chat is folded away, or another one has the
Browser, the line names the chat instead. **Take it back** ends that at once,
also while the agent is working on the page. If the agent was dragging
something, the drag ends there. What the page had already changed stays. A
Browser an agent opens belongs to its own chat, and other chats don't see it.

The button is about this page. Other tabs you already had open stay yours. A
page it opens from then on, such as a sign-in window, joins the same chat.
**Take it back** on this page takes them all back together. On one of them, it
takes back only that one and what it opened.

Only the open pages are separate. Your chats in one Project share your cookies
and logins there, so an agent that opens a page may already be signed in.

## Page dialogs

When a page shows an alert, confirm or prompt while you are driving, the pane
shows it so you can answer. While an Agent drives, Station answers dialogs
automatically. Agents cannot answer a dialog that is waiting for you.

## Close or reopen a session

Choose **⋯ → Close view** to go back to the session list. The page keeps
running, so other viewers and Agents can continue. In the chat floater,
**×** dismisses the view.

To stop the page, choose **⋯ → End for everyone** or **End** on the floater.
Closing a Browser tab also asks you to confirm. Unsaved changes can be lost.
If the browser or Station restarts, **needs reopen** means opening the page
will start a fresh browser.

A session can also be closed elsewhere, for example by an Agent closing the page
it opened. The pane then keeps its tab, dimmed with its address bar, and says
**This session was closed**. **Reopen** opens a new session at the last
address; **Open a new session** starts from a blank page.

## Troubleshooting

If the browser stops before your page opens, choose **Try again** beside the
address. Station keeps the address, including a local server you picked.
If the problem repeats, check the computer running Station, even when
you're using a phone.

- **No browser installed.** Open the Browser pane and choose **Download
  Chromium**. Only the person who runs Station can approve the download.
  You can also install Chrome or Edge on that computer.
- **Browser installed but won't start.** Update the installed browser and
  try opening the page again. If it still fails, ask the person who runs
  Station to check the server log for `browser: Chromium could not start`.
  Station waits up to 30 seconds for the browser's first reply.
- **A security restriction stopped the browser.** Follow the steps for
  [Mac](#mac-blocked-the-browser) or [Linux](#no-usable-sandbox-on-linux).

### Mac blocked the browser

The browser couldn't start its security sandbox. This can happen if a
launcher already runs Station inside a macOS sandbox, even when the
launcher allows every operation.

If you started Station through `sandbox-exec`, stop that instance and start
it from a regular Terminal window with `station start` and the same instance
settings. Open the Browser pane and try the page again. On a managed Mac,
ask the administrator for a way to run Station that supports the browser's
own sandbox. Keep the browser's protections enabled.

### No usable sandbox on Linux

Chromium can exit with `No usable sandbox!` when host policy blocks its
sandbox. On recent Ubuntu installations, AppArmor can restrict unprivileged
user namespaces for executables without an applicable profile. Check on the
machine that runs Station. Installing a browser on a phone or another client
has no effect on the Station host.

Choose the option that fits the host:

- **System browser.** On Ubuntu, start with an administrator-managed Chrome,
  Edge or Chromium installation whose sandbox is supported by the host.
  Station looks for these browsers on its Linux process's `PATH` and prefers
  an installed browser to its own download. Restart Station if you change
  the service's `PATH`, then open a page in the Browser pane to verify launch.
- **Station-managed Chromium.** Approve the download from the Browser pane.
  If AppArmor refuses user namespaces for that executable, the host
  administrator can grant them with a profile scoped to that Chromium path.
- **Managed container or restricted host.** A container or managed service
  can deny namespaces independently of AppArmor. In that case, run Station
  on a host or VM that supports sandboxed Chromium, or ask the host
  administrator to qualify a compatible configuration.

Before applying an AppArmor profile, check whether the Ubuntu restriction is
enabled with `sysctl kernel.apparmor_restrict_unprivileged_userns`. A value of
`1` indicates that the restriction is enabled. Check the host's kernel
journal for an AppArmor denial from the Chromium launch. A shell
`unshare --user --map-root-user true` probe checks the shell's policy only.
Chromium can have a different executable profile.

For the default Station download locations, the administrator can save this
profile at `/etc/apparmor.d/station-chromium`:

```text
abi <abi/5.0>,
include <tunables/global>

profile station-chromium @{HOME}/.station/{,instances/*/}browser/chromium/*/chrome-linux64/chrome flags=(unconfined) {
  userns,
  @{exec_path} mr,
  include if exists <local/station-chromium>
}
```

For a custom Station home, replace the attachment path with the executable
path for that home. Keep the profile scoped to the browser executable.
The default pattern covers Station instances and Chromium updates under
`@{HOME}/.station`.

Validate the file with
`sudo apparmor_parser -Q -K /etc/apparmor.d/station-chromium`. Then load it with
`sudo apparmor_parser -r /etc/apparmor.d/station-chromium` and open a page from
the Browser pane. A page opening in Station verifies the actual launch path.
The executable profile preserves the system-wide restriction and Chromium's
own sandbox.
