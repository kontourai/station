# MCP Apps in Station

> **Reading status: current host design with staged custody history.**
> [MCPService](../../src-server/services/plugins/mcp-service.ts), the
> [browser frame](../../src-ui/src/components/mcp-ui/MCPToolUIFrame.tsx), and
> [tool-call route](../../src-server/routes/agents/tools.ts) own the live path.
> The local custody and package-admission sections describe different layers;
> neither SDK cleanup nor passing host tests proves remote effects stopped.
> The verification list names evidence areas; it is not a new browser,
> native-device, or external-server qualification.

> Status: native host support is on by default behind the `mcpUiHost` setting.
> Station targets MCP core `2026-07-28` and the independently versioned MCP Apps
> extension `2026-01-26`.

## The user model

People install one MCP integration. Station owns its connection and makes the
integration's tools available to agents and, when declared, its interactive UI
available in the workspace.

There is no protocol-version or UI-dialect selector:

- Station negotiates the newest MCP core protocol first and falls back for
  deployed legacy servers.
- Station prefers current MCP Apps metadata and accepts the older flat resource
  pointer as input compatibility.
- Security policy comes only from resource metadata; Station ignores misplaced
  tool-level `csp` and `permissions`.
- Apps without UI metadata remain ordinary MCP tools.

This compatibility belongs at the external protocol boundary. Station's
internal configuration uses only the canonical `stdio`, `sse`, and
`streamable-http` transport names.

## Connection ownership

`@kontourai/station-shared/mcp` owns the official MCP v2 client and preserves the
raw catalog, resource content, structured tool results, negotiated protocol
version, and server capabilities.

For the default framework, the live Station-owned connection is reused for:

- agent tools, adapted into the agent framework only at the final boundary;
- MCP Apps catalog and resource reads; and
- View-initiated resource and tool requests.

When an installed integration is not attached to an active agent, `MCPService`
uses the same adapter for a short-lived connection. The Strands harness keeps
its existing SDK-specific client; its cleanup capability is retained by the
same runtime-local custody owner, not a second integration registry.
Its SDK client is not reused as an Apps protocol client; an Apps request may
therefore hold a separate transient connection under that same custody owner.

### Local handle custody and its limits

Each runtime holds one `MCPLocalConnectionCustody`. Managed loaders, probes,
transient Apps, OAuth continuations, and tenant-native clients reserve a claim
before asynchronous configuration/secret lookup or SDK connection. The full
prepared client/transport handle is retained before connect and discovery;
constructor partial failure also leaves any already-created transport owned.
Tenant-native publication pools are qualified by the runtime owner.

Reset and explicit integration replacement synchronously fence old claims.
Reset reports `localCleanup` with `scope: local-sdk-handles`, a retained count,
and `settled`, `pending`, or `failed`; maps are cleared only after settlement.
The internal `inspectLocalConnections()` observation contains phases/counts,
not integration names, argv, endpoints, credentials, or underlying errors.
Pending cleanup is joined across retries. A rejected cleanup can be retried
only after that exact attempt settles. Late connection/discovery cannot publish
or make an old facade usable again; a final close follows actual late work.
An unresolved retired claim blocks new admission for that integration.
Other integration identities remain usable during an integration-specific
mutation. The owner bounds retained claims (256 by default) and caller cleanup
waits (one second by default), not the lifetime of the retained cleanup promise.
The runtime injects the same local mutation callback into the existing secret
binding service; binding configuration writes wait for the affected local
handles before committing, without changing the binding grant authority.

OAuth consent is an explicit full-handle handoff: an initial authorization
response does not close the transport needed by `finishAuth`. Exchange remains
under custody, and replacement cannot commit while its old local work remains
outstanding. Stale callbacks cannot return an authorized current projection.
The claim retains the whole completion scope, including bound-state reads and
state removal before SDK `finishAuth`. A closed SDK handle is not sufficient
to prune a pending credential operation. Cleanup runs outside the owned scope
to avoid waiting on itself; local inspection counts these retained operations.

