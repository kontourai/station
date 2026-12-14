# Visual replies

An Agent can publish a chart, table, diagram, collage or mockup as an HTML page
inside its chat. The built-in **Station Assistant** Agent already receives these tools. For
other Agents, configure the `station-control` attachment as described below. The shared registrations
are available through Claude Code, Codex and capable ACP connections. A
connection that cannot carry MCP servers reports that delivery limitation.

| Goal | Tool | Result |
| --- | --- | --- |
| Inspect a static screenshot | `html_preview` | A PNG at the requested width, content height, and console messages with stacks. |
| Share a clickable page in chat | `html_render` | A published page reference. Station uses that reference to show the interactive card in the conversation. |

Ask the Agent to inspect a screenshot, then publish the same HTML for an
interactive review. A publish receipt confirms Station stored the page.
To verify delivery, open the card in the receiving chat and try an interaction.
If the chat only shows PNG attachments, report that separately from publication.

Preview uses Station's existing Chromium acquisition
and a disposable profile. If Chromium is unavailable, install it through the
Browser workspace; publishing itself does not need Chromium. Preview checks the
browser's effective WebRTC policy before loading authored content. It refuses an
unsupported browser or enterprise override that prevents the restrictive policy,
even when the profile file requests it. If preview is refused, the Agent can
still publish the same HTML with `html_render`.

Local HTML pages and PNG images that a reply links to, or embeds as a
Markdown image, in a Project conversation also open inline. A path
named in a sentence or in inline code stays in its sentence. Station reads the
file through that Project's workspace or a verified Git worktree of the same
repository. HTML uses the same isolated viewer. An image's alt text is shown as
its caption, beside a Hide/Show control. An embedded image that cannot be shown
stays in the conversation as a card that says why; a link keeps its place in
the sentence with the reason beside it: not on the host, outside the Project's
folders, not a PNG image or HTML page (a JPEG, GIF or WebP in the Project is
not shown), too large, no Project folder, unreadable, signed out, or a Station
error. A path
that does not resolve inside the Project gets the same answer whether or not
anything exists there. These file previews follow
the current file bytes and are not retained published pages.

## Build guide

Turn on **Build guide** under **Settings → Advanced → Feature previews**.
In **New chat** or **New Task** on this Station, open **More start options**.
Choose **Interview me**, **Explore ideas**, **Make a prototype** or **Plan first**.
Station adds a request to your draft. Edit it before **Start**. The Agent needs
the publishing tools above to return a clickable prototype.

For a guided interview with an installed skill, choose **Use a visual skill**
in **New chat**. The draft shortcuts hide while you browse or use a skill.
**Interview me** adds a plain chat request and doesn't start a skill.

With **Visual reply actions** on, open **More visual reply actions** in an
editable chat to explore, refine or build from that page. **Use this design**
adds a request for a Task proposal. Review the proposal before creating a Task.

In a Task conversation, choose **Ask an agent**, pick an Agent and choose the
**Build guide** sparkle beside the message. You can draft a request to build the
next step, update the brief or propose how to divide the work. You decide when
to send it. The menu also holds **Discard draft**.

- **Compare designs** shows up to two visual replies you kept in the Task.
  Viewing them requires access to the original pages. Choose one to ask for a
  revision or save your choice as a decision in Task memory.
- **Check requirement** appears when the Task brief has items under
  **Done when** or **Checklist**. Optionally choose a kept output. **Save review reference**
  records the plan revision and output identity in Task memory. A reference
  leaves the checklist and Task status unchanged. Ask the Agent to run the
  check and review the evidence it returns.
- **Start fresh** needs **Chat workspace choice**. Choose which goal, checklist
  items and Task memory entries to include in a new Project chat draft. Station
  keeps an existing draft intact. Check the Agent and new worktree selection
  before starting. References identify outputs without copying their files.

