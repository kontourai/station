# Outside-agent OAuth and MCP endpoints (R3/R4a, inert)

R3 of [the reviewed design](../design/outside-agent-mcp.md#11-pr-sized-implementation-slices-and-documentation-owners)
adds an isolated OAuth server composition. The compiled release guard still
returns 404 before runtime admission for the outside-agent API, OAuth and MCP
paths. On the production consent listener, guarded and unknown transaction IDs
are treated as unknown by the existing `GET /consent/:id` and
`POST /consent/:id/decide` handlers. Their ordered navigation, origin and
session checks determine the refusal, with identical bodies and headers for
guarded and unknown IDs. Ordinary and unknown IDs retain their existing
responses, including authenticated 404s for old links after restart. Outside
targets cannot render, verify a transaction cookie or reach a decision. There is no
runtime enable flag or supported operator setup yet. R4a adds an isolated `/mcp`
transport factory; the released runtime does not mount either factory. R6 owns
enabling exposure after the remaining slices and real end-to-end evidence.

The [protocol owner](../../src-server/routes/outside-agent/oauth-routes.ts)
composes the [private store](../../src-server/services/outside-agent/oauth-store.ts)
and the [shared management service](../../src-server/services/outside-agent/management-service.ts).
Host/passkey approval records intent. Only a successful code exchange activates
a grant and selected supersessions; waiting, approval or an unredeemed code
disconnects nothing. Read-only remains the only selection.

The consent store allows 20 pending outside-agent reviews per tenant.
Ordinary consent retains its separate capacity of 100 pending reviews.

The [R4a MCP owner](../../src-server/routes/outside-agent/mcp-routes.ts) serves
only exact GET/POST/DELETE `/mcp` with an outside access bearer, plus narrowly
allowlisted preflight. Anonymous GET receives a 401 metadata challenge before
session handling. It supports `2025-06-18` and `2025-11-25`, JSON/SSE and
session-bound resumption. Unknown methods return JSON-RPC `-32601` at HTTP 200;
uncatalogued calls return `-32602` “Unknown tool” at HTTP 200 without a scope
challenge. Outside artifacts cannot authenticate the internal,
engine-proxy or general Station routes, and Device/internal tokens cannot
substitute on the outside resource.

The [dispatch owner](../../src-server/services/outside-agent/mcp-dispatch.ts)
exposes `list_projects` and `get_project` in the R4a composition, with stable
Project scope from the live grant. Global grants list no Projects. Each request,
dispatch and outward chunk checks live authority; grant changes invalidate the
old session and cursors while the existing bearer can initialize under the new
selection. Revocation cannot recall bytes already handed to the network.
If another process revokes the grant after the transport prepares its
response, the emission check can leave an HTTP 200 with an empty body.
Treat that as an interrupted request. Check the grant and reconnect before
retrying.
Access checks and the periodic session recheck only read the store.
The request's shared ingress budget still charges under the SQLite writer
lock, so a competing writer can delay the request and lead to HTTP 503.
Five sessions and ten in-flight calls per grant, bounded requests/results and
bounded replay queues are local to this single transport owner. See the
[isolated R4a receipt](../design/outside-agent-mcp-r4a-evidence.md) for executed
faults, real-client checks and topology/release limits.

With a [public catalog source](../../src-server/services/outside-agent/catalog.ts),
the isolated server can also offer `list_agents`, `get_agent`, `list_models`,
`list_skills`, `list_registry_skills` and `list_registry_integrations`.
The source must check audience and plugin visibility for the grant-derived
caller and supply an explicit global or stable Project scope per entry.
The adapter rechecks the grant and filters by exact scope before selecting
public fields. It returns Agent names and slugs, model IDs and optional model
names, local skill names, and registry IDs. A foreign Agent looks absent.
The only supported selector is the slug on `get_agent`. An unavailable
source returns a generic error. The released runtime supplies no source.

The isolated layout composition can also offer `list_project_layouts`.
It checks the grant's stable Project identity before taking the Project read
lock, under the lock before reading layouts, and again before publication.
The result contains layout IDs, slugs, names, types and tab counts for the
approved Project.

The isolated search composition also offers `search_conversations`. It
admits native Sessions by stable Project and recorded owner, and restricts
transcript ranking to those IDs. The worker verifies its SQLite read
snapshot before querying message content. File transcripts require a
separate ownership and artifact-binding check. The result reports incomplete
coverage for file records, host exclusions and read limits.

The isolated activity reader offers `list_active_work` for running or recent
work and `list_project_activity` for activity without a time filter. The
latter takes only a page size and cursor and defaults to 25 rows. The reader
admits rows by the grant's stable Project ID and recorded owner before
loading projection events or counts. Every Session in a conversation's
lineage must pass the same scope and inventory checks, which omit ephemeral
Sessions. Earlier host starts or full-access decisions
still exclude a conversation after its current posture narrows. The reader
checks admission again after refreshing the runtime inventory.
The response identifies partial coverage when it excludes host access or
hits a scan limit. The reader checks scope for at most 4,000 inventory-visible
candidate IDs for the grant's owner and Project and admits up to 2,000.
At either limit, the host exclusion
count is a lower bound. Its cursors bind to the grant, token family, grant
version, Project scope, tool and activity window. They expire when the server
restarts. Remaining read tools are tracked in R4c. [Active-work reader](../../src-server/services/outside-agent/active-work.ts)

`O` is one exact configured canonical origin, persisted with the store's Station
identity. `R` is exactly `O + /mcp`. Issuer changes require an explicit credential
reset; this composition refuses to silently reopen a store under another issuer.

| Method and literal path on O | Contract |
| --- | --- |
| GET `/.well-known/oauth-protected-resource/mcp` | RFC 9728 resource R, authorization server O, supported scopes and header bearer method |
| GET `/.well-known/oauth-protected-resource` | Same resource document |
| GET `/.well-known/oauth-authorization-server` | RFC 8414 metadata: code, S256, public DCR, strict refresh and issuer response identification |
| POST `/oauth/register` | At most 16 KiB JSON; immutable public-client registration, no secret; bounded metadata is never fetched |
| GET `/oauth/authorize` | One exact R, code response, registered redirect, bounded state/scopes, 43-character S256 challenge; creates a ten-minute pending request |
| GET `/oauth/authorize/status` | Browser ticket plus bound request ID and same-origin Fetch Metadata; long-poll, no idle renewal or inventory |
| POST `/oauth/authorize/complete` | Same ticket, one-use nonce, exact O Origin and same-origin Fetch Metadata; automatic 303 after approval/denial, unchanged state and `iss=O` |
| POST `/oauth/token` | Form body; code, client, actual redirect, verifier and exact R, or refresh/client/R; no cookie/operator/bearer substitution |
| OPTIONS `/oauth/register`, `/oauth/token` | Exact operator-allowlisted browser Origin, POST and Content-Type only |

Unknown/retired client IDs display local logout/re-login recovery instructions
and never redirect. HTTPS callbacks require the separate redirect-origin
allowlist and display a remote-site warning. Literal-IP HTTP loopback callbacks
may vary only their port at authorization; the actual URI is fixed for approval,
completion and exchange. `localhost` callbacks retain their registered port.
Callback paths at `/oauth` or below `/oauth/` are refused, including encoded
spellings, so another loopback port cannot receive the browser ticket.

A browser ticket is HttpOnly, host-only, SameSite=Strict and scoped to
`/oauth/authorize`; HTTPS adds Secure. Up to five requests share a ticket, each
with a separate nonce. Only the same ticket/client/exact actual redirect replaces
an older pending request. Pure pending replacements do not add audit events;
replacing a host-approved or coded request still does. The wait page uses an origin-only referrer policy so
the browser's form POST carries O rather than `Origin: null`; OAuth query values
are never included in the referrer. The 30-minute ticket cap never cuts short a new
request's ten-minute TTL plus its code's 60 seconds. A ticket is renewed only
when no pending/code binding would be lost. Raw OAuth state stays in process
memory; restart requires fresh flows.

Codes are single use. Correctly bound code reuse revokes the issued family and
grant. Access lasts 60 minutes, capped by grant expiry. Refresh rotates once;
any correctly bound consumed-token reuse revokes the family **and grant**, even
when issuance is rate limited. Unknown/misbound probes cannot revoke another
grant. Seven-day idle expiry ends the family and grant. Less than five minutes
before grant expiry, issuance returns `invalid_grant` with new-login guidance,
without consuming a current refresh token. Token responses are never cached.
Lost refresh responses require a fresh login and operator approval.

The [ingress policy](../../src-server/security/outside-agent-ingress.ts) requires
an exact raw Host and real socket identity. HTTP is explicitly opted-in literal
loopback compatibility mode, with every request refusing proxy/internal,
forwarding and Tailscale headers, duplicate/missing Host and every peer except
normalized `127.0.0.1`/`::1`. A `localhost` issuer Host names the exact configured
R in a refusal. HTTP default port 80 must be omitted from Host. This mode does
not claim the MCP profile's HTTPS conformance. Raw TCP forwarding remains an
operator-chosen residual, and cookies are not port-isolated.

The [Serve check](../../src-server/services/tailscale/public-ingress-origin.ts)
inspects every HTTP subpath, TCP forward and foreground configuration at startup
and every 30 seconds. A mapping or installed-but-unverifiable status suspends
HTTP routes and wakes outstanding waits into refusal; that includes a mapping
made by **Make reachable on my tailnet** in Connect a device. An absent `tailscale`
executable means no Serve mapping and allows loopback HTTP. On macOS, an
installed but stopped Tailscale app makes status unverifiable and refuses
loopback HTTP startup. A sweep failure also suspends routes; recovery needs both
a successful sweep and a clear Serve result. A future/unrecognized forwarding schema refuses. Trusted HTTPS ingress
must supply its own authenticated, stripping/replacing path; header claims alone
never establish identity. Hosted configuration is refused.

Durable bounded token buckets cover global/client/verified-peer/family budgets;
daily registration quotas survive restart. Anonymous DCR through ingress without
verifiable peer identity uses the global ceiling and hard storage bounds.
Global and verified-peer budgets run before client, family or CORS-policy
reads. Each budget charge checks every supplied key before spending any tokens,
in the same write transaction. This atomicity is per charge, not per request:
authorize and token requests first charge global/verified-peer keys, then
charge registered-client keys (and the refresh-family key when applicable).
A client or family refusal therefore retains the earlier global/peer spend.
A peer refusal spends no global tokens; refused charges allocate no keys and
leave existing buckets unchanged. A full 4,096-row
limiter table evicts its oldest supplementary row, preserving global quota
counters. Limiter keys never come from unregistered supplied client IDs or
unverified identity headers. Bound token replay checks still run after budget
refusal to revoke compromised credentials. Limits return 429 with Retry-After. Store TTL/capacity/tombstone
and audit limits remain enforced at allocation. The isolated R4a `/mcp` router
charges 120 requests/minute per verifiable peer and 600/minute instance-wide
before any token or CORS-policy read. It uses the same all-keys-admit buckets;
invalid bearer attempts spend ingress capacity. `access()` and the one-second
MCP session recheck read expiry without a write transaction or per-request sweep.
These reads do not replace the decision lock around outward emission.
The 30-second tick owns history
and delivered-audit pruning; request admission checks bounded live expiry, and
status reads check their own row without a full sweep. A transactional audit
counter keeps allocation independent of retained event count.

Audit health reports `audit_pressure` at 80% of its 100,000-event ceiling and
`audit_capacity` at saturation. Undelivered events are retained even past 90
days: R5 has not wired delivery yet, so sustained new flows can still saturate
the store. Pure same-ticket pending replacements do not consume this ceiling.
At saturation, new OAuth state refuses while security settlement remains
permitted; the warning is an operator diagnostic, not a delivered notification.

Both production and development UI proxies exclude `/oauth`, `/mcp` and the
outside well-known paths, including encoded spellings, before the broad
`/.well-known` match or mutation fallback. Other Station discovery still proxies.
Routes have literal paths and exact method-specific capability declarations;
no `/oauth/*` or `/mcp/*` public exemption is added.

[HTTP boundary tests](../../src-server/routes/outside-agent/__tests__/oauth-routes.test.ts),
[store lifecycle tests](../../src-server/services/outside-agent/__tests__/oauth-store.test.ts),
[Serve checks](../../src-server/services/tailscale/__tests__/public-ingress-origin.test.ts)
and [production UI proxy transport tests](../../packages/cli/src/__tests__/lifecycle.test.ts)
and [Vite proxy transport tests](../../src-ui/src/__tests__/vite-dev-proxy.test.ts)
own focused evidence. These R3 tests do not qualify hosted clients,
release exposure or the later Connections UI. The future runnable personal-Station
setup belongs to R6; these inert endpoints are not an end-user integration example.


In the isolated management composition, the **MCP access** panel in
**Customize → Tools** reads the operator's pending requests, authorized clients and access history. It can copy the MCP URL. The operator can prepare an approval, denial,
grant change or revocation and complete it on the consent listener with their
passkey. Approval selects a single Project or work outside Projects and a
read-only expiry. A grant change can keep or shorten the displayed expiry.
The panel reports the passkey decision and refreshes the inventory. It lists
current grants and up to 50 ended grants by approval date. In a paired browser, the
panel offers operator sign-in when the listener is configured. The native app
directs the operator to a paired browser. Release builds omit the panel and
skip the inventory request. The server still returns 404 for direct requests
to `/api/outside-agent/clients`.

The negative outside-token audience middleware is live in release builds even
while `/mcp` itself remains compiled off. It matches only complete 47-character
outside artifacts (`oat_`/`ort_`/`oac_` plus 43 base64url characters), avoiding
prefix collisions with 43-character Station credentials. Authorization request
IDs (`oar_`) and grant IDs (`oag_`) have the same 47-character shape but are opaque
identifiers, not tokens, so the middleware does not match them. Their prefix
keeps the host CLI from reading an ID that starts with `--` as a flag. Present invalid
bearers on the isolated router receive `error="invalid_token"` in the 401
challenge; anonymous requests retain the resource-metadata challenge without
that error. Session termination before a POST response returns HTTP 404 /
JSON-RPC `-32001` and releases call capacity. Once the router has returned
a response, Station closes a revoked stream without sending more data. A held database write lock
at ingress returns HTTP 503 without waiting to charge the request budget.
Open GET channels share the session's 30-minute cap since the last HTTP request;
stream activity does not extend it. Reconnect before that cap. R6 must mount the
authenticating router in the same change that removes the compiled guard.