Connected accounts (#3279) keep these custody rules and add one binding. For an
integration with `credentialOwnership: {owner: "principal"}`, a consent flow is
keyed by the principal who started it, and its provider writes only that
person's credential bucket in a separate principal credential document. A
callback from another principal finds only its own flow, so it cannot complete
or write tokens for someone else's. Such a flow never changes the integration's
shared `probe.authorization`. MCP Apps requests carry no turn principal, so they
are refused for these integrations rather than borrowing a shared credential.

This local custody layer originated as the first tranche of #1409. SDK close fulfillment does **not**
prove that a stdio process, SDK-internal negotiation child, descendant process,
or remote effect has drained. This owner is neither a shared-home lease nor a
package/installation-generation retirement authority. External file edits and
another runtime are not made atomic by its JavaScript fences. The
[installation lifecycle](plugin-installation-lifecycle.md) now composes managed
package admission and retains old code/data on update or withdrawal. It does
not turn local cleanup into permission for physical reclamation.

### Shared package admission evidence (control-plane prerequisite)

`EventStore.createPackageMcpAdmissionJournal()` composes one package-MCP
metadata owner on its already-open home SQLite handle. It opens no second
database and inherits, rather than strengthens, EventStore's filesystem and
durability boundary. The fixed table stores only host installation observations,
incarnations, purpose/owner claims and retirement requests: no integration
definitions, argv, endpoints, credentials or PLUGIN_DATA contents.

An installation-owner event explicitly supplies the previous incarnation and
content digest; recording a replacement mints a fresh incarnation even for
identical bytes. This is a metadata observation, never permission to mutate
package files. Reservation and retirement serialize in a SQLite transaction.
An effect boundary must commit before SDK construction or external invocation;
lost commit acknowledgement returns unavailable and never permits invocation.
Only the exact returned capability that has not crossed/uncertainly attempted
that boundary can release its no-effect reservation. SDK close settlement is
recorded separately and keeps possible effects retained. There is no TTL,
dead-parent cleanup, PID-only takeover, or arbitrary claim deletion API.

Every inspection has `mutationAllowed: false`, including zero claims and a
homogeneous current process population. `compatibility-unproved` remains until
a boot-understood crash-safe barrier exists; possible native/descendant/remote
effects add `external-effect-unproved`. Neither a package-specific mutex nor a
current runtime roster stops a legacy binary from joining after a crash.
The impact read can prove recorded package history, but an absent record is
`unclassified`, not evidence that a package is unrelated or safe to delete.

The [Agent Plugin loader](../../src-server/services/plugins/agent-plugin-loader.ts)
now binds selected package definitions to journal admission, and
[local custody](../../packages/shared/src/mcp-local-custody.ts) crosses the
captured effect boundary before constructing/connecting the SDK handle.
The installation owner withdraws admission while retaining managed code and
data. Legacy plugin lifecycle remains a separate path; this is not universal
physical-retirement coverage. No declaration absence or inert test receipt
authorizes destructive work. Real two-process SQLite tests
prove claim/fence serialization, retained crash debt, incarnation ABA and
unknown-commit refusal, not native containment, remote cancellation or physical
platform compatibility. No home-schema upgrade or operator recovery is run.
In particular, the legacy registry install/uninstall routes still invoke
provider effects and write/delete integration configuration directly. Those
writers belong to the remaining package-retirement work; they are not covered
by this local service-entrypoint guarantee.

Modern servers start with core discovery and automatic negotiation. Existing
servers fall back to the legacy initialize exchange only when the transport
identifies that protocol era. Silence or transport failure remains an outage,
not a legacy signal.

## MCP client feature support

This is the compatibility record for Station as an MCP client (#3284, part of
#3274). Station targets MCP core `2026-07-28` through
`@modelcontextprotocol/client` 2.3.1 and falls back to the 2025-era
`initialize` handshake for deployed legacy servers.

| Feature | Supported subset | Not supported |
| --- | --- | --- |
| Tools | Listing, calls, structured results; MCP Apps metadata | — |
| MCP Apps extension `2026-01-26` | Declared; see the sections below | — |
| Prompts | `prompts/list` and `prompts/get` for servers in an agent's tool view, offered as `/<server>:<prompt>` slash commands with named string arguments ([commands guide](../guides/commands.md)). Inserted content: text, and embedded resources that carry text | Image, audio, blob and resource-link prompt content is refused, not dropped; `prompts/list_changed` is not followed (the list is re-read when the command menu refreshes) |
| Elicitation | Capability `elicitation: { form: {} }`. Form mode only, on both eras: a 2025-era server's `elicitation/create` request and a 2026-07-28 `input_required` result reach the same handler. Rendered for the person the Station-agent turn runs for; accept with content validated against the requested schema, decline, or cancel | URL mode (not declared, so the SDK refuses it); an elicitation is answered only when exactly one request that could elicit is in flight on the connection and it is a Station-agent turn's tool call; with no such call, or with any other such request in flight on the same pooled connection (another tool call, an MCP Apps call, a prompt get or resource read), it is refused with an error rather than shown to someone who may not own it. On the 2026-07-28 era only `tools/call`, `prompts/get` and `resources/read` can elicit, so listings, `ping` and completion do not count; a 2025-era server may elicit during any request, so there every request counts; Strands-engine turns |
| Events | Catalog discovery, cursor polling and a bounded operator SSE reader on Streamable HTTP servers that advertise `io.modelcontextprotocol/events` | Persistent subscriptions and webhook controls in Connections |
| Resources | `ui://` App resource reads only | General listing, reading and subscription (#3284, later slice) |
| Sampling | — | Not declared; a server's sampling request is refused (#3284, later slice) |
| Roots | — | Not declared |

### Elicitation path

A server's form arrives on the connection's `elicitation/create` handler,
which hands it to the one Station turn whose tool call is in flight on that
connection. That turn's elicitation bridge maps the schema into a
`station.input-request/v1` form (`@kontourai/station-shared/mcp-elicitation`,
#3390), refusing any property type or bound it cannot render, and injects the
form into the turn's `/chat` stream. The Station-agent adapter publishes it as
the thread's `request.opened` (payload `inputRequest`), and the
pending-requests strip renders it with the one input-request renderer.
The answer returns through the orchestration `respondToRequest` command,
pinned to the exact opened event; the service validates accepted content
against that form and refuses invalid content with a reason, and the bridge
re-checks it before the server sees it. Nothing is coerced or truncated.

Live and rehydrated approval toasts suppress one-click answers for payloads
with a string `serverId` and an array of `fields`. This small shape check
keeps the full form reader out of the toast path; the event projection and
pending-request cards still validate stored forms with the shared reader.
A payload with that shape that fails the full reader follows ordinary request
presentation without a one-click toast. Answer validation remains on the
server and bridge paths described above.

Truthfulness rules: `accept` only with content the person entered; `decline`
only when they declined. A timeout (one hour, or the server's own request
timeout), a stopped turn, a server cancellation or a stopped session all
return `cancel`. Only Station's one-hour timeout records
`mcp-form-hour-elapsed` on the resolution. The transcript says the form
expired and no answer was sent. A form that cannot be rendered, or a hosted turn with no
bound session, is an error to the server, never a fabricated answer. The
[Agent audience gate](../../src-server/runtime/bootstrap/agent-audience-gate.ts)
now refuses Project member callers' Agent turns and pending-approval answers
until the intersected-scope turn path in #3277 is implemented. See
[Project membership](project-membership.md) for its covered routes and limits.

## App metadata

The preferred tool shape is nested:

```jsonc
{
  "name": "get_weather",
  "_meta": {
    "ui": {
      "resourceUri": "ui://weather/dashboard",
      "visibility": ["model", "app"]
    }
  }
}
```

Station also reads `_meta["ui/resourceUri"]` from existing Apps servers. When
both forms carry string values, the nested value wins.

Visibility is enforced, not merely displayed:

- omitted visibility means both model and app;
- `["model"]` exposes the tool to agents but not an App;
- `["app"]` exposes the tool to Apps but removes it from agent tool catalogs;
- malformed explicit visibility fails closed.

An App may call only an app-visible tool on the same pinned MCP integration.
Station rejects cross-integration calls and model-only tools before execution.
The layout's approval policy remains an additional gate:

- `read-only`: deny App tool calls;
- `require`: route calls through Station's approval inbox;
- `inherit`: require the current host confirmation until agent policy is wired.

The browser host supplies `approvalPolicy` in its request. The route does not
independently recover that value from a stored layout: `read-only` refuses,
`require` waits when the approval registry is wired, and the other path calls
the tool directly. The `inherit` confirmation is a browser-host step. These
rules describe that host composition, not proof that an arbitrary authenticated
API caller obtained an operator decision.

## Resource loading and policy

Station resolves the declared `ui://` URI, reads it through the pinned MCP
connection, and returns byte-capped content. The resource content may declare:

```jsonc
{
  "_meta": {
    "ui": {
      "csp": {
        "connectDomains": ["https://api.weather.example"],
        "resourceDomains": ["https://cdn.weather.example"]
      },
      "permissions": { "geolocation": {} }
    }
  }
}
```

Station ignores tool-level `csp` and `permissions`. Policy construction filters
source strings by secure URL scheme: HTTPS for resource and base-URI
sources, and HTTPS or WSS for connections. It emits restrictive defaults plus
the declared sources. Child-frame sources are refused even when `frameDomains`
is declared. Direct peer/ICE constructors are disabled by the shared bootstrap;
CSP alone does not govern WebRTC. Scheme filtering is not a complete CSP source-expression
validator or proof of effective browser egress containment. Keep that assurance
separate from metadata acceptance. Permissions are limited to the supported
Apps fields.

Station retains a bounded `mcp-ui.dev` embedded-result fallback for deployed
servers that put a `ui://` resource in a tool result instead of declaring it.
That fallback runs only for a layout explicitly pinned `read-only`, because
rendering requires calling the tool with fixed empty arguments.

## Browser isolation

The web host follows the Apps sandbox-proxy lifecycle:

1. Station starts a minimal proxy on a different origin. It uses an ephemeral
   loopback port by default; `MCP_UI_FRAME_PORT` may pin a nonzero port.
   Station offers its origin only to a browser on the Station host (#4821);
   other clients take the fallback below.
2. The Station page embeds that proxy with
   `sandbox="allow-scripts allow-same-origin"`.
3. The proxy sends `ui/notifications/sandbox-proxy-ready`.
4. Station sends `ui/notifications/sandbox-resource-ready` with the raw HTML and
   parsed resource policy.
5. The proxy creates an inner opaque-origin frame with `sandbox="allow-scripts"`
   and injects the resource's deny-by-default CSP.
6. The proxy forwards non-reserved Apps bridge messages between Station and the
   inner View.

The MCP proxy endpoint serves `GET /mcp-ui/proxy`; the same dedicated listener
also serves the fixed `/plugin-host/frame` bootstrap and the separate
[`/html-reply/frame` page-only bridge](../decisions/html-replies.md). None is a
general asset server. HTML replies publish through station-control into their own transcript viewer;
they do not use the MCP Apps tool bridge. The MCP proxy does not
receive the resource URI, read resources,
proxy arbitrary URLs, store credentials, or execute tools.
The outer proxy response applies only a `frame-ancestors` CSP, bound to the
configured Station UI origins. It deliberately applies no resource directives
that could be inherited by its inner `srcdoc`; the resource-specific CSP is
applied inside the inner document.

The two-frame boundary prevents untrusted app code from becoming the proxy
WindowProxy that Station trusts. Messages are also pinned to the expected
window source. The inner frame receives no same-origin access, top-level
navigation, popup or modal permissions. Network restrictions retain the policy
validation limits described above.

If the proxy cannot start, its origin is not distinct from Station, or this
client cannot reach it, the host degrades to an opaque-origin `srcdoc` render. It never grants
`allow-scripts` plus `allow-same-origin` to untrusted content on Station's own
origin.

## Host bridge

Station uses `@modelcontextprotocol/ext-apps` for the Apps JSON-RPC bridge. The
host supports the initialize lifecycle, tool input and result notifications,
size changes, display-mode requests, resource reads, and guarded tool calls.

All App requests cross the same server-side authorization boundary as other
Station actions. The host bridge does not expose its configured provider
credentials or direct MCP transport to the App.

## Transcript previews

Transcript app discovery is optional outside a connected workspace. In
`main.tsx`, `PlatformSessionGate` wraps the app's `QueryClientProvider`;
`LocalUiSessionGate` can render `UnpairedSampleWorkspace` and its real
`MessageContent` before that query provider exists. Without a transcript-app
workspace context, `TranscriptAppTools` issues no catalog request and keeps
ordinary rows and batching. `TranscriptAppWorkspaceProvider` binds the current
API base and authority-scoped query client inside `AuthorityQueryProvider`.
Lazy chat rows consume only that small optional context: they do not read the
Connect barrel or acquire a connection while rendering. Catalog reads use the
SDK client entry. The same hook and element ancestry in both modes preserves
mounted row state when calls complete. In the connected workspace, the existing
catalog and hardened frame path remain authoritative. Local rendering is not
app qualification.

[ToolCallDisplay](../../src-ui/src/components/chat/ToolCallDisplay.tsx) mounts
[TranscriptMCPApp](../../src-ui/src/components/chat/TranscriptMCPApp.tsx) through
its [row](../../src-ui/src/components/chat/ToolCallRow.tsx) beside a
completed, non-error MCP result with a stable tool-call ID. The
[reference reader](../../src-ui/src/components/chat/mcp-app-tool-ref.ts) accepts
canonical `server/tool` or explicit `server`/`originalName` identity, without
guessing from flattened underscores.
It requires an untruncated successful MCP result envelope with a `content` array.
That is only a cheap candidate filter: membership in the server's connected or
shipped in-process UI-tool catalog is mandatory. The browser caches one `GET
/integrations/:serverId/ui-tools` request per server for five minutes, shared by
rows and batching. This is a stale snapshot, not a polling interval: newly declared
Apps can wait until a stale query refetches on mount/focus. Reloading fetches the
current membership. The endpoint reads tool-definition `_meta.ui.resourceUri`
(or its legacy flat spelling); a result pointer alone grants nothing. Unknown,
disconnected or unusable third-party connections return no UI tools without starting a
process. Station Control uses its shipped in-process tool registrations and App
resources, so inventory and Basis previews also work when the default Agent is
bound to Codex and no Station-engine MCP connection exists. This qualifies
frame mounting. The runtime inventory App-read composition now passes through found projections
and pages. The App-read owner still requires current principal, Session and Task
authority, an enabled integration, and a stable bounded projection. This is a
source-wiring observation; saved-result fixtures qualify the rendered inventory
view, not successful production inventory tool execution.

Candidates remain in ordinary batches until membership is confirmed. The
query wrapper keeps the same ancestry while eligibility changes, preserving
row state and the streaming wait clock. Membership discovery uses the same
read-tier device permission as passive resolution and resource reads.

The Codex adapter preserves `mcpToolCall.result` and emits `server/tool` names.
This is a source path, not real-provider qualification. Claude-provider MCP calls
cannot mount: `summarizeClaudeToolResult` stringifies output and their raw
`mcp__` names lack canonical server identity. ACP and managed-engine result
preservation remain unqualified. Explicit provider `server`/`originalName` is
accepted; ambiguous underscore names are never split.

At ingress, EventStore discards incoming `mcpAppResourceUri` claims and stamps
that optional field only for successful content envelopes whose tool definition
is in the already-open or shipped in-process catalog. The synchronous policy read
uses the current bounded definition and applies enabled, disabled-tool and
personal-credential restrictions just like membership. Replaying a terminal
keeps its original stored stamp, including an absent stamp, independently of
current catalog state; changed terminal content is still refused.
A stamped event may retain its full envelope
within the existing 24 KiB bound. Ordinary results, including forged result UI
pointers, keep 84-character previews without waiting for catalog requests.
Older readers ignore the additive field. Pre-stamp history reduced to text stays
ordinary. Larger or provider-truncated results remain ordinary rows.

The frame sends recorded input/result notifications without invoking
`/initial-result` or the embedded-result fallback. Definition-only tools work;
result metadata is not required. Resolution and resource requests carry
`x-station-mcp-transcript: preview`, restricting catalog/read operations to
already-open third-party connections or shipped Station Control resources,
with no compatibility-catalog fallback. A disconnect
between membership and resource fetch cannot launch a replacement server.
Unknown or unavailable resolution adds no card. Rendering revocation deliberately
shows an operator-policy card for a catalog-confirmed App. Unresolved native
occurrences remain quiet; existing native refusal for pane frames is unchanged.
Resource fetching always re-resolves the current declaration and render grant;
no URI supplied by a result is fetched or compared as authority.

Transcript previews advertise no server-tool, server-resource, or open-link
capabilities and refuse unsolicited requests at the handler boundary. They have
no message or model-context handler. The visible unavailable label applies even
while an engine is running. The **Visual reply actions** Feature Preview adds
Station chrome to place eligible occurrences beside Chat or pin them to the
Session or Task Board. Both placements read from the original Session and use
the same read-only bridge.
Transcript chrome has intrinsic height and a non-shrinking status line above
the frame. Once resolution succeeds, resource loading reserves the initial frame
height; Apps size notifications replace it within the existing 160–2,000 pixel
bounds. A static App that reports no height retains the 360 pixel default. The
demo uses the official SDK resize observer. This changes no resource-read timing.
It retains the existing theme and sandbox posture and native-shell refusal.
See the [decision](../decisions/mcp-app-transcript-previews.md).

Remaining slices include integration-generation binding, owning-session
liveness, per-message approval with canonical dispatch, latest bounded
per-app context notes delivered on the next user message, general link
confirmation, fullscreen attention return, and navigation-away termination.
No stored result proves that today's integration serves identical historical
HTML. This slice retains current-catalog resource semantics.

#3136 owns authored visual skill linkage and guided-session behavior, which this
slice does not add. #3284 owns prompts/resources/elicitation/sampling, which
rendering does not qualify. #3274 owns the standards compatibility matrix;
this preview must not be advertised as complete MCP Apps interaction support.

## Threat controls

| Threat | Control |
| --- | --- |
| App reaches Station DOM, cookies, or storage | Different-origin proxy plus an opaque inner frame |
| App impersonates the trusted proxy | Inner frame has a distinct `WindowProxy`; source checks pin messages |
| Network exfiltration | CSP blocks ordinary loads; shared bootstrap disables direct RTC. Nested srcdoc can obtain fresh RTC constructors and send UDP, so this is not complete network isolation. See [the review amendment](../decisions/html-replies.md#review-amendment-network-and-link-boundaries). |
| Camera, microphone, location, or clipboard access | Allow only validated declared permissions |
| Cross-server tool calls | Re-resolve the frame reference and pin `serverId` |
| Model-only tool called by an App | Enforce Apps visibility on the server |
| App requests a write through the host bridge | Apply the configured host approval path; the request policy is not independent proof of consent |
| Arbitrary resource read | Read only the resolved tool's declared URI |
| Huge or hanging content | Byte caps, request timeouts, and render bounds |

## Runtime surface

Tool, integration and configuration routes below are relative to Station's API
base. The proxy route belongs to its separate frame origin.

- `GET /tools/mcp-ui/resolve?ref=...`: resolve a tool and its UI pointer.
- `GET /tools/mcp-ui/resource?ref=...`: read its declared resource.
- `POST /integrations/:server/ui/call`: call an allowed, app-visible tool on the
  pinned integration.
- `GET /mcp-ui/proxy`: serve the isolated sandbox proxy.
- `GET /config/app`: expose the runtime-only `mcpUiFrameOrigin`.

`mcpUiFrameOrigin` is never persisted. `mcpUiHost: false` disables rendering but
does not disable ordinary MCP tools.

## Verification

The acceptance lanes cover:

- modern discovery and legacy server negotiation;
- raw metadata and result preservation;
- nested metadata preference and flat-pointer compatibility;
- model/app visibility and cross-integration denial;
- resource-policy precedence;
- sandbox-proxy lifecycle and different-origin rendering;
- a real Apps SDK handshake and resize;
- hostile View containment; and
- a non-mocked MCP Apps server integration.

## Sources

- [MCP core 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28)
- [MCP Apps extension 2026-01-26](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx)
- [MCP Apps repository](https://github.com/modelcontextprotocol/ext-apps)
