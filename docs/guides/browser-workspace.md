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

1. Open a **Browser** pane for the Project. An empty pane says **Enter a URL
   or pick a local server**.
2. Type a URL, or plain words to search with DuckDuckGo, or pick a local
   server. The operator shares local servers with a Project in **Settings →
   Advanced → Browser & devices**.
3. Use back, forward and reload beside the address bar. **New tab** opens
   another session; closing a tab closes its session, and **Reopen tab**
   starts a new session at the last address.

Links that open a new window appear as new tabs. A phone-sized viewport
(**⋯ → View → Viewport**) only resizes the page. To test a real app on a
simulator, use the [Device pane](mobile-device-workspace.md).

## Agent authority and human input

The chip beside the address bar shows who is driving: **Agent** or **You**.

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

Codex Agents get the same tools when the **Codex browser and device tools**
Feature Preview is on. See
[Agent tools and approvals](../reference/browser-and-devices.md#agent-authority-and-human-input)
for the full rules.

## Capture and inspect a page

Choose **Capture** beside the address bar for **Screenshot** (Mod+Shift+S),
**Annotate** and **Record**. Screenshot offers Save, Copy and Attach to chat.
If annotation or recording is not enabled, its setup action opens Feature
previews; enable **Browser artifacts**, then return to the same session.

The **⋯** menu holds the less frequent controls:

| Group | Items |
| --- | --- |
| View | **Zoom**, **Appearance**, **Viewport**, **Rotate viewport** |
| Inspect | **Console**, **Network** |
| Session | **Float over chat**, **Reload without cache**, **Stop loading**, **Sessions**, **Browser settings…** |
| (last, on its own) | **Close session** |

Some items need a Feature Preview in **Settings → Advanced → Feature
previews**: **Annotate**, **Record** and **Network** need **Browser
artifacts**; **Zoom**, **Appearance** and **Float over chat** need **Browser
experience**. See [Browser shortcuts](keyboard-shortcuts.md#browser-shortcuts).

- **Screenshot** saves or copies a PNG of the visible page, or attaches it to
  the active chat.
- **Annotate** lets you select an element or draw boxes and marks, then
  attach an image and a JSON description to the chat. Attaching shares what
  is on the page.
- Chats that accept images but not files receive the same capture context as
  labeled data in the draft, alongside the images. Your existing draft stays;
  review the data before sending. If the combined draft exceeds the saved-draft
  limit, nothing is attached; save the image or use a chat that accepts files.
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

## Page dialogs

When a page shows an alert, confirm or prompt while you are driving, the pane
shows it so you can answer. While an Agent drives, Station answers dialogs
automatically. Agents cannot answer a dialog that is waiting for you.

## Close or reopen a session

Hiding or closing the pane does not stop the page; an Agent may keep working.
Choose **⋯ → Close session** to stop it. If the browser or Station
restarts, the session shows **needs reopen**; reopening starts a fresh browser
for it.
