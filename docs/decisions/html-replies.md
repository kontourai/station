---
status: current
subject: Contain agent-authored HTML in a page-only sandbox

decided: 2026-10-17
evidence:
  - kind: adr
    ref: docs/adr/0007-render-mcp-ui-in-an-open-hardened-host.md
---

# Agent-authored HTML replies

Agents publish through `station-control` using `html_render`. The tool returns
only a page reference; the transcript fetches bytes with current Session-read
authority. `html_preview` uses the existing Chromium acquisition and owned CDP
host, with a disposable profile rather than a Browser-pane session.

## Decision

Treat page HTML and scripts as hostile, including when an agent generated them
for the person viewing the conversation. Reuse the asset-free MCP sandbox
listener, with a separate `/html-reply/frame` endpoint and a page-only bridge.
Do not add executable content to `render_component` or `UIBlock`.

The trusted outer frame accepts messages only from the configured Station
parent origins. The inner frame has `sandbox="allow-scripts"`, without same
origin, forms, popups, downloads, top navigation or permissions. Its host-built
CSP precedes authored bytes and denies ordinary network connections, remote scripts,
remote images, forms, base URLs and declared frame navigations. Nested srcdoc
execution and WebRTC remain possible as described in the review amendment. Inline scripts/styles and
data images/fonts are permitted, following the MCP CSP model. The outer
frame's HTTP policy restricts child navigation to the isolated origin. No
Station assets, cookies or session credentials are delivered to page HTML.

The bridge accepts page bytes and theme tokens from the host. From a page it
forwards only bounded HTTP(S) link requests. It has no MCP AppBridge, tool calls,
resource reads, message sending, or session APIs. Even a forged link message
requires confirmation in trusted Station chrome before external opening.
The viewer checks both the frame window and its exact origin on every message.
A same-origin frame configuration refuses rendering. A client the frame
listener cannot serve renders in the opaque-origin fallback described in the
remote-client amendment.

`prepareHtmlReply` accepts a caller-owned authorized workspace root, never a
root chosen by public tool input. Quoted absolute PNG/JPEG/GIF/WebP paths in
HTML attributes, CSS `url()` and JS strings are embedded in the captured page.
Canonical paths must stay inside that workspace; content must have a supported
raster signature. Reads require regular files, use descriptor checks and a
bounded extra-byte read, and reject over-limit input instead of publishing a
prefix. The service assumes the workspace's directory ancestry is not being
concurrently replaced by a hostile same-user filesystem actor. It is not a
filesystem permission boundary against another process running as that user.

## Amendment: host-mediated choices and artifact actions

**Visual reply actions** (a Feature Preview until 2026-12-21) accept an
optional `choices` array on `html_render`. Station validates unique IDs, plain-text
labels and optional summaries before retaining the declaration with the page.
It allows up to eight choices and 2 KiB of serialized UTF-8, with individual
limits of 48 bytes for an ID, 120 for a label and 320 for a summary.
Pages published before this amendment still
open. While the preview is off, ordinary visual replies work, publication
with choices receives a typed refusal, and page reads omit the controls and
choice data.

A script may post a bounded `html-reply-highlight-choice` hint. The proxy
checks the current opaque frame window and origin. Station checks the window
and origin it mounted, then matches the ID against the retained declaration.
A hint marks a choice as current visually and for assistive technology. The
choice bar lives outside the iframe and shows any supplied summaries. Choices
remain visible while the reply composer is unavailable. Station disables the
buttons during that interval and keeps the frame loaded. Clicking an available
choice fills the bound conversation's draft. The viewer controls when to send
it through the ordinary composer.

Station's bootstrap in the page posts an `html-reply-selection` report when
the selection changes: the selected text (at most 4,096 characters), up to 64
characters of the page's text on each side, and the selection's box. The
proxy and Station forward or accept a non-empty report only after the person
has interacted with the page (`userActivation.hasBeenActive`), and Station
checks the frame it mounted. The transcript
offers **Cite** for it and cites the enclosing message as a visual reply. A
page script can forge a report once interacted with; the result only quotes
the page's own text back, so the citation carries no authority. WebKit does not
count a long-press as user activation, so on iOS a reply offers **Cite** only
after an ordinary tap inside it; Android offers it from the first long-press.

**Open beside** reads the same page in a right-region tab for the current
Station when that region is available. **Pin to Board** retains the page
reference in the Session or Task Board. Changing a Session Board requires
permission to change the chat. Changing a Task Board requires `edit` in its
Project. Reading a pin still requires access
to the page's Session. The `html-reply:` widget name prefix is reserved for
these pins. **Keep in Task** copies the page bytes to the existing
immutable Task output store and serves them as a download. These writes
recheck the live preview, Session access and the destination. The iframe
receives no write credentials or message, tool or artifact mutation API.

Kept copies contain the prepared HTML bytes. Opening a downloaded copy in a
browser runs it outside Station's iframe sandbox and CSP, where scripts can
execute and make network requests. Treat the download as untrusted HTML.