For feedback on a running page, [annotate it in the Browser](https://github.com/kontourai/station/blob/main/docs/guides/browser-workspace.md)
and add what should change. Agent responses depend on their tools and permissions.

## Images saved on the host

With the **Chat images from the host** Feature Preview on by default (**Settings →
Advanced → Feature previews**), a Markdown image in a reply whose address is an
absolute path on the Station host, or a `file:` URL, is shown on every device,
including the phone app, without a Project. When the reply finishes, Station
reads each named image once and keeps a copy as a chat attachment, so it is
served like an image you attached: only to people who can read that chat.

Station reads an image only when, after following every symbolic link, it is
inside the chat's working folder, a verified Git worktree of it, or the chat's
own temporary folder, not inside a folder every user can write to, and it has
no second hard link. Packages that pnpm installs are hard links into its
shared store, so images inside them are refused; copy one out first. Agents started while the
preview is on get that temporary folder as `$TMPDIR` (Claude under macOS
confinement keeps its confinement's own temporary folder, and that exact folder
is the one read). It is removed when the session ends, including when its
engine dies on its own (Claude, Codex and ACP engines); a confined Claude's
folder is removed when the session is stopped, and a `muse serve` host that
dies keeps its folder until the session is stopped or Station next restarts
and sweeps it. Station's built-in agent runs inside Station and has no temporary folder of
its own.

A working folder is not read at all when it is or contains your home folder,
overlaps Station's data (a chat with no Project works in a private folder
inside Station's data, or in the home folder if you chose that), or when it is or
contains a shared temporary directory such as the system temporary folder, is
writable by every user, or when its path, as written and through any link it
follows, passes a folder another user owns or that others can write to without
the sticky bit (they could swap the working folder for a link elsewhere). The
Station log says which of these applies ("Host images: working folder is not
read", with the folder and reason). Such a chat reads only its own temporary folder; a
Project folder inside the system temporary folder is still read. Paths
elsewhere are not read. The file must really be a PNG, JPEG, GIF or WebP image
(checked by content, not name), at most 512 KiB and 4,194,304 pixels, and a
reply keeps at most 5. A file a path names is read when the reply finishes; a
later change to the file does not change the copy.

An image Station did not keep shows **Image not available on this device** and
the reason: outside the working and temporary folders, missing, not an image,
too large, too many pixels, too many images, in a folder every user can write
to, a file with more than one hard link, unreadable, or the chat's attachment storage is full. While a reply is still streaming the image shows "Image appears
when the reply finishes". For a path Station has no record of (a reply from
before the preview was on), a Project conversation falls back to the Project
file reader described above.

While the preview is on, the agent's first turn includes one line asking it to
save images where they can render and reference them by absolute path. The line
names `$TMPDIR` only when that session's agent was started with a temporary
folder Station reads; a chat with neither a working-folder root nor such a
folder gets no line, since none of its images could render.

Publishing writes to the conversation and may require engine tool approval.
For example, Codex configured with approval policy `never` can refuse the write;
select a session mode that permits approval. Station does not mislabel the
publishing tool as read-only to avoid that decision.

For Codex and ACP, Station records the page in the active turn when publishing,
including calls made inside a tool wrapper. Pages appear at their publication,
remain outside collapsed tool batches, and
survive reload. They follow light/dark mode, support 50–200% zoom and an expanded
view. Expanding recreates the page and resets unsaved interaction state. Links
require recent interaction with that reply and confirmation before opening
outside Station. Browsers retain transient activation for roughly five seconds;
the request need not come from clicking the link itself.
The Open button waits 500 ms; Cancel mutes further link requests from that reply
until its viewer is remounted.

Scripts run in an opaque sandbox with no Station session or tool bridge.
On the phone or another computer the reply renders in that same opaque
sandbox without the loopback proxy. In Station's app shells the page document
is staged on the shell's own delivery scheme, so its scripts run there as
well. An older app without that scheme renders the reply as a document child,
where the shell's own policy refuses its scripts; HTML, CSS and SVG still
render.
CSP blocks ordinary network loads. Direct WebRTC constructors are disabled,
but a nested srcdoc frame can obtain a fresh constructor and send ICE UDP
packets in Chromium and WebKit. Published pages are **not network-isolated**:
they can disclose the viewer's IP or information entered into the page. Do not
enter secrets into a visual reply. Headless preview has separate profile-wide RTC routing restrictions and denied DNS/HTTP
egress; that protection does not extend to a viewer's browser. Preparation embeds quoted absolute PNG, JPEG, GIF and WebP paths inside
the publishing session's workspace, including HTML `src`, CSS `url()` and JS
string literals. Captured bytes survive removal of the source image. SVG,
AVIF, unquoted paths and constructed JS paths are not embedded.

Use `--background`, `--foreground`, `--muted`, `--border`, `--accent`,
`--destructive`, `--success`, `--warning`, `--chart-1` through `--chart-6`,
`--radius`, `--font-sans`, and `--font-mono`. The viewer maps these to the current
Station theme; preview uses a fixed light or dark palette.

Source HTML is limited to 256 KiB, each image to 2 MiB, the expanded HTML to
8 MiB, and distinct images to 32. Height is 100–2000 pixels; preview width is
320–1920 pixels. Preview rejects content taller than 2000 pixels, screenshots
over 8 MiB, or console output over 128 entries or 64 KiB. At most two previews
run at once, with a 15-second render deadline and bounded process cleanup. V8's
heap is capped at 128 MiB; this is not a hard cap on the browser's total RSS.
Over-limit inputs and outputs are rejected rather than shortened.

A conversation can retain at most 32 pages and 32 MiB of serialized page data.
Pages belong to their publishing execution session. Closing or archiving work
retains them. Physical deletion of that session deletes its pages in the same
transaction; deleting every member of a conversation lineage deletes every
page in it. See the [security and deletion decision](https://github.com/kontourai/station/blob/main/docs/decisions/html-replies.md).

## Which Agents receive the tools

The built-in **Station Assistant** Agent receives station-control's full catalog by
default, including visual replies, when its selected engine supports that MCP
passthrough. The runtime default Agent also receives the full catalog. Preview
and render are bounded writes on Station's auto-approved tool list; the engine
or session's approval mode can still refuse them. Preview runs in a disposable
browser with profile-wide RTC routing restrictions and denied DNS/HTTP egress. These controls
are separate from the accepted viewer-side WebRTC limitation above.

Use Station Assistant, or a designated coordinator session on an engine that
supports Station Control. Station provides the server to those sessions
automatically. Ordinary Agents and Project tool defaults cannot attach it.
An ACP engine needs MCP passthrough to receive Station Control. Approval still
depends on the session’s approval mode and Station policy.

## Choose or keep a visual reply

Turn on **Visual reply actions** in **Settings → Advanced → Feature previews**.
When an agent publishes choices, select **Choose** below the visual reply to
add that choice to your draft. Review the draft and send it when ready. A page
can highlight one of its choices to point it out. Choices stay visible while
the reply composer is unavailable and become selectable when it is ready.

**Open beside** opens the same reply in the right region when there is room.
**Pin to Board** adds it to the Session or Task Board. A pin follows access to
the original conversation. When the conversation belongs to a Task, use
**Keep in Task** to save a downloadable copy in its Outputs. The action may
appear under **More visual reply actions**. A downloaded copy can run scripts
outside Station's sandbox when you open it in a browser.

The same switch offers **Open beside** and **Pin to Board** for eligible MCP App
previews. These actions are available to the Station operator. App pins require
access to the original Session and use the current App resource to display its
recorded result.
