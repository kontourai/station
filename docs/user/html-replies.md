# Visual replies

Ask **Station Assistant** to publish a chart, table, diagram, collage or
mockup as an interactive HTML page in chat. A designated coordinator session
can also publish visual replies. See [which Agents receive the tools](#which-agents-receive-the-tools)
for engine and access requirements.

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

## Draft references

Turn on **Draft references** and **Visual reply actions** under **Settings →
Advanced → Feature previews**. In an editable chat on the current Station,
choose **More visual reply actions → Add page to draft** below a published page.
Station appends the page and Session IDs to your draft. Add your request before
sending. This action is unavailable in chats on a paired Station.

In a Task conversation, choose **Ask an agent**, select an Agent and open
**Task references** beside the message. The menu also holds **Discard draft**.

- **Task context** lets you choose goals, checklist items and Task memory
  entries. Add them to the current draft or, with **Chat workspace choice**
  enabled, choose **New worktree draft** to request a new worktree. Station keeps
  an existing draft intact. Review the Agent and workspace before starting.
- **Link requirement** appears for items under **Done when** or **Checklist**
  in the brief. Select a requirement and choose **Add to draft** to include it
  in your message. To save a link in Task memory, also select a kept output
  and choose **Save review reference**. This records the plan revision and
  output identity and leaves the checklist and Task status unchanged.
- **Compare pages** shows up to two visual replies kept in the Task. Viewing
  requires access to the original pages. Choose one to reference in your draft
  or save the selection as a Task memory decision.

After choosing a page, use **Build from this page** to pick a numbered
**Done when** item. **Draft build** adds the chosen page, requirement and
plan version to your message. To request a correction instead, select another
kept output under **Compare with** and choose **Draft correction**. Describe
the difference you noticed. Review the message and Agent before you send.
The draft asks the Agent to stop if it cannot read a reference and to report
what it checked. The selection alone does not verify the result.

References identify outputs without copying their files. Add your own request
before sending. For feedback on a running page, [annotate it in the Browser](https://github.com/kontourai/station/blob/main/docs/guides/browser-workspace.md)
and add what should change.

For a guided workflow, choose **Use a visual skill** in New chat when one is
installed. The optional [Product workshop plugin](https://github.com/kontourai/station/tree/main/examples/product-workshop)
offers interviews, interactive prototypes, planning and verification. It works
independently of Draft references. Clickable prototypes require publishing tools.

## Images saved on the host

With **Chat images from the host** on (**Settings → Agent runs**, on by
default), a Markdown image in a reply whose address is an absolute path on the
Station host (`/work/chart.png`, or one that starts with a drive letter on
Windows), or a `file:` URL, is shown on every device, including the phone
app, without a Project. When the reply finishes, Station reads each named image
once and keeps a copy as a chat attachment, so it is served like an image you
attached: only to people who can read that chat.

Only the Station operator can change the setting. Turning it off stops new
copies and the per-session temporary folders below; copies already made stay
with their chat. While it is off, replies show their images as they did before
this feature, and stored copies appear again when it is turned back on. A chat
on another Station follows that Station's setting, since its copies are kept
there. The setting replaced the **Chat images from the host** Feature Preview
on December 18, 2026: a Station whose operator had turned the preview off keeps
it off, and every other Station has it on. Restoring Station defaults turns it
on.

Station reads images from the chat's working folder, its verified Git
worktrees and the chat's own temporary folder. A file with more than one hard
link is refused. For example, if pnpm linked an image from its shared store,
copy the image into your Project first.

Agents started while the
setting is on get that temporary folder as `$TMPDIR` (Claude under macOS
confinement keeps its confinement's own temporary folder, and that exact folder
is the one read). It is removed when the session ends, including when its
engine dies on its own (Claude, Codex and ACP engines); a confined Claude's
folder is removed when the session is stopped, and a `muse serve` host that
dies keeps its folder until the session is stopped or Station next restarts
and sweeps it. Station's built-in agent runs inside Station and has no temporary folder of
its own.

Choose a Project folder below the drive or filesystem root. Station leaves
out a working folder that includes your home folder or a shared temporary
directory, or overlaps Station's data. A Project inside the system temporary
folder can still work. The Station log records the folder and the reason
when Station leaves it out.

On Windows, use a folder on a fixed local drive outside the Public folder.
A Project inside ProgramData can supply pictures. ProgramData itself and
folders that contain it cannot.
The path from the drive to the picture must be free of links and junctions.
A shared Project folder works when Windows lists your account as the owner
of the picture. Ownership does not tell you who last edited a file. If an
agent runs under a different Windows account, chat explains why the picture
is unavailable. This includes pictures that Codex saves in the Project
under its own Windows sandbox account. Pictures made by a program running as administrator may also
be refused. Station skips the owner check in the chat's own temporary folder.
The same drive and path rules still apply there.

On macOS and Linux, Station follows symbolic links and checks where they
lead. It leaves out working folders whose path passes through a folder
owned by another account or writable by others without the sticky bit.
Station also refuses pictures in folders every user can write to between
the image and the working folder or chat's temporary folder.

The file must really be a PNG, JPEG, GIF or WebP image
(checked by content, not name), at most 512 KiB and 4,194,304 pixels, and a
reply keeps at most 5. A file a path names is read when the reply finishes; a
later change to the file does not change the copy.

An image Station did not keep shows **Image not available on this device**
and the reason. For example, the file might be missing, outside the chat's
folders, too large or in a format Station cannot display.
While a reply is still streaming the image shows "Image appears
when the reply finishes". For a path Station has no record of (a reply from
before the setting was on), a Project conversation falls back to the Project
file reader described above.

While the setting is on, the agent's first turn includes one line asking it to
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
With the **Citations** preview on, selecting text in a reply after you have
interacted with it offers **Cite**, which quotes that text in your reply as
coming from the visual reply. On iPhone and iPad, tap inside the reply once
before selecting.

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

Station provides the whole of Station Control, visual replies included,
automatically to **Station Assistant** and designated coordinator sessions.
Ordinary Agents and Project tool defaults cannot attach it. The runtime
default Agent also loads Station Control. The small set of Station tools every
chat you start gets by default does not include visual replies.

Claude Code, Codex and ACP connections can receive these tools when the engine
supports MCP passthrough. A connection that cannot carry MCP servers reports
that limitation. Station classifies preview and publication as bounded writes.
The engine, session approval mode or Station policy can still refuse them.

## Choose or keep a visual reply

Turn on **Visual reply actions** in **Settings → Advanced → Feature previews**.
When an agent publishes choices, select **Choose** below the visual reply to
add that choice to your draft. Review the draft and send it when ready. A page
can highlight one of its choices to point it out. Choices stay visible while
the reply composer is unavailable and become selectable when it is ready.

**Open beside** opens the same reply in the right region when there is room.
**Pin to Board** adds it to the Session or Task Board. To pin to a Session
Board, you must be able to change the chat. A pin follows access to the
original conversation. When the conversation belongs to a Task, use
**Keep in Task** to save a downloadable copy in its Outputs. The action may
appear under **More visual reply actions**. A downloaded copy can run scripts
outside Station's sandbox when you open it in a browser.

The same switch offers **Open beside** and **Pin to Board** for eligible MCP App
previews. These actions are available to the Station operator. App pins require
access to the original Session and use the current App resource to display its
recorded result.