The same switch offers **Open beside** and **Pin to Board** for
[read-only MCP App transcript previews](mcp-app-transcript-previews.md#trusted-preview-actions).
Downgrading to a build from before either change can make the affected Board unreadable to its
strict `board-store` parser and the Task output index unreadable to its strict
`task-output` parser. Older Board readers reject widget keys they predate,
including `htmlReply` and `mcpAppPreview`. Older Task output readers reject the
`html-reply` output source shape.

## Limits and residual risks

The contract caps source HTML at 256 KiB, one image at 2 MiB, the expanded page
at 8 MiB, distinct images at 32, and requested height at 100–2000 pixels.
A malicious script can still consume renderer CPU/memory or draw misleading
content inside its own frame. Isolation is not HTML correctness, factual
verification, or protection from browser vulnerabilities. Pages can request
external navigation, but cannot silently open it through this bridge.

Unquoted paths, constructed/escaped JS paths, SVG, AVIF and arbitrary external
resources are not embedded by this slice. Network resources remain blocked.

## Identity, retention and deletion lineage

Each publication receives a server-generated UUID. Its immutable record contains
the prepared bytes, requested height, publishing execution Session ID, canonical
conversation ID and creation time. The EventStore's SQLite table
`orchestration_html_reply_pages` is the byte owner. Publication checks the Session
still exists and atomically enforces the conversation's 32-page/32-MiB quota.
A delayed publish cannot recreate pages after the Session was deleted.

The small `{version, pageId, sessionId}` reference travels in the ordinary MCP
tool result. During an active ACP turn, Station commits the visual reply's
transcript entry with the page and suppresses any later engine echo of the same
reference. Repeating an identical render within that turn reuses the page. The preview stays visible if ACP truncates or omits the tool output.
Both live and replayed transcript paths recognize the publication. The display
reference is not authority: the read route checks the same `canUserReadSession`
predicate used by other history reads, then looks up that Session/page pair.
Incoming `htmlReply` and `mcpAppResourceUri` metadata claims are discarded at
ingestion. Only qualified Station render results derive an HTML page reference.
Bounded history windows retain the validated reference as `htmlReply` event
metadata before shortening ordinary tool output to 84 characters. The existing
per-event and per-window byte ceilings still apply; page HTML never enters
that metadata. The shared projector carries it to the tool part.
The authorized read also supplies the current ephemeral sandbox origin; it is
never persisted with the page or borrowed from cached app config.
JSON responses use no-store and nosniff; HTML executes only in the dedicated
sandbox. Page bytes are not copied into transcript tool-output budgets.

Deletion follows the publishing **execution Session**, not a borrowed predecessor
or global content digest. `EventStore.deleteThread` deletes page rows in its own
transaction. If deletion rolls back, pages remain. Existing conversation Draft
discard deletes every execution member, so it removes every page in that lineage.
Deleting one diagnostic/member Session removes only its own pages. Copying or
adopting transcript history retains the original page reference, not a second
copy of its bytes; source-session read authority and deletion still govern it. Closing,
archiving or retaining a conversation is not physical deletion and preserves its
pages, just as it preserves the transcript. This introduces no new permission to
delete runtime history and does not change the existing read-only-history rule
on legacy conversation deletion routes. Raw backups and forensic SQLite free
pages remain subject to Station's existing database/backup retention; logical
row deletion is not a secure-erasure claim.

## Preview resources and trust

Preview prepares the same bounded HTML, then starts a disposable Chromium through
`ChromiumServerHost`; no new browser dependency is introduced. The host uses a
128-MiB V8 heap limit and an egress policy denying every destination, in addition
to the page CSP. At most two previews run concurrently. The render deadline is
15 seconds; shutdown also bounds its Browser.close request and terminates the
owned process tree. Viewports, content height, PNG output and console output are
bounded as documented in the [user guide](../user/html-replies.md). Native browser
allocations are not fully capped by the V8 limit; browser vulnerabilities and
resource exhaustion remain residual risks.

An early inline bootstrap relays page console calls, uncaught errors and size
observations to the preview host. Messages require both the exact frame window
and a fresh per-render token held in its bootstrap closure; the bootstrap removes
its script element before authored scripts run. The host rejects output overflow.
A successful screenshot is an observation of authored code, not proof of its
claims or immunity from malicious author interference.

## Owners and evidence

The [preparer](../../src-server/services/html-replies.ts),
[page store](../../src-server/services/orchestration/html-reply-pages.ts),
[tool registrar](../../src-server/tools/station-control-html-reply-tools.ts),
[route](../../src-server/routes/orchestration/html-replies.ts),
[preview](../../src-server/services/html-reply-preview.ts),
[frame document](../../packages/shared/src/html-reply-document.ts), and
[transcript viewer](../../src-ui/src/components/chat/PublishedHtmlReply.tsx)
own the path. Focused tests exercise registered MCP publication, SQLite reopen,
canonical result projection, mounted transcript rendering, deletion rollback,
quotas, preview PNG/height/console and output rejection. Real Codex delivery has
been exercised locally; Claude/ACP use the existing shared passthroughs, with
live provider and native/mobile qualification reported separately.

## Review amendment: network and link boundaries

The earlier blanket no-network description was incorrect. CSP denies ordinary
fetch, resource and frame navigation, but does not regulate WebRTC ICE sockets.
The shared MCP wrapper now disables direct peer/ICE constructors before authored
scripts and refuses declared child-frame sources. HTML replies and MCP-UI both
use that bootstrap. This is defense in depth, **not a network isolation boundary**:
a nested srcdoc document inherits CSP, can execute inline code, and gets fresh
constructors. Real UDP listeners observed this bypass in Chromium and WebKit
after the direct-constructor hardening. Permissions-Policy camera/microphone
restrictions do not prevent data-channel ICE. Browser sandbox tokens provide no
portable RTC-denial flag. Preview's process egress policy is separate.

A complete guarantee for remote viewers requires a different execution model
(such as a trusted interpreter without browser networking) or browser/OS network
policy under Station's control. Removing arbitrary scripts would change the
published-page contract. This PR does not claim that guarantee and does not
silently reduce authored scripts to inert content. Viewer IP disclosure and
exfiltration of data a viewer enters into a deceptive page remain residual risks.

The app host and page proxy require live user activation for link requests.
The trusted confirmation names the visual reply, delays Open by 500 ms, and
Cancel mutes further link requests from that mounted reply. Message provenance
alone never establishes user intent. Preview now has operate scope and bounded-
write classification because it launches a browser process.

## Preview host enforcement amendment

The viewer-side RTC residual is accepted by the owner. It does not authorize
network access from Station's disposable preview browser. The HTTP egress proxy and Chromium's command-line
non-proxied-UDP switch alone did not prevent ICE UDP on Chrome 155. Preview
now seeds its fresh profile with Chrome's `webrtc.ip_handling_policy` set to
`disable_non_proxied_udp`. This is the load-bearing RTC control measured on
Chrome 155; the ineffective legacy `multiple_routes_enabled` and
`nonproxied_udp_enabled` keys have been removed.
This applies across realms, including nested srcdoc and closed shadow roots;
it does not depend on hiding constructors. The existing launch flag alone was
insufficient. Browser DNS is denied with host-resolver rules; the deny-all HTTP
proxy refuses destinations before invoking the host DNS resolver. TCP remains
subject to that proxy. These options are specific to preview and do not change
Browser-pane profiles or the accepted viewer residual. Failed CDP experiments
were discarded rather than shipped as a complete guard.
The real socket regression requires both loopback and a non-loopback interface;
missing prerequisites fail rather than becoming a skipped success.

Built-in Station/default Agents attach the full station-control catalog and its
auto-approved bounded writes. No other Agent can attach station-control: an
authored attachment is removed at resolution, and Station supplies the server
itself to a designated coordinator and, as a bounded set, to a person's own
chat (the [default orchestration tools amendment](#default-orchestration-tools-amendment-2026-12-18-6067)).
`html_preview` and `html_render` are not in that set. ACP delivers a whole
server, and per-tool filtering by the engine is refused; the one exception is
that default set, which the session's own credential holds to its list. Link requests use
transient browser activation from interaction with the reply (roughly five
seconds), not proof that the person clicked the requested link.

### ACP publication identities

ACP preserves the engine's reported `name`, falling back to `title`; ACP itself
does not require a universal MCP name spelling. codex-acp reports
`Tool: station-control/html_render` as its title; claude-agent-acp reports
`mcp__station-control__html_render` as the standard name. Both exact forms are
accepted by the snapshot and transcript matchers; arbitrary html_render suffixes
remain rejected. Regression tests drive these engine-shaped updates through the
ACP mapper and canonical newest-window projection.

Behavior sources inspected: [codex-acp thread.rs](https://github.com/zed-industries/codex-acp/blob/296069e841634cd4bb9bc4515602d836e49231ec/src/thread.rs),
[claude-agent-acp renderer](https://github.com/zed-industries/claude-agent-acp/blob/dbf386d8d35d2bc30f17f11f15d1a4305c9d391f/src/tool-calls/renderer.ts).
Other ACP engines may report different titles; their successful publication does
not establish that an unqualified title identifies station-control. Live engine
qualification is reported separately from this adapter regression.


Preview still uses the ordinary acquisition preference for an installed system
Chrome/Edge before the pinned download. It does not assume those browsers honor
profile preferences: before any authored HTML loads, a separate temporary
internal target reads each of `chrome://prefs-internals/webrtc.ip_handling_policy`
and `chrome://prefs-internals/webrtc.ip_handling_url`, requiring the effective
policy to be `disable_non_proxied_udp` with no per-URL overrides. These targeted
reads avoid rendering the complete preference dump and share the existing
three-second verification budget. Each read is bound to its exact committed
document and isolated context. Chromium reports managed-policy precedence in
these resolved values. A mismatch, unreadable/unsupported diagnostic, timeout or URL override
refuses preview with a fixed, clear error. Both diagnostic targets are closed;
authored content uses a separate fresh target. This keeps system-browser support
while failing closed for enterprise overrides and incompatible browser versions.


Preview passes its complete sandbox document, diagnostic token, theme and theme
values as CDP `Runtime.callFunctionOn` value arguments. The bootstrap function
source is constant; the only preceding evaluation obtains the page global
object. Agent-authored bytes never become part of that function source. The
real preview regression reads script delimiters, Unicode separators and template
syntax back from inside the opaque frame without changing their UTF-8 bytes.

Preview's bootstrap page is a constant document the host serves at
`http://station-document.invalid/`, answered through CDP `Fetch` once, for that
target's main frame only; the request never reaches the network. It is not
`about:blank` because Chrome for Testing 158 aborts the whole browser
(`site_instance_impl.cc` CHECK `has_site_`) when an `about:blank` page adds a
sandboxed `srcdoc` frame while sandboxed frames get their own process; Chrome
157 does not (#4917). With a served page the opaque frame keeps its own renderer
process and opaque origin. Turning `IsolateSandboxedIframes` off also avoids the
abort but would put authored HTML in its bootstrap page's process, so preview
does not do that, and a test refuses it. The served page sets `no-referrer` and
an inert `data:` icon, so the frame still sees an empty `document.referrer` and
the browser requests nothing else from that address. A real-browser probe logs
whether the installed Chromium still aborts on the `about:blank` shape.


The shared sandbox UDP regression requires Chromium. WebKit runs only when its
Playwright executable is installed; otherwise the test reports an explicit
named skip with the missing executable path. The process-heavy CI lane installs
Chromium alone, so WebKit viewer-residual evidence is local-only and is not a
claim of WebKit verification by that lane. Neither engine's absence is treated
as a passing browser execution.

## Remote-client amendment (2026-11-12, #4821)

The sandbox listener binds the host's loopback, so only a browser on the
Station host can reach it. Every client used to receive its origin, and the
phone app showed a refused connection instead of the reply. The owner chose to
render for those clients rather than refuse:

- The server offers the origin only when `isSameMachineBrowserCaller` holds:
  for page reads, visual-file previews, and the MCP Apps origin in
  `/config/app` and `/api/boot`. Plugin frames still receive it, because they
  have no fallback.
- Without it, `HtmlReply` renders the same page document in one
  `sandbox="allow-scripts"` frame with an opaque origin. The page's CSP still
  comes first, the theme is written as CSS, and links are accepted only from
  that frame with origin `null`.

Accepted residual risks, for those clients only: there is no outer proxy frame,
so the page is a direct child of Station's window (listeners pinned to exact
origins still refuse `null`); and the page inherits the app's CSP rather than
`frame-src 'none'`, which may also block its inline scripts.

Evidence: `runtime-routes-html-replies.test.ts` and `HtmlReply.test.tsx`; fault
injection of either rule fails its test.

### Staged shell delivery (2026-11-14, the #4821 residual)

The srcdoc fallback inherited the embedding shell's CSP. In the Tauri shells
that policy refuses inline scripts (`script-src` without `unsafe-inline`), so
script-driven pages rendered blank on the phone: static markup, styles and SVG
only, while headless preview — which inherits no shell policy — rendered the
same HTML fully. The viewer/preview difference was delivery, not timing, and
it reproduces under the shell's exact policy in Chromium
(`html-reply-viewer-scripts.browser.test.tsx`: parity through the proxy,
the inherited refusal, and the escape).

The fallback now upgrades the frame to a document staged on the shell's own
`station-html-reply:` scheme:

- The shell's webview stages the composed bytes over the command bridge; the
  scheme handler serves only staged bytes — no network fetch, no credential
  read, no general authenticated proxy (the plugin asset protocol's rule
  stands).
- Admission mirrors the plugin asset protocol: a per-launch HMAC capability
  in the URL, shell webview labels only (main and workspace pop-outs), a
  fixed URL shape, bounded staged bytes (8 MiB + headroom across 16 slots)
  and bounded in-flight requests.
- The frame stays `sandbox="allow-scripts"` — an opaque origin that cannot
  reach Station. The delivered document keeps its own meta CSP ahead of the
  authored bytes, so the page-level network denial is unchanged, and a
  success response carries no header CSP: a header policy there would
  re-create exactly the inherited refusal this scheme exists to remove.
- The app CSP gains only a `frame-src` source for the scheme; its script and
  style policy are untouched.

Scheme documents are real documents on every Wry platform — WKURLSchemeHandler
on iOS, registered schemes on Linux, and `http(s)://<scheme>.localhost`
interception on Windows and Android — so no shell policy is inherited; the
plugin protocol's alias handling already depends on that materialization.
Until the phone shell verifies the delivered page on device, this lane's
claims rest on the Rust unit tests, the staged-upgrade component test, and
the browser evidence above; native/device proof is recorded separately per
the native verification guide.

## Default orchestration tools amendment (2026-12-18, #6067)

The owner chose that a chat should be able to orchestrate work out of the box,
on every engine Station can hold to a list. This amends "Authored Agents
require attachment" above. It does not reverse the #6104 rule: an Agent still
cannot attach station-control, and nothing is written to any Agent.

### Decision

Station's default orchestration tools are a parameter of the session. The
server decides it once, when a conversation starts, from facts it holds
itself, and records it on the start as `stationSessionTools` in reserved
metadata (a caller-supplied value is stripped first). The Agent resolver reads
only that record. Nothing changes it mid-conversation.

- **Who gets `orchestration`:** a person's own interactive chat start on a
  personal Station (`isInteractivePersonStart`: the `/chat` route's own
  derivation, an operator or device credential, no agent attribution, no
  delegation, not a resume).
- **Who never does**, each refused at the start and again at the resolver: a
  delegated child, a session an agent started (attributed to its owner or
  not), an unowned session, a hosted tenant's session, and an ephemeral one.
  A delegated child not orchestrating further is deliberate: it stops fan-out.
- **Later sessions of the same conversation** (a continuation, a handoff to
  another Agent or engine, a context boundary) carry the predecessor's record,
  for the predecessor's owner only. **A restart, recovery or credential
  restart** of one session reads that session's own stored start. **A fork**
  is a new conversation and is decided by whoever starts it. A conversation
  that started before this record existed has none and gains nothing.
- **Opt-outs:** the Station-wide switch (the **Station tools in chats**
  setting, `stationDefaultTools`, which replaced the `station-default-tools`
  Feature Preview on 2026-12-21; off by default until the review findings
  below are closed, and not offered on a hosted Station); per Agent,
  `tools.stationDefaults: false`; per start, `stationTools: "none"` on the
  chat request. An Agent's own `tools.available` narrows the set as it narrows
  any server, and a list that names no Station tool leaves none. With the
  switch off a start carries nothing this amendment added (review finding 6
  below names the one difference that is another change's).
- **Not given:** an execution override (it refuses a start it cannot deliver
  in full), the reserved Station Agent and a coordinator (they already have
  station-control), and an engine with no reviewed way to deliver it.

**Where the tools and the on/off come from.** The maintainer asked that what
Station adds be visible on the Agent and changeable there, as if a person had
set it up. So the set is one tool server on the Agent, **Station tools**, with
a reserved id (`station-orchestration`). Whether an Agent has it is the
tri-state `tools.stationDefaults` (absent: Station's default, attached;
`false`: the person removed it; `true`: the person added it back), and which
tools it takes is `station-orchestration_<tool>` entries in `tools.available`,
as for any server. The resolver reads both
(`stationToolsForAgent`, `station-tools-server.ts`); which sessions may have
the tools at all is unchanged. It is not an entry in `tools.mcpServers`, for
two reasons checked in the code: the tool-source review treats every id there
as an installed integration and refuses any other
(`reviewAgentToolSources`, `reviewToolSource`), and writing an id into an
Agent that authored no list turns an unauthored server list into an authored
one, which changes delivery for sessions that can never have the server (the
adapter's connection defaults no longer apply). The editor's row, the Agent
routes, `update_agent` and `GET /agents/:slug/station-tools` all read and
write that one configuration, and none can name a tool outside the set or the
whole `station-control` server. Only a person adds the server to an Agent or
gives it more of its tools: a write that is not a person's (`update_agent`
from any agent, another Station's device) may remove it or narrow it, and is
refused otherwise (second review, finding 6). The read asks the session resolver what a new
chat would be handed, so the row cannot say something a start would not do
(`station-tools-server.test.ts` compares them per engine and state).

The owner's decision is that this preview should be on by default, using the
registry's `defaultEnabled` as `chat-host-images` does. It ships **off**: an
independent review on 2026-12-18 found it not safe to turn on for everyone as
first written (see [Review findings and the default](#review-findings-and-the-default)).
Turning the default on means changing the setting's default (its
`defaultValue` in `settings-registry.ts` and the absent-reads-off check in
`station-runtime.ts` `composeStationDefaultToolsSetting`), and waits for the
open findings and a second review. The retired `chat-station-tools` preview and its
running-chat tool swap are removed: its attach request has been refused since
#6104.

### The set, and why each tool is safe by default

Chats run with permissions bypassed by default, so each tool acts with the
chat owner's access. None of them needs the operator role or a bound
credential, none is a person-only step, and none creates or changes Agents,
Connections, Projects, plugins, schedules or credentials.

| Tool | What it can do | Why it is in the default set |
| --- | --- | --- |
| `list_conversations` | Read | Lists the session owner’s conversations with an optional Agent filter. Read and settlement access are separate for each result. |
| `read_conversation` | Read | Reads the caller's own conversation, one in its Project or the global space, or one a person referenced. Another person's is not found. The text is marked as context, not instructions. |
| `search_conversations` | Read | Searches titles and messages the owner may read, in the caller's scope. |
| `list_active_work` | Read | Running and recent Sessions in the caller's Project. |
| `get_session_digest` | Read | One Session's turns, files and pull requests; another Project's or person's reads as absent. |
| `fork_conversation` | Write | Copies a conversation the caller's scope admits into a new one, only where the caller could start a Session. The source is unchanged. Into another Project the person is asked first. |
| `settle_conversation` | Write | Marks the current chat or one of its delegated tasks done in the person’s Inbox, or reopens it. Changes nothing in the conversation and is refused while it waits on the person (`conversation_needs_you`). |
| `list_delegation_targets` | Read | Ready Agents and models to delegate to, so a chat does not guess: only Agents available in that Project, with the ones that ask the person first marked. Another Station's targets are not listed (`default-tools-own-project`). |
| `delegate_task` | Write | Starts a tracked child task on an Agent available in the target Project. The child starts confined to its workspace unless the person gave that chat a standing delegation grant, is recorded under the delegating chat, never acts for the person, and gets no default set itself. Outside the chat's own Project and folder the person is asked first. |
| `get_task` | Read | Reads a task the owner delegated, on this Station. One on another Station is refused. |
| `list_delegated_tasks` | Read | Lists the owner's delegated tasks, on this Station. |

Accepted for the default: inside the chat's own Project `delegate_task`
starts an engine and can spend model credits without a further prompt, and a
chat's Station tools run under the chat's own approval mode, which is
bypassed by default. Station adds no auto-approve rule for the set. Outside
the chat's own Project and folder the person is asked first, whatever that
mode ([how the confirmation works](#how-the-confirmation-works)).

A credential's reach differs by engine. Codex, ACP engines, Muse and the
GitHub Copilot SDK hold a header
credential (`delegated-custody`): every tool stays in the session's own
Project, or the global space, and never reaches another Station. Claude's
in-process credential is `bound`; on a personal Station the chat owner is the
operator, and a bound operator keeps the operator's reach: other Projects,
though never another person's content. Reads follow that reach on this
Station; nothing is read on a saved Environment. Starting work in another
Project or on another Station, or copying a chat into or out of another
Project, asks the person first.

### How each engine is held to the list

| Engine | Tools | Instructions | How it is bounded |
| --- | --- | --- | --- |
| Claude Code | Yes | System-prompt append after an authored prompt, else the first turn | In-process server that registers only the set, the SDK's disallowed list and a pre-tool refusal. Never a stdio child. |
| Codex | Yes | First turn | The session credential serves only the set, and Codex's own `enabled_tools`. On the bound channel, the same list. Nothing is delivered unless the mint confirms that list. |
| ACP engines (Kiro and others) | When the engine advertises HTTP MCP at `initialize` | First turn, withheld when the tools were not delivered | The session credential serves only the set. The adapter delivers nothing unless the mint confirms that list. |
| OpenCode (native server or ACP) | As ACP | First turn | As ACP. |
| Muse Code | When its `muse serve` host grants `sessionMcp` at `initialize`. Never on the `muse exec` fallback. | First turn, withheld when the tools were not delivered | One HTTP MCP server in `session/start` and `session/resume` (`config.mcpServers`), whose credential serves only the set. Nothing is minted until the host has granted the capability, and nothing is delivered unless the mint confirms that list. |
| GitHub Copilot SDK | When the Copilot runtime lists the server as configured for the new session (`session.mcp.listConfigured`) | First turn, withheld when the tools were not delivered | One HTTP MCP server in `SessionConfig.mcpServers`, whose credential serves only the set and is revoked unless the runtime confirms it. Nothing is delivered unless the mint confirms that list. |
| GitHub Copilot over ACP (`copilot --acp`, the built-in `copilot` connection) | As ACP | As ACP | As ACP. Whether the Copilot CLI advertises HTTP MCP in ACP mode was not observed. |
| Remote Task engines (Devin, the GitHub Copilot cloud agent, Cursor Cloud Agents) | No | No | The work runs on the vendor's machines, and Station sends such an engine only what a person typed. A session credential for this Station would have to be handed to a third party, and Station's loopback address is not reachable from there. Not another Station: see [another Station](#a-chat-on-another-station). |
| Engines Station runs itself on a model connection (Station's own engine; the `bedrock` and `ollama` adapters) | No | No | See [engines Station runs itself](#engines-station-runs-itself). |

Muse and the Copilot SDK are given this one server and nothing else: no tool
server an Agent names, and never the whole Station Control server. A
coordinator's or the reserved Station Agent's server that reaches either
adapter is refused there and receipted `engine-unsupported`, so neither
engine can host the built-in assistant or a coordinator. The capability
matrix says so on the cell (`scope: 'default-tools'`), and the editor, the
tool library and an execution override keep treating both as engines that
take no tool servers.

When the engine cannot take the server, the chat gets no Station tools and no
Station instructions, not instructions without tools. The session's tool
server receipt says why (`engine-capability-absent`, or `delivery-failed` for
a credential that was not held to the list), the undelivered metric counts
it, and the chat's engine MCP status shows a `station-control` entry that
names the fix (a newer Muse Code, or a newer GitHub Copilot CLI). A Muse
session that starts with the tools and whose host later restarts without the
grant loses them: the credential is revoked and the status says so.

What is verified and what is not: the Muse member names come from Muse's own
stable schema export (1.4.20, checked in, and 1.5.1 exported on 2026-12-18),
and a live 1.5.1 `muse serve` granted `sessionMcp` when asked and not
otherwise. No Muse session was run with the server attached, and no Copilot
CLI was available: the Copilot SDK delivery rests on the SDK 1.0.34 types
and has not met a live runtime.

#### What a chat shows

A chat records what it was handed, so a person can see it on the chat and
not only on the Agent. The session resolver writes a receipt beside the
other capability-delivery receipts
(`SessionCapabilityDeliveryMetadata.stationTools`,
`ChatStationToolsReceipt` in `@kontourai/station-contracts/chat-station-tools`)
from the same resolution that built the start: the `station-control` list the
start carries, narrowed as a restricted network narrows it, and whether
Station runs the server in process or the engine holds a per-Session key; or
the one reason there is none. The reasons it shares with the Agent's row are
decided in that row's order and worded by one function
(`stationToolsReasonMessage`), so the two cannot read differently; the
chat-only reasons are `agent-started`, `not-started-with`, `declined`,
`station-control` and `delivery-failed`. With the switch off and no record
on the conversation nothing is written, so such a start is unchanged.

The Session summary's `stationTools` folds that receipt with the tool-server
receipt of the same `session.started` or `session.configured` event
(`chatStationTools`): a `station-control` entry the adapter left undelivered
turns the tools into none, `engine-outdated` for `engine-capability-absent`
and `delivery-failed` otherwise. The latest start answers, so a restart that
resolves again replaces it, and a bounded projection fact (`station-tools`)
keeps the answering event in list reads. It carries tool names, the route and
a reason, and reaches only clients that may read the Session. **This chat**
shows it as one row while the preview is on.

Verified by the parity table in
`src-server/services/agents/__tests__/station-tools-server.test.ts` (eight
engine families, ten Agent and Station states: the summary equals the
resolver's list or the row's reason),
`src-server/services/orchestration/__tests__/session-summary-station-tools.test.ts`
(chat-only reasons, the engine's refusal, a restart, both projection reads),
the contract test and the dock and browser tests in `src-ui`. Not verified:
a live engine session; the refusal fold was exercised with the ACP and
Muse/Copilot receipt helpers, not a live handshake. A Codex chat with the
`codex-bound-browser-device-tools` preview is described by its matrix route
(`session-key`).

#### Engines Station runs itself

The earlier wording, "managed model runtimes", named no provider. It meant
the engines where Station runs the model loop itself against a model
connection: Station's own engine (`station-agent`, which the reserved Station
Agent and every Agent with no external engine run on) and the two adapters
that call a model API directly (`bedrock`, `ollama`). None of them is in the
capability matrix, so the resolver does nothing for them.

- Bedrock and Ollama are not chat engines a person picks, and no default
  Agent is created for them as one is for Claude Code or Codex. A chat's
  engine is the Agent's engine connection, or Station's own engine when the
  Agent has none (`execution-target-resolver.ts`); Station's own engine then
  reaches Bedrock, Ollama or an OpenAI-compatible endpoint as a model
  connection. The `bedrock` and `ollama` adapters answer only a start that
  names them through the orchestration API (the connection test, and
  `station chat --connection`), and a turn there is one model call with no
  tool, tool server or skill (#5869).
- On Station's own engine an Agent gets the tool servers it names, loaded in
  process. The reserved Station Agent holds the whole Station Control server
  there. Any other Agent's `station-control` entry is skipped by that
  engine's tool loader (`mcp-manager.ts`), and saving one is refused (#6104).
  What an Agent there can turn on is the tool servers it lists (Knowledge,
  Docs, any integration), its tool selection and its approvals. Station's
  orchestration instructions are composed by the resolver, so they are not
  delivered there either.
- The default set is not given there. Station owns that tool loop, so it could
  register exactly the eleven tools in process with no credential to hold to
  a list, acting as the chat's owner the way the Station Agent's tools do.
  Two things are missing, and neither is the engine. The session record
  (`stationSessionTools`) reaches only the resolver, which that engine does
  not use. And that engine loads tools per Agent, while the record is per
  session: the same Agent serves a person's chat, a delegated child and a
  scheduled run, so the set would have to be added and refused per session
  (a delegated child, an agent-started session, a hosted tenant, an opted-out
  Agent), in a third place. It was not built here.

#### A chat on another Station

A remote Task engine is a vendor's cloud agent, not another Station. A chat
that runs on another Station is that Station's own session: its `/chat` route
decides the record, its resolver grants the tools, its adapter mints the
credential for its own address, and the tools act on that Station only (a
header credential never reaches another Station). Opened from a Device paired
with that Station, the start is a person's own chat there and gets the set
when that Station has it on. A start that arrives on a Station-to-Station
credential (a relayed chat, or work one Station delegated to another) is not
counted as a person's own chat by the receiving Station, so it gets none
today. The second half is read from `isPersonChatRequest`; it was not run
across two Stations.

### Cost

Measured from source on 2026-12-18. Bytes are the `tools/list` name,
description and input schema over an MCP connection, as
`agent-context-budget.test.ts` measures them, and the composed instruction
text. Tokens are `js-tiktoken` `o200k_base` counts of the same text, an
approximation for Claude. No live engine session was measured.

| What | Bytes | Tokens (approx.) |
| --- | --- | --- |
| The eleven definitions, listed up front (Codex, ACP, OpenCode, Muse, Copilot SDK, Claude loading up front) | 10,751 | 2,371 |
| The eleven names only (what Claude lists when it defers definitions) | 441 | 112 |
| Whole catalog at `bound`, for comparison | 99,908 | about 23,000 |
| Instructions, Claude with **On demand** loading (orchestration, browser, loading line) | 1,552 | 334 |
| Instructions, Claude under **Harness default** (orchestration, browser) | 1,209 | 258 |
| Instructions, Codex, ACP, OpenCode, Muse and Copilot SDK (orchestration; first-turn wrapper included) | 938 | 200 |

Station does not set a tool-loading preference for the default set. Under
**Harness default** Claude Code decides whether to defer, so a Claude chat
costs between the names-only and the up-front figure; an Agent set to
**On demand** costs the names-only figure. Loading is one setting for the
whole Claude session, so defaulting it would also change how the person's own
MCP servers load. Codex and ACP engines list the definitions up front. Muse
and the Copilot SDK are sent the same server, and the instruction text is the
same 938 bytes (measured from the resolver on 2026-12-18); how either engine
lists or defers the definitions was not observed.

### Residual risks and what is still owed

- The dispatch tools (`delegate_task`, `get_task`, `list_delegated_tasks`,
  `list_delegation_targets`) carry `tightenedBy: ['C']` in the authority
  table. They share their route leaves with every other dispatch tool, so the
  central guard admits any verified caller to those leaves and cannot tell one
  dispatch tool from another; the routes then hold the caller to its scope
  (slices C2a, C2b and C3, in the mounted dispatch-scope matrix). The session
  credential's tool list is enforced where the engine connects, not at those
  routes. So a process that holds both Station's internal API credential and
  a session's caller token could reach any dispatch leaf as that session, as
  it already can for any session with station-control. Retiring the tag means
  carrying the calling tool, or the credential's list, to the route guard.
- A session an agent starts in a conversation a person started gets no
  record: a successor carries its predecessor's record only for the same
  owner, under the conversation's own identity, and never on a start an agent
  caused (review finding 5). One exception is deliberate: a caller that holds
  the whole Station Control server on the in-process channel and acts for the
  owner (`verified-bound`) continues a conversation as that person, so its
  successor keeps the record.
- Existing conversations gain nothing; the default applies to new chats.
- A delegated child with no Station tools gets no Station text telling it not
  to start further work; its task prompt is the parent's.
- Live engine behaviour (Claude's deferral under Harness default, an ACP
  engine that lists an MCP server but hides its tools) is not measured here.

### Review findings and the default

An independent review on 2026-12-18 found the change safe off and not safe on
for everyone. The maintainer then set the model the fixes follow:

- **Access decides what is possible.** A chat that holds the default tools
  acts with its owner's access, no more and no less. Reads
  (`list_conversations`, `read_conversation`, `search_conversations`,
  `list_active_work`, `get_session_digest`) follow that access and do not
  ask. A chat can therefore read what its owner can read; that is the
  accepted trade.
- **Engines differ in reach, and this is stated, not hidden.** On Claude
  Code the credential is the in-process one, so an operator's chat has the
  operator's reach, behind the confirmation below. On Codex, OpenCode and
  other ACP engines, Muse and the Copilot SDK the credential is a header
  token, and the existing scope rule keeps it to the chat's own Project (or
  the chat's own folder when it has no Project), with or without approval.
  The route can read the owner's Project permission for such a caller. What
  it cannot do is treat a credential another process may have copied as the
  owner's own reach: the scope rule is repeated when the engine is spawned
  and on every follow-up to the task, so widening it is a change to that
  rule, not to this one. The refusal says so (`default-tools-own-project`).
- **Confirmation decides what happens without the person.** Station asks the
  person on the calling chat, **Approve** or **Decline**, before a chat's
  default tools:
  - start a task (`delegate_task`) or copy a chat (`fork_conversation`)
    outside the chat's own Project and folder: another Project, another
    folder, another Station;
  - copy a chat that is itself outside the chat's own Project, wherever the
    copy lands;
  - hand work to the reserved Station Agent in a Project that names it;
  - do either inside the chat's own Project, when the chat's Agent sets the
    Station tools to ask first.

  The question names the thing itself, in the person's words: the Agent and
  the Project ("Start work with Writer in Borealis?"), a folder by its full
  path (cut in the middle when the question would pass 100 characters), and
  for a copy the chat being copied, by its title ("Copy "Release notes" to
  Writer in Borealis?"). The start of the task's prompt is carried beside it,
  in the request's `description`. Another Station is still named only as
  "another Station": the route has no saved Environment's name to show. A
  target the owner may not use is refused outright and nothing is asked.

#### How the confirmation works

Station raises the question itself, as an approval request on the calling
chat (`approvalOrigin: 'default-tools-target'`). This is the mechanism the
server log approval already uses (`requestServerLogRead`): a request Station
publishes, that no adapter can forge (an adapter's `approvalOrigin` is
removed before its event is stored) and no engine answers. It is an ordinary
pending request, so the chat's request card, the approval inbox and the
attention feed show it with no new surface. The route decides when to ask
(`decideDefaultSetStart`); the orchestration service asks and records the
answer (`requestDefaultToolsTargetApproval`).

- **The same call proceeds.** The tool call waits up to 45 seconds. Approved
  in that time, it runs and returns the started task. Declined, it is
  refused with a reason the agent relays (`default-tools-declined`).
- **A question lives only while its call waits.** If nobody answers in that
  time the call is refused (`default-tools-needs-approval`) and Station
  closes the question. So does a call that is cancelled. An answer given to
  a question no call is waiting on, or whose turn has ended, starts nothing:
  the person is told the request is no longer waiting. The agent tells the
  person and calls again, and Station asks again. An engine whose own
  tool-call timeout is shorter than the wait can therefore never be
  approved; this replaced the earlier "approve later, the same call
  succeeds", under which an unanswered question stayed open for good and
  approving it armed whatever call came next (second review, finding 2).
- **What one approval covers.** One call: the tool, the Agent, the target,
  the exact text handed over and, for a copy, the chat copied. The approval
  is taken by the call that was waiting and is never kept, so the same call
  made again is asked again, as is any other. Two calls waiting on one
  question get one approval between them. Nothing is stored but the open
  questions of the running Station, in memory: a question an earlier process
  left on a chat is closed, not reused.
- **What cannot answer it.** Only an answer a person typed into one of
  Station's apps (`personTypedRequest`: a person's credential, no agent
  marker, a web, desktop or mobile surface), through the request route. The
  CLI (`station approvals respond`), an MCP client, a request with no client
  surface, another Station's delegation device, a Station Control call and
  anything that carries Station's agent-tool marker are refused, with a
  message that says to answer in the Station app. "Allow for this session"
  is not offered and not honoured, and no approval mode, standing delegation
  grant, Autopilot grant or "Run without asking" is read: none of them is on
  the path. A chat that runs at full access is still asked. An adapter that
  publishes a request dressed as this question gets an ordinary engine
  request: its `approvalOrigin` is removed before the event is stored.
- **What is decided again.** The start decision and the target Agent's
  availability are decided before the question, again after the person
  answers, and once more where the engine is spawned, on either credential.
  Any difference refuses the start (`default-tools-changed`, or the rule's
  own reason). The folder is held at the spawn for a bound chat too.
- **`list_delegation_targets`** tells a chat's default tools which targets
  ask first (`needsApproval`, with a note), and does not list the reserved
  Station Agent unless the Project names it. Listing asks nobody, and lists
  nothing on another Station.

#### Which Agents a chat may delegate to

The Agent a chat's default tools name for a task must be available where the
task runs, by the rule a fork or a move already follows
(`agentAvailableInProject`): the Project owns the Agent, or the Agent is
global and the Project's Agent list (`ProjectConfig.agents`) admits it. No
list admits every global Agent, which is the solo case and adds no friction.
Outside a Project only a global Agent is available. `list_delegation_targets`
offers a chat's default tools only available Agents. The refusal names the
Agent and the Project ("Reviewer isn't available in Atlas."). A target on
another Station is that Station's to decide and is not checked here.

The rule is the default tools' own. As first written it applied to every
Station Control caller, which changed what the Station Agent and a
coordinator could do with the preview off: delegating to a global Agent a
Project's list omits, or to an Agent another Project owns, worked before and
was refused. It now reads the same marker as every other default-tools rule
(`StationControlCaller.defaultSet`), so every other caller delegates and
lists as it did (second review, finding 5). For a chat's default tools it
fails closed: a Project or an Agent Station cannot read is refused, not left
to the dispatch, and the rule runs again where the engine is spawned.

The reserved Station Agent holds the whole Station Control server. For a
chat's default tools it is never implicitly available: not through an absent
list. It is a target only where a Project's Agent list names it, a declared
decision by that Project's owner, and then only after the person approves,
in the chat's own Project too. Its task never acts for the operator (finding
2), so every operator-role tool refuses it.

#### Inside the chat's own Project

What happened before this change, read from the adapters (the Claude row is
also what `claude-adapter.ts` `canUseTool` does for any MCP tool; no live
engine was run):

| Engine | Ask or Auto mode | Full access |
| --- | --- | --- |
| Claude Code | Claude asks Station before each call of an MCP tool it has no rule for, so the person sees "Allow mcp__station-control__delegate_task" until they allow it for the session or the Agent auto-approves it | Runs without asking |
| Codex | Codex's own first-use gate for a newly connected MCP server, once per thread, not per tool | Runs without asking |
| ACP engines, OpenCode, Muse, Copilot SDK | The engine's own permission request, if it has one | Runs without asking |

The default keeps that: Station adds no Ask rule inside the chat's own
Project, so orchestration works out of the box where chats already run
without asking, and an engine in an asking mode still asks as it does for
any tool. A conversation marked as having read content written by others is
gated by the existing ledger on every engine and in every mode: the three
write tools are refused until a person approves the call.

The setting is the Agent's own approval for the Station tools server
(`station-orchestration`), stored as any server's is in `tools.askBeforeUse`
and `tools.autoApprove`. Set to ask, `delegate_task` or `fork_conversation`
raises the same confirmation inside the chat's own Project. An Agent whose
setting cannot be read asks.

That holds on Claude Code only. This text first said "on every engine". The
route does raise Station's question for a header credential too, but no such
chat exists: an Agent with any ask-before-use rule cannot start a chat on an
engine other than Claude Code or Station's own
(`session-agent-resolution.ts`: "{Engine} can't ask before running this
agent's tools"), and that check does not except the Station tools server.
The record is corrected instead of the check: letting such an Agent start
would also mean honouring or receipting its rule for the nine tools Station
never asks about, which is its own change. The Agent row says what each
engine's chats get: on Claude Code the two tools that start work "ask first
outside this chat's Project"; on every other engine they "work only in this
chat's Project or folder".

Not built: marking a conversation when a shell or file read brings in
external content (`gh issue view`, `curl`, a cloned README). The existing
hooks that could carry it are the persistence check's shell-command reader
(`shellToolCommand` in `untrusted-persistence-protection.ts`) and each
adapter's post-tool hook that already marks native web reads
(`markNativeWebRead`). Neither is wired to shell output here.

#### State of each finding

| Finding | State | What changed |
| --- | --- | --- |
| 1. `delegate_task` leaves the chat's Project and folder | Closed for Claude Code; by refusal elsewhere | A bound chat's call outside its own Project and folder asks the person and runs only after approval. A header-credential chat is refused (`default-tools-own-project`); a chat with no Project works unasked only in the folder it runs in. `fork_conversation` into another Project is gated the same way. |
| 2. Delegating to an Agent that holds Station Control | Closed | The reserved Station Agent is refused as the target, as an Agent or as an execution override, unless the target Project's Agent list names it; then the person is asked. Every task the default tools start is agent-started (`unattributed-agent`), even from a bound credential, so it never acts for the operator. |
| 3. Nothing asks before the write tools | Closed by decision | Outside the chat's own Project the person is always asked. Inside it the chat's Agent decides, and the default is not to add a question. The untrusted-content ledger gates the three write tools on every engine (tested per channel). Shell and file reads still set no mark. |
| 4. `settle_conversation` not held to the caller | Closed | From the default tools it settles or reopens only the calling chat and the tasks it delegated (`default-tools-conversation`). Every other caller keeps the admission of #6677. |
| 5. Inheritance weaker than sibling records | Closed, with one limit | A successor inherits only for the same owner, under the conversation's own identity, and never on an agent-caused start; a restart of a thread is refused the record for another owner, another conversation's identity or an agent-caused start. Owner comparison is exact principal equality: a successor started from another device principal of the same person gets no tools. |
| 6. Off is not identical to before | Closed | An OpenCode, Muse or Copilot SDK session that holds Station Control without the default set gets the guidance it got before (none; receipted for OpenCode). The "do not poll" line is composed for the default set only. The `stationTools` start parameter is kept only as the record, so with the switch off nothing is stored. The one difference this row first recorded (on Muse and the Copilot SDK the whole Station Control server reached the adapter) is gone: the resolver receipts it again, as before (second review, finding 7). |
| 7. Instructions can name tools the session lacks | Closed for the default set | On a restricted network the text is composed from the tools the session keeps, on every engine (the start decides its confinement before it resolves the Agent). The tool list an ACP engine, OpenCode, Muse or the Copilot SDK is given is not narrowed: the route refuses the withheld tools there. Claude's system-prompt append is withheld when the in-process server is skipped. Any other session's text is unchanged. |
| 8. Retired pieces still referenced | Closed on the server | `AGENT_STATION_TOOLS_UNAVAILABLE_CODE` is removed (no emitter). A stored choice for the deleted `chat-station-tools` preview is inert: the registry validates only its shape, never lists or selects an id with no live binding, and keeps the entry in the file. The chat menu's own remnants are the UI's to remove. |

Also closed: Codex delivers the default set only on a credential that says
it serves exactly that list (the runtime's Codex mint now says so); one that
does not is revoked and nothing is delivered.

#### Second review (2026-12-18)

A second independent review of the state above found it safe to merge with
the preview off and not safe to turn on. Its findings, and where each stands:

| Finding | State | What changed |
| --- | --- | --- |
| 1. The agent could answer the question itself | Closed, with one limit | Any principal that was not Station's internal one could answer, and the CLI is one an agent's shell can run. The question is now settled only by an answer typed into a Station app (above). The limit: a process with an unconfined shell and the operator's local credential can forge the client surface. |
| 2. One approval was standing and content-blind | Closed, except the Environment's name | An approval is one call's, keyed to the prompt and the copied chat, taken by the waiting call and never kept. A question is closed when its call stops waiting or its turn has ended. A copy of a chat outside the caller's Project asks. The card names the copied chat, the full folder path and carries the prompt's start. A target on another Station is still named only as "another Station". |
| 3. A bound chat reached saved Environments unasked | Closed | `environmentId` on `list_delegation_targets`, `list_delegated_tasks` and `get_task` is refused for a chat's default tools on either credential (`default-tools-own-project`). A task a person approved on another Station is therefore read by the person in Station, not by the chat's `get_task`. |
| 4. Nothing was decided again after the wait | Closed | The start decision and Agent availability run again after the answer and at the spawn; any change refuses. |
| 5. Agent availability was new for every caller, route-only, and failed open | Closed | Held to a chat's default tools only, so nothing changes for another caller with the preview off; fails closed; runs at the spawn. |
| 6. A Station-flags-only Agent update replaced the stored tools | Closed | Verified through the real route: `update_agent({stationTools})` left `{stationDefaults, mcpServers: []}` and dropped the Agent's servers, selection and both rule lists, and so did the older `update_agent({stationInstructions})`. Both now merge. An agent's write can no longer add the Station tools or widen them. |
| 7. Muse and the Copilot SDK resolved an Agent's own servers | Closed | With the preview off, a Muse or Copilot Agent whose own tool server changed since its review failed to start. For any server but the default set those engines are again what they were, an engine with no tool server channel. The editor reads `deliversAuthoredToolServers`. |
| 8. The settle guard's runtime wiring was untested | Closed | Driven through the mounted runtime with the tool's own credential. |
| Follow-up: an "ask first" Agent on Codex or ACP cannot start | Record corrected | See [inside the chat's own Project](#inside-the-chats-own-project). |
| Follow-up: `PATCH /api/tasks/:taskId/status` had no person check | Closed for attributable requests | No Station Control tool names the route, so the central guard refuses Station's internal principal (`station_control_route_unmapped`). The route now refuses what that guard does not decide: a request carrying Station's agent-tool marker under a person's credential, and another Station's delegation device. The CLI under the operator's account is not told apart (below). |
| Follow-up: the voice "Open over HTTPS" link joined a reported address as text | Closed | The link keeps only the parsed origin of an HTTPS address that carries no credentials. The routes reader already dropped an entry that was not a plain origin, so this is the link's own second check. |

Not changed by the second review's fixes, and still as the review found
them: the `?draft=` read model returns a live connection's display name for
any connection id supplied; the pre-push pass record does not key on the
environment variables that change gate behaviour; the toast pause rule
depends on `opensDestination` staying client-set.

#### Before the default is turned on

The default stays **off**. Turning it on needs a third review of this state,
and each of these to be true or accepted in writing:

1. A live Claude Code session shows the question on the chat for an outside
   target at full access and in an asking mode, shows the same call
   proceeding after approval, and shows the card naming the chat, the folder
   and the prompt's start. Everything here was driven through the mounted
   routes and a real service with an engine double; no engine was run.
2. The 45-second wait is shorter than each engine's own tool-call timeout.
   There is no fallback any more: a question is closed when its call gives
   up, so an engine that gives up sooner can never be approved.
3. An unconfined shell under the operator's account forging the client
   surface with the operator's local credential is accepted for full-access
   chats, or the answer moves to a credential a shell cannot present.
4. Header-credential engines staying in their own Project is accepted as the
   shipped difference, or the scope rule is widened behind the same
   confirmation with its own review.
5. Fan-out bounded by depth only (below) is accepted with the default on.
6. Cross-Project reads on the bound channel (below) are accepted.
7. Shell and file reads set no untrusted-content mark; accepted, or wired.
8. A target on another Station is named by its Environment's name on the
   card, or "another Station" is accepted.
9. An "ask first" Agent on an engine other than Claude Code is accepted as
   unable to start a chat, or the resolver lets it start and receipts the
   rules it cannot honour.
10. The chat menu's `chat-station-tools` remnants are removed.

How the marker works: whether a credential carries the default tools is read
from the session's own start record (`stationSessionTools: orchestration`, on
any Agent but the reserved Station Agent), not from how the credential was
minted. Since #6104 no other Agent can hold Station Control, so that record
identifies the bounded set on every engine and channel. A coordinator's
credential has its own purpose and is not marked.

Known limits, recorded so they are not rediscovered:

- **Fan-out is bounded by depth only.** A chat can delegate, and a child
  cannot delegate further. There is no per-conversation count, rate or spend
  limit on the tasks one chat starts.
- **Reads cross Projects on the bound channel.** A Claude Code chat's five
  read tools follow its owner's access, so an operator's chat reads the
  operator's other Projects on this Station unasked. Only starting work or
  copying a chat there asks.
- **"A session an agent started never gets them" does not cover the CLI.** An
  agent with an unconfined shell under the operator's OS account can run the
  `station` CLI, which authorises from the local grant and sends no agent
  marker, so Station cannot tell it from the person. This predates the
  default tools. It bounds three things here: the CLI can still change a
  Task's status, add the Station tools to an Agent, and, by claiming a web
  surface, answer the question.
- **A bounded credential can outlive its engine.** A session's credential is
  revoked when the session is stopped, when the Copilot runtime's connection
  is lost, and when a Muse host comes back without the grant. A session whose
  engine process dies and is never stopped or used again keeps a valid
  credential until Station restarts or the credential's 12-hour lifetime
  ends. A Muse host that dies is not the session's end: the next host of the
  same session is handed the same server.
- **Open questions are held in memory.** A restart forgets which questions
  had a call waiting; the ones still on a chat are closed when they are
  answered or when that chat's default tools next ask.
- **A Codex credential can be in process.** With the
  `codexBoundTools` setting on (it replaced the
  `codex-bound-browser-device-tools` preview), Codex is `bound` and its
  chats are asked as Claude Code's are. The Agent row cannot see that
  setting and describes Codex as a header-credential engine.

Why an Agent cannot attach Station Control (#6104) was not recorded when the
rule was made. The reason below is **inferred**, not sourced: Station Control
is the whole admin catalog, so attaching it like any tool server would let an
Agent's "Run without asking" setting, or a Project's tool defaults, grant
every admin tool, including to the tasks that Agent delegates. Keeping it
Station-provided means only the reserved Station Agent and a designated
coordinator hold it in full.

### Evidence

`station-default-tools.test.ts` (the start and the resolver each refuse a
delegated child, an agent-started or unowned session and a hosted tenant;
removing either layer's guard fails its tests; every opt-out; the text names
only tools the session was given, per engine). Through the mounted routes with
a credential held to the set: `runtime-routes-station-control-project-activity.test.ts`
(the six conversation and work tools), `runtime-routes-station-control-fork-conversation.test.ts`
and `runtime-routes-station-control-dispatch-scope.test.ts` (the four dispatch
tools' routes). `acp-adapter.test.ts`, `claude-mcp-passthrough.test.ts` and
`station-control-mcp-token.test.ts` cover the credential bound.
`muse-station-default-tools.test.ts` and
`copilot-sdk-station-default-tools.test.ts` run each real adapter under a real
orchestration service, resolver and credential mint: the exact list on a
capable engine, nothing and no first-turn instructions on one that is not, a
refused mint, revocation on stop, and the sessions that never get the set.

For the review findings: `default-tools-target-approval.test.ts` drives the
question against a real orchestration service and event store (the request
it publishes, the waiting call proceeding on a person's approval, a decline,
who may not answer, that an approval is one call's and is never kept, that a
question is closed when its call gives up or its turn has ended, a restart,
and an adapter that forges the question's origin).
`runtime-routes-station-control-dispatch-scope.test.ts` drives the decision
through the mounted routes with the question's answer supplied: an outside
target asks and starts nothing, approved it starts and acts for no one,
declined it is refused, an unreadable target is refused unasked, full access
does not answer it, a header credential stays in its own Project, the
Agent's own setting, the reserved Station Agent with and without a Project
that names it, Agent availability for a chat's default tools and its absence
for the Station Agent, a coordinator's own credential and a header
credential, what `list_delegation_targets` offers each of them, the prompt
in the approval's key, a change during the wait, and reads on a saved
Environment.
`runtime-routes-station-control-fork-conversation.test.ts` runs a fork into
another Project end to end through the real service and the real `/commands`
route: asked, declined, asked again, approved, copied, and asked again for
the same copy; a copy of a chat outside the caller's Project; who may answer
(a person in a Station app, and not the CLI, an MCP client, an unreported
client, an agent-marked request or a Station Control call);
`settle_conversation` through the mounted runtime; and what the central
guard and the Task status route do with an agent's request.
`runtime-routes-station-control-dispatch-spawn.test.ts` goes from the HTTP
`/chat` route to the engine adapter's start input, including the
`stationTools` body field and the switch off, and drives a real delegation
to the spawn with the Project's Agent list, the Agent's owner, the Agent's
readability, the chat's own Agent setting or the folder changed after the
route admitted it.
`agent-station-tools-update.routes.test.ts` drives `PUT /agents/:slug` over a
real Agent service and Station home: a Station-flags-only update keeps the
Agent's servers, selection and rules, and who may add or widen the Station
tools. `person-authorship.test.ts` is the person checks, principal by
principal, a delegation device included.
`station-control-authority-guard.routes.test.ts` covers the three write
tools after untrusted content on both credential channels.
`station-orchestration-instructions.test.ts` compares a session without the
default set against digests of the base commit's own output, and
`session-agent-resolution.test.ts` carries the base commit's OpenCode test
unchanged. `codex-adapter.test.ts` covers a mint that does not confirm the
list, and the runtime's real mint that does. Each new guard was removed in
turn and its tests failed.
