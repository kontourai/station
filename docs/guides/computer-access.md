# Computer access

Computer access lets one Agent session see, and if you allow it, click,
scroll and type in **one window** on the computer that runs your personal
Station. You choose the exact window for each request. You can watch the
window, take control, or revoke access at any time. It is off by default and
is separate from [Browser access](browser-workspace.md) and
[Device](mobile-device-workspace.md) access.

Only a session working for you from this computer, or from a device paired
with standard access, can ask: work you send from a device paired with less
access runs without it.

Station does the capture and input through a [Cua Driver](https://cua.ai/docs/cua-driver)
you install yourself. Station never forwards a tool name or command to the
driver: it builds every call and always names the approved window.

## Set up

1. Use a personal Station started from your signed-in desktop session.
   Station refuses when it runs as a background service, over SSH, in a
   Windows session 0 (a service or SSH logon), or in a hosted runtime.
2. Install Cua Driver 0.79.3 or later so `cua-driver` (`cua-driver.exe` on
   Windows) is on Station's `PATH`, then restart Station. To use another
   copy, set `STATION_CUA_DRIVER_PATH` to its absolute path in the
   environment that starts Station. The path cannot be set from the web UI.
   Station refuses a driver that other users can change (a world- or
   group-writable file, a file owned by another user, or a world-writable
   folder) and, on Windows, a network (UNC) path.
3. Supported desktops:
   - **macOS:** allow **Accessibility** and **Screen Recording** for the app
     that runs Station (for example Terminal or the Station app) in
     System Settings › Privacy & Security, then restart it. Station starts a
     private driver that inherits those grants; it never raises a
     permission prompt or changes a setting. A locked screen is refused.
   - **Windows 10 or 11:** run Station in your interactive user session.
   - **Linux:** an X11 (Xorg) session. Wayland sessions are refused, even
     with XWayland; sign in to an Xorg session instead.
4. Open **Settings › Advanced › Computer access** as the Station operator
   and turn on **Let agents ask to use a window**. Station
   runs the driver only after you turn this on. The section lists anything
   that is not ready yet and how to fix it; choose **Check again** after a
   change.

Turning the switch off ends every approved window at once.

## Approve a request

An Agent asks with the `computer_request_access` tool. Only sessions you
started can ask; a Project member's session, an unbound engine credential,
or a session with a restricted network is refused.

1. The request appears under **Requests** with its Project, session and
   reason. Requests expire after ten minutes.
2. Choose **Choose window**, then pick the exact running window from the
   list.
3. If the Agent asked to act, tick **Also allow clicking, scrolling and
   typing in this window**. Leave it clear to let it look only.
4. Choose **Approve**, or **Decline**.

Station checks the window again when you approve. It refuses a window that
has closed, a window another session already has, and a window whose app has
more than one window open (close the app's other windows first). An approval
lasts one hour. Restarting Station ends every approval.

## Watch, take control and stop

Under **Approved windows**, choose **Watch** to see the window live. Choose
**Take control** to pause the Agent: while you hold control the Agent's
screenshots and actions are refused, and an action already in progress
stops before its next step. Click and scroll in the view to use the window
yourself. Keyboard input is not sent from this view. **Stop and revoke**
ends the approval immediately.

## What an Agent can do

| Tool | Needs | Does |
| --- | --- | --- |
| `computer_request_access` | Computer access on | Asks you; `control: true` asks to act as well as look |
| `computer_status` | — | Its own approval, pending request, or why its last approval ended |
| `computer_screenshot` | Look | Captures the approved window only; `includeTree` adds its accessibility tree |
| `computer_act` | Act | Up to ten clicks, scrolls, or one typing action per call |

- Clicks and scrolls use pixel coordinates of the latest screenshot, which on
  a high-density display can be twice the window's size in points.
- Typing goes only into an editable element row (a text field) from the
  Agent's own screenshot taken just before, with `includeTree`. There is no
  free keyboard and no key or shortcut input: in testing, untargeted
  keystrokes reached a different window of the same app.
- Only an effect the driver confirms is reported as success. Anything else
  returns `outcome-unverified`: the input was sent, but the Agent must take
  a screenshot instead of repeating it.
- There is no full-screen capture, no other window, no app launch, no
  clipboard and no shell command.

Claude reaches these tools through Station's in-process tools. Codex reaches
them through the [bound-channel preview](../decisions/browser-agent-actions-and-bound-channel.md)
that also carries Browser and Device tools.

## Privacy

Screenshots and accessibility text of the approved window go to the Agent's
model provider like any other tool result. Do not approve a window that
shows information you would not share with that provider. The driver runs
with its telemetry and update checks turned off.

## Refusals

| Code | Meaning |
| --- | --- |
| `computer-access-disabled` | Turn Computer access on in Settings |
| `host-blocked` | This computer is not ready; see Settings for the reason |
| `operator-only` | Only sessions the Station operator started can use it |
| `not-approved` | No approval for this session yet |
| `control-not-granted` | The approval allows looking only |
| `human-in-control` | You hold control; the Agent waits |
| `window-gone` | The window closed; the approval ended |
| `multi-window-process` | The app opened another window; input is refused until it closes |
| `screen-locked` | The screen is locked |
| `stale-element` | Take a new screenshot with `includeTree` before typing |
| `element-not-editable` | That row is not a text field; nothing was sent |
| `outcome-unverified`, `outcome-unknown` | Sent, but unproven: look before acting again |

## Limits

- One window per session, one session per window, the operator's own
  sessions only, on the computer that runs Station.
- No drag, hover, keyboard shortcuts or key presses; no input into dialogs
  or other windows the app opens.
- Clicks address the window's own pixels and the driver refuses points
  outside it, but if another app's window covers that point, some platforms
  can deliver the click to the covering window. Keep the approved window
  uncovered while an Agent acts.
- The live view polls about two frames a second.

The implementation lives in
[the Computer access service](../../src-server/services/computer/computer-access-service.ts),
[the bounded driver runtime](../../src-server/services/computer/cua-driver-runtime.ts)
and [the Agent routes](../../src-server/routes/computer-agent.ts). Its unit
tests use a scripted driver; they do not establish behavior on a real
desktop.
