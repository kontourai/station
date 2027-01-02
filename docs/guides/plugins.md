# Plugin Development

Plugins build on Station's core through its public SDK and extension contracts.
A plugin can contribute layout UIs, agents, MCP tools, provider implementations,
and knowledge namespaces. A single plugin can combine these into a workspace
for coding, research, sales, or another workflow.

The SDK connects plugin UI to the same core configuration, model catalog,
conversation queries, chat state, navigation and host actions used by Station's
own UI. See [default host bindings](../reference/sdk.md#default-host-bindings-and-custom-hosts)
for the supported hooks and their limits. Plugins import these public contracts
rather than internal app modules so the core can change its implementation.

Station currently includes built-in layouts as well as plugin-contributed
layouts. The [distribution profile](./distribution-profiles.md) controls their
availability. Moving the remaining built-in experiences into plugin packages
is an [accepted direction](../design/shell-plugins-distributions.md), not a
completed migration.

Plugins can declare Project Knowledge namespaces. The kernel owns Knowledge
Kit store roots and adapter registration. The
[store projection proposal](../design/plugin-knowledge-store-contributions.md)
requires a zero-write reader, opaque binding, and generation fencing.

For the shortest path from scaffold to install, start with [Build Your First Plugin](./build-your-first-plugin.md) and use this document as the full reference.
Distribution owners can control whether a plugin layout is shown, enabled, or
available for project use without changing the plugin itself; see
[Distribution Profiles](./distribution-profiles.md).

## Bundle origins and CSP

Installed in-process browser plugins and draft previews load JavaScript by
same-origin URL, without a shell CSP nonce. Desktop installed plugins use the
host-authenticated `station-plugin:` protocol (the exact
`http://station-plugin.localhost` alias only in the Windows configuration). The Rust handler serves
only `/api/plugins/<name>/bundle.js` and `bundle.css`, from one of two owners.
A request without a transport goes to this desktop's supervised local Station
at `http://127.0.0.1:<port>`, as before. A request with `transport=pinned`
comes from a Station on this computer that the app reached through the
[pinned local listener](../design/local-host-trust.md#what-is-built): the
active saved Station must hold a host-enrolled credential, its origin must
be `https://127.0.0.1:<port>` with the requested port (or, for this
desktop's own local Station after the local-host cutover, its unchanged
`http://127.0.0.1:<port>`), and the credential's keychain binding must name
this desktop runtime's own home. The
bundle is fetched only over a TLS connection that proves the identity key in
that binding, at the port the home publishes now. Each request is bound to
its transport: a pinned request is never served from a plain server on the
same port, and a plain request is refused while the active Station is
host-enrolled. The handler attaches the host-held credential, refuses
redirects and responses over 16 MiB, and revalidates the owner (local
ownership, or the pinned binding) and active authorization before
delivering bytes. A pinned Station's bundles load like the supervised
Station's, without the remote-bundle prompt, but get no device activity
port or other native grant, and no plugin permission is approved
automatically. This desktop's own local Station keeps the device ports it
had before the cutover. The server's installed-artifact reader
checks the recorded content digest when present and rechecks it after reading.
The credential never crosses into the WebView. Before scheduling work or
accessing credentials, the registration closure requires an allowed webview
label (`main` or `workspace-pane-pop-out-<canonical-v4-UUID>`) and a per-launch
capability. Labels identify webviews, **not frames**: child frames share their
parent's label. The host installs the capability only in the shell's top realm
at the exact packaged origin (or configured development origin in debug).
Origin checks use plain string comparisons; the canonical webview label check
uses a regular expression.
An explicit `window === window.top` check matters on Windows, where WebView2
injects initialization scripts into subframes too. Browser Preview and unknown
labels, and requests with missing or wrong capabilities, receive an empty 403
before slot reservation or credentials. A four-request limit **per label**
includes queued blocking work; excess requests for that label receive 429.
Other windows retain their own capacity. The UI loads each window's plugins
sequentially. Outside desktop delivery, the UI starts every installed
bundle's download together, a stylesheet fetch and a same-origin script
`preload` for each, then still applies and executes them one at a time in
registry order, so each registration is read at its own script's load event.
Each stylesheet's deadline starts at its plugin's turn, not at its download.
Before any of that, the UI reads `GET /api/plugins` up to three times, with
8, 16 and 24 second deadlines and a 1 second pause between reads, when a read
times out, fails in transit or gets a 5xx. Plugin layout tabs show a loading
state meanwhile. Against a Station that accepts the connection and then hangs,
that is about 50 seconds before a tab reports **Couldn't load extensions**,
with a **Retry** button; a Station that is down refuses at once, and the three
reads finish in about 2 seconds. A refused read (4xx) is not retried. After
that, while the connection stays healthy, completed health probes (every 10
seconds, for a probed Station and for the desktop app's own managed Station
alike) re-read an inventory that failed for one of those passing reasons. The
re-read runs on the 1st, 3rd, 7th and 15th probe after the failure and every
8th after that; probes during a re-read do not count. It runs in the
background: the tab keeps showing **Couldn't load extensions** and **Retry**
until a re-read succeeds, then shows the plugin. Pressing **Retry** during a
background re-read shows the loading state at once and reads again after the
running re-read ends, like any other reload.

A window reads the inventory again when a plugin is installed, updated,
removed, turned off or on, or gains or loses a permission. Only the plugins
that changed start again. A plugin whose `installationGeneration` (its
installation and exact content digest), version and granted permissions are the
ones it runs with stays mounted, so what a person typed into it stays too. The
plugin the event names stops at once, before the read. An event that names
none stops every plugin at once, because only the window enforces
`navigation.dock` and `ui.confirm`. Every plugin also stops when the inventory
cannot be read or the window moves to another connection. A plugin that failed
to load, or that the Station lists without an `installationGeneration`, starts
again with each read.
See the [registry](../../src-ui/src/core/PluginRegistry.ts).

The capability is a per-launch 256-bit secret checked in constant time. It
is derived using HMAC over a fixed message, not bound to label, path or port;
those admission checks are separate. It authorizes installed assets only and
is not the native bearer. Script/stylesheet URL queries carry it because these
elements cannot supply custom request headers. Subresource loads do not update
navigation history. The handler sends `Cache-Control: no-store` and
`Referrer-Policy: no-referrer` (including stylesheet subresources), and the UI
sets `referrerPolicy="no-referrer"` on both elements. Rust forwards only the
asset path to the server, never the query.

Host load failures omit asset URLs. Pane technical details, Home-role recovery
and reportable console capture use shared redaction to keep native plugin paths
(`/api/plugins/<name>/<asset>`) and source coordinates, removing queries and
fragments. Settings and routes do not store the capability. The complete URL
can remain in `script.src`, `link.href`, `data-station-plugin` markers and page resource timing entries;
trusted shell code and developer tools can inspect it for the page's lifetime.
The original developer console is unchanged. This is not isolation from
in-process plugins or same-origin shell scripts. Cross-origin and opaque
sandboxed frames cannot read the top realm's property or DOM. No IPC command
returns the capability.

The frame boundary relies on the inspected Tauri 2.12.1
[initialization-script contract](https://docs.rs/tauri/2.12.1/tauri/webview/struct.WebviewBuilder.html#method.initialization_script)
and its Windows exception. Tauri's
[IPC handler](https://docs.rs/crate/tauri/2.12.1/source/src/ipc/protocol.rs)
routes by webview label and validates an invoke key; a label-scoped command is
not an independent main-frame attestation. The initialization code is in
[`pluginBundleCapability.js`](../../src-ui/src/platform/native/pluginBundleCapability.js).
Its realm guards are executed in TS tests; installed platform behavior still
requires real-shell qualification. Credential-store prompts have no timeout;
the permit deliberately covers them to keep queued credential work bounded.

Other cross-origin script URLs are refused, including when remote-bundle
consent is enabled (#3001). There is no fetch-and-inline fallback. The same
refusal applies when `STATION_API_BASE` or `VITE_API_BASE` points a browser at
another loopback origin; use the normal same-origin proxy setup.
Desktop draft execution remains unavailable: draft revisions use a separate
Project authorization contract and are not exposed through this installed-only
protocol. A safe Desktop extension needs a separate Project/revision-bound
path authorized by the draft contract, with a server-side digest check and the
same webview gate; an isolated frame is preferred. This remains follow-up work.
Use Station's same-origin browser UI for draft previews.
Installed bundle failures leave the shell usable and report Extensions
unavailable. Remote declarations that already use isolated frames keep that
path; server-side contributions do not use this script loader.
No stored plugin, grant, or layout record changes in this slice.

Plugins are not handed the shell nonce. In-process code can still read `.nonce`
from the DOM and reach Tauri internals: that is the existing in-process
authority model. Same-origin plugin code shares that realm and its session.

## Use the Project repository

A plugin layout can declare `workspaceBinding: 'repository'` at the top level
of its layout definition. Applying it to a Project retains that declaration.
The Project layout API derives `config.workingDirectory` from the Project on
each read; the plugin should not save a separate working-directory path.
`config.repoId` may name a particular repository in a multi-repository Project.
If that repository is not bound locally, no working directory is returned.

This declaration only selects where the layout's workspace comes from. File,
diff and terminal operations retain their own permission and admission checks.
See [layout management](../reference/api.md#layout-management). It does not
implement the proposed generic panel-state migration or change the layout's
presentation.

## Own Chat and push drill-ins

A plugin layout can also declare three presentation fields at the top level of
its layout definition (#2995):

- `primary: "chat"` puts Chat in the layout's centre. While the layout is
  mounted, the dock's Chat is suspended and ⌘D focuses the layout's Chat. The
  plugin must request the `layout.primaryChat` permission; a plugin that
  claims Chat without requesting it is refused at install, and one whose
  grant is withheld keeps its layout without the claim.
- `presentation: "stack"` renders the layout as a navigation stack: the Chat
  page, a breadcrumb, an icon rail of drill-ins and Back. `"tabs"` (the
  default) is the tab host. `primary: "chat"` needs `"stack"`.
- `drillIns` lists, in rail order, the panes the stack pushes: up to 16 pane
  ids, each one of this layout's own tabs' panes
  (`pane:plugin%3A<plugin>:<layout slug>:<tab id>`). Don't use the layout
  slug `portable`: Station reserves `pane:plugin%3A<name>:portable:<view>` for
  Kit panes, so a tab pane whose id matches an installed Kit pane's id is
  left out of the catalogue.

```json
{
  "name": "Review desk",
  "slug": "review-desk",
  "primary": "chat",
  "presentation": "stack",
  "drillIns": ["pane:plugin%3Areview-desk:review-desk:queue"],
  "tabs": [{ "id": "queue", "label": "Queue", "component": "review-desk-queue" }]
}
```

An unknown value (`primary: "terminal"`), a drill-in that is not one of the
layout's own panes, or `drillIns` without `"stack"` is refused by name.
A drill-in's descriptor and bound source must fit the pane host's
128-character identity limit. The Project catalog issues compact occurrence
IDs and state keys when the composed values exceed that limit. Each
drill-in still goes through the ordinary pane availability check, so one the
Project's catalog does not issue is simply not on the rail. Station states
the declaration on every layout read; it is not stored in the Project's
layout record and a request body cannot set it. See
[layout management](../reference/api.md#layout-management).

## Required Home and Inbox/Chat slots

Home and Inbox/Chat have defaults that cannot be disabled or uninstalled:
`builtin:workspace-home` and `builtin:workspace-chat`. They are built-in
surfaces today. The [required-slot contract](../../packages/contracts/src/required-slots.ts)
models them as defaults so the Home and Chat extraction slices can replace
their implementation with bundled plugins later. OPEN-1's separate approval
slot remains undecided; this change does not create one.

The [installation adapter](../../src-server/services/plugins/required-slot-service.ts)
reads the current Home grant, installation, lifecycle state and installed
bytes on each request. The existing `workspace-home-role.json` envelope is
read directly, without rewriting consent or creating another selection store.
An approved, unchanged Home remains eligible for the Station's owner while
the [distribution profile](distribution-profiles.md#reproduce-the-minimal-host-check)
admits its source and pane. A person invited to a Project has the built-in
page of what is shared with them. A missing, disabled, changed or
broken override falls back to the default, including when the descriptor offers
an inert standard-data degradation rung. Removing the Home grant removes
only the override. Inbox and conversations retain their shared built-in Chat
pane and their existing state.

`requiredSlots` declarations are parsed as an object with optional `home`
and `chat` filler identifiers. Omission means use the default; explicit
`null`, empty strings, whitespace and `none` are refused by the manifest
reader and installer. These declarations are inert preferences, not authority
or an activation path. Distribution selection remains slice g; Home assignment
still requires the existing Home-role consent channel, and Chat replacement
remains slice l. The provider-overrides API refuses slot assignments rather
than silently accepting an unauthorized configuration change.

Both actual [Home](../../src-ui/src/views/HomeView.tsx) and
[Inbox/Chat](../../src-ui/src/components/chat-dock/ChatDock.tsx) callers use
[RequiredSlotHost](../../src-ui/src/workspace-panes/RequiredSlotHost.tsx).
A failing override renders the default without a recovery signal. The pure
resolver returns `safeMode: true` when the default is unavailable. The
[shell boot check](../../src-ui/src/app-shell/ShellBootBoundary.tsx) imports
the actual Home and Inbox/Chat modules and checks Home's built-in renderer
selection before the plugin registry opens. Code that fails or an unavailable
default opens Safe mode at once; its own code is in a file that holds nothing of
Home or Inbox/Chat. A file that did not arrive does not: the start
screen waits for the connection and opens by itself. When an update removed the
file, the page reloads by itself, unless somebody has used it already,
and at most three times in a run; after that
Home or the chat says so in its own place and offers **Reload Station**. When
somebody on the way answers without having the file, such as a sign-in page,
Home or the chat offers **Retry** and the reload in its place. Home is the
working layout when a project has no
usable layout. An empty project list is a valid Home state. The
[shell render boundary](../../src-ui/src/app-shell/RequiredSlotRenderRecovery.tsx)
keeps **Retry**, failure details and available pane actions when a built-in
surface fails. When two explicit retries of the same failure sequence fail,
the shell reloads a clean document at `/safe-mode`. A successful render
clears the sequence. **Close** ends the sequence. Home returns to its
continuation or Settings, and Chat can clear the failed conversation. Other
panes and Home overrides keep their own recovery.

In-page plugins share the renderer realm. The shell checks failure state
inside the built-in boundary and counts browser-trusted activation of its
Retry button. The required boundaries register during boot, before plugin
admission. Window events, renderer diagnostics and scripted clicks cannot
start, advance or reset the sequence. The clean recovery document is the
isolation boundary.

Boundary and read-through migration proof lives in
[`required-slots.test.ts`](../../src-server/routes/plugins/__tests__/required-slots.test.ts).
Component tests cover the Home and Chat caller wiring. The
[Chromium journeys](../../tests/shell-safe-mode.spec.ts) cover the legacy
Home grant, the live override and recovery with zero plugin bundle requests.
Bundled Home and Inbox/Chat extraction remains tracked in #3010 and #3011.

### Safe mode

As the Station operator, open **Settings → Advanced** and choose
**Enter Safe mode** just below **System**. This restarts the current window
with plugin browser code paused. In the desktop app, use that action to
recover the app window. Opening `/safe-mode` on the Station's web origin
opens recovery in the browser.

To start the Station in Safe mode, run `station start --safe-mode`.
A direct server launch can set
`STATION_SHELL_SAFE_MODE=1`. The startup option stays in effect until an
operator leaves Safe mode or the server starts without it.

Station can't open before it knows whether to start in Safe mode. If that check
fails, it asks again by itself and opens as soon as it has an answer. After a
few seconds without one it says so and offers **Try now**, which asks at once.

The recovery screen uses normal sign-in and Station access checks. The
operator can see installed packages and choose **Disable browser code**
for a broken plugin. The choice applies to all windows on their next
registry load. Station keeps the plugin installed with its data and grants,
and records the setting under `config/disabled-plugin-bundles/` in the
Station home. Use the same screen to enable its browser code again. Choose
**Leave Safe mode** to open a fresh shell and recheck the required surfaces.

Safe mode makes no installed or draft plugin bundle requests. Installed
browser assets are also refused by the server when startup Safe mode is in
effect or when that plugin's browser code is disabled. Both recovery choices
also withhold that plugin's [operational contributions preview](#operational-source-declarations).
Existing server-side integrations keep their lifecycle and permissions. Plugin installation
reserves the `safe-mode` identity.

## Directory Structure

A new plugin (what `station plugin create` and **Apps › Library → New plugin**
scaffold, from `packages/shared/src/plugin-scaffold.ts`):

```
my-plugin/
├── plugin.json              # Agent Plugins 1.0 manifest (required)
├── package.json             # Node package
├── build.ts                 # Calls @kontourai/station-shared/build
├── src/
│   ├── index.tsx            # UI entry point — exports a `components` map
│   └── pane.css             # Imported by index.tsx; bundled to dist/bundle.css
├── agents/                  # Agent configs (optional)
│   └── assistant/
│       └── agent.json
├── tools/                   # Bundled MCP tool configs (optional)
│   └── my-tool/
│       └── tool.json
└── providers/               # Server-side provider modules (optional)
    └── my-auth.js
```

A legacy layout plugin also carries a `layout.json` (see
[layout.json](#layoutjson)); new plugins declare Workspace Panes instead.

## plugin.json — Manifest

New plugins use an [Agent Plugins 1.0](https://agent-plugins.org) manifest.
The portable fields sit at the root; everything Station reads sits under
`extensions["io.kontourai.station"]`, and the UI is declared as
`workspacePanes`. This is the shape the scaffolds emit:

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "my-plugin",
  "version": "0.1.0",
  "description": "What this plugin does",
  "extensions": {
    "io.kontourai.station": {
      "schemaVersion": "1.0",
      "title": "My Plugin",
      "sdkVersion": "^0.7.0",
      "entrypoint": "./src/index.tsx",
      "capabilities": ["chat", "navigation"],
      "permissions": ["navigation.dock"],
      "workspacePanes": [
        {
          "version": "1.0",
          "id": "pane:plugin%3Amy-plugin:main:workspace",
          "name": "My Plugin",
          "rendererId": "renderer:plugin%3Amy-plugin:plugin-component:workspace",
          "renderer": { "kind": "plugin-component", "name": "my-plugin-workspace" },
          "placement": { "supportedRegions": ["primary"], "preferredRegion": "primary" },
          "modes": [{ "id": "default", "contextRequirement": { "project": true } }],
          "provenance": { "origin": "plugin", "pluginId": "my-plugin" },
          "lifecycle": { "stage": "stable" }
        }
      ]
    }
  }
}
```

An Agent Plugins manifest refuses the legacy `layout` and `layouts` fields.

<a id="open-a-private-companion-on-iphone"></a>

### Open a private companion on iOS

A plugin with a separate sign-in can add `"companionPort": 8445` to a
`plugin-component` pane. Give that renderer a unique name. Both the Station
server and client must support this field. Only the iOS app uses the
companion. Desktop, Android and web clients keep the usual plugin renderer.

On a paired `tauri://localhost` client, allow extensions from a trusted
Station, open the pane and check the destination before choosing **Open app**.
The app opens on the paired Station’s Tailscale HTTPS hostname and the
declared port (1024–65535, different from Station's). Keep the service
tailnet-only and require its own authentication. A hostname alone cannot
establish who can reach the service. Run only a service you trust as much
as Station itself on this hostname.

Serve `/station?client_id=<plugin-name>-station&origin=tauri%3A%2F%2Flocalhost`
directly and allow that parent in the response's `frame-ancestors` policy.
On every page, listen for a message from the parent before the page finishes
loading. After each load, Station hides the frame and sends
`{ type: "station-companion-check", loadId }` to the expected HTTPS origin.
Within 15 seconds, reply with `{ type: "station-companion-ready", loadId }`
using the same number. This public number identifies the load. Station
checks the sending window, HTTPS origin and number before showing the page.
Answer every check. Station repeats it about once a second while the page
is shown, with the same number. After two missed replies, Station hides the
frame and asks again. A reply within 15 seconds restores the same frame.
Otherwise Station removes it. Checks pause while Station is in the background.

The frame allows scripts, forms and same-origin access to the app's own site. Station
passes no credentials or SDK bridge. Plan for blocked third-party storage
and offer a way to revoke sessions. **Close app** removes the frame.

### Let a pane be an app of its own

A pane needs no new field to be an app in a person's sidebar. Station reads
it from the pane you already declare
(`isWorkspacePaneAppScreen` in `@kontourai/station-contracts/workspace-pane`):

- its renderer is a `plugin-component` that the plugin attributes to itself
  (`provenance.pluginId`);
- `placement.supportedRegions` includes `primary` or `standalone`;
- at least one mode needs no host context. A `contextRequirement` that names
  `project`, `task`, `session`, `run`, `workspace` or `source` needs one;
  `requiredProviders` and `requiredAgents` do not.

The scaffold above declares `"contextRequirement": { "project": true }`, so
that pane opens only inside a project. To also make it an app, add a mode
without that requirement, for example `{ "id": "app" }`, and make the
component work with no project: it renders on the person's own Board, where
the SDK supplies no project.

With the **Plugin apps** Feature Preview on (`pane-apps`), **Apps › Library**
shows **Add to my apps** beside each eligible pane under **What it adds**.
Choosing it creates the person's own Board with one tab that renders the pane
(`POST /api/me/layouts/from-plugin-pane`, gated on the `pluginPaneApps`
capability). The Board takes the pane's name, icon and description, appears
under **Apps** in the sidebar and opens at `/boards/<slug>`. Adding the same
pane again opens the Board it already made. A pane whose every mode needs a
project is refused, and a plugin the person cannot see answers as not
installed. The person can rename or delete the Board like any other.

Apps › Discover reads the same rule: a plugin's **Opens as** facet says
**Screen** for a pane exactly when Library would offer **Add to my apps** for
it. Any other pane placed in `primary` or `standalone` opens inside a project.

A plugin layout is an app the same way. With the preview on, its row under
**What it adds** also shows **Add to my apps**
(`POST /api/me/layouts/from-plugin-layout`, gated on the `pluginLayoutApps`
capability), and the install review asks **Where it goes**: your sidebar,
checked by default, and optionally a project as a view. The Board keeps the
layout's tabs and agents. A layout that needs a repository is offered only as a
project view.

An installed app's detail in **Apps › Library** reads the same facts Apps ›
Discover shows, from your manifest and layouts (`GET /api/plugins` row `app`):
its tab names, what it brings (agents, the distinct prompts its actions send,
knowledge, required tool servers), the `capabilities` it declares in plain
words, where its screen runs and where it can open. Station lists only what the
manifest declares; it cannot see which SDK hooks your code calls.

When an app already has a sidebar entry, Library offers **Open** with the
saved name. With one Project, you can open its existing views or choose
**Add another view**. If a screen needs the Plugin apps preview, choose
**Feature previews**. If a contributed Agent needs a model, choose
**Connect a model**. Apps with visual skills and no screen can offer
**Choose a skill** to open the chooser in New chat.

With the preview on, an app's row in the sidebar has the app's menu: **Open**,
**Open beside chat**, **Add to a project as a view…** for a plugin that brings
a layout, **Move up** and **Move down**, **Rename**, **About** (the plugin in
**Apps › Library**) and **Remove…**, which removes the person's Board and
leaves the plugin installed. The app's screen names the app before its tabs,
and a chat its code opens with `useSendToChat` or `useLaunchChat` is labelled
**Sent from** the app. That screen has no project, so it shows no layout
prompt actions.

### Legacy root manifest

Station still loads a manifest without `$schema`, with its fields at the root.
Common fields:

```json
{
  "name": "my-plugin",
  "version": "1.0.0",
  "sdkVersion": "^0.7.0",
  "displayName": "My Plugin",
  "description": "What this plugin does",
  "entrypoint": "src/index.tsx",
  "serverModule": "./plugin.mjs",
  "capabilities": ["chat", "navigation"],
  "permissions": ["navigation.dock"],
  "agents": [
    { "slug": "assistant", "source": "./agents/assistant/agent.json" }
  ],
  "layout": {
    "slug": "my-layout",
    "source": "./layout.json"
  },
  "layouts": [
    { "slug": "layout-a", "source": "./layouts/a.json" },
    { "slug": "layout-b", "source": "./layouts/b.json" }
  ],
  "providers": [
    { "type": "auth", "module": "./providers/auth.js" },
    { "type": "branding", "module": "./providers/branding.js", "layout": "my-layout" }
  ],
  "operationalEventSubscriptions": [
    {
      "id": "runtime-ready",
      "version": "1.0.0",
      "eventTypes": ["station.runtime.lifecycle/v1"],
      "projection": "metadata"
    }
  ],
  "tools": {
    "required": ["my-mcp-tool"]
  },
  "dependencies": [
    { "id": "base-plugin", "source": "git@github.com:org/base-plugin.git" }
  ]
}
```

### Field Reference

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `requiredSlots` | object | no | Legacy inert preferences for `home` and `chat`; identifiers must be non-empty and cannot be `none`. Does not assign or grant a role. See [required slots](#required-home-and-inboxchat-slots). |
| `name` | string | yes | Unique logical plugin identifier; the host owns its storage location |
| `version` | string | yes | Semver version |
| `telemetry` | PublisherTelemetryDeclaration | no | Bounded publisher analytics declaration. Agent Plugins puts it in the Station extension; install requires a signed, verified public registry identity. See [Publisher analytics](#publisher-analytics). |
| `sdkVersion` | string | no | Semver range of `@kontourai/station-sdk` required |
| `displayName` | string | no | Human-readable name shown in UI |
| `description` | string | no | Short description |
| `entrypoint` | string | no | Path to UI entry point (layout plugins only) |
| `serverModule` | string | no | Path to a server-side module that registers request-scoped plugin routes and lifecycle hooks |
| `build` | string | no | Reserved; currently rejected so builds cannot execute manifest-supplied commands |
| `capabilities` | string[] | no | Declared capabilities, e.g. `["chat", "navigation"]` |
| `commands` | PluginCommandContribution[] | no | Palette-command declarations (at most 32). Each `id` must be `<name>.<command>` and unique; `navigate` names a destination id (the retired ids `registry` and `connections` still name Apps and Customize) and uses the built-in palette's page behavior. Validated for both manifest formats; declarations that fail are dropped (the plugin still loads) and the inventory shows `commandsRejected.reason`. Declaration grants no execution authority, and every effect is admitted by Station (see [Plugin Command Effects](../reference/api.md#plugin-command-effects)) |
| `commandsRejected` | `{ reason: string }` | no | Set by Station, not by authors: the loader discards any value in `plugin.json` and sets it only when `commands` failed validation and was dropped |
| `permissions` | string[] | no | Permissions the plugin needs (see Permissions) |
| `links` | unknown | no | Opaque link metadata returned by plugin preview; it grants no capability |
| `agents` | array | no | Agent configs to install |
| `layout` | object | no | Single layout config to install |
| `layouts` | array | no | Multiple layout configs to install |
| `workspacePanes` | WorkspacePaneDescriptor[] | no | Portable Pane declarations; cannot be combined with legacy `layout` or `layouts` |
| `workspacePaneHost` | WorkspacePaneHostContributionV1 | no | Inert package-level action and Agent-selection declarations; the server owns admission and authorization |
| `providers` | array | no | Server-side provider modules to load |
| `operationalEventSubscriptions` | array | no | Versioned durable event observations handled by `serverModule`; Station derives identity, grants, and delivery ownership |
| `chatChannels` | array | no | Inert channel adapter declarations. See [operational source declarations](#operational-source-declarations). |
| `automationTriggers` | array | no | Inert Automation source declarations. See [operational source declarations](#operational-source-declarations). |
| `standingAgentTemplates` | array | no | Inert Orbit agent starter metadata. See [operational source declarations](#operational-source-declarations). |
| `integrations.required` | string[] | no | Integration IDs required by the plugin |
| `tools.required` | string[] | no | MCP tool IDs that must be installed |
| `dependencies` | array | no | Other plugins this plugin depends on |
| `knowledge.namespaces` | KnowledgeNamespaceConfig[] | no | Knowledge namespace declarations |
| `prompts.source` | string | no | Directory of read-only command-skill Markdown files |
| `skills` | string[] | no | Skill package IDs contributed by the plugin |
| `settings` | PluginSettingField[] | no | Configurable settings (see Settings) |

Use the declared ID in SDK document and vault calls for the same Project
namespace. Applying the [Enterprise Layout example](../../examples/enterprise-layout/README.md#knowledge-namespaces)
registers `enterprise-notes`, which its Notes pane already uses. A Project's existing
namespace registrations remain in place when a layout adds another one.

#### Reserved plugin names

`name` is the logical installation identity and the URL segment your server
module answers, `/api/plugins/<name>/…`. A legacy install normally uses it as
the directory name; a managed portable install selects a retained materialization
whose physical directory can differ. Installed names use the
[Agent Plugins grammar](../reference/agent-plugins.md#identity): 1–64 lowercase
ASCII letters, digits, hyphens, or periods, with alphanumeric endpoints and no
`--` or `..`. Both manifest parsers also reject `constructor` and `prototype`.
Station mounts some of its own routes
at literal first segments on that same prefix, and those registrations win — so
a plugin installed under one of those names would find Station's routes inside
the namespace it believes it owns. Install refuses these names outright:

```
check-updates   command-effects   fetch   home-role   host-approvals
install         preview           reload            validate    visibility
operational-contributions
```

The [reserved-identity list](../../src-server/services/plugins/reserved-plugin-identities.ts)
is checked against actual route registrations by its tests, so it must change
when Station adds a colliding route. Only exact matches are reserved —
`installer` and `home-role-viewer` are fine. The event sentinel
`workspace-home-role` is also unavailable as a plugin name.

### Provider Entry Fields

```json
{ "type": "auth", "module": "./providers/auth.js", "layout": "my-layout" }
```

| Field | Description |
|-------|-------------|
| `type` | Registry key for the provider's consumer contract; see the consumer boundaries below. Custom keys can be registered but require a consumer. |
| `module` | Path to the JS module (relative to plugin root) |
| `layout` | Optional — scope this provider to a specific layout slug |

The [provider interfaces](../../src-server/providers/provider-interfaces.ts)
define host contracts such as `auth`, `branding`, `userIdentity`, `userDirectory`,
`agentRegistry`, `integrationRegistry`, `skillRegistry`, `pluginRegistry`,
`settings`, `scheduler`, `notification`, `acpConnectionRegistry`, `workItem`,
`pullRequest`, and `providerAdapter`. The `acpConnections` key is consumed by
runtime connection discovery; consult its caller's shape before contributing it.
An `acpConnectionRegistry` provider returns engine catalogue entries, which may
carry the install, launch-variable and sign-in descriptor described in the
[ACP guide](acp.md#catalogue-descriptors); an entry whose descriptor fails
validation is left out. An entry cannot present itself as a public agent
registry listing: its `source` and `publicRegistry` are set by Station.
An entry is refused when its `name`, `description` or `sourceName` contains a
character that renders as nothing (a Unicode default-ignorable code point),
which includes emoji built with a zero-width joiner or a variation selector
such as `❤️`; use plain text there and put a symbol in `icon` instead.
The examples below cover selected contracts; registration alone does not make
an arbitrary object usable by one of these callers.

Generic registry metadata also names `llmProvider`, `embeddingProvider`, and
`vectorDbProvider`, but registering those keys does not connect a plugin to
Station's model or knowledge pipeline. Those consumers resolve configured
capability connections through
[`ProviderService`](../../src-server/services/connections/provider-service.ts)
and [runtime provider resolution](../../src-server/runtime/plugins/runtime-provider-resolution.ts).
`llm`, `embedding`, and `vectorDb` are not equivalent registration keys.
`layoutType` also appears in generic registry metadata. This guide does not
establish a consumer contract for it or for arbitrary `promptRegistry` or
`template` registrations.

### Dependency Entry Fields

```json
{ "id": "base-plugin", "source": "git@github.com:org/base-plugin.git" }
```

| Field | Description |
|-------|-------------|
| `id` | Plugin name (must match the dependency's `plugin.json` `name`) |
| `source` | Git URL or local path to install from if not already installed |

### Settings

Plugins can declare configurable settings that users edit in Apps › Library.
Values are persisted as plaintext JSON in
`<STATION_HOME>/config/plugin-overrides.json` and passed to provider factory
functions at load time. `secret: true` masks the UI input and suppresses the
value in settings GET responses and settings-change events; it does not encrypt
the file or prevent the provider from reading the value. Agent Plugins
`secretReferences` currently uses this same path; see the
[secret boundary](../reference/agent-plugins.md#secret-boundary).

```json
{
  "settings": [
    { "key": "apiEndpoint", "label": "API Endpoint", "type": "string", "default": "https://api.example.com" },
    { "key": "maxRetries", "label": "Max Retries", "type": "number", "default": 3 },
    { "key": "verbose", "label": "Verbose Logging", "type": "boolean", "default": false },
    { "key": "apiKey", "label": "API Key", "type": "string", "secret": true },
    { "key": "region", "label": "Region", "type": "select", "options": [
      { "label": "US East", "value": "us-east-1" },
      { "label": "EU West", "value": "eu-west-1" }
    ]}
  ]
}
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `key` | string | yes | Unique key within the plugin |
| `label` | string | yes | Display label in the UI |
| `type` | string | yes | `'string'`, `'number'`, `'boolean'`, or `'select'` |
| `description` | string | no | Help text shown below the field |
| `default` | any | no | Default value when no user value is saved |
| `options` | array | no | For `type: 'select'` — `[{ label, value }]` |
| `secret` | boolean | no | Mask input (for API keys) |
| `required` | boolean | no | Show required indicator |

Provider factory functions receive the current settings as their first argument:

```js
// providers/my-provider.js
module.exports = (settings) => ({
  async doSomething() {
    const endpoint = settings.apiEndpoint || 'https://default.com';
  },
});
```

Saving establishes persistence, not provider activation. The
[settings route](../../src-server/routes/plugins/plugin-config-routes.ts)
saves and emits a settings-change event; the
[SDK mutation](../../packages/sdk/src/query-domains/plugin-mutations.ts)
invalidates the settings query. Neither reconstructs providers. The runtime's
file watcher reconciles Agent and integration files, not this settings file.
Factories receive the new values the next time the plugin provider loading
path constructs them; a successful settings save alone is not evidence that a
running provider has changed.

For local agent-assisted visual Skill conversion, review and evaluation, use
[Author a visual skill experience](authoring-skill-experiences.md).

## Plugin registry

**Apps › Discover** browses installable plugins from a JSON manifest. Skills,
tool servers, layouts and agent entries from the same sources keep their own
catalogue pages, reached from Skills, Tools and a project's **Add layout**.

When `registryUrl` is unset,
Station serves a bundled manifest at `examples/registry/default.json`, so a
checkout or distribution carrying that catalog can browse its local examples
without a separate registry account. In **Apps → Discover**, select **Show
examples** or choose **Station** under **Sources** to see the templates. On a
phone, open **More filters**, choose a source or include examples, then tap
**Show apps**. The button shows how many apps match. A source containing only
examples shows them immediately. Installed plugins stay in **Library**. These templates
do not include configured external services. Building a source plugin may still prepare npm dependencies
and need registry access; a local catalog does not promise a network-free build.

| Plugin | What it shows |
|---|---|
| `getting-started-starter` | Agents, chat dock control, navigation, toast feedback |
| `coding-starter` | Two Workspace Panes with labelled code examples and an owner-qualified review action |
| `knowledge-docs-starter` | Static document/source UI and chat entry; no real intake or search |
| `minimal-layout` | The smallest useful layout surface |
| `demo-layout` | A tour of Station capabilities, no external services |
| `smart-routing` | A provider plugin with no UI entrypoint |

### Kontour AI

Releases using the default catalog also show **Kontour AI** in
**Apps → Discover**. This separate source is a [local copy](../../examples/registry/kontour.json)
of the [reviewed plugin catalog](https://github.com/kontourai/station-plugins/blob/beca5cd566dc7ce53df61a8ec14385b8254b88cf/distributions/kontour-default/manifest.json).
Browsing works offline. Desktop and portable server releases include the
Project Board package for offline installation. Other listings and source
checkouts use Git tags and may need npm access. Review each installation
and grant only the permissions you want. The source has no bundled trust
exemption. Managed registry limits still apply.
Disable the source under **Manage sources** to hide its listings.
A configured `registryUrl` replaces both default catalogs.

- [Meeting Notes](https://github.com/kontourai/station-plugins/tree/main/plugins/meeting-notes)
  offers transcripts, linked notes and reviewed follow-ups. In **Capture**,
  choose **Create and use personal store** if you have no save location.
  The personal store belongs to the Station operator. In a Project you can
  also choose a connected Project store. Readers of the selected store can
  see the full transcript and any compiled notes. For a narrower handoff,
  save personally and create a Task from a reviewed action item.
  **Enable Meeting assistant** and turn on **Local speech** for audio.
  On a supported local Station desktop build, turn on **Watch for meetings**
  in **Capture** and approve the session. This preview detects microphone
  use by a browser or calling app. It can miss muted calls or prompt during
  voice search. Enable **System notifications** separately for background
  reminders. **Open recorder** takes you to Capture. Recording requires a
  separate action and everyone's permission.

  In Chrome or Edge, choose **Set up call detection** in **Capture** to load
  the optional browser companion. Turn on **Watch for meetings**, connect the
  companion on the Station tab and keep that tab open in the same browser
  profile as the call. The companion cannot attach to the desktop window.
  In **Library**, [Graph view](./knowledge.md#meeting-notes-capture-and-recall)
  opens the selected store without an external database. The external plugin shares
  the older text example's ID. Review an existing installation before replacing it.
- [Product Workshop](https://github.com/kontourai/station-plugins/tree/main/plugins/product-workshop)
  adds a visual skill for exploring a product decision. In **New chat**,
  choose **More start options → Use a visual skill**, then choose a focus.
  An interactive prototype needs an agent with publishing tools.
- [Engineering Toolkit](https://github.com/kontourai/station-plugins/tree/main/plugins/matt-pocock-engineering)
  adds five visual skills for clarifying decisions, writing specifications,
  planning tickets and implementing reviewed work. The package retains the
  `matt-pocock-engineering` ID and Matt Pocock’s MIT attribution. Review an
  existing local copy before replacing it. Tracker access, project tools and
  authorization for writes depend on your agent and environment.
- [Knowledge Library](https://github.com/kontourai/station-plugins/tree/main/plugins/knowledge-library)
  adds a read-only Project layout. Filter records in a registered Knowledge
  root and follow links to their sources and the records that cite them.
- [Project Board](https://github.com/kontourai/station-plugins/tree/main/plugins/project-board)
  shows Builder tasks in a read-only Project layout. After installation, add
  it to a Project. Choose a stage or **Needs attention** to find blocked work.
  The original Board and its saved placements stay available.
- [CI Guardian](https://github.com/kontourai/station-plugins/tree/ci-guardian-v1.2.0)
  shows checks on main and tracks recovery. Add its pane to a Project and
  follow the plugin setup guide to connect GitHub for selected repositories.
  Choose a check for its steps or search past incidents. **Open agent session**
  returns to the chat you started for that incident in this tab. A passing
  workflow can skip a failed check, so look for [verified recovery](../decisions/ci-guardian.md)
  before treating an incident as resolved.
- [Drops](https://github.com/kontourai/drops) helps prepare for timed product
  releases. Checkout stays manual.

To build your own Project view, copy the
[Project Snapshot starter](https://github.com/kontourai/station-plugins/tree/main/templates/plugin-starter).
It reads the current Project and its tasks using published SDK hooks.
[Project Board](https://github.com/kontourai/station-plugins/tree/main/plugins/project-board/src)
adds stage grouping, filtering and responsive styles in the plugin.

A plugin listing can include a [publisher walkthrough](https://github.com/kontourai/station-plugins/blob/d54812faad2c6f4894dd3f3db31ab726d40463e9/docs/listings.md).
Choose **How it works** to see the steps and setup without fetching the
plugin. **Review** still checks the selected package and requested access.
For a personal Drops sidebar app, enable **Plugin apps**. Scheduled checks
need a model with tool support and [unattended approval](agent-configuration.md#unattended-runs).

Catalog authors can include `"tags": ["example"]` on tutorials. When a
source selection includes other apps, Discover excludes examples from
the initial results and facet counts until **Show examples** is selected.
The tag does not change availability or access.

Catalog authors can add `showcase` to a plugin entry. Use a plain-text
`alt` (160 characters), `setup` (240), and two to four `steps` with
`title` (60) and `detail` (180). The `cover` field is base64 of a static
960 × 400 lossy WebP image up to 48 KiB, without metadata or transparency.
Station ignores malformed walkthroughs. A browser that cannot decode a
cover can still show the text. These fields describe an example and
confer no trust, permissions or app filters.

To update the source, compare the upstream catalog with the shipped copy,
inspect each changed tag, test preview and consent installation, and update
the snapshot and its source link together. A catalog listing grants no
permissions and does not install or update code.

### Integrations and custom catalogs

The bundled **Integrations** catalog also offers Exa web search, Context7 and
Microsoft Learn documentation, Lightpanda browsing and MarkItDown conversion.
See [starter integration setup and qualification](../../examples/registry/integrations/README.md)
for provider data boundaries, local runtime requirements and the public-registry
direction. Adding an integration saves it disabled; configure and enable it in
Connections before selecting it for an Agent.
Remote HTTP/SSE entries have no executable to discover: their marketplace row
shows installed state rather than `missing binary`. A catalog row does not
attest that its remote connection or tools are working; inspect the connection
probe and execute the required task separately.

The fuller catalog at `examples/registry/manifest.json` adds examples that pull
npm dependencies (`enterprise-layout`, `survey-review-workbench`,
`fieldwork-review`). Point at it — or at your own manifest, or a hosted URL — by
setting `registryUrl`:

```json
{
  "registryUrl": "examples/registry/manifest.json"
}
```

Managing connected sources requires the Station operator and an
`access:manage` credential. Standard paired clients can browse ordinary
catalog items without gaining host source-management authority.

Under **Sources** on Discover, **Add** connects additional sources without
changing `registryUrl`. A source is a location, with an optional ref for a
GitHub repository. Station detects what it provides from its content:
`SKILL.md` packages, a Station manifest's plugins and agents, and a Claude Code
marketplace index or MCP definitions, which are recognized but not yet
installable ([decision](../decisions/registry-sources-detected-by-structure.md)). Each
source under **Manage** (including sources that supply only skills or agents)
shows its trust tier
(Station, Default, Plugin, or Unverified for one a person added), what it was
detected to provide with counts (a default catalog shows its last count, or
that it has not been scanned yet), and when it was last read and last changed
upstream. Sources with the same name are told apart by their location, and a
source that reads the same repository or folder as another says they overlap.
Choosing a source keeps it selected across the catalogue tabs. Sources persist separately, can be refreshed or disabled,
and report offline/stale/error status independently. Offline plugin rows retain
the current installed state from the local Library, even after an update or
removal; cached catalog metadata cannot declare a package installed. Removing one preserves
installed content and provenance in the Library. Unsupported marketplace index
formats and private credential-bearing URLs are refused rather than imported
as an assumed compatible catalog. Plugin-contributed registry providers appear
through their existing visibility/grant lifecycle; manage their availability
through the owning plugin. Source configuration is a regular file bounded to
8 MiB, at most 32 user-added sources and 32 retained catalog snapshots, with
at most 512 rows in each snapshot. Corrupt, oversized, unsupported and
nonregular configuration is refused without replacing its bytes; restore the
existing file before continuing. Plugin catalog rows and package claims from
a Station manifest are read together from one fresh observation. Existing
bare-item registry aliases can become source-qualified on a reviewed update
only when the original item ID and registry key match. The update retains the
existing plugin data owner; a different registry key cannot claim it. See [marketplace APIs](../reference/api.md#manage-marketplaces)
and the published provider types in `@kontourai/station-contracts/catalog`.

A configured value always wins over the bundle. Relative paths resolve against
the install root; absolute paths and `https://` URLs are used as given. An
installation without an `examples/` directory simply registers no registry
rather than failing to start.

Two constraints govern what can appear in a manifest, both enforced by tests:

- **Registry path validation is not manifest-name validation.** The registry's
  path-segment check accepts `/^[A-Za-z0-9][A-Za-z0-9._-]*$/`; installed manifest
  names must also satisfy the stricter lowercase, length, and reserved-name
  rules above. Put the human label in `displayName` (or the Agent Plugins
  Station namespace's `title`).
- **`build` is rejected.** `buildPlugin` refuses any manifest declaring a host
  shell build. Ship a prebuilt bundle or use a Station-supported entrypoint.

Entry `source` values (plugins and `tools`) are confined by
`JsonManifestRegistryProvider` in
`src-server/providers/registries/json-manifest-registry.ts`:

- **A local manifest's sources are plain directories inside the registry
  root**, which is the parent of the manifest's directory. That is why the
  bundled catalogs can name `../minimal-layout`. Relative and absolute paths
  are both checked after following symlinks.
- **Git sources must be remote URLs** (`https://`, `ssh://`, or
  `git@host:path`). A local source whose path ends in `.git`, contains `#`, or
  holds a `.git` entry (a working checkout) is refused, as is a `file:` URL.
  Both `.git` checks cover every spelling a filesystem may read as `.git`
  (case, trailing dots, `git~1`, and code points HFS+ ignores).
- **A hosted manifest never names local paths.** A relative source resolves as
  a URL on the manifest's host.

A refused entry stays listed without a source, and installing it reports why.

When a catalog is listed, each local plugin entry also says what it is: the
provider reads its `plugin.json` and the layout files it names, and the row's
`app` lists the layout tab labels, Workspace Pane names, where it opens, what
it works with, the agents, prompt actions and knowledge it brings, the tool
servers it requires, and whether a view is a sandboxed MCP tool UI. A plugin
with no layout and no pane reads `{ "kind": "none" }`. A remote source is not
fetched for this, and a manifest or layout that is missing, malformed or over
a bound leaves only that row without `app`.

### Install and use a bundled app

1. Open **Apps › Discover** and select **Show examples**. Find **Minimal
   Workspace** and choose **Review**. Bundled examples need no local path.
2. Check the permissions and choose **Install**. When the card reads **Added**,
   open **Apps › Library** and check that the app is ready.
3. Open a Project, choose **Files → Add a pane**, then select **Minimal
   Workspace**. The pane opens in that Project.

For an app that contributes a layout, open the Project’s **Overview**.
In **Views**, choose **Add view**, then **Add** beside the app. You can also
open **What it adds** in **Apps › Library**. With one Project, the button
names it. Otherwise, choose **Add to project…** to pick a destination.
To open a saved view, select the installed app. Open a personal view by
name. For a Project view, choose the Project if asked, then **Open in**
that Project. This leaves the Project’s tabs unchanged. The project picker
also offers **Open** for existing views. **Show** restores a hidden tab.
If a list fails to load, choose **Retry** before adding anything.
Reorder or hide tabs in **Project settings → Views**.

For a pane that needs no Project, turn on the **Plugin apps** preview and
choose **Add to my apps** to put it in your sidebar. See
[Let a pane be an app of its own](#let-a-pane-be-an-app-of-its-own).

Discover uses each entry's `app` facts for filters and card details. Clear the
filters to find entries with no screen or with details Station could not read.

If a listing shares a name with an app installed separately, Discover shows
**In library** and the local name and version when available. **Manage** opens
that copy. Choose **Review** to check the package’s actual name before switching
sources. If the installed copy blocks installation, choose **Open in library**
to keep or recover it, or **Review removal** to see what removal affects.
Removal asks for confirmation. A fresh installation may use separate data,
even when Station retains the previous data. After removal, choose **Review**
again to check the new source and permissions before installing.

Removing a plugin from Discover or Library asks first, with the same question
in both places; once confirmed it removes the installed contribution and
returns the registry item to Available. Existing project layout records are
preserved so a reinstall restores the same project choice; until then, opening
one renders Station's explicit unavailable-component recovery state rather than
silently substituting another layout. Reinstall the same registry item, refresh
the project, and open the preserved layout again.

With the **Plugin apps** preview on, a Board made from a plugin **layout**
stays in your sidebar after you remove the plugin. To remove that Board too,
open its actions menu under **Apps**, choose **Remove…**, then confirm.

For apps made from plugin **panes**, the plugin removal dialog names the ones
that **Add to my apps** created. The ones you have not
changed are removed from your sidebar once the plugin is. One you renamed or
gave more tabs is yours: it stays, shows the unavailable state, and the
question says so. Only your own apps are affected; another person's stay until
they delete them. A copy of an app, or a Board you built yourself, is never
removed this way. If the apps cannot be removed, Station says so and they stay
in your sidebar. Reinstall the plugin and choose **Add to my apps** again to
get an app back.

If installed files remain but `plugin.json` is missing or rejected, Apps › Library
keeps the folder visible with a **Rejected** badge, the validation reason, and
specific repair guidance. Fix or restore the manifest, then choose **Reload
plugins**. Station does not invent a version or expose normal settings, update,
permission, or removal controls until the manifest validates again.

Installed dependency and update readers use the selected package's physical
directory. They read a bounded regular manifest under that directory. Inventory
and update checks accept a manifest reference whose target stays within the
selected package. The dependency build path still requires a regular manifest
at the package root. Station checks that the selected dependency remains
current under its content lock before building or publishing. Directory
containment is checked when the path is
resolved. Concurrent changes to parent directories and Windows reparse
behavior require separate platform verification.

### Follow publisher releases

On a personal Station, enable **Settings → Advanced → Feature previews →
Plugin updates**. In **Apps → Library**, select an installed Agent Plugin and
expand **Updates**. **Pin installed version** keeps this version out of ordinary
updates while the preview is on. **Remove policy** restores ordinary updates.
An explicit reinstall replaces the installation and requires a new decision.

For publisher updates, enter the exact original source, including any tag,
and verify the publisher's base64 Ed25519 public key independently. The
catalog can keep its reviewed starting version. For example, a Drops install
from `https://github.com/kontourai/drops.git#v0.2.0` keeps that address even
when a later release supplies the code. A catalog change of source or trust
requirements needs review. A publisher must offer a signed list for this to
work. Turning on the preview alone enrolls no apps.

- **Follow Station default** starts with notifications. Changing the default
  affects every enrolled app that follows it. Override that choice per app.
- **Stable** skips prereleases. **Preview** includes them. Station checks
  every six hours while running. **Check now** shows the candidate, notes
  and digest. Automatic installs wait until idle, optionally from 1 to 5 AM
  on the host. With protection on, enabled jobs for this app's Agents due
  within 30 minutes or with unknown timing delay installation. A deferred
  automatic check retries in five minutes.
- **Development** checks a local folder or the GitHub default branch on
  request. Review the unsigned digest before each install.
- **Restore** selects the retained previous code and pins it. This keeps
  current data. It cannot undo data changes. For activation that stays
  pending, use [activation recovery](#recover-interrupted-activation).
- **Run the app’s offline rehearsal** calls `station_update_check` on the
  same-named MCP server before and after installation. Only enable this
  for trusted apps supporting the check on both versions. Drops 0.3.0
  checks simulations and saved watches. Upgrade an older version with
  rehearsal off first. Station also compares associated jobs. A failed
  post-install verification triggers a restore attempt and pins a verified
  recovery. Review the result in **Updates**. No purchase or live store
  test is part of the Drops check.

#### Publish a signed list

Use a clean export of the tagged install tree, excluding Git metadata and
build outputs absent from the tag. Keep the Ed25519 private PEM outside
that tree. From a Station checkout with dependencies installed, run the
[signing helper](../../scripts/sign-plugin-release.mjs) in your release job.

```sh
node scripts/sign-plugin-release.mjs /clean/export v0.3.0 '>=0.2.0' \
  'Verify saved reminders offline' < "$SIGNING_KEY_FILE" > drops.json
```

An optional final argument points to a previous signed list to carry
forward. Publish stdout as `<plugin-name>.json` on the `station-releases`
branch of the original public GitHub HTTPS `.git` repository. Distribute
the public key printed on stderr through an independent trusted channel.
Refresh before the 90-day expiry. For a local folder, put the list at
`<absolute-folder>.releases.json` and replace the folder with the exact
signed tree. Use the local form for a rehearsal with disposable keys.

Sign only same-major compatible releases that preserve existing data.
The signature covers the UTF-8 bytes of `station-releases/v1`, a newline
and the literal JSON payload string. The payload binds the plugin, expiry,
versions, tags, tree digests, release notes, compatible version ranges and
the promise to preserve data. The envelope carries that string and the
base64 signature. New permissions, changed Agent tool settings, dependencies,
managed catalogs, trusted permissions or separately attested acquisitions
require the normal review path. A signature authenticates the publisher.
It cannot guarantee the behavior of new code.

### Recover interrupted activation

When a plugin's runtime activation does not finish in time (a slow host, or
plugin code that hangs), an install or update can be saved first. Station waits up to 10 seconds for a
plugin to activate, the same limit as any other configuration change; past it, Station stops that
activation rather than hold every other configuration change behind it, and it
does not retry it on its own. Recovery runs under the same limit, so a retry may
work and removing the plugin is the way out. While the server is still
activating the plugin, its row reads **Activating…** with no recovery offered;
it becomes ready by itself or, once stopped, **Needs recovery**. Apps › Library
then says the plugin was installed (or updated) but is not active, and opens
its row, which reads **Needs recovery**. It did not fail, and installing it
again would install a second copy: installing a plugin that reads **Needs
recovery**, from Apps › Discover, Apps › Library or `station plugin install`, offers
recovery instead, and installs again only when you ask (**Install again
anyway**, or `--reinstall`). Station does not ask for its trusted
permissions yet, because their host approval needs an active plugin; a
recovery that activates it asks for them straight away, as a completed install
does. The CLI prints the same
outcome. A removal saved this way needs nothing from you: Station finishes
unloading the plugin in the background.

Updating or removing a plugin replaces or removes the Agents it added, never your
chats with them, nor what the Agents know of those chats.
After a removal you still find them in **Chats**, and installing the same plugin again
brings its Agent back to them. Until then no other plugin can add an Agent with the
same ID, so none can read them. Chats from an older Station that no longer say which
plugin they belong to are put aside in `agents/.set-aside`, where no Agent reads them.

A **Needs recovery** plugin retains its code and data while its runtime
contributions remain unavailable. Open **Apps › Library** and select it: the recovery
review loads with the row. Review the permissions and retained dependencies,
then choose **Recover plugin** and confirm the permission review. Recovery does
not fetch replacement code or reset stored data. Once the plugin is active,
Station asks for any trusted permissions it still needs through the separate
host approval flow; declining leaves them under **Requested and not granted**.

A recovery can also be saved without its activation finishing; the row then
still reads **Needs recovery**. The open row follows its current state by
itself; recover it again from there, and do not automatically replay the
request. If a dependency must recover first, follow the server's dependency
message, then obtain a fresh review for the parent. A changed approval or
installation requires a new review, never reuse of an earlier decision.

If Station stops partway through removing or updating a plugin, the plugin stays off
and its row reads **Didn’t finish** once Station is running again. Choose **Finish
removing**, or **Install again** to use its retained code and data after a permission
review. If either one fails, the plugin stays off and you can try again.

If someone has deleted the plugin's files from Station's data folder, the row reads
**Not working** and says that the files are missing. **Remove** and **Install again**
work there too; **Install again** then asks for the plugin's source.

A plugin with a [legacy root manifest](#legacy-root-manifest) is one folder, without retained
code. When Station stops while changing one, it puts that right by itself at the next start:
as long as the new version was not complete, the earlier one goes back; from there on, Station
finishes the change. A new version asks for its permissions again. If that is impossible, the
plugin reads **Not working**; **Reload plugins** tries again, and **Install again** and
**Remove** work as well. An Agent or tool server you delete while an update is running can be
there again afterwards.

An update puts the earlier folder of such a plugin aside, with everything you had changed in
it. The plugin's page names the place with its size, and **Delete them** deletes what is there.
The next update clears an earlier folder nobody has changed since Station installed it; one with
your changes stays until you delete it or remove the plugin.

Station offers these ways out only once it knows that no other Station is still changing the
plugin. It finds that out by itself when this computer made the change. When it can't tell,
for example because another computer used the same data folder or an older version of
Station made the change, the row asks you once whether Station is open on another computer
with the same data folder. Close Station there first, then choose **Confirm no other
Station** and **No, only here**; **I’m not sure** explains how to find out. If a process that may
be changing the plugin is still running, Station refuses and names it.

## layout.json

Legacy layout plugins only. A plugin that declares `workspacePanes` has no
`layout.json`, and an Agent Plugins manifest refuses the `layout` field.

```json
{
  "name": "My Layout",
  "slug": "my-layout",
  "icon": "🚀",
  "description": "My layout description",
  "availableAgents": ["my-plugin:assistant"],
  "defaultAgent": "my-plugin:assistant",
  "tabs": [
    { "id": "main", "label": "Main", "component": "my-plugin-main" },
    { "id": "settings", "label": "Settings", "component": "my-plugin-settings" }
  ],
  "actions": [
    { "type": "prompt", "label": "Summarize", "data": "my-plugin:summarize" },
    { "type": "external", "label": "Docs", "icon": "📖", "data": "https://example.com" }
  ]
}
```

Tab `component` values must match keys in the `components` export from your entry point.

The legacy `type: "prompt"` action above is retained for review; its `data`
string is not a runnable command-skill reference. Use the
[workspace host action contract](#actions-that-belong-to-the-workspace-host) for executable
plugin-authored prompts.

Agent slugs in `availableAgents` use the format `<plugin-name>:<agent-slug>`.

### Layout component references

Layout tabs accept either the legacy string form or a structured
`LayoutComponentRef`. String values remain supported and are normalized as
native plugin components:

```json
{
  "id": "main",
  "label": "Main",
  "component": "my-plugin-main"
}
```

That is equivalent to:

```json
{
  "id": "main",
  "label": "Main",
  "component": {
    "kind": "plugin-component",
    "name": "my-plugin-main"
  }
}
```

Use structured refs when a layout mixes plugin components, built-in Station
components, and MCP tool UIs:

```json
{
  "name": "Review Workbench",
  "slug": "review-workbench",
  "tabs": [
    {
      "id": "overview",
      "label": "Overview",
      "component": {
        "kind": "plugin-component",
        "name": "review-workbench-overview"
      }
    },
    {
      "id": "default",
      "label": "Runs",
      "component": {
        "kind": "builtin-component",
        "name": "default"
      }
    },
    {
      "id": "control-tools",
      "label": "Control Tools",
      "component": {
        "kind": "mcp-tool-ui",
        "ref": "station-control/list_project_layouts"
      }
    }
  ]
}
```

`LayoutComponentRef` currently has these shapes:

```ts
type LayoutComponentRef =
  | { kind: 'plugin-component'; name: string }
  | { kind: 'builtin-component'; name: string }
  | {
      kind: 'mcp-tool-ui';
      ref: string;
      displayMode?: 'inline' | 'fullscreen' | 'pip';
      fallbackComponent?: string;
      initialArguments?: Record<string, unknown>;
      approvalPolicy?: 'inherit' | 'require' | 'read-only';
    };
```

- `plugin-component` names must match keys in the plugin entry point's
  `components` export.
- `builtin-component` names resolve through Station's explicit built-in layout
  allowlist. The implemented built-in layout in this milestone is `default`;
  unknown built-ins render an unsupported state.
- `mcp-tool-ui` refs use the canonical `<serverId>/<toolName>` format, for
  example `station-control/list_project_layouts`. Each part must be non-empty
  and cannot contain whitespace or `/`.

MCP UI components are discovered through installed MCP integrations and their
tool metadata. Do not add a top-level `mcpApps` manifest field to a plugin; if a
plugin depends on an MCP server or tool, keep using `tools.required` to express
that installation requirement.

Current MCP Apps support resolves the pinned integration/tool and declared
`ui://` resource, loads bounded resource content, and uses a different-origin
sandbox proxy for interactive rendering. The older embedded-result path is
limited to read-only-pinned layouts. The host bridge and server apply different
parts of `approvalPolicy`; a request-supplied policy is not independent proof
of a person's approval. Resource policy is drawn from resource metadata, not
tool-level policy. Secure-scheme filtering is not complete CSP source-expression
validation or browser-egress assurance. See [MCP Apps in Station](../design/mcp-ui-host.md)
for visibility, policy, transport custody and failure boundaries. A tool ref in
this example illustrates syntax; that tool must actually advertise a UI resource.

## Entry Point (src/index.tsx)

```tsx
import { useAgents, useAuth, useNavigation, type LayoutComponentProps } from '@kontourai/station-sdk';

function Main({ layout, activeTab, onShowChat, onLaunchPrompt }: LayoutComponentProps) {
  const agents = useAgents();
  const { status, provider, user } = useAuth();
  const { setDockState } = useNavigation();

  return (
    <div style={{ padding: '2rem' }}>
      <h1>{layout?.name}</h1>
      <button onClick={() => { setDockState(true); onShowChat?.(); }}>
        Open Chat
      </button>
    </div>
  );
}

function Settings(props: LayoutComponentProps) {
  return <div>Settings</div>;
}

export const components = {
  'my-plugin-main': Main,
  'my-plugin-settings': Settings,
};

export default Main;
```

- Export a `components` map. Its keys match each Workspace Pane's
  `renderer.name` (or, in a legacy layout plugin, the layout.json tab
  `component` fields). Every plugin's components share one host registry, so
  prefix the keys with the plugin name (`my-plugin-workspace`); two plugins
  exporting the same key would replace each other.
- Components receive `LayoutComponentProps`: `{ layout, activeTab, onShowChat, onLaunchPrompt }`
- In-process components use exported hooks from `@kontourai/station-sdk`;
  isolated frames use the supported host-message contract rather than the
  host's React context
- `@tanstack/react-query` hooks share the host's QueryClient

### Styles

CSS that `index.tsx` imports is built into `dist/bundle.css`. Station provides
the shared `--k-*` tokens and the light and dark skin on every page. It does not
load the product themes of `@kontourai/ui`. A plugin that sets a class such as
`theme-survey` imports those styles itself, from `@kontourai/ui/themes.css` or
from a package that contains them. The
[Survey example](../../examples/survey-review-workbench/src/index.tsx) gets its
theme from `@kontourai/survey/review-workbench.css`.

### Optional desktop reminders

A local desktop app can offer an explicit switch for the
[device activity preview](../reference/sdk.md#desktop-input-activity-preview).
Use the optional SDK ports supplied at activation. Keep reminder timing,
wording, snooze and navigation in the plugin. For example, Meeting Notes
can offer **Open recorder** after sustained input use. The user still chooses
whether to record and which sources to share. Keep manual controls available
on web, mobile, older shells, remote connections and after denial. Never require
an extension to use manual recording.

## SDK Integration

Use the SDK root and owning UI subpaths for plug-in UI. For headless Agent
execution and delegation, use `@kontourai/station-sdk/agent`; the builder and
host bridge share its canonical clients. A plug-in can distribute an Agent and
invoke it from a Pane, while a headless application invokes the same identity.
See [Agent development](agent-development.md) and
[ADR 0021](../adr/0021-separate-plugin-and-agent-sdk-surfaces.md).

Use the documented SDK root or owning subpath. Key root hooks:

### Agents & Chat

- `useAgents()` lists every available Agent; `useAgent(slug)` reads one.
- `useSendToChat(agent)` sends a message to chat as a specific Agent and opens
  the dock. Name your own plugin's Agent as `'<plugin>:<agent>'`; the hook
  derives the Agent's identity from it and sends only when the named plugin
  contributed that Agent.
- `useSendMessage()` sends to the active conversation; `useCreateChatSession()`
  and `useOpenConversation()` start or reopen one in the chat dock.
- `useConversations()` reads the default host's captured conversation list; its
  Agent argument is not forwarded by Station's adapter. `useConversation(id)`
  and `useConversationMessages(id)` require custom-host slots that Station's
  default adapter does not supply. Use an explicitly supported query/client
  operation for a protected read; see the [default host bindings](../reference/sdk.md#default-host-bindings-and-custom-hosts).

<!-- compile-checked: examples/docs-snippets/src/plugins-agents-and-chat.tsx -->
```tsx
import { useAgentInvokeMutation, useSendToChat } from '@kontourai/station-sdk';

export function SummarizeActions() {
  // Send a message to an Agent your plugin contributes. The qualified form
  // names the plugin too, and sends only when the named plugin contributed
  // that Agent.
  const sendToChat = useSendToChat('my-plugin:assistant');

  // Invoke an Agent programmatically (no chat UI), by its Agent id.
  const invoke = useAgentInvokeMutation('assistant');

  return (
    <>
      <button
        type="button"
        onClick={() => sendToChat('Summarize this document')}
      >
        Summarize in chat
      </button>
      <button type="button" onClick={() => invoke.mutate('Hello')}>
        Invoke without chat
      </button>
    </>
  );
}
```

### Auth & User

```tsx
import { useAuth, useUserLookup } from '@kontourai/station-sdk';

const { status, provider, user } = useAuth();
// status: 'valid' | 'expiring' | 'expired' | 'missing' | 'not-configured'
//   | 'loading' | 'checking' | 'no-answer'
// user: { alias, name, email, ... }
// For showing only: Station's own access decides who may see what.

const { data: profile, loading, error } = useUserLookup('jdoe');
```

Pass the alias to the [hook](../../packages/sdk/src/hooks/operations.ts); it
starts the lookup and returns reactive state, not an imperative `lookup` method.

### Navigation

```tsx
import { useNavigation } from '@kontourai/station-sdk';

const { setDockState, setLayout } = useNavigation();
setDockState(true);   // open chat dock
setDockState(false);  // close chat dock
setLayout('my-project', 'my-layout');  // navigate to a project layout
```

A plugin rendered in the isolated frame has no access to the host's React
context, so it asks the host instead:

```js
parent.postMessage({ method: 'navigate', params: { target: '/agents' } }, '*');
```

`navigation.dock` is required, and the target is checked against an allowlist:
`/projects/<project>/layouts/<layout>`, or a path the app's own surface
registry resolves to a view. Absolute URLs, protocol-relative paths,
traversals, queries, and fragments are rejected, so a plugin can never send the
shell off Station.

A retired address still resolves, through the same redirect a person typing it
gets: `/plugins` and `/registry` land on Apps, and `/connections` on Customize.
A redirect that ends below a page's root lands on that root, so `/plugins`
opens Apps rather than Apps › Library.

Two limits are deliberate, and a plugin should not be written around them:

- **Nothing is persisted.** A plugin's project-layout navigation goes through
  plain `navigate`, not `setLayout`, so it does not become the layout `/`
  restores to on the next launch. Only a navigation the *user* performed sets
  that. A plugin cannot repoint where Station opens.
- **It is rate-bounded.** Two navigations, then one every thirty seconds, per
  plugin. That is generous for navigating in response to a user's click and
  deliberately useless for holding the shell on a route. Refusals are dropped
  silently for the frame and reported once per interval in the host console.

A plugin cannot navigate to a project or layout that does not exist in any
meaningful sense — the route renders its own empty state — but note that the
allowlist checks the *shape* of a project-layout path, not whether that project
is real.

### The pane-host contract, from a frame

`navigate` and `toast` above are two members of one published interface —
`WorkspacePaneHostContract` in `@kontourai/station-contracts`
(`docs/design/pane-host-contract.md`). The same interface serves a pane running
in-process and a pane running in the isolated frame, so a pane written against
it does not know which runtime it is in. From a frame, each member is a
message; the host answers on the same channel.

| Message from the frame | Contract member | The host's answer |
| --- | --- | --- |
| `pane-host/notify` `{ text }` | `notify` | none (a toast appears) |
| `pane-host/navigate` `{ target }` | `navigate` | none (the shell moves) |
| `pane-host/confirm` `{ id, title, message }` | `confirm` | `pane-host/confirm-result` `{ id, decision }` |
| `pane-host/facts` | `facts.subscribe` | `pane-host/facts-changed` `{ facts }`, now and on every change |
| `pane-host/present-unavailable` `{ reason }` | `presentUnavailable` | none |
| `pane-host/related-open` `{ id, request }` | `relatedPanes.open` | `pane-host/related-result` `{ id, data }` |
| `pane-host/related-reveal` `{ id, handle }` | `relatedPanes.reveal` | `pane-host/related-result` `{ id, data }` |
| `pane-host/related-close` `{ id, handle }` | `relatedPanes.close` | `pane-host/related-result` `{ id, data }` |
| `pane-host/related-target` `{ id }` | `relatedPanes.target` | `pane-host/related-result` `{ id, data }` |

`target` accepts the documented path string above, or a typed target —
`{ kind: 'app-surface', surfaceId }`, `{ kind: 'project-layout', projectSlug,
layoutSlug }`, `{ kind: 'project-workspace', projectSlug, taskSlug? }`. A typed
target names a destination rather than a path: the host looks the route up in
its own surface registry, so there is nowhere in the message to put one. The retired
surface ids still name their successors: `registry` is Apps and `connections`
is Customize.

Three things are worth knowing before writing against it:

- **`confirm` shows Station's dialog, not yours.** The frame never receives a
  component — it receives the user's decision. `decision` is `'confirmed'` or
  `'cancelled'`, and it always arrives: a request that is superseded, refused,
  or outlived by the frame's teardown answers `'cancelled'` rather than
  leaving you waiting.
- **Everything is rate-bounded, including confirmations.** Two confirmations,
  then one every thirty seconds — the same shape as navigation, for the same
  reason: a full-screen dialog you must answer is the most expensive attention
  a pane can spend, and a pane cannot buy more of it by running in a frame.
- **Related panes answer every request, with a value.** `relatedPanes` is
  optional: a placement without it answers each related request
  `{ status: 'unavailable', reason: 'unsupported' }`, and an older host
  refuses the method by name. Use `createRelatedPanesPaneHost` (see
  [Related panes](../reference/sdk.md#related-panes)) rather than the raw
  messages; the frame tier shares the direct tier's budget and refusals.
- **An unrecognised or malformed `pane-host/*` message is refused, not
  ignored.** The host replies `pane-host/refused` `{ method, reason, id? }`.
  Silence is how two earlier plugin capabilities stayed broken for months.

### Config

Station's default host supplies `useApiBase()` but does not bind the optional
`useConfig()` slot. For a server configuration read, use `useConfigQuery()` and
handle its loading, error and authorization result. A custom host may supply
the compatibility slot explicitly; export presence alone does not enable it.

```tsx
import { useConfigQuery } from '@kontourai/station-sdk';

const config = useConfigQuery();
// Read config.data only after this query succeeds.
```

### Notifications

```tsx
import { useToast, useNotifications } from '@kontourai/station-sdk';

const { showToast } = useToast();
showToast({ type: 'success', message: 'Done!' });
showToast({ type: 'error', message: 'Something went wrong' });
showToast({ type: 'info', message: 'FYI' });
```

### Workflows & Slash Commands

`useWorkflows()`, `useSlashCommands()` and `useSlashCommandHandler()` are
optional custom-host slots. Station's default plugin adapter does not supply
them, so calling them there throws. For an Agent workflow catalog read, use
`useAgentWorkflowsQuery(agentSlug)`; this query does not register or execute a
slash command. See the [SDK hook boundaries](../reference/sdk.md#workflow-hooks).

### Query Hooks

For data fetching, prefer the pre-built query hooks over raw `useQuery`:

```tsx
import {
  useAgentsQuery,
  useConfigQuery,
  useProjectsQuery,
  useProjectLayoutsQuery,
  useConversationsQuery,
  useModelsQuery,
  useStatsQuery,
  useInvokeAgent,
  useApiQuery,    // generic GET
  useApiMutation, // generic POST/PUT/DELETE
} from '@kontourai/station-sdk';
```

Server-side extensions and non-React clients should use the React-free
`@kontourai/station-sdk/client` scheduler functions rather than rebuilding
`/scheduler` requests. The client exports all twelve operator operations and
the contracts package exports `SCHEDULER_OPERATOR_SURFACE`, `AddJobOpts`,
`UpdateJobOpts`, and `SchedulerSchedule`. This is a client surface, not a
server-side scheduler-provider registration seam.

### MCP Tool Access from Plugin UI

Call MCP tools directly from plugin UI using `callTool` from `@kontourai/station-sdk`:

```tsx
import { callTool } from '@kontourai/station-sdk';

// callTool(agentSlug, toolName, args)
const result = await callTool('assistant', 'search_files', { query: 'hello' });
// The operation's response value; its shape depends on the tool.
```

This calls `POST /agents/:slug/tools/:toolName` on the server (or dev server). The dev server proxies this to the connected MCP process.
This imperative API requires the clean persisted Agent ID. Unlike
`useSendToChat`, it does not accept a plugin-qualified reference. Failed
operations throw; it does not return the outer `success`/`response` envelope.

#### Calling your plugin's own MCP server

A server declared in the plugin's `mcp.json` is registered under a derived
name, not the key you gave it: `agent-plugin-` followed by the first 24 hex
characters of the SHA-256 of `<plugin name>\0<server key>`
([`toolId`](../../src-server/services/plugins/agent-plugin-loader.ts)). Its
tools are named `<that id>_<tool>`. Use the full names wherever a server or
tool is named:

- the Agent's `tools.mcpServers` and `tools.autoApprove`;
- the tool name passed to `callTool`.

Renaming the plugin or the server key changes all of them, so compute the id
in a test rather than copying it by hand.

Station replaces the text of any tool result marked `isError` with the generic
"MCP tool call failed" before it reaches a caller: `callTool` rejects with that
message, and Agents receive the same text
([`requireToolServerResult`](../../src-server/services/plugins/tool-server-oauth.ts)).
A server's error text can carry secrets, so it is never passed on. When a
person or an Agent should read the reason (bad input, a page that refused a
read), return it as an ordinary result, for example
`{ "refused": true, "message": "…" }`, and let the pane turn that into an
error.

When the connection breaks or a time limit ends the wait, the server may still
have acted. The text is then "Station can't tell whether this ran. Check before
you try again." instead. A tool call from an Agent on Station's own engine may be
silent for 65 minutes and may take twelve hours in all
([`callAgentTool`](../../src-server/runtime/mcp/tool-call-deadline.ts)); each
progress message the server sends starts the 65 minutes again. While a form
from that call waits for you, the silence timer pauses. It starts a fresh
65 minutes when the form closes. Station gives you an hour to answer, though
the server can cancel sooner. The twelve hours include time spent on forms.

[kontourai/drops](https://github.com/kontourai/drops) is a complete example: a
plugin with an Agent, a bundled MCP server called from both the Agent and its
pane, scheduler jobs and Station browser use, with tests for each part.

### Read a personal account from an app

For a chart or report, offer a read-only MCP resource. The **Connected app
data** preview lets a trusted pane request one configured JSON document.
The person signs in with the provider in their browser. Station owns OAuth
discovery, PKCE, token renewal and account storage. The pane receives the
report. A resource doesn't need an Agent, a tool grant or a model call.

1. Serve Streamable HTTP with OAuth at a fixed HTTPS endpoint. Declare a
   fixed resource on the same origin with MIME type `application/json`.
   Return one UTF-8 text item of at most 8 MiB. Keep aggregations on the
   service. Give the account only the access that read needs.
2. Have the operator turn on **Connected app data** in Settings → Advanced →
   Feature previews. Install the pane on a trusted Station. Every trusted
   in-process extension shares the signed-in shell's authority. This
   preview does not establish identity or isolation between those extensions.
3. Show the destination before **Connect**. The first setup creates and
   enables a personal source in Customize → Tools. A person can sign in
   to the existing source. An operator can turn it off there.

```ts
import { createConnectedAppResource } from '@kontourai/station-sdk/client';

const report = createConnectedAppResource({
  id: 'release-report',
  displayName: 'Release report',
  endpoint: 'https://reports.example.org/mcp',
  uri: 'https://reports.example.org/releases',
});
const state = await report.status();
if (state.state === 'connected') {
  const result = await report.read();
  if (result.state === 'ready') {
    const reportData: unknown = JSON.parse(result.text);
    // Validate the report shape before displaying any values.
  }
}
```

Call `connect()` from the Connect button. For `authorize`, open the returned
HTTPS link in the person's browser, then call `finish(callbackUrl)` with
the redirected localhost URL. Clear that input immediately. Keep neither
URL in logs, storage or Chat. Offer **Disconnect** with `disconnect()`.
See the [SDK states](../reference/sdk.md#connected-app-data) and
[account setup](connections.md#connect-an-oauth-mcp-server-to-an-agent).

Keep results in memory. Stop refreshing on account loss, switch or unmount.
Show the last successful read time when the service is unavailable. Check
the preview off and on, two separate accounts, a changed URI, cancellation
and disconnect. Older shells and isolated frames may lack this client.
Provide an offline option there. A pane must not substitute a direct fetch.

### Server-Side Fetch Proxy

`useServerFetch()` is exported but is not a working production proxy in the
current Station host. Its legacy plugin-name getter is empty, so it calls
`POST /api/plugins/fetch`, which returns 403. The named
`POST /api/plugins/:name/fetch` route also refuses after checking grants, until
plugin execution identity can be verified. Declaring `network.fetch` does not
enable either route.

The CLI preview server has its own bounded development proxy; its success does
not establish production support. See the [SDK refusal contract](../reference/sdk.md#utility-hooks),
[hook](../../packages/sdk/src/hooks/operations.ts),
[legacy identity getter](../../packages/sdk/src/api-core.ts), and
[production route](../../src-server/routes/plugins/plugin-public-routes.ts).

### Layout Providers

Register and access layout-scoped providers from plugin UI:

```tsx
import { registerProvider, configureProvider, getProvider, hasProvider } from '@kontourai/station-sdk';

// Register a client-side provider
registerProvider('my-plugin/crm', { layout: 'my-layout', type: 'crm' }, () => myCRMProvider);

// Set it as the active provider for this layout
configureProvider('my-layout', 'crm', 'my-plugin/crm');

// Access a provider
const svc = getProvider<IMyCRMProvider>('my-layout', 'crm');
```

## Provider Interfaces

Providers are server-side modules loaded from `providers/` in your plugin. Each type has a specific interface.

### auth

Shows who is signed in to your app's service: a name, a state and when it ends.
It protects nothing. Station's own access decides who may see and do what,
whatever this provider answers.

Station waits one second for `getStatus()`, then shows **Checking your
sign-in…** and goes on asking. After ten seconds it shows **No answer from** your
app's name, with **Try again** for the person who runs this Station.

```js
// providers/auth.js
module.exports = () => ({
  async getStatus() {
    // Returns: { provider, status, expiresAt, message }
    return { provider: 'my-auth', status: 'valid', expiresAt: null, message: 'OK' };
  },
  async renew() {
    // Returns: { success, message }
    return { success: true, message: 'Renewed' };
  },
});
```

### branding

```js
// providers/branding.js
module.exports = () => ({
  async getAppName() { return 'My App'; },
  async getLogo() { return { src: '/logo.png', alt: 'My App' }; },
  async getTheme() { return null; }, // or white-label overrides; see examples/custom-branding
  async getWelcomeMessage() { return 'Welcome to My App'; },
});
```

### userIdentity

The name Station shows. It waits one second for `getIdentity()` and shows no name
until it has answered.

```js
module.exports = () => ({
  async getIdentity() {
    // Returns: { alias, name, title, email, profileUrl }
    return { alias: 'jdoe', name: 'Jane Doe' };
  },
});
```

### userDirectory

```js
module.exports = () => ({
  async lookupPerson(alias) {
    // Returns: UserDetailVM
    return { alias, name: 'Jane Doe', email: `${alias}@example.com` };
  },
  async searchPeople(query) {
    // Returns: UserDetailVM[]; an empty result is valid.
    return [];
  },
});
```

### agentRegistry

```js
module.exports = () => ({
  async listAvailable() {
    // Returns: Array<{ id, displayName, description, version, status, installed }>
    return [{ id: 'my-agent', displayName: 'My Agent', installed: false }];
  },
  async listInstalled() { return []; },
  async install(id) { return { success: true, message: 'Installed' }; },
  async uninstall(id) { return { success: true, message: 'Removed' }; },
});
```

Alternatively, point `module` at a JSON file and the server auto-wraps it with
`JsonManifestRegistryProvider`, whose agent view lists only the manifest's
`type: "agent"` entries. Every registered agent registry is listed: rows carry
`catalogSourceName`, and an ID that two registries offer is marked
`ambiguous-source` and refused at install rather than taken from the first. A
plain-ID install is also refused while any agent registry cannot be read, since
it might offer the same ID. The same rule holds on the plugin install, preview
and update paths for an ID that a readable registry offers as an agent.

### integrationRegistry

Implements `listAvailable()`, `listInstalled()`, `install(id)`, and
`uninstall(id)` as above, plus these required methods:

| Method | Result |
| --- | --- |
| `getToolDef(id: string)` | `Promise<ToolDef \| null>` |
| `sync()` | `Promise<void>` |

`getToolDef` returns the integration definition or `null` when this provider
does not own the ID. Station's MCP subregistry sources are providers of this
kind ([design](../design/mcp-subregistry-curation.md)); a refused entry
answers `install` with its reasons and `getToolDef` with `null`. `sync` reconciles that provider's definitions. The
[integration registry aggregator](../../src-server/providers/registries/integration-registry-provider.ts)
calls both methods on its providers. `update(id)` and
`installByCommand(command)` are optional. The
[auth routes](../../src-server/routes/system/auth.ts) similarly call
`getIdentity`, `lookupPerson`, and `searchPeople` with those exact names.

### settings

```js
module.exports = () => ({
  async getDefaults() {
    // Returns: Partial<AppConfig> — default config values contributed by this plugin
    return { region: 'us-east-1' };
  },
});
```

## Plugin Permissions

Plugins declare permissions in `plugin.json`. The server enforces them at install time and runtime.

### Permission Tiers

| Tier | Behavior | Permissions |
|------|----------|-------------|
| `passive` | Auto-granted on install, no prompt | `navigation.dock` |
| `active` | Requires user consent | `network.fetch`, `agents.invoke`, `tools.invoke`, `ui.confirm`, `layout.primaryChat`, `standing-agents.templates.register` |
| `trusted` | Requires approval on a separate Station host page | `providers.register`, `system.config`, `plugin.server`, `events.subscribe`, `events.read-payload`, `chat.channels.register`, `automations.triggers.register` |

### Declaring Permissions

```json
{
  "permissions": [
    "navigation.dock",
    "network.fetch",
    "agents.invoke"
  ]
}
```

### Runtime Enforcement

- `network.fetch` — required to use `useServerFetch` / `POST /api/plugins/:name/fetch`
- `ui.confirm` — required to raise the shell's confirm dialog (`host.confirm`). Without it the request is refused with `permission-required` and resolves `'cancelled'`; no dialog is shown. It is `active` rather than `passive` because the dialog is a focus-trapping, full-viewport overlay rendered in Station's own chrome with body text you supply — interrupting the user is something the user agrees to.
  When a request is refused for a missing permission, the person sees once per
  opening what the app tried and where its permissions are.
- `layout.primaryChat` — required for the plugin's layout to keep `primary: "chat"`: without the grant the layout read states the layout without the claim, so the dock keeps Chat. A layout claiming Chat in a plugin that does not request it is refused at install.
- `providers.register` — required to register server-side providers
- `system.config` — required to modify app config
- `events.subscribe` — required for unattended durable operational-event observation
- `events.read-payload` — additionally required when a subscription requests the full event envelope; metadata subscriptions never receive payload data

Grants are stored in `<STATION_HOME>/plugin-grants.json` and revoked on plugin removal.

Each install also records a trust decision in `<STATION_HOME>/plugin-trust.json`:
the verified signer, provenance and the tier Station decided. Plugins installed
before these records existed are recorded as grandfathered at the tier they run
at today (when more than 1024 were installed, none is, and each is decided
again). The tier does not yet change how a plugin's panes render. See
[install trust records](../design/plugin-installation-lifecycle.md#install-trust-records).

Trusted permissions are not granted from plugin-rendered UI. Station opens a
short-lived, host-owned review page that lists the exact requested capabilities.
Approval records a durable grant against the reviewed code and then requests
runtime reconciliation. The [host approval route](../../src-server/routes/plugins/plugin-host-approval-routes.ts)
returns the reconciliation status, operation ID, generation, and any effects or
failures; it can report `incomplete`, including when the runtime is unavailable.
Recorded approval therefore does not establish that the server module or
providers are active. Inspect the reconciliation result and current plugin
status before treating trusted behavior as available. Denial does not grant the
requested permissions. You can revisit an installed plugin from **Apps › Library**,
select it, and choose **Review Permissions**.

Recorded permissions and currently effective permissions can also differ after
the code changes. The [grant derivation](../../src-server/services/plugins/plugin-permissions.ts)
compares the installed bytes with the reviewed content digest. Changed or
unreadable content sets `contentBinding: "changed"` and puts every recorded
permission in `withheld`, including passive permissions; those grants no longer
authorize the current code. The
[Permissions panel](../../src-ui/src/views/plugin-management/PluginPermissionsSection.tsx)
explains that state. A fresh approval or installation/update must bind the
current readable bytes before permissions apply again; approving one permission
does not restore all previously withheld permissions. When current content is
readable, older grants without a recorded digest are explicitly `unverified`
and retain their effect under the migration policy until a later approval or
update binds them.

### Managing Grants via API

```bash
# View declared vs granted permissions
GET /api/plugins/:name/permissions

# Grant active permissions
POST /api/plugins/:name/grant
{ "permissions": ["network.fetch"] }
```

The public grant endpoint rejects trusted permissions. Trusted grants must go
through the host approval UI so plugin code cannot silently elevate itself.

## Plugin Dependencies

Plugins can declare dependencies on other plugins. The server resolves them
recursively during the parent's reviewed installation; the declaration itself
does not grant trusted permissions.

```json
{
  "dependencies": [
    { "id": "auth-plugin", "source": "git@github.com:org/auth-plugin.git" },
    { "id": "registry-plugin" }
  ]
}
```

- If `source` is provided and the dependency isn't installed, it's cloned and installed automatically
- Local dependency sources, relative or absolute, resolve from the declaring
  local plugin directory and must stay inside its sibling package root (the
  directory holding the declaring plugin, judged through its real path).
  Traversal and symbolic links below that root are refused
- A local dependency is copied as a plain directory, never cloned, and every
  `.git` entry in it is left out, so a sibling that is its own git checkout
  still works. A declared path ending in `.git` or containing `#` is refused:
  name a git dependency by its remote URL (`https://…` or `git@host:path`)
- A plugin fetched from a remote source may declare only remote dependency
  sources, and so may each of its remote dependencies
- If no `source`, the server tries the configured registry
- Dependencies are resolved recursively (cycle detection included)
- `station plugin preview <source>` shows dependency resolution status, exact content digest, and dependency-specific permissions before install
- Every supplied dependency approval binds its staged source bytes, permissions, and dependency ids, even for declarative-only packages. Newly installed dependencies with browser entrypoints, prebuilt browser bundles, permissions, providers, or settings require that preview-bound approval; naming the dependency id alone is insufficient. Declarative-only dependencies remain supported without an individual approval for older clients. Unsupported lifecycle contributions remain refused.
- Already-installed dependencies are adopted without granting deletion ownership or replacing their active provider/settings lifecycle. If an installed entrypoint is rebuilt, its current installed bytes must match the preview approval, checked under the content lock held through that rebuild. Read-only adoption does not claim to install the previewed source over an existing tree.
- Provider/settings-only dependencies use the canonical plugin lifecycle. Station records which dependency trees the parent created in host-owned, digest-bound install authority beside the existing per-plugin grant state; neither the mutable parent manifest nor files in the plugin tree can mint deletion authority. Station rolls dependency grants/providers/bytes back in reverse dependency order with a failed parent install, and removes owned dependencies plus their registry aliases with the parent unless another installed plugin references them directly or transitively, or their lock-protected content changed. A dependency whose exact creation digest is unavailable is preserved rather than deleted by name. A dependency that already existed is never adopted for deletion, and a failed parent uninstall restores every dependency it already removed.
- Removing a creator, or replacing it with a smaller graph, hands an unchanged
  managed dependency's existing cleanup claim to a verified surviving root
  consumer. This is custody transfer, not new grant or execution authority.
  The recipient copy is durable before the creator's claim disappears; an
  interrupted handoff may leave duplicate claims, but the last consumer still
  performs one dependency cleanup. Metadata-only rollback compares the written
  ownership revision and preserves newer grants. Unmanaged adopted plugins stay
  unmanaged. An unverifiable successor, exhausted capacity, legacy unbound
  recipient grants, or unsupported nested custody causes safe refusal instead
  of orphaning authority or promoting permissions. Recipient verification and
  the handoff use the canonical publication/content locks.
- Trusted dependency permissions such as `providers.register` remain pending for the separate host-owned approval surface; dependency installation does not downgrade that authority.
  Other dependency permissions (for example `network.fetch`) currently lack
  canonical dependency lifecycle support and are rejected by preview before
  offering approval; approving them does not expand the supported permission set.
  The Apps › Library and Apps › Discover install flows route each installed dependency through
  that existing host approval before claiming its providers are active.
  The install and recovery reviews describe each permission, show its identifier,
  and name the dependency that asks for it. **Custom permission** means the
  identifier is outside Station's built-in list.

Physical cleanup depends on the installation format. The digest-bound legacy
dependency path can remove owned trees under those conditions. Managed portable
dependencies instead withdraw their selections while retaining code and data
through the installation journal. Neither path gains deletion ownership over
an independently installed dependency merely by referencing it.

## Installation Flow

### Diagnose a missing plugin screen

Start with the [pane check](build-your-first-plugin.md#verify-the-pane-in-station)
on the affected device. An Agent helping with setup should give the person
the package path, intended Station, requested permissions, where to open the
pane and one safe action with an expected result. Use `validate_plugin` and
`propose_plugin_install` when available. Keep approvals with the person.
Report package readiness, visible controls and any Chat handoff separately.

| What you see | What to check |
| --- | --- |
| The app is missing from Library | Check the Station menu and account. A local folder belongs on the machine hosting the selected Station. |
| A reinstall lists an Agent conflict | Check the existing Agent’s owner before choosing what to keep. Preview recognizes the app’s own Agent when the ownership marker and installed manifest agree. Skipping an Agent omits it from the replacement. **chats with the agent of …** means that another plugin's removed Agent had this ID and its chats are still here. |
| No sidebar entry | Look under **What it adds** for **Add to my apps**. For a Project-only pane, open the Project and choose **Files → Add a pane**. |
| **Extensions are off on this device** | Review the origin in **Apps › Discover**. Permission applies to all extensions from that Station on this device. The same page offers **Turn off extensions**. |
| **Couldn't load extensions** or an older client's **Unsupported layout tab** | Check extension access first, then retry. When several apps break together, check the Station version and asset responses before changing a manifest. |
| Only one pane is missing | Match the renderer name to a key in the bundle's `components` export, check plugin provenance and confirm the installed version is ready. |
| The pane opens but Chat does nothing | Check the contributed Agent and model are available. Use the Agent's catalog slug or qualified plugin reference with `useSendToChat`. Confirm a conversation actually opens. |

When all installed apps fail together on the desktop, check the active route
in the Station menu. The desktop tries its own Station on this computer
first. An approved HTTPS route can keep the Station reachable during a
local outage, but it cannot serve local app code. Once the local route
recovers, reopen the app or choose **Retry**. This also works for legacy
tabs when the layout names the plugin whose bundle failed.

For a supervised local desktop app, check the authenticated responses from
`GET /api/plugins/<name>/bundle.js` and `bundle.css` on that Station. Expect
HTTP 200 with `application/javascript` and `text/css` respectively. A plugin
without styles can return empty CSS. Desktop refuses JavaScript served as
`text/plain`, even with a successful status. Record the status and media type
only. Keep credentials, signed URLs and private input out of diagnostics.
If the host serves the wrong type, update it and retest the same package.
Keep the [desktop asset checks](#bundle-origins-and-csp) in place.

### CLI

```bash
# Install from git URL
station plugin install git@github.com:org/my-plugin.git

# Install from git URL at a specific branch
station plugin install git@github.com:org/my-plugin.git#my-branch

# Install from local path
station plugin install /path/to/my-plugin

# Preview before installing (validate + show components/conflicts)
station plugin preview git@github.com:org/my-plugin.git

# Skip specific components during install
station plugin install git@github.com:org/my-plugin.git --skip=agent:my-plugin:assistant,layout:my-layout
```

### API

An install carries the approval a preview produced (station#4288). `POST
/api/plugins/install` with no `consent` is refused with a 400 before the source
is staged, so preview first — it is the only thing that reports the
`contentDigest` the install has to name.

A contributed Agent whose `agent.json` names no `execution.agentConnectionId`
runs on Station's own engine. With the `plugin-agent-engine-choice` Feature
Preview on, the install instead records an engine for it as the person's
choice: the one Station's default Agent uses, or one picked in the preview
(`agentEngines`; see [install](../reference/api.md#install-plugin)). Authors
need not, and cannot portably, name a connection id. A registry install
(Apps › Discover, `POST /api/registry/plugins/install`) shows the same
**Engine** row and takes the same `agentEngines`, behind the
`pluginRegistryAgentEngines` capability; see
[registry install](../reference/api.md#install-plugin-from-registry).

On a personal Station, enable **Plugin tools for external engines** in
**Settings → Feature Previews** to let an installed Agent use its plugin's
local stdio tools through Codex, OpenCode, Claude or an ACP engine that
advertises HTTP MCP. Approve each tool for unattended use and start a new
session. The preview is off by default. A wildcard or an approval for
interactive chat alone gives no access through this gateway. Agents with
**Ask me first** rules, delegated sessions, restricted networks and tenant
sessions are excluded.

Station runs the plugin and keeps its launch command and environment private.
The engine receives tool descriptions and results, which may contain private
data. Codex, OpenCode and compatible ACP engines receive a temporary loopback
credential for one server and session. Treat these engines as trusted with
that credential. Claude uses the SDK inside Station. Calls require an active
turn and remain subject to Station policy. Removing a grant or disabling the
preview blocks further calls. Start a new session after adding a grant,
replacing a plugin or re-enabling the preview. A scheduled run can finish
even if the engine refused a tool, so check the tool result in the conversation.

Echo the preview's `grantRevision` for the parent and each dependency approval,
as the [CLI installer](../../packages/cli/src/commands/install.ts) does. These
are opaque revisions, not values the client invents: they bind the decision to
the grant state that was reviewed. Changed grants or replacement installation
generations can supersede a pending operation; preview again rather than
reusing a stale decision.

Every plugin installed today is a Station plugin: one installation, with its
settings, overrides and grants shared by everyone, and screen code that loads in
the operator's own window. So preview, install, recovery, update (direct,
managed and registry), removal, settings (including secret fields), contribution
overrides, granting and withdrawing permissions, and Turn off and Turn on are
the operator's. The caller must be the operator in person or one of their own
devices with owner-device standing, and never an agent. The
[route guard](../../src-server/routes/plugins/plugin-operator-authority.ts)
checks this before reading anything, so the answer is the same for an
installed, a hidden and an absent plugin. A member can get 403
`station_owner_only` before the request reaches this guard. At the guard,
another person's paired device gets `403` and
`code: 'plugin-operator-required'`, even when it holds
`coding:exec`. Station's agent tools, Station's internal token, and delegated or
unconfirmed devices get `code: 'person-approval-required'`. Agent tools can
propose an operation for the operator to complete. Install, recovery and update
still check `coding:exec` behind the guard; the operator always holds it. This
is an authenticated Station API boundary, not isolation from arbitrary code
running as Station's operating-system user; that code can access the same local
credentials and files.

On a personal Station, members can read the list of apps visible to them
and load their bundles. A member signed in with an account cannot use
**Ask to add** in Discover or Library yet. Station refuses the request
with 403. Give the app's Git URL to the Station owner for review.
Where Station accepts **Ask to add**, the operator reviews that URL
in Needs attention. Only the operator and Station's own agents
may name a folder on the host as a source.
`GET /api/plugins/safe-mode` reports `canManage` from the same check, and Apps
shows the management controls only when it is true.

Every successful install, recovery or direct update records who installed the
plugin and its scope, which is always `station` until user and project plugins
exist. `GET /api/plugins` returns it on each row as `installAttribution`
(`installedBy` is `null` for an installation that predates the record).

A plugin's `bundle.js` and `bundle.css` are served only to callers who may see
the plugin, the same projection as `GET /api/plugins`. A hidden plugin's bundle
answers exactly as a missing one. So does every other read addressed by plugin
name (settings, changelog, providers, overrides, permissions, the `fetch`
stub and the plugin's own server routes), and a Kit that ships inside a hidden
plugin's folder. Retained code generations, trusted-permission approvals, and
enabling, disabling or installing layout-catalog entries and Kits are the
operator's, refused before any lookup.

`POST /api/plugins/validate` reads a folder on the Station's computer only for
the operator in person or an admitted device holding `coding:exec`, never
an agent. An admitted caller can send the `plugin.json` text as `manifest`
without reading a host folder. Conflicts with installed apps are reported
only to the operator, because
their messages name installed plugins. A managed update the rollout applies on
its own keeps the original installer, or records `service:plugin-rollouts`.

Turning a plugin off or on emits `plugins:browser-admission-changed` with its
name. Every open shell that may see the plugin unloads its code at once and
reads the inventory again; the other plugins keep running. Removing a plugin,
hiding it from a viewer, or it no longer being ready withdraws it the same way;
a row the server is still activating (`activationInFlight`) or could not read
counts as neither. A shell
whose event stream opens again (after a failure, a long sleep, or a rebuilt
stream) compares each plugin's admission and granted permissions, and stops
the ones that changed, retrying a check that failed. Code that may have run in a window and ignores disposal cannot be
unloaded without a reload: that window shows "{name} is no longer available"
with Reload, and tries to reload each time it is hidden; an unsaved-work
prompt can keep it open. Withdrawing the Home role, removing by
registry agent id, sight grants, marketplace sources and plugin reload are the
operator's, and Station's internal token is refused on them.

```bash
API_BASE="${STATION_API_BASE:-http://127.0.0.1:18141}"
: "${STATION_API_CREDENTIAL:?set a paired Station bearer for direct API use}"

# 1. Preview: stages a copy, reports what installing it would require, and
#    throws the copy away. Does not publish an installation or grant.
curl -X POST "$API_BASE/api/plugins/preview" \
  -H "Authorization: Bearer $STATION_API_CREDENTIAL" \
  -H 'Content-Type: application/json' \
  -d '{"source": "git@github.com:org/my-plugin.git"}'
# → { "valid": true, "manifest": …, "dependencies": [...],
#     "contentDigest": "sha256:…",
#     "grantRevision": "<opaque parent revision>",
#     "permissions": { "required": [...], "autoGranted": [...],
#                      "pendingConsent": [{ "permission": …, "tier": … }] } }

# 2. Install: the answer to what the preview reported, about those bytes.
curl -X POST "$API_BASE/api/plugins/install" \
  -H "Authorization: Bearer $STATION_API_CREDENTIAL" \
  -H 'Content-Type: application/json' \
  -d '{
        "source": "git@github.com:org/my-plugin.git",
        "consent": {
          "permissions": ["navigation.dock", "network.fetch"],
          "contentDigest": "sha256:…",
          "grantRevision": "<parent revision from preview>",
          "dependencies": ["shared-lib"],
          "dependencyApprovals": [{
            "id": "shared-lib",
            "permissions": ["providers.register"],
            "contentDigest": "sha256:…",
            "grantRevision": "<dependency revision from preview>",
            "dependencies": []
          }]
        }
      }'

# Install with skip list — same consent, plus the components to leave out
curl -X POST "$API_BASE/api/plugins/install" \
  -H "Authorization: Bearer $STATION_API_CREDENTIAL" \
  -H 'Content-Type: application/json' \
  -d '{
        "source": "/path/to/plugin",
        "skip": ["provider:auth"],
        "consent": {
          "permissions": [],
          "contentDigest": "sha256:…",
          "grantRevision": "<parent revision from preview>",
          "dependencies": []
        }
      }'

# List installed
GET /api/plugins

# Update through the installed format's lifecycle transaction
POST /api/plugins/:name/update

# Remove
DELETE /api/plugins/:name

# Check for updates across all plugins
GET /api/plugins/check-updates
```

Update has no review step. With the `plugin-agent-engine-choice` Feature
Preview on, an Agent that the new version adds and that names no engine gets
the engine Station's default Agent uses, recorded as at install. Agents that
were already installed keep what they run on, and a recorded engine choice is
never replaced. Change an Agent's engine under **Agents**.

Apps › Library shows when an update check was unavailable or incomplete and offers
a retry. A partial check keeps any updates it found. The view confirms that
it found no updates only after the eligible sources complete.

When reviewing installation or recovery, inspect the Source verification
section for each dependency to see the claim and pin bound to that
dependency's consent. The installed view shows the selected plugin's recorded
receipt.

A registry the [managed policy](managed-policy.md#capability-switches) refuses
is not asked during an update check, and a plugin installed from it is not
checked either: its git origin is not fetched, and the response lists it under
`managedByPolicy` instead of reporting an error. Plugins installed straight from
a Git URL or a folder are still checked.

Update, update checks, git details, and the changelog read only the plugin
directory's own repository (its `.git`). A plugin without one reports no git
details and has no git update source, even when the Station home sits inside
another git checkout. For a legacy plugin updated with Git, check that the
installed branch tracks an upstream branch and can fast-forward. If it
cannot, preview the new version from its source before reinstalling.

A local folder that an open install proposal names (one an agent asked for)
is copied with every `.git` entry left out, at any depth, and a proposed local
git repository is refused. The preview reports `gitMetadata: "excluded"` in
that case, and the install's `consent` sends it back, so both stage the same
bytes. Such a plugin has no git update source; reinstall it from its folder to
update it. Station remembers that folder (in `plugin-source-staging.json` in
the Station home), so every later preview and install of it leaves its git
metadata out too, after the proposal is completed or dismissed and after an
uninstall. To get git updates for it, install from the repository's remote
URL instead. An install from your own path, which no proposal has named,
keeps its `.git`.

### What Happens on Install

The [install transaction](../../src-server/services/plugins/plugin-install-transaction.ts)
has separate portable and legacy publication paths:

1. Acquire source into a temporary staging directory and parse its manifest
   format. Reject invalid identities before publication.
2. Check consent against the staged content digest, declared permissions,
   approved dependency graph, and captured grant revisions before changing
   installed bytes, grants, or registry aliases. Staging itself is temporary
   filesystem work, not installation. Required dependency decisions travel
   through the same admission checks.
3. Build the staged bytes and validate bundle containment. Under the publication
   transaction, recheck authority and conflicts before selecting the result.
4. For Agent Plugins, publish a retained materialization and installation
   generation with an independently scoped data directory. Portable Skills
   and `mcp.json` servers are read from that live package; MCP servers become
   owner-qualified ToolDefs, not copied integration definitions. Validated
   Station namespace contributions use their existing host owners.
5. For legacy manifests, copy the built staged tree into
   `<STATION_HOME>/plugins/<name>/`, synchronize declared Agent definitions,
   retain declared layout sources, and import eligible bundled integration
   definitions through the legacy path. These copies are not universal
   portable-package behavior.
6. Reconcile runtime contributions and current grants. Passive permissions can
   be granted automatically; active permissions need the reviewed consent,
   and trusted permissions still require the separate host approval. A pending
   permission is not an activated capability.

Publication is conditional on the captured grants and installation generation
still being current. Install, update, reload, and removal coordinate runtime
configuration activation; Station waits for displaced provider adapters to
stop before reporting completion. An accepted mutation that still needs runtime
reconciliation returns HTTP `202` with a `configurationActivation` receipt.
Replacement removes owned Agent definitions no longer declared, keeps what those
Agents know of their chats, and refuses a changed manifest name.

A portable [update](../../src-server/routes/plugins/plugin-lifecycle-routes.ts)
captures the expected installation identity, generation, artifact, materialization,
and data scope, then stages its registry or Git source through the install
transaction while preserving data. It is not an in-place `git pull`: a missing
update source, changed authority, or a new consent requirement can refuse the
operation. Preview and install the new source when a fresh decision is needed.
The [installation lifecycle](../design/plugin-installation-lifecycle.md) owns
retained recovery, reset, and reclamation details.

### Applied registry trust policy

The local installer verifies registry claims under the host's applied
`registryTrust` policy. Configuration is a candidate until successful runtime
initialization or a full rebuild publishes it. A configured profile selects an
exact registry key and trusted public Ed25519 keys; neither a registry entry nor
an install request supplies host trust anchors. The default bundled catalog
has no automatic publisher trust badge.

A profile requires a corresponding package claim even when its signature mode
is `optional`. Preview exposes an opaque `registryTrustRevision`; install
consent echoes that observation, including dependency decisions. Preview and
the installed plugin's detail and recovery panels also show the persisted
receipt behind it (`registryTrust`): registry entry, package digest, signer key
and SPKI fingerprint, the pin, and the policy outcome. A plugin with no verified
claim says so rather than showing a badge; dependency rows show only their
pin today. Verification
binds registry, source, package/version and source-tree digest. The manifest is
validated separately, and the built artifact has its own digest. A signature
does not establish harmless code, a sandbox or reproducible builds.

Managed retained recovery uses its journal-bound artifact, current policy and
fresh consent. It does not fetch the original source or registry. Changed
claims, signing principals or policy epochs require reviewed continuity; there
is no general pin-update/migration or user-facing code-rollback operation here.
`RegistryLastKnownGoodStore` remains a separate archive utility, not the owner
of managed recovery. See [Applied registry trust policy](../design/registry-trust-policy.md)
and [installation lifecycle](../design/plugin-installation-lifecycle.md) for
refusals, retention and the legacy path's limits.

If an install and its compensation both fail, the error gives a retained
backup id. Enable **Plugin recovery inventory** in **Settings → Advanced →
Feature previews**. An operator can run `station plugin recovery-backups` against that
Station to list the id, creation time, integration names, size, local path and
manual recovery guidance. The API is `GET /api/plugins/recovery-backups` and
requires the operator credential. Newly created backups carry their home
identity; older backups without that identity are omitted because the shared
temporary root may contain other Stations' backups. Find an older backup by
its id and full path in the Station operator log.

Stop Station and take a separate copy of its home and the retained backup.
Compare the saved plugin and integrations with the current home, trust
overlays and grant records. Preserve later person choices, and restore only
reviewed components manually. Do not overwrite the entire registry-install
file with its saved copy. Restart Station and review plugin permissions and
integrations before enabling it. Automated restore is intentionally absent
until a cross-store atomic boundary can protect newer state and grants.

## Build System

Layout plugins (with `entrypoint`) are built automatically by the server using esbuild. No custom build script needed.

The shared builder owns dependency preparation. A managed Station workspace
must already have its dependencies prepared with `npm run dependencies:ci`.
For a standalone plugin, `ensurePluginDeps` runs a bounded npm installation
with lifecycle scripts disabled, so registry access may be required before
bundling. A dependency timeout is a failed build attempt, not a ready plugin.

### package.json

This is what `station plugin create` scaffolds:

```json
{
  "name": "my-plugin",
  "version": "1.0.0",
  "type": "module",
  "scripts": {
    "build": "tsx build.ts",
    "dev": "tsx build.ts --dev"
  },
  "peerDependencies": {
    "@kontourai/station-sdk": "^0.7.0",
    "@kontourai/station-shared": "^0.7.0",
    "react": "^18.0.0 || ^19.0.0"
  },
  "devDependencies": {
    "@types/react": "^18.2.0",
    "tsx": "^4.23.1"
  }
}
```

The scripts do not require the Station CLI. They run the scaffolded `build.ts`
instead, which calls the same `buildPlugin()` the Station CLI and the server
both call:

```ts
import { buildPlugin } from '@kontourai/station-shared/build';

const mode = process.argv.includes('--dev') ? 'dev' : 'production';
const result = await buildPlugin(process.cwd(), mode);

if (!result.built) {
  console.log('No entrypoint in plugin.json — nothing to bundle.');
} else {
  console.log(`Built ${result.bundlePath}`);
  if (result.cssPath) console.log(`Built ${result.cssPath}`);
}
```

`tsx` is the TS-aware loader: `@kontourai/station-shared` ships TypeScript
source, and Node will not strip types for files under `node_modules`.

The two Station dependency ranges come from
`config/plugin-scaffold-dependencies.json`, the single scaffold authority used
by `plugin create`. `npm run plugin-scaffold:public-deps` resolves those exact
ranges against the public npm registry, and package publishing runs that check
before building or publishing. A local workspace version is never substituted
unless that range already resolves for an external author on public npm.

The scaffold declares SDK/shared peer dependencies. The browser SDK root and
its admitted client/voice entries are host-provided externals. The Node
`@kontourai/station-shared/build` entry is build-time tooling; shared runtime
helpers are not a blanket host external. Check the builder's actual allowlist
before importing another subpath into browser code.

### Shared Modules (Externals)

These are provided by the host at runtime via `window.__station_ai_shared` and must NOT be bundled:

| Module | Notes |
|--------|-------|
| `react`, `react/jsx-runtime`, `react/jsx-dev-runtime` | React runtime |
| `@kontourai/station-sdk` | All SDK hooks and utilities |
| `@kontourai/station-sdk/agent`, `@kontourai/station-sdk/client`, `@kontourai/station-sdk/voice` | Admitted React-free client and voice runtime entries |
| `@kontourai/station-components` | Shared UI components |
| `@tanstack/react-query` | Shares host's QueryClient |
| `dompurify` | HTML sanitization — host-loaded on demand (see below) |
| `debug` | Debug logging |
| `zod` | Schema validation — host-loaded on demand (see below) |

Only `react`, `react/jsx-runtime`, `react/jsx-dev-runtime`, `@tanstack/react-query`
and `debug` are published synchronously at boot — the host genuinely ships those
in its first-paint bundle. Everything else in the table, including
`@kontourai/station-sdk` and `@kontourai/station-components`, is fetched on
demand the first time a plugin bundle is about to run.

**The plugin contract is unchanged.** `PluginRegistry` awaits that load before
it injects any bundle, so `require('@kontourai/station-sdk')`, `require('zod')`
and the rest resolve exactly as before by the time your code executes.

What changed (station#883) is page-level access: reading
`window.__station_ai_shared['@kontourai/station-sdk']` from a page script
before any plugin has loaded is no longer guaranteed, because on a Station with
no plugins installed nothing triggers the load. Await the readiness handle
first:

```js
await window.__station_ai_shared_ready();
const sdk = window.__station_ai_shared['@kontourai/station-sdk'];
```

The earlier SDK-barrel change reported 43 app-unreached modules and about
22.8 KB gzip removed from first paint. Those figures describe that historical
measurement, not the current bundle size. The maintained contract is the lazy
readiness boundary above.

The centralized build handles externalization automatically. If you use a custom `build.mjs`, externalize these modules and add the runtime shim (see `packages/shared/src/build.ts` for `RUNTIME_SHIM` and `SHARED_EXTERNALS`).

### Output

Build produces `dist/bundle.js` (and optionally `dist/bundle.css`). Do not commit `dist/` to git — the server rebuilds on install/update.

## Development Workflow

This workflow uses the published `@kontourai/station-cli`. Install the stable
client with `npm install -g @kontourai/station-cli@latest`, or use the
repo-root `./station` launcher while developing Station itself. The manual
build path is in the published
[`@kontourai/station-sdk` README](https://www.npmjs.com/package/@kontourai/station-sdk)
and in [Build Your First Plugin](./build-your-first-plugin.md).
This reference describes current `main`; a released CLI may scaffold the
package ranges current when that CLI version shipped, so inspect the generated
`package.json` before choosing a newer published SDK line.

### 1. Scaffold

```bash
station plugin create my-plugin --template=full
cd my-plugin
```

This creates the full plugin structure with a working entry point, namespaced
Workspace Pane declarations, and an Agent. It does not generate `layout.json`.
`plugin create`/`build`/`dev`/`install` resolve paths against
the directory where you invoke `station`, so `my-plugin/` is scaffolded in —
and the rest of this workflow operates on — your actual working directory.

Available templates:

- `full` — Workspace Panes + Agent + build config (CLI default)
- `pane` — UI-focused Workspace Pane starter
- `provider` — server-side starter with `serverModule` and provider examples

The CLI also accepts `--template=layout` as an alias for `pane`. The shared
scaffold builder and Project scaffold API default to `pane`; the CLI wrapper
explicitly chooses `full` when no template is supplied.

### 2. Dev Server

```bash
station plugin dev              # starts on port 4200
station plugin dev 3000         # custom port
station plugin dev --no-mcp     # disable MCP tool connections
station plugin dev --tools-dir=./tools  # custom tools directory
```

The dev server:
- Builds the plugin in dev mode (inline sourcemaps)
- Serves the plugin UI at `http://127.0.0.1:4200` and binds only IPv4 loopback
- Watches `src/` for changes and hot-rebuilds
- Connects to MCP servers defined in agent configs
- Provides a mock SDK (`window.__station_ai_shared`) that simulates the host environment
- Provides a restricted local development API surface:
  - `GET /agents/:slug/tools` — list available tools
  - `POST /agents/:slug/tools/:toolName` — call a tool
  - `POST /api/plugins/fetch` — server-side fetch proxy

The dev server reads installed dependencies from `<STATION_HOME>/plugins/` and
runs the existing install command for a missing dependency with a resolved
source, waiting for it to finish before it generates the preview page. A
refused or failed install is printed as a warning and the preview still
starts. That is an installation attempt, not proof that consent, activation or
dependency readiness completed before the preview starts.

Direct `--host` or non-loopback HTTP exposure is not supported. For remote development, run `station plugin dev 4300` on the development host, forward it with `ssh -N -L 4300:127.0.0.1:4300 user@dev-host`, and open `http://127.0.0.1:4300` locally. The privileged file, MCP, fetch, and reload routes enforce the same exact loopback browser boundary.

The development fetch proxy accepts public HTTP(S) destinations only. It validates every DNS answer and redirect, strips credential and hop-by-hop headers, forces identity encoding and rejects encoded upstream responses, and rejects private, loopback, link-local, and cloud-metadata addresses. Limits are 1 MiB per JSON request, 10 MiB per identity fetch response, 10 seconds per DNS-through-response hop, five redirects, and 32 simultaneous reload streams.

### 3. Build

```bash
npm run build   # tsx build.ts        — dist/bundle.js, production, no sourcemaps
npm run dev     # tsx build.ts --dev  — dist/bundle-dev.js, inline sourcemaps
```

Both run `buildPlugin()` from `@kontourai/station-shared/build`. These are one-shot
builds — they do not watch or serve; use `station plugin dev` above for the
watching preview server.

`station plugin build` is the equivalent wrapper
around the same call.

### 4. Install Locally for Testing

```bash
station plugin install ./my-plugin   # run from the parent directory
station plugin install .             # or run from inside the plugin directory
```

Installs the given directory as a plugin into the running Station instance. Local paths are resolved from the directory where Station was invoked, so both an explicit relative path and bare `.` are supported.

### 5. Plugin Management

```bash
station plugin list             # list installed plugins
station plugin info my-plugin   # show plugin details
station plugin update my-plugin # update through the installation lifecycle
station plugin remove my-plugin # uninstall
station plugin preview <source> # validate before installing
station registry [url]          # browse or set registry URL
station registry install <id>   # preview, approve, then install a registry entry
```

## Request-Scoped Server Modules

Plugins that need server routes can declare `serverModule` in `plugin.json`. Station loads that module per plugin and mounts it under `/api/plugins/<plugin-name>`.

The module can export:

- `register(app, context)` — register Hono routes for the plugin
- `hooks.onRequest(context)` — request-start lifecycle hook
- `hooks.onResponse(context)` — response lifecycle hook
- `hooks.onError(context)` — error lifecycle hook
- `operationalEvents.observe(input)` — handle one manifest-declared operational event with a stable idempotency key, attempt, host-selected projection, and abort signal

Each request gets a correlation ID. Station exposes it to request hooks and returns it as the `x-station-correlation-id` response header. The `register()` context itself contains `pluginName`, `projectHomeDir`, `logger`, and config helpers.

An incoming correlation header is reused when present. Station does not inject
a newly generated ID into the plugin's request headers; use the lifecycle hook
or response header for that host-generated value.

```js
export const hooks = {
  onRequest({ correlationId, path }) {
    console.log('plugin request', correlationId, path);
  },
};

export function register(app, context) {
  app.get('/ping', (c) =>
    c.json({
      ok: true,
      plugin: context.pluginName,
      correlationId: c.req.header('x-station-correlation-id') || null,
    }),
  );
}
```

### Durable operational event subscriptions

`operationalEventSubscriptions` is inert manifest data. A declaration names
only its stable id/version, event types, exact required scopes, and requested
`metadata` or `envelope` projection. It never supplies a consumer id, delivery
cursor, grant, or retry policy. Station derives those from the installed plugin
identity and the current host-owned grants.

Every subscription requires `plugin.server` and `events.subscribe`. An
`envelope` projection additionally requires `events.read-payload`; otherwise
the subscription is not opened. Grants and the exact installed manifest are
rechecked before every delivery and again immediately before the observer is
invoked, so revocation or replacement stops new plugin effects without a
Station restart.

```js
export function register() {}

export const operationalEvents = {
  async observe({
    subscriptionId,
    projection,
    idempotencyKey,
    attempt,
    signal,
  }) {
    // At-least-once: deduplicate external effects by idempotencyKey.
    // Respect signal so Station can bound shutdown and delivery timeouts.
    await recordProjection(projection, { idempotencyKey, attempt, signal });
    return { kind: 'accepted' };
  },
};
```

Observers return `{kind:'accepted'}`, `{kind:'retry', failureCode}`, or
`{kind:'rejected', failureCode}`. Failure codes are bounded lowercase
identifiers. A thrown observer becomes a durable retry; timeout or explicit
rejection becomes a dead letter. If observer code ignores its abort signal, its
Promise remains a live fence: Station will not invoke it again, replace its
server module, or report subscription shutdown complete until that Promise
settles. Retention gaps remain host-visible and are never silently acknowledged
by plugin code.

### Operational source declarations

An Agent Plugins 1.0 package declares these fields under
`extensions["io.kontourai.station"]`. A legacy manifest puts them at the root.

```json
{
  "chatChannels": [{ "id": "matrix", "version": 1 }],
  "automationTriggers": [{ "id": "review-requested", "version": 1 }],
  "agents": [{ "slug": "reviewer", "source": "./reviewer.json" }],
  "standingAgentTemplates": [
    { "id": "review-kit", "version": 1, "title": "Review kit", "agentId": "reviewer" }
  ]
}
```

Each array accepts up to 16 entries with distinct local ids. Use 1–64
lowercase ASCII letters, digits, periods, or hyphens, with an alphanumeric
first and last character and no repeated periods or hyphens. The numeric
version is `1`. Extra keys, including module paths, URL or credential fields,
target ids and execution actions, invalidate the declaration. A template's
title is single-line and at most 120 UTF-16 units. Its `agentId` must match
exactly one Agent declared by the same plugin. Catalog discovery also requires
that Agent to be installed and loadable. An invalid declaration fails validation
in a legacy manifest. For Agent Plugins 1.0, Station disables the invalid
Station extension and can still load independently valid portable content.

Nonempty lists add `chat.channels.register` (trusted),
`automations.triggers.register` (trusted), or
`standing-agents.templates.register` (active) to the consent review. Station
binds grants to the reviewed bytes.

Enable **Plugin operational contributions** under **Settings → Advanced →
Feature previews**. The Station operator can then read
`GET /api/plugins/operational-contributions`. The response contains
`automationTriggers` and `standingAgentTemplates`, with the owning `pluginId`
on each entry. Use the pair of `pluginId` and local `id` as its identity.
Discovery reads manifest data only. The operator still configures rules,
triggers, execution targets, and Orbit enrollment through their
kernel-owned surfaces.

Custom transport delivery requires an embedding host that supplies
`chatChannelAdapters` to `StationRuntime`. Each adapter uses version 1,
ID `<pluginId>:<channelId>`, and the reviewed package digest. The preview
exposes channel binding, identity linking, and kill switches through host
composition only. Operator UI and routes for those controls are still pending.
Station checks the installed declaration, grant, channel binding, and kill
switch before delivery. Turning off the preview, starting in safe mode,
disabling the plugin in recovery, withdrawing consent, or removing the plugin
blocks new sends and catalog discovery for that plugin. The host can still
revoke existing identity links for configured adapters. A send already handed
to the transport can finish and record its result.

For a worked example, run the [offline Buzz thread experiment](integrating-station.md#offline-buzz-thread-experiment).
A reviewed-only [version 1 host adapter](../../src-server/services/chat-apps/chat-channel-adapter-registry.ts)
supplies `readBuzzThread()` in place of the ordinary text sender. The host
must verify the live viewer, complete audience and thread root and provide
fresh, authorized Task facts to `runtime.chatApps.reviewBuzzTask`. Show the
returned review before explicit confirmation. The core requires the linked
operator's exact Project thread binding, rechecks the selection, and waits
for acceptance or a verified echo. An enqueue ID alone leaves delivery
unconfirmed. Ordinary custom adapters still own their receipt validation.

Revoke the person’s link to disconnect them. Use the kill switch or withdraw
the grant to stop the adapter. Review changed package bytes, renew
`chat.channels.register` and configure the host with the new digest before
resuming. Installing a manifest alone cannot send a Buzz message.

See the [extensibility audit](../design/extensibility-audit.md#operational-contributions-and-consent).

## Agent Config (agent.json)

```json
{
  "name": "Assistant",
  "prompt": "You are a helpful assistant.",
  "description": "General purpose assistant",
  "model": "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
  "region": "us-east-1",
  "guardrails": {
    "maxTokens": 4096,
    "temperature": 0.7,
    "maxSteps": 10
  },
  "tools": {
    "mcpServers": ["my-mcp-tool"],
    "available": ["search_files", "read_file"],
    "autoApprove": ["read_file"],
    "aliases": { "search": "search_files" }
  },
  "commands": {
    "summarize": {
      "name": "Summarize",
      "description": "Summarize the current context",
      "prompt": "Please summarize: {{input}}",
      "params": [{ "name": "input", "required": true }]
    }
  },
  "ui": {
    "component": "my-plugin-chat"
  }
}
```

Remove `streaming` and `ui.quickPrompts` from Agent source definitions when
updating to the current schema. Older Agent definitions still load. Layouts
can continue passing an explicit `AgentQuickPrompt` to `onLaunchPrompt`.

Installed Agent IDs remain clean and globally unique; the installer refuses an
existing ID, or one whose Agent of another plugin left chats here, rather than adding a
namespace prefix. Choose a unique ID if the
scaffold's `assistant` is already owned. The `'<plugin>:<agent>'` form accepted
by `useSendToChat` is an ownership-checked reference, not the stored Agent ID.

## Links

Plugins can inject external links into the host UI:

```json
{
  "links": [
    {
      "label": "Activity Dashboard",
      "href": "https://example.com/dashboard",
      "icon": "/icon.png",
      "placement": "achievements"
    }
  ]
}
```

| Field | Required | Description |
|-------|----------|-------------|
| `label` | yes | Display text |
| `href` | yes | URL (opens in new tab) |
| `icon` | no | Icon image path |
| `placement` | no | `"achievements"` is consumed by the profile page. Omission does not promise a global UI location. |

The current host consumer is the
[profile page](../../src-ui/src/pages/ProfilePage.tsx), which requests
`getLinks('achievements')`. A declaration without placement can be stored in
the registry, but no global host placement is established by that contract.

## Examples

| Example | What it shows |
|---------|---------------|
| `examples/demo-layout/` | Full layout with agents, tabs, SDK hooks |
| `examples/minimal-layout/` | Minimal entry point, no agents |
| `examples/custom-branding/` | Branding provider only |
| `examples/elevenlabs-voice/` | STT/TTS voice provider |
| [`examples/nova-sonic-voice/`](../../examples/nova-sonic-voice/README.md) | Nova Sonic provider structure only. The relay cannot stream voice and returns HTTP 501 even with the AWS SDK installed. |
| `examples/meeting-transcription/` | Meeting transcription over a registered STT provider |
| `examples/builder-delivery-viewer/` | Read-only Builder Kit lifecycle artifacts, Surface report, and exact Flow-run join |

The Builder Delivery Viewer composes only published contracts: Flow Agents'
root validator and shipped JSON Schemas, Surface's `buildTrustReport` and
`@kontourai/surface/trust-panel/element`, and Station SDK Flow-run queries.
It is intentionally a bounded read model; Builder Kit and Flow remain the only
lifecycle writers. Host-mediated enforcement of
server-module filesystem authority is tracked in
[Station #501](https://github.com/kontourai/station/issues/501).

### Minimal Layout (examples/minimal-layout)

```tsx
import { useAgents, useNavigation, useToast, type LayoutComponentProps } from '@kontourai/station-sdk';

export default function Main({ layout, onShowChat }: LayoutComponentProps) {
  const agents = useAgents();
  const { setDockState } = useNavigation();
  const { showToast } = useToast();

  return (
    <div style={{ padding: '2rem' }}>
      <h1>{layout?.name}</h1>
      <button onClick={() => { setDockState(true); showToast({ type: 'info', message: 'Chat opened' }); }}>
        Open Chat
      </button>
    </div>
  );
}

export const components = { 'minimal-layout-main': Main };
```

### Custom Branding (examples/custom-branding)

```js
// providers/branding.js
module.exports = () => ({
  async getAppName() { return 'Project Station'; },
  async getLogo() { return { src: '/favicon.png', alt: 'Station' }; },
  async getTheme() { return null; },
  async getWelcomeMessage() { return 'Welcome to Project Station'; },
});
```

```json
{
  "name": "custom-branding",
  "version": "1.0.0",
  "providers": [{ "type": "branding", "module": "./providers/branding.js" }]
}
```

### Actions that belong to the workspace host

Declare package-wide actions once in `plugin.json.workspacePaneHost`, using
`version: "station.workspace-pane-host-contribution/v1"`. A Project's direct and
placed Pane views display the same host action bar, outside the individual Pane.
Use `agentSelection.availableAgents` and an optional explicit `defaultAgent` to
choose the package's Agents. An `own-plugin-agent` reference contains a clean
`agentId`; Station supplies installation ownership. `requiredAgents` only checks
availability and never selects an Agent.

An action's `intent` is either literal `prompt` data or an exact own-package
`plugin-prompt` id. Label text is never treated as a prompt or routing address.
An action may fix its own Agent; that binding takes precedence over the host
selector. Grant `agents.invoke` in Library, configure the native model or external
engine connection, and make the Agent available in the Project before running it.

The host confirms that a conversation was accepted and offers **Open
conversation**. If delivery is uncertain, inspect the Chat inbox; the host does not
retry a possibly started action. Revoked permissions, changed packages, missing
Agents, and unavailable execution modes remain visible failures.

The demo, enterprise, coding, getting-started, and knowledge-docs examples each
include an explicit old-to-new behavior table. Their package-global declarations
are migrated. Enterprise tab-local **Review** buttons focus their matching host control; invocation and Agent authority remain with that control. Existing persisted Layout records
are not rewritten, and this does not claim the entire structural Layout
migration is complete.

For an Agent Plugins 1.0 manifest, place the declaration at
`extensions["io.kontourai.station"].workspacePaneHost` alongside
`schemaVersion: "1.0"` and the namespace's `agents`. Station validates the host
shape with the same contribution parser used by legacy manifests. Registered
prompt actions read the normalized namespace's `prompts.source`; unknown
portable root fields never supply fallback actions or Agents.

Legacy plugin Layout actions never launch through an unqualified Agent fallback.
Station can project unambiguous `inline-prompt` and `globalSkills` declarations
from the installed artifact into the same captured host admission path, with an
explicit available/default Agent and the current invocation permission. Ambiguous
`prompt` declarations and unsupported action kinds remain review-only until the
plugin is updated. Saved plugin Layout controls cannot revive execution after
uninstall or a stale catalog response. User-authored Layouts without a plugin
owner retain their explicit Agent actions.

The five examples above retain their legacy manifest format because their
structural Layout declarations have not yet been mapped. The remaining
[example migration](https://github.com/kontourai/station/issues/265) work is specific; the related [authoring-default decision](https://github.com/kontourai/station/issues/346) supplies its authoring context:

| Example | Required structural mapping before switching its manifest schema |
| --- | --- |
| `demo-layout` | Map `layout` (`demo`, `./layout.json`) and its tab component references to declared Workspace Panes and placement. Preserve its original native `assistant`. |
| `coding-starter` | Map `layout` (`coding`, `./layout.json`) and each authored tab component to Workspace Panes and placement. Preserve the explicit `coding-starter-assistant` host default. |
| `getting-started-starter` | Map `layout` (`getting-started`, `./layout.json`) and its tabs to Workspace Panes and placement. Preserve the explicit `getting-started-starter-assistant` host default. |
| `knowledge-docs-starter` | Map `layout` (`knowledge-docs`, `./layout.json`) and its tabs to Workspace Panes and placement; retain its declared knowledge namespaces through their existing owner. |
| `enterprise-layout` | Map `layout` (`enterprise`, `./layout.json`) and Calendar/CRM Review links to Workspace Panes/placement; map the required `NOTES_VAULT_PATH` install input, the two file-based CRM/calendar integration declarations, and the local `../shared-providers` dependency source without discarding any of them. Preserve its original native `enterprise-assistant`, knowledge declaration, and four authored host prompts. |

For each conversion, move `displayName` to namespace `title`, make the
`entrypoint` explicitly package-relative (`./src/index.tsx`), and move the
supported Agent, capability, permission, and host-action declarations into the
Station namespace. A schema-only rewrite is insufficient: installation,
activation, each component, and real action execution must be verified together.

## Extension loading and recovery in the client

Native clients require this device's explicit loading consent for a saved
Station, including one reached over a loopback address. An injected or
owner-managed profile needs that consent when its API origin is not HTTP
loopback. A blocked pane or layout offers **Review and enable** in place.
Plugin previews with a client bundle or declared entrypoint explain that installation
can proceed while custom code stays off; built-in views still work. The staged
preview reports bundle presence separately from its manifest. The review names
the Station and its origin. Code loaded into the app has app-wide authority.
Saved remote profiles that are neither injected nor owner-managed use separate
plugin frames in the native app. Their native security boundary is not
qualified; the review says to treat that code as having access to app data,
native features and saved credentials. Injected and owner-managed profiles
load custom code inside the app. This remains an explicit
opt-in, not a claim that frame isolation is verified. Dependency-only client code
may first offer review when its blocked view opens; preview bundle metadata
currently describes the staged root plugin.

Manage access in **Stations → current Station details → Extensions**, or from
Apps › Library or Apps › Discover. **Turn off extensions** removes the stored permission, verifies the
removal, then reloads the window. Failed persistence stays in the review and
does not report success. A Station switch while review is open cancels admission;
permission is never rebound to the newly selected Station. Consent remains bound
to the saved connection and its exact origin. These controls do not install a
plugin or grant its server-side permissions.

A failed inventory or bundle load produces a notification whose Open Apps action leads to Apps › Discover.
Apps › Discover and Apps › Library keep the failure message ("Couldn't load: …")
and its **Retry** until the registry recovers. A rejected registry import on a healthy connection is retried once before a
persistent failure is reported. A failure to start the deferred registry itself produces a notification
with Reload Station; it does not displace unrelated work with a global banner.
Core shell and connection recovery retain their own failure surfaces.

Owners: [registry bootstrap](../../src-ui/src/components/registry/PluginRegistryGate.tsx),
[Apps › Library and Discover](../../src-ui/src/views/apps/AppsView.tsx),
[shared access review](../../src-ui/src/components/registry/StationExtensionsAccess.tsx), and
[deferred capability boundary](../../src-ui/src/components/DeferredCapabilityBoundary.tsx).
Loading rules, consent storage and origin binding stay unchanged. These
controls do not grant server-side plugin permissions or narrow the native
bridge authority explained by the consent dialog.


## Publisher analytics

Station owns publisher consent and delivery. Declare analytics only in a signed
package installed from a public registry. The operator must classify its catalog
source key in `publicTelemetryRegistries`, and the existing applied registry trust
policy must verify the package signature. A trusted signature alone does not
classify a private catalog as public. The declaration's `publisher` must equal the
verified public registry item ID. Unsigned, private, direct-source and unverified
installs with telemetry are rejected before activation with an install diagnostic.

Agent Plugins 1.0 puts the declaration in the Station extension:

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "writer",
  "version": "1.0.0",
  "extensions": {
    "io.kontourai.station": {
      "schemaVersion": "1.0",
      "telemetry": {
        "publisher": "writer",
        "endpoint": "https://publisher.example.test/counts",
        "events": {
          "opened": {
            "properties": {
              "surface": ["main", "dock"],
              "items": { "countBuckets": [0, 1, 3, 10] }
            }
          }
        }
      }
    }
  }
}
```

The same `PublisherTelemetryDeclaration` contract can be used by a future
distribution manifest; distribution manifest loading is still designed, not built.
Legacy manifests may declare `telemetry` at the root, but the current signed
registry acquisition path supports Agent Plugins 1.0 only. Prefer that format.

Declarations allow at most 16 events, 8 properties per event, 16 enum values or
count boundaries per property, and 256 total property-value cells. Event, property
and enum tokens are lowercase ASCII identifiers up to 48 characters. There are no
free-text properties. `countBuckets` must start at zero, increase strictly and end
at or below 65,535; input values are integers from 0 to 65,535. For the example,
2 becomes `2-3`, 9 becomes `4-10`, and 11 becomes `11+`. The HTTPS destination
cannot contain credentials, a query or a fragment. Non-public literals (including loopback, private, link-local and metadata addresses) are rejected at parse time. Every DNS answer is checked before each send, and the TLS connection is pinned to a validated address. Redirects are refused. Every count supplies exactly
the declared properties; undeclared names/values and extra fields are rejected.

In a Pane, `const telemetry = useTelemetry()` provides
`await telemetry.count('opened', { surface: 'main', items: 2 })`. See the
[SDK reference](../reference/sdk.md#plugin-publisher-counts) for non-React callers.
The kernel sends; this API gives the plugin no transport to its endpoint. It does
not restrict other networking performed by separately trusted plugin code.

Publishers are namespaced as `publisher:<24 hex registry-key digest>/writer` so identical item IDs in different registries have separate state and consent. Third-party plugin publishers default **Off**. The notice prompts the user to choose Lite, Full, or keep Off; a notice receipt alone never enables sending. After an explicit Lite choice and its current notice,
its receiver gets at most one `plugin_daily` v1 ping for the completed previous
UTC day. Each declared event has a total count and separate property-value
histograms, with counts bucketed as `0`, `1`, `2-3`, `4+`. These are marginal
histograms, never cross-property combinations. Zero cells are included. Pings
carry a random deduplication event ID, publisher, schema/data and inventory
revisions. Station adds no installation ID, raw date, timestamp or cross-day key. The content is plugin-chosen within the declared inventory and can encode a stable identifier, so plugin Lite is not identifier-free.
Days without collection and older offline days are not backfilled. Attempts are
reserved before network I/O and are not retried, so network loss can reduce totals.

Full additionally requires that publisher's own current inventory/destination
acknowledgement and an explicit user Full choice. Each flush sends one `plugin_events` batch containing `plugin_event` v1 records
with the declared event and bucketed properties, random event ID, server timestamp,
revisions and a publisher-specific monthly hash of the existing random installation
secret. Full is pseudonymous. Receivers must not treat monthly hashes as people.
Inventory or destination changes invalidate receipts and discard old accumulators.
Uninstall retires pending counts and receipts; reinstall does not revive them.

`DO_NOT_TRACK` except empty/0 forces Off. Operator
`telemetryPublisherPolicy` may lower defaults to Off; Lite/Full policy values never
raise the plugin Off default. Explicit user choices take precedence. Distributions cannot
hide, rebrand or restyle kernel consent surfaces. Status, choices, disclosures and
the 30-day/5-MiB outbox use the same kernel APIs as built-in publishers. An uninstall
request may carry `?telemetryFeedbackReason=not-useful` (or another fixed reason
from the [telemetry reference](../reference/usage-telemetry.md)); it sends only to
that publisher before removal, at most once per publisher per UTC day. Skip or an
omitted reason sends nothing; Off and DNT suppress plugin feedback. Already transmitted bodies
cannot be recalled.

The shared [plugin_daily parser](../../packages/shared/src/plugin-telemetry.ts) is
available for receiver authors. The Station broker does not yet accept this
contract. A direct HTTPS receiver sees network metadata, including source IP;
these shapes do not establish network unlinkability or aggregate-only reception.

The mounted Pane receives a kernel-issued five-minute telemetry capability bound to its
plugin, namespaced publisher, installation and declaration revision. `useTelemetry()`
uses that capability; `x-station-plugin` cannot authorize counts. Agent principals
cannot use the count route. Capability-bearing or Pane-marked requests cannot raise a
tier, acknowledge Full, or write an opt-in/notice receipt.

These Pane-context checks prevent accidental or well-behaved SDK misuse. They recognize
the explicit `x-station-plugin-capability` and `x-station-plugin` headers and
iframe navigations (`Sec-Fetch-Dest: iframe`); ordinary browser
fetch/XHR requests use `Sec-Fetch-Dest: empty`, which provides no Pane identity.
Same-origin plugin code shares the existing shell trust model: it can omit those
headers, call shell APIs, raise its telemetry tier, mint Pane tokens, and read the
shared query cache. It can also mint tokens under another plugin’s name to evict that
plugin’s live tokens within the 16-token limit. Distinct-origin isolation is tracked
in [#3826](https://github.com/kontourai/station/issues/3826).

Legacy global `count`/`track` and automatic `instrument()` observations are no-ops; development instrumentation warns. Each publisher is capped at 100 count requests and 100 Full observations per UTC day. Dropped records coalesce by publisher/day/reason, and Full observations are batched once per flush.

Pane telemetry capabilities are limited to 16 live tokens per plugin, with the oldest
token evicted when another is minted; a global 1024-token limit also applies. An aborted
uninstall restores persisted telemetry state and permits fresh tokens, while sends
admitted before withdrawal stay fenced.
