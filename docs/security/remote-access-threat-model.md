# Remote access threat model

Station is a local-first coding environment. Remote access exposes capabilities
on the operator's coding machine, so network reachability is never treated as
authority. This document is the security and recovery contract for direct LAN
and private-tailnet access.

Internet relays, Tailscale Funnel, role-based access, OAuth/OIDC, and generic
trusted proxies are outside this boundary. An explicitly configured,
loopback-only Tailscale Serve identity adapter is inside the boundary only as
pairing-request provenance. Host-confirmed, one-time pairing is
inside the boundary. Persistent, revocable same-origin browser sessions are the
mobile continuity baseline; the earlier reconnect work is recorded in
[archive#303](https://github.com/kontourai/station-archive/issues/303).

## Local credential storage limitation

Tool-server OAuth credentials are plaintext JSON with mode `0600` under
`<home>/security/` (`tool-server-credentials.json` and
`tool-server-principal-credentials.json`). Same-user host processes without
filesystem confinement, including Agent processes with those host permissions,
can read remote tokens directly. Remote MCP
proxy delivery does not provide encryption at rest or protection from same-user
filesystem access. See [connected accounts](../guides/connections.md#connect-an-oauth-mcp-server-to-an-agent).

Engine environment values and ACP launch arguments are withheld from the
connection and Settings responses that paired clients, the CLI and Station
Control can read. The host's launch settings and offline home backups carry
the original values needed for restore. Engine processes can read the values
passed to them and can include them in their own output. A connection or
Settings save can keep saved environment values while removing entries.
Changing or adding an entry, the engine type, or the selected launch target
requires supplying the values again. Changing the sign-in namespace requires
engine sign-in permission.

## Nearby discovery and interrupted exchange

Opt-in DNS-SD publication exposes a service name, actual bound API port and
private IPv4 address with TXT `v=1`, `transport=http`, plus an optional canonical
HTTPS DNS `appOrigin` under the default-off dynamic publication preview.
A loopback-only listener publishes only with that preview and exactly one owned
HTTPS app origin: TXT `transport=https`, that origin's port, and the LAN address
records of this computer. This reveals the node's tailnet MagicDNS name to the
local network, on any Wi-Fi the computer joins (the setting's description says
so); nothing listens at the advertised LAN address, and clients connect only to
`appOrigin`. Station asks Tailscale about an unchanged address once a minute, and
withdrawal follows only an answered lookup: one that fails, times out or finds
Tailscale offline keeps the current advertisement. So the hint can outlive a
removed mapping or Funnel turning on for up to a minute, or longer until
Tailscale answers again. It stays a hint: Origin admission reads ownership on its own (an
answer trusted for at most 1 second) and fails closed.
Its local-operator setting does not widen the listener or firewall.

The separate **Accept connections from this Wi-Fi** setting
(`lanListenerEnabled`, behind the default-off `lan-listener` Feature Preview)
does widen it, deliberately and only on a loopback-only host: it adds one
plain-HTTP listener on the default route interface's private IPv4 address,
never a wildcard, another interface or a tunnel, VPN, bridge or virtual
adapter, beside the unchanged `127.0.0.1` listener. Only the operator in
person on this computer (home possession, never an agent and never a paired
device, the owner's own included) may turn it on or confirm a network, and the
managed policy without `remote` clients refuses it. It opens only on the
network it was turned on for, identified by interface, subnet and gateway MAC
address, so carrying the laptop to another network pauses it rather than
exposing the Station there. Turning it, the preview or the network off closes
the listener and ends its connections. Traffic on them is unencrypted, so any peer on that
network can read requests and responses, including bearer credentials a paired
device presents there; this is the exposure the switch's description names. A
peer on them is classified by its socket address, which is never loopback:
the desktop local grant and Station's own proxy attestation keep requiring a
loopback socket, and a browser bootstrap from there mints no home-possession
standing, so a Wi-Fi peer cannot become the local operator; pairing still needs a code or host approval, and the
phone still asks for exact-origin unencrypted consent. The listeners are not
held across a supervisor handoff, so a restart refuses Wi-Fi connections
briefly rather than handing them to another generation.

DNS-SD names, address records and HTTPS app-origin hints are
untrusted hints; a malicious LAN advertiser can supply a plausible name.
Selection enters host approval and identity verification before access or a
saved connection, with exact-origin unencrypted consent for HTTP. Browsers do
not scan subnets. Native iOS and Android 14+ use the
system service browser, with bounded foreground scans and cancellation.
Windows and macOS desktop use the native DNS-SD provider only after the selected, already-authorized
Station admits preparation and browsing under the separate, default-off
`desktop-nearby` Feature Preview. Admission checks that controller's exact origin;
an advertisement never supplies credential authority. Disabling or unavailable
admission starts no scan, while QR and address entry remain available. The
foreground browse and shutdown are bounded; unconfirmed shutdown blocks another
scan until restart. This does not discover multicast peers across a tailnet or
change the existing explicit pairing and selected-controller boundaries.

For temporary [native alternate-route admission](../design/station-routes.md#native-host-authorized-alternate-origins),
the authenticated canonical anchor's owned HTTPS app-origin advertisement is
authority, not Nearby TXT. A matching fresh public proof is relayable and is
not standalone authentication. Candidates receive no saved bearer before
admission; admitted origins remain scoped to the active binding epoch, profile
revision and ten-minute memory lifetime. The anchor must use HTTPS or numeric
loopback HTTP; a development exception for remote HTTP must not mint alternates.

Secret-bearing QR invitations retain the strict HTTPS/loopback decoder contract;
the host UI requires reachable HTTPS/nonloopback for phone invitations. Its
Tailscale suggestion is this node's daemon-validated Serve mapping, not an
inventory of peers or evidence that the phone can reach it.

Before a one-time exchange, the client commits a strict-durability IndexedDB
claim shared across tabs. Redirect refusal, response loss, abort or failed local
credential/profile custody leaves the attempt held instead of authorizing a
resend. Only exact proven-unconsumed approval/rate-limit responses release a
claim. Held attempts survive expiry and ordinary pending-slot cleanup. Recovery
errors are visible, and explicit retirement requires review/revocation on the
host; retirement itself never revokes access. Browser storage remains a
platform dependency, and site-data deletion or device/storage loss is outside
this recovery guarantee. See the [completion contract](../architecture/module-map.md#pendingpairingcompletion).

## Managed network exposure

A [managed policy](../guides/managed-policy.md#network-exposure) whose
`limits.clients` leaves out `remote` (#4519) removes the remote surface below:
loopback-only listeners (each later listener included), no pairing or relay
enrollment, no Discord gateway, no Tailscale Serve route to Station's ports
as each listener starts (asked of a root-owned or signed Tailscale CLI only),
and only home-possession device credentials accepted. Earlier devices are
suspended, not revoked: lifting the policy restores them, so revoke a
compromised one. Its limits, including port forwarding with other tools,
are in the [decision record](../decisions/managed-policy.md#network-exposure).

## Trust boundary

Station classifies a caller from the directly connected socket peer and request
authority. Loopback is a transport position, never authority: ordinary
protected routes require a device-session cookie or bearer credential even from
a direct IPv4, IPv6, or IPv4-mapped loopback peer. A public tailnet Host is
remote even when a Station-owned proxy's next hop is loopback. Every
non-loopback peer is remote, and missing peer metadata fails closed.

`Forwarded`, `X-Forwarded-For`, and `X-Real-IP` are ignored as authority:
they never make a request more local or more trusted. Their presence only
marks a raw operator-credential use as off-host in the #2894 telemetry below,
and Station's UI proxy reports when its own client sent one
(`x-station-proxy-client-forwarded`). Station has no generic trusted-proxy
mode. Raw Tailscale identity headers are also stripped.
If `STATION_TRUSTED_TAILSCALE_SERVE_ORIGIN` names the exact HTTPS origin, the
loopback-only UI proxy accepts Tailscale Serve's sanitized, WhoIs-backed user
headers for that authority when Funnel is absent, converts them into a bounded
internal identity envelope, and removes the raw headers. Its sibling UI/API
processes instead share a new, random 256-bit internal proxy token on each
start. The UI removes any inbound Station attestation headers before proxying
and always marks ordinary browser traffic as `remote`; a client socket or Host
never grants internal authority. The API accepts a `local` attestation only
from a direct loopback internal consumer that already possesses the per-boot
token. Missing, invalid, incomplete, spoofed, or UI-proxied attestations still
require the ordinary bearer or device-session credential. The UI refuses to
proxy if its internal token is absent.

This narrowly authenticates Station's own sibling proxy; it does not trust an
external reverse proxy or any caller-supplied forwarding header. Keep the
repository-owned private-tailnet deployment described in the
[deployment guide](../guides/deployment.md) private, and do not expose it to an
untrusted network.

Browser consent decisions are served by a separate listener on its own origin. The
`dynamic-route-publications` preview is off by default; while off, legacy
`STATION_TRUSTED_CONSENT_ORIGIN` or port-pinned HTTP behavior remains. When
enabled, requests resolve the current approval publication: a persisted operator
HTTPS origin, the legacy environment fallback when no persisted value exists,
or discovery of a distinct existing Serve approval mapping. An empty persisted
value selects discovery. Changes take effect without restart; this never
provisions Serve from the browser. Station issues review URLs at the selected
HTTPS origin and accepts a decision from it when the request `Host` is that
name and the `Origin` header equals it exactly, in addition to the existing
nonce, Fetch Metadata and session checks. The port-pinned
`http://<host>:<consent port>` path remains a legacy path with the preview off,
not a fallback when an enabled approval publication is unavailable. The HTTPS name
must be the same hostname as the app's, because the host-only consent cookie is
not sent across hostnames and a mismatch fails closed as `unauthenticated`. The setting adds no authority: a different
HTTPS origin is refused and the origin is not an `ALLOWED_ORIGINS` entry.
Malformed legacy environment configuration still fails startup; malformed
persisted-origin changes are rejected by the configuration mutation API rather
than requiring a restart. The operator can clear a persisted origin with the
preview off, so a value removed then does not take effect again when the
preview is re-enabled; clearing restores the legacy fallback. With the preview enabled, existing review transactions
stay pinned to their selected origin and cannot move to a new publication;
unavailable or mismatched publication refuses review. Follow-up, out of scope
here: the consent cookie is not `Secure`;
marking it so would break the plain-http consent path. See
the [deployment guide](../guides/deployment.md#reaching-the-consent-origin-over-https).

The Project sharing setting uses a transaction-bound consent session. Browsers
isolate its decision on the separate review page. Native apps retain that exact
session in the host and review it in OS chrome over the authenticated API
connection; the renderer receives neither the session secret nor render nonce.
This is not a fresh passkey assertion or proof of human presence or same-machine
location: a caller holding the operator credential can automate the HTTP
review and decision, and a holder of the exact transaction cookie can decide
that transaction. Browser Origin and Fetch Metadata do not authenticate raw
HTTP callers. The S4 passkey ceremony below is a stronger, separate authority.

Operator passkey enrollment (#3257, slice S2b) requires the currently selected
HTTPS approval origin on a DNS name. With the preview enabled this comes from
the live publication; with it off, the legacy environment setting remains the
source. Without a suitable origin enrollment is unavailable (an IP-only Station
has no remote operator sign-in). Pending enrollment requests and ceremonies stay
bound to their original origin and are refused after the selected origin changes,
not silently moved. A paired browser opens an
enrollment request and sees a six-digit code; the host operator types that code
into `station environment operator passkeys approve <code>`, and only then may
the WebAuthn registration ceremony run. The host listing never prints the code,
so confirming means comparing the two screens. Properties, each pinned by a test
in `operator-passkey-enrollment.test.ts`:

- The code is compared in constant time against every pending request, works
  once, expires after five minutes, and five wrong codes in five minutes lock
  confirmation (the right code included). At most five requests are live.
- The request id is a bearer capability bound to the requesting browser's
  credential; another browser gets the same answer as for an unknown id.
- Each registration challenge is single-use (taken before verification, so a
  failed attempt burns it), expires within two minutes, and belongs to one
  confirmed request. One confirmation enrolls at most two passkeys, both
  within five minutes of the confirmation (D5).
- The expected origin and RP ID come from the selected approval origin, never from the
  request. User verification is required, attestation is `none`, and a
  cross-origin (framed) ceremony is refused. Every state-changing route also
  needs the exact `Origin`, `Sec-Fetch-Site: same-origin`, a JSON content type
  and a paired-device cookie.
- Any paired device may open a request, so approval is informed: the host sees
  the requesting device's id, pairing date and scopes (from the pairing
  registry, not the device-chosen name), an interactive `approve` asks for
  confirmation, a non-interactive one must name the device (`--device`), and a
  device that borrows the operator-browser label is shown as a paired device.
  `deny` can withdraw an approval until the passkey is created.
- Only the public key is stored, in a private SQLite file created at the first
  enrollment under the Station home. Logs and metrics carry no code, request id, challenge or credential id.
- The enrollment state lives in process memory; a restart drops pending
  requests, and the browser asks again.

S3 accepts enrolled passkeys for sign-in on the consent origin only. A UV
assertion has a single-use challenge bound to the exact configured origin, RP ID
and requesting paired-device cookie. The separate server-side session is hashed
in the private registry and expires after 15 minutes without operator activity
or 12 hours absolute. User-initiated reads extend idle time; automatic inventory
refreshes still validate expiry but do not extend it.
Live device/passkey revocation and the credential-rotation epoch are checked on
every read, so a revoked binding cannot resume after restart.

`__Host-station-operator` is Secure, HttpOnly, SameSite=Strict, Path=/, with no
Domain. A hostname cookie also reaches the app on another port. That is an
accepted read disclosure: app-origin plugin code can read
`GET /api/pairing/devices`, `GET /api/pairing/requests`, `GET /api/operator/passkeys` and
`GET /api/operator/session` while the session is live. Exact-leaf admission
stamps `operator-session`, never `operator-credential`. Ordinary bearer/Device
admission runs first; an invalid operator cookie cannot block that authority. For
pairing approval, a valid operator session takes precedence so its decision
requires a separate passkey review. The
session path verifies the binding Device and enforces alias/account policy.
A Station account signed in on that browser prevents operator passkey sign-in.
Signing in to or out of an account ends the device's existing operator session
and pending reviews. The account-binding consent leaf explicitly selects
the operator session even
when the Device could otherwise approve pairing, and does not accept the Device
credential as a substitute for the session or the consent-origin assertion.
S4 admits exact scope/revoke/removal, group, token, passkey-revocation and
ordinary Device pairing-approval requests
only to create a transaction: 202, with no mutation. The owning session alone can
read or review it. Its canonical fingerprint and one-use render nonce bind a
fresh UV assertion on the consent origin to that exact action. Only
`operator-passkey` approves it; ordinary consent cookies, raw credentials and
native consent cannot substitute. The initiating live session may deny through
the same exact consent-origin and one-use nonce checks without a passkey. Denial
is terminal and cannot commit a write; a later approval is refused.
While somebody is signed in with their own account in a browser, the consent
origin neither shows nor decides this Station's own requests there: not by the
device's `consent:decide` scope, not by a review cookie from before and not by
a passkey. The operator's credential and the browser on Station's own computer
stand, and a person's own usage-sharing reviews stay theirs.

A passkey session proves that the owner confirmed on this device, not who holds
it now. So it counts nowhere in a request that also carries an account, and a
sign-in or sign-out on a device ends every passkey session of that device. The
owner signs out there, or uses another device. A passkey for one single action
beside an account isn't offered.
Commit rechecks expected target state and live
session authority. Account-bound approval also rechecks the provider session,
issuer and subject before committing the still-pending request. There is no step-up window. Step-up and automatic status or
inventory refreshes never extend the operator session. Token secrets exist only
in the initiating commit response, never in the transaction record or later reads.

Turning on Project sharing (#4306) uses the same S4 transaction.
`POST /api/projects/:slug/access/enable` still commits directly only for the
operator credential, a `home-possession` grant or a Device with
[owner-device standing](#owner-device-standing-2026-11-02). A paired Device that ordinary
admission lets post that leaf, and that presents an operator session bound to
the same Device, receives `202` and a `project-sharing-enable` transaction
instead. Its fingerprint pins the slug, the local Project id and the owner, the
principal that Device resolves to. The review names that owner. The S4 rules
apply unchanged: one fresh UV assertion on the consent origin, a one-use render
nonce, the owning session alone, and no step-up window. At commit Station
rechecks the reviewed owner, the Device credential and the live session (bound
Device, passkey, credential epoch, expiry). It checks the session again inside
the Project lease, where the membership service calls `operator()`. A Project
owner or admin without a session, a different Device carrying the session
cookie, an agent-originated request and a delegation grant keep the existing
`403`. `GET /api/projects/:slug/access/enablement` reports which path applies
to the caller and reads no Project data. A committed enable writes
`station.project_sharing.enabled` (actor, local Project id, transaction id)
through the runtime logger, like `station.device_access.changed`. It adds no
usage-telemetry event. Two residual risks: app-origin plugin code can open such
a review, as with other S4 requests, but cannot approve it; and the owner is
the Device's resolved principal. A Device with no person binding is the
operator's, so the operator owns the Project, whatever WhoIs login rides along;
a Device bound to a person makes that person the owner.

Sign-out remains on the consent origin with its own one-use page nonce and exact
Origin/Fetch Metadata checks. Remote revoke-all is a follow-up; both API DELETE
spellings remain refused. The host can revoke a bound Device or rotate the
credential to end sessions. Existing `access:devices` grants remain a separate
direct administration path. Hosted tenant registries and absent HTTPS consent
configuration disable operator sign-in.
Revoking a passkey is a host action (`... passkeys revoke <id>`) or a remote
transaction confirmed by a **different** active passkey (D8). See
[Enroll an operator passkey](../guides/operator-passkeys.md).

Origin and authentication are independent controls:

- Origin limits which browser origins may call Station. It never identifies or
  authorizes the caller.
- Authentication proves possession of the environment credential for remote
  protected requests. It does not make a hostile Origin acceptable.
- Forwarding headers affect neither decision. Verified Tailscale provenance
  labels a pairing request; it does not authenticate or approve it.

`ALLOWED_ORIGINS` adds exact browser origins to the CORS allowlist. It does not
configure proxy attestation, grant network access, or replace the bearer
credential.

An **allowed address** the operator adds from the Station page is weaker than
that and is kept apart from it: it is **bearer-only**. The origin policy hands
it to the credential-free pairing requests (the code request, the bearer
exchange and the address check), to the public handshake, and to any other
request that carries an `Authorization` bearer. The handshake names the Station
by its random identity, its version and what it supports, and no person, device
or Project; whoever reaches the Station without a browser reads the same. A
bearer is never ambient: only script that already
holds a device's own token can send it, so a page on a listed address gains
nothing the device did not already have. The `Cookie` header is removed from
such a request before any reader sees it, deployment-account authentication
never runs for it, and its CORS answer never carries
`Access-Control-Allow-Credentials`. A same-origin browser read names no
`Origin`, so the address the request was sent to (the `Host` the browser used,
or the one Station's own proxy attested) is judged by the same rule at the same
boundary; a protected request with only a cookie there is refused. The WebSocket
listeners (voice included, for a loopback peer and for an off-host peer that
holds a valid bearer), the cookie exchange, the access request and every change
to the list read the plain policy and refuse it, even when the page is on the
very address the request reached. A browser upgrade to the voice socket is
admitted only when its `Origin` is positively one of Station's own (configured,
built-in or Station-owned Serve), for a peer of either class, so an address that
was added and then removed is refused as well. An upgrade that names no origin
comes from a non-browser caller and keeps the credential handshake. A change to the list made with the operator session cookie
must come from one of Station's own pages. The address check answers one
boolean, is rate limited before any origin is read, skips account
authentication, and has one CORS owner that never allows credentials. The
operator approves each device, and a code is single-use, so listing an address
grants a page no authority a device holding the token did not have.

Every origin decision reads one policy (`StationOriginPolicy`): the HTTP origin
gates, the pairing provenance check, the credential-free WebSocket origin
verifier, and the sign-in origin picker. Configured origins are checked first;
the policy also accepts one daemon-attested origin class with no configuration: the exact canonical
HTTPS origin (MagicDNS name and port) that the local `tailscale serve`
configuration publishes on this node's own MagicDNS name. Every handler on that
origin must proxy to this Station's API or UI-proxy port, Funnel must be off for
it, and no foreground `serve` session or raw TCP forward can replace it. The
facts come from `tailscale status --json` and `tailscale serve status --json`
(an admission read trusted for at most 1 second from when it started, refused
when the daemon fails or its reply comes later than that, never the 30-second
endpoint-suggestion cache), never from the request.
Only an HTTPS Origin on a MagicDNS name triggers a lookup. Because the daemon serves
nothing but Station at that origin, a page presenting it is Station's own UI.
Trusting it is equivalent to the operator listing it in `ALLOWED_ORIGINS`, and,
like that entry, it grants no authentication or approval. Mappings for other
hosts, other local ports, plain-HTTP spellings, Funnel-exposed authorities, and
origins shared with another service stay refused unless explicitly listed. An external single-origin reverse proxy is not trusted to provide
Station's internal attestation. The optional Tailscale Serve origin must be an
exact HTTPS origin behind the loopback-only Station UI proxy; it is disabled by
default. Funnel is rejected outright. Authority mismatches and missing or
malformed identity never produce verified provenance.

## Surface matrix

| Surface | Direct loopback | Remote without credential | Remote with credential |
|---|---|---|---|
| `GET /.well-known/station/v1` | Public | Public | Public |
| `POST /.well-known/station/v1/proof` | Public, bounded | Public, bounded | Public, bounded |
| `POST /.well-known/station/v1/pairing/access-request` | Allowed only from an exact configured, same-origin, or own-Tailscale-Serve origin; rate-limited; cannot approve itself | Same | Same |
| `POST /.well-known/station/v1/pairing/request` and `/pairing/exchange` | Public, bounded | Public, bounded | Public, bounded |
| `GET /api/system/liveness` | Public | Public | Public |
| CORS `OPTIONS` | Allowed only with an allowed Origin | Same | Same |
| `GET`/`POST /api/account-auth/**` | Public at the Device gate; account router enforces its own endpoint, account, Origin, body-size, and attempt checks, and refuses unknown operations | Same; account authentication does not grant Device or Project authority | Same |
| Other explicitly declared authentication contracts: local-secret/bootstrap, relay enrollment, answer sharing, station-control MCP, OAuth MCP proxy, inbound webhook, and attachment stage upload | Each exact route enforces its own capability; loopback alone does not satisfy it | Same owner-specific checks | An ordinary Device credential does not replace that capability |
| HTTP routes classified as pairing-scoped, including ordinary `/api/**`, `/agents/**`, `/acp/**`, `/events/**` and chat/invoke/stream routes | `401` unless it presents a device session, bearer, or exact direct-internal attestation | `401` | Subject to current scope and resource authorization |
| Pairing-scoped routes and the pairing request, access-request, and exchange, declaring (or, absent the header, read as) a client protocol below `minClientProtocol` | `426 client_protocol_unsupported`, before any credential check; a malformed `X-Station-Client-Protocol` is `400` ([admission](#client-api-protocol-admission-2962)) | Same | Same |
| Unknown HTTP routes without a capability-table entry | `403 insufficient_scope` | Same | Same |
| Pairing-authenticated HTTP request with a credential-like query parameter | `401` | `401` | `401` |
| HTTP request from a disallowed Origin | `403` | `403` | `403` |
| Repeated authentication failures | Subject to bounded limiting | `429` with `Retry-After` | A valid credential clears the peer's failure window |
| Voice `WS /__station/health` | Identity-only; no business session | Identity-only; no business session | Identity-only; no business session |
| `WS /api/terminal/socket` on the main API listener | `401` before upgrade unless it redeems a single-use ticket | Same | Same; the ticket's minting request must be the operator in person or one of the operator's own paired devices ([terminal socket](#terminal-socket-on-operator-devices-3994)) |
| Voice WebSocket paths other than health | Existing local flow | Closed before session allocation | Requires the first-frame protocol below |

Account-bound Knowledge access is limited to GET/HEAD source capabilities,
root and adapter listings, record listings/details, graph reads and exact
import-original downloads. Originals require current durable Project membership
and the original source registration; receipt observation remains operator-only.
The runtime resolves the same current
account and Project membership used by Project reads before admitting a root.
Personal file roots are withheld; the conversation projection retains its
per-caller session reader. Registry/path management and HTTP member writes
remain denied. No additional index, migration or host-path capability follows
from this read allowlist.

The default-off Private memory preview uses an author-private root. The
operator creates proposals through its explicit endpoint; pending proposals are
not records or search inputs. Project membership and delegation do not grant
access. The owner or an approved personal-account device may read under the
existing private-root rule; an unknown identity is refused. Disabling the
preview retains the store and withholds it from Knowledge reads.

Review, recall and the session brief read under the same rule and delivery-time
recheck.

The operator at the host may submit a private draft. An
[explicit request in a chat](../../src-server/knowledge-store/chat-memory-capture.ts)
also requires current permission to submit a proposal. Station checks the
recorded owner, chat mode and scope on a fresh provider invocation and again
after the matching acceptance. A replay cannot collect a message sent while
capture was off. The text still goes to the engine as part of the chat. Only the operator in
person or a qualifying owner device can promote a memory. Decisions from
agents, the internal token or a delegated device have no promotion authority. Station works out who is
reviewing from the request; a request body that names a reviewer is refused.

The brief holds only memory a person confirmed, and it is sent to the chat's model
provider. Station builds no brief for a hosted request, an unknown person, a
request that fails the access or delivery check, or a session that belongs to
someone else. Only Station's own orchestration relay (internal token, local
caller, named thread) may say who owns a session; the browser proxy carries the
same token but cannot. A conversation is briefed once, when its first message
reaches the model; a refused or replayed message does not use it up. A restart
can brief a long-running conversation once more.

For a Project-qualified or file-anchored memory, automatic delivery and
pitfall warnings also require the Project ID recorded at confirmation,
the same ID on the Session and current permission to view that Project.
A slug alone cannot establish the match. The owner can still inspect those
memories in their private brief.

Task room execution bindings and Project channel request records limit
registered Knowledge tools to the recorded Project even when Scoped
recall is off. The chat policy checks the session and its conversation.
It refuses private briefs, pitfall warnings and proposals attributed to a
room or a Standing Agent home with a saved channel binding. The home
can use only its recorded Project’s registered sources. A personal home
has no registered sources while bound. Station rechecks the audience
before returning records. Pausing the gateway leaves the binding in place.

A Discord binding continues the existing conversation. Channel readers
can see replies influenced by home history, routine notes, provider
context or other tools. Use a dedicated chat for that audience.

A [chat preference](../../src-server/knowledge-store/chat-memory-policy.ts)
is keyed by owner and durable conversation. The restricted first-send route
requires a local, person-authored message. Older hosts cannot silently discard
the choice by accepting a normal first send. Temporary mode blocks new private
briefs, private-root reads from that agent and private pitfall warnings.
Read-only and temporary modes refuse proposals attributed to the chat. These
checks use Station's recorded session identity and submitted source references.
They do not inspect the provenance of manually retyped notes, delete the chat,
clear context already delivered to a provider or confine independent tools.

When the default-off experimental S3 flag is enabled, separate Knowledge leaves
admit current Project readers to source metadata, a bounded selected-prefix page
and one ETag-pinned object. A source is an explicit operator grant to use a named
host AWS profile for that Project's prefix; it is not a fallback to another
person's connected account. Profile discovery, attachment and disconnect remain
operator-only. Bucket owner/prefix/size/time limits and current authority are
checked in the source owner and again at response release. S3 never grants a
mount, execution path or object write/delete. Real AWS acceptance remains
outstanding; see [the experimental source contract](../guides/knowledge.md#experimental-read-only-s3-prefixes).

Task relationship routes compose current transport authority with a live local-account
session or supported account-bound Device standing witness. Account members may read
only individually shared Task incarnations in a currently readable Project; a shared
parent does not reveal private children or their count. Work chats additionally require
current canonical Conversation lineage and reader access. Ordinary account membership
does not authorize relationship mutations. Linking neither publishes a Task or private
conversation nor grants execution.

The personal Task-room leaves separately compose current Device scope and
account standing with the exact shared Task incarnation and Project membership.
`view` permits reads and presence, `discuss` permits messages, and `edit`
permits edit planning. The account-bound allowlist excludes batch settlement,
attachments, memory, review and agent requests. Task-room files are excluded because
they flow into Agent requests that run on the operator's credentials (#4136).
Project-room files differ: an Agent request there captures only message text,
and each file is bound to the person who uploaded it, so account-bound members
may upload and read Project-room files under the room's `discuss` and `view`
checks; an upload, like any room write, also needs the Device's operate scope,
which account binding does not grant by default. The same holds for typing
(#4798). The Project's live stream admits each channel by that channel's own
history read and re-checks it before every frame, so it carries nothing a
per-room read would not; its Agent request frames carry lifecycle only, never
a Session or prompt. Any viewing member may list the Project's members (the
people a message may mention, #4799); a structured mention grants nothing, and
its notification reaches only the named person after a fresh membership check.
A changed membership revision
invalidates the captured stream admission; an in-process notification prompts
closure and the idle cadence rechecks within its 15-second interval. Per-delivery
checks remain. Neither the member preview nor a Task share grants host execution
or access to a private Session.

Previously verified cookie sessions require the provider's synchronous live witness at
relationship commit/delivery seams; missing support, revoked/expired sessions and
pending enrollment fail closed. A historical authenticated result alone is insufficient.

On the scoped surfaces below, a currently witnessed local-account cookie session
supplies the acting person. A verified Serve WhoIs identity is ingress
provenance and does not establish membership or link people. Device and account
bindings must agree, and an account cannot borrow an operator or another Device
grant. Revoked sessions fail closed. Without an account session, existing
WhoIs and Device attribution remains unchanged.

The WhoIs exception applies to these exact surfaces:

- Any method on `/api/account-auth` and its descendants.
- `POST` to `/.well-known/station/v1/pairing/access-request` and `/.well-known/station/v1/pairing/exchange`.
- Any method on `/api/projects/:slug/access` and its descendants.
- `GET` or `HEAD` on `/api/projects`, `/api/projects/:slug`, and the Project's `room` and `shared-work` paths and descendants.
- `GET` or `HEAD` on `/api/tasks/:id/children`, `/api/tasks/:id/work-chats`, and `/api/tasks/:id/work-chats/:chatId`; `PUT` on `/api/tasks/:id/parent`; `POST` on the children and work-chats paths; and `DELETE` on the work-chats path.

Other leaves retain their existing ingress-agreement behavior. This exception
changes person attribution only; each route still enforces its own admission and
resource permissions. A conflicting operator or Device caught by the scoped
local-account rule is refused with `403 account_identity_conflict`. The local
account's `POST /api/account-auth/sign-out` remains available to end that
account session; it does not revoke the Device credential. For local accounts,
the route and provider accept an exact Station-allowed browser Origin for that
operation only. Missing or untrusted Origins remain refused, and the exception
does not widen sign-in or other account operations. Account-tied personal tokens
retain their separate conflict refusal described below.

[Shared Task presence](../reference/api.md#shared-task-presence) uses direct
account sign-in and an approved, account-bound browser. Its POST remains
outside the read-only WhoIs exception. Only the exact presence leaf allows a
guest to change their own visibility. No publication or membership write is
implied. The service checks the person and Device behind each live visit and
the reader's authority at delivery. The guest receives a publication-specific
label and opaque key for each visible peer. Ordinary room joins, Device
identifiers and draft text stay out of this roster.

Sharing typing discloses **when** someone edits a reply, even to a hidden
read-only guest. Empty stream hints can also reveal timing. The browser asks
separately each visit. The server requires a live visible visit, participation
and Project `discuss`. The typing header negotiates compatibility and grants
no authority. Activity is a boolean held in memory for up to five seconds
after the last positive signal. It cannot extend the 30-second visit.

An approved account-bound Device exchange can supersede a Device with the same
client-instance correlation only when both approved account issuer and subject
match, in addition to the existing ingress replacement domain. A different
account or an unbound Device is not superseded by that exchange. WhoIs and the
correlation alone do not link accounts or grant authority.


The account-authentication exception is specified in the
[deployment authentication guide](../guides/deployment-authentication.md).
With authentication unconfigured, that router reports unavailable (`501`),
not a Device-gate authentication failure. This matrix does not extend the
LAN/private-tailnet qualification above to a production OIDC deployment.

Telemetry delivery status is an `orchestration:read` current-process
observation. Explicit connection checks and secret-binding administration
require `access:manage`; saving destination/reference fields also refuses
internal-agent requests. Account-bound collaborator admission remains narrower
and does not expose these instance-management surfaces merely because a Device
has a broad scope. Saved product and collector key references require separate
exact instance destination grants, never account, Project or peer inference grants.
See [usage telemetry](../reference/usage-telemetry.md#delivery-status-and-connection-checks)
for the status/probe boundary and failure limits.

The companion host-prerequisite GET has `orchestration:read` scope and an
additional current operator-in-person check before the bounded local Docker
probe and before its response. A read scope alone never admits an ordinary
paired Device or agent. It returns capability metadata, not credentials,
installation authority or personal analytics access. No bootstrap grant was
expanded for this route. The archive-preparation POST separately requires
`telemetry:manage`. Existing operator identities act by identity; an eligible
human device needs both explicit operator promotion to that permission and a
current verified operator role. Actor eligibility is checked before and after
asynchronous role resolution, and preparation rechecks authority at effect
boundaries. Agents and delegation callers are refused. The permission is absent
from presets/defaults; `home:control` remains a continuity fence. Preparation
accepts an operation UUID, not caller commands, URLs, paths or signing policy.
It grants no sending, personal-source or service-activation authority.

The [external-surface table](../../src-server/security/pairing-route-scopes.ts)
owns the method/path-specific exceptions; a public classification at the Device
gate does not waive the endpoint's own checks. The station-control HTTP/SSE
endpoint has a separately minted, scoped MCP credential in a query or header.
Credentials for Station tools added solely by coordinator designation recheck
that designation and are revoked on removal or replacement; independently
authored Agent or Project grants are separate. A process-local generation
fences a provider start that outlives the designation change. That exception does
not permit an operator or Device credential in a URL. Inbound webhooks verify
their named HMAC token, timestamp and nonce; an attachment stage grant authorizes
only its exact short-lived upload.

- Session reads, relay responses and event streams disclose input-request links and tool-server sign-in URLs only to a current caller who can answer the Session request.
- Connection quota reads require the current `access:manage` grant before the engine is asked for account usage and again before Station returns the result.

The voice listener still accepts its direct-loopback business path without
the remote first-frame credential check. Browser-shaped upgrades
must present an allowed Station Origin, while non-browser local clients have
no Origin requirement. This retained local path is distinct from protected HTTP
authorization and is not a paired-Device scope boundary. Such a session has
speech and no Station tools, whatever cookie its upgrade carries.

Every other voice connection presents a single-use ticket in its auth frame (a
loopback client asks with `?authenticate=1`). `POST /api/voice/sessions` mints
it, after every check an HTTP request passes, and the ticket carries whom that
request was admitted as; the listener itself decides nobody's identity and
accepts no credential. Station asks again when the ticket is presented, on each
message and every five seconds, whether that request would still be admitted:
the device still paired, with the same standing and `orchestration:operate`,
and the same person at it. Otherwise the connection closes with `4401`. A
caller the request refuses, and one that may ask but may hold no voice
connection (an account-bound device or a personal access token), gets no
ticket. Accepted: a session's tools act with that person's full authority, not
the presenting device's pairing scope, as an agent session's do. Known gap: the
desktop app's voice over the pinned listener has speech but no Station tools.

The public handshake is deliberately minimal and contains no credential,
hostname, username, home directory, workspace, endpoint, process identity, or
commit or executable identity. Its schema is:

```json
{
  "schemaVersion": 1,
  "environmentId": "<opaque-environment-id>",
  "authentication": { "scheme": "bearer", "protocolVersion": 1 },
  "transports": { "http": 1, "sse": 1, "websocket": 1 },
  "compatibility": {
    "serverVersion": "<station package version>",
    "protocolVersion": 4,
    "minClientProtocol": 1,
    "capabilities": { "remoteAuth": 1, "devicePairing": 1, "environmentProof": 1, "clientProtocolHeader": 1, "productTelemetryAcknowledgement": 2 }
  },
  "capabilities": { "sshEnvironments": true, "webPushNotifications": true }
}
```

The environment ID is stable across restarts and endpoint changes. It is an
identifier, not a secret or authorization token.

### Client API protocol admission (#2962)

Protocol 2 introduces revision-bound product telemetry acknowledgement as a
separately versioned capability. Core protocol-1 and headerless callers remain
admitted at minimum1. The disclosure response reports acknowledgement protocol2;
its POST requires that version and the displayed inventory revision. Missing or
unsupported feature versions return426 with update guidance; stale revisions
return409, and neither creates consent. This prevents an older UI approving
new metadata it cannot display. An installed older UI can only show its existing
generic acknowledgement failure until it updates; the current UI renders update
guidance and retains dismissal/disable actions. No legacy sender fallback runs
on a new host. See [Usage telemetry](../reference/usage-telemetry.md).



A client states the client API protocol it was built against in
`X-Station-Client-Protocol: <integer>` (`CLIENT_PROTOCOL_HEADER` in
`packages/contracts/src/environment-security.ts`). Like the client-origin
header, it is a compatibility signal and never authority. The host enforces
the same `compatibility` block the handshake advertises, before any
credential check:

| Request | Answer |
| --- | --- |
| Header at or above `minClientProtocol`, including a protocol newer than the host's | Admitted; whether a newer client can use this host is the client's own check |
| Header absent | Read as protocol 1, so admitted while `minClientProtocol` is 1 and refused once it rises |
| Header below `minClientProtocol` | `426` with `error.code` `client_protocol_unsupported`, `minClientProtocol`, `serverVersion`, and a sentence telling the reader to update the app |
| Header present but not one integer from 1 to 9999 (empty, signed, zero-padded, repeated, or larger) | `400` with `error.code` `client_protocol_invalid` |

The check covers every paired-scope route and the public pairing request,
access-request, and exchange routes, so an outdated client is refused before
it pairs. It does not cover the public handshake and proof, which an outdated
client must still reach to learn why; liveness and the direct-loopback
owner-secret routes, whose callers are launchers governed by the launcher
protocol; MCP-token, webhook, stage-grant, relay-enrollment, share-token, and
account-authentication routes, which have their own callers; or Station's own
attested loopback consumer. The navigation-reached landing page, `/doc`, `/ui`,
and integration icons are also exempt: browser navigation, iframe/link loads,
and image elements cannot attach a custom request header. The exemption is
these declared route IDs, not every route an element might load; attachment,
MCP UI resource and preview reads through the SDK remain covered.

Both protocol refusals emit `station.auth.failure` within a separate direct-peer
protocol audit budget (default: 10 audits per 60-second window), with outcome
`denied` and the refusal code as reason. An unsupported protocol records its
parsed integer; a malformed value is never copied into the audit. The owner is
[`runtime-http.ts`](../../src-server/runtime/bootstrap/runtime-http.ts).
The audit limiter reuses `RuntimeAuthFailureLimiter` with its 1,024-peer cap,
keyed by the direct socket address. The cap evicts live entries, so an
attacker holding more than 1,024 distinct socket sources can reset a peer's
count and exceed 10 audits per window; the bound is per peer only while fewer
peers are tracked, and memory stays bounded. Exhaustion suppresses only audits: every
refusal still receives 400/426. Protocol refusals neither consult nor consume
the authentication budget, so clients sharing a proxy or NAT can correct their
header and authenticate without being locked out by protocol refusals.

Terminal and voice WebSockets are not covered yet, deliberately. Their
upgrades never pass the HTTP boundary that runs this check (each socket
server listens on its own port with its own `verifyClient`), and a browser
`WebSocket` cannot set a request header, so carriage would need a query
parameter or subprotocol on both ends. A subprotocol is the wrong vehicle: a host that does not echo an offered subprotocol makes
the browser fail the connection, so a newer client would lose every older
host. A query parameter is harmless to older hosts and is the planned
carriage, added together with the check on each socket's own upgrade path.

Clients send the header from the SDK request seam (which the CLI uses), the
pairing client, and the connection health probe. The CORS preflight allow-list
includes it. Same-origin browser requests, Node callers, and host-owned native
or encrypted relay transports can send it without preflight negotiation.
Cross-origin browser requests send it only after the host's public handshake
advertises `compatibility.capabilities.clientProtocolHeader >= 1`. The
[shared policy](../../packages/shared/src/client-protocol.ts) remembers this
per origin in process memory and removes the observation when the capability
is no longer advertised. The UI clears the prior observation when a handshake
starts. Across both UI
callers, only the latest-started handshake per origin may restore acceptance;
its non-OK response, invalid JSON or transport error leaves acceptance cleared.
An older overlapping success cannot restore it. Older or unobserved hosts
receive no header and read the request as protocol 1.

The native pairing exchange, which Rust builds itself, remains undeclared.
Direct `fetch` callers that bypass the SDK seam also remain undeclared, including
the notification action and local UI identity requests in `src-ui` and the
`station operate` event stream in the CLI. The ratchet in
[`client-protocol-admission.test.ts`](../../src-server/runtime/__tests__/client-protocol-admission.test.ts)
blocks raising `minClientProtocol` above 1 while these four known callers remain
on its list. Removing an entry requires carriage evidence; the test is not an
automatic discovery of every caller. Terminal and voice admission needs its
separate implementation before a raised minimum covers those listeners.

## Separate native relay pilot

The opt-in [native enrollment ceremony](../design/native-relay-enrollment.md)
and [Device-proof pilot](../guides/deployment-authentication.md) have separate
source-composed boundaries. They do not extend this document's direct-LAN and
private-tailnet qualification to an Internet relay or a shipped native journey.

The runtime admits the exact native bootstrap POST leaves only through private,
current Pion provenance and an approved native installation surface. After
`begin`, candidate proof fences each ceremony operation. The original pairing
operator routes require a current real operator credential. Separate closed
relay-management routes also admit a Device explicitly promoted with
`relay:manage`; they bind each decision to the actual human actor and recheck
account/provider currentness and exact target approval after asynchronous work.
A routing grant is transport authority only.
The server completes enrollment recovery before admission. Credential delivery
is sealed to the host's enrollment key, with Device binding and activation kept
separate from account verification.

For the selected native member route, neutral Station observations can use
current Device proof alone when no account material is supplied. Project and
shared-work reads still require current account and Project authority. The
native invitation-acceptance operation verifies both Device and account
provenance, without a browser cookie or Origin. The fixed native logout retires
its account continuation and actual provider session; it leaves Device custody
independent. The closed native relay-management and Project access
administration leaves use a dedicated account host operation. Project IAM
remains independent; terminal, Agent execution, legacy Agent mutation APIs and
Task share/unshare authority are excluded. Separately admitted
[tool-library leaves](../reference/api.md#project-tool-library) let Project
Admins and Owners request sources and manage teams and maintainers. On a
personal Station, Agent authoring and tool policy changes require the Station
owner. Source requests grant no execution or personal OAuth credentials.
Account-bound relay management now admits only exact native-proof
leaves with current Device/account binding and separate `relay:manage`. Ordinary
credential-only account-bound Devices remain refused; capabilities are a neutral
read with `canManage: false` without management authority.
Other resource writes and compute remain unsupported.
Desktop and mobile host command registration is source evidence; fresh native
application enrollment and physical-device acceptance remain separate evidence.

`relay:manage` is labelled **Manage remote access** in the Device access editor.
Only the operator can promote it, and presets/default grants exclude it. This
source integration has no released Nightly, physical-device or two-human
qualification receipt. See [the connection controls](../guides/connections.md#invite-a-device-to-a-relay-station).

## Credentialed consumers (station#2051)

The removed loopback/SSH compatibility floor has no silent replacement. These
are the supported request contracts; source composition and live consumer
qualification remain separate evidence:

| Consumer | Explicit credential path | Missing or malformed credential |
| --- | --- | --- |
| Browser UI, desktop shell, and mobile shell | Device-session cookie after the public pairing/access-request exchange; the desktop may use its native request broker | Protected route returns `401 authentication_required`; public pairing paths remain available |
| CLI | `--credential`, `STATION_API_CREDENTIAL`, or an OS-keyring-backed paired profile credential | The command reaches the same `401`; the CLI must pair or supply a credential |
| Station-owned `station-control` runtime | Per-boot `x-station-internal-token` plus `x-station-proxy-caller: local` from a direct loopback process | Runtime rejects ordinary uncredentialed traffic; `station-docs` is read-only and makes no live API request |
| Explicit local external MCP client | Independently revocable, header-only scoped lease from the personal-host operator setup surface | The MCP endpoint refuses missing, expired, revoked or out-of-scope leases; no internal token is exported |
| SSH delegation | Paired outbound peer bearer attached to the tunnel request | The remote runtime returns `401`; a tunnel alone grants no API authority |
| Station-owned UI/Tailscale proxy | It always classifies browser traffic as remote and relays its device-session cookie or bearer; the shared token carries only bounded proxy metadata | `401`; a loopback socket, Host, or SSH forward never becomes internal authority |

External-client setup requires the file-proven personal-host operator and
`access:manage`, with current device/account/group authority checked after body
consumption and again during lease verification. It binds an existing recorded,
operator-owned Session and its current Project; it creates no Session or
Environment. Tools are explicitly selected from `read_conversation`, `board_read`
and `board_pin`, with a 60–3600 second lifetime. Board tools remain self-owned
rather than Project-partitioned. Each request and call rechecks
recorded ownership and Project identity. These leases use loopback transport,
remain `delegated-custody`, and cannot satisfy browser tools' bound-caller rule.
Explicit revoke, expiry and process restart invalidate them. Session revocation
removes existing client leases; an operator may deliberately issue a new lease
against a retained stopped Session record afterwards. That is record binding,
not Session liveness. See the [Session API](../reference/session-api.md#external-clients-using-station-tools)
for the setup contract and [CLI](../reference/cli.md#mcp-clients) for private-file
configuration. Browser/plugin consent flows retain their existing transactions;
this personal-host surface grants no remote OAuth/TLS or external-execution
ownership.

The public pairing, access-request, exchange, proof, liveness, share-token, and
MCP-token routes remain separately declared authentication contracts; this
change does not make those public paths implicit authority over protected APIs.

`compatibility` is likewise optional and additive (a host from before that
contract omits it); its own nested `capabilities` map is a set of
*sub-protocol version numbers* (remote auth, device pairing, environment
proof), not the boolean feature flags below — see
`StationCompatibility` in `packages/contracts/src/environment-security.ts`.

The top-level `capabilities` (station#1095) is additive and entirely
optional: every key is an optional boolean, and a host may omit the whole
object. Absence of the object, or of a specific key, always means
"unsupported" — either the host predates this field, it never seeded that
flag, or its deployment mode cannot serve the route behind it — never an error.
This is the client feature-detection story for a rolling upgrade: a client
checks `capabilities.<name> === true` instead of branching on a version number.
Station's own seeded flags live in one registry,
`src-server/capabilities/station-capability-flags.ts`, whose resolver withdraws
a flag in a deployment mode that refuses every call to its route (hosted mode
omits `sessionInventoryInputRead`, `webPushNotifications`, `connectionRoutes` and `coordinatorSession`). That discloses nothing new: a hosted
Station answers the handshake only through tenant ingress and refuses an
unadmitted caller with 421 `tenant_context_required`; the sdk exposes a
`hasCapability(descriptor, name)` accessor (`@kontourai/station-sdk`) that
treats every absence case as `false`.

The proof endpoint accepts only a versioned, 256-bit base64url nonce and is
rate-limited by direct peer. It returns the nonce, environment id, and an
HMAC-SHA256 over a domain-separated protocol message. Connect verifies that
proof locally; credentials never appear in the proof URL, headers, or body.
Fresh nonces prevent replay, and a copied environment id cannot authorize an
endpoint change. Remote endpoint candidates require HTTPS; HTTP is limited to
strict loopback names and addresses.

## Mutation budget (archive#514)

The runtime security middleware applies a shared body-size ceiling and a
per-principal mutation-rate budget to pairing-authenticated mutations
(`POST`/`PUT`/`PATCH`/`DELETE`) before route-specific parsing or persistence
work. This is the shared layer archive#496's route-local Task field limits sit behind
as defence in depth. Explicit account, webhook, MCP-token and stage-grant
contracts retain their own admission and body/rate limits.

**Body-size.** `Content-Length` is checked first; an oversized request is
rejected `413` before any body read. A lying or absent `Content-Length` is
caught by a streaming byte counter that aborts past the ceiling and re-buffers
the bounded body for ordinary handlers. The two media upload paths below
retain a lazy bounded stream — `Content-Length` alone is not trusted.
A body that breaks off, as when a connection is lost, is refused with `400`
`request_incomplete` and never handled as an empty one.

**Rate budget.** The budget key is the **server-derived principal**, never a
caller-supplied header, body field, or query parameter. A budget keyed on
something the caller controls is not a budget. The key is derived from the
credential the middleware has already verified:

| Authentication mode | Budget key | Scope |
|---|---|---|
| Bearer (`Authorization: Bearer …`) | `principal:` + SHA-256(credential)[:16] | per credential |
| Device session (cookie) | `principal:` + SHA-256(credential)[:16] | per credential |
| Exact attested internal token | `loopback` | shared (Station-owned internal callers only) |

The key follows the **credential value**, never the transport it arrived on.
The bearer and device-session cookie share one key prefix precisely because
they are the same credential family — a holder of one valid secret must not
get a second rate budget by choosing to send it as a cookie instead of a
bearer token (or by omitting the `Authorization` header). One principal
cannot evade the budget by spreading requests across different protected
routes either: the key is the principal, not the route. The
`source` (`bearer`/`session`/`loopback`) is retained on the principal record
for telemetry only and does not participate in the key.

**Availability consequence of the internal budget.** Only Station-owned
callers that possess the per-boot internal token share the `loopback` key.
Generic loopback and SSH-forwarded requests are rejected before budgeted
mutation work, so tunnel access cannot consume that shared principal's budget.

**Streaming routes.** Enumerated streaming mutation surfaces (chat turns,
orchestration sends, streaming invokes) get their own, more generous rate
bucket so active chat does not collide with — and is not throttled by — the
standard mutation budget. SSE read surfaces (`GET /events`,
`GET /api/orchestration/events`, `GET /monitoring/events`,
`GET /scheduler/events`) are GETs and are therefore unbudgeted as
non-mutations. No path is exempted, so a mutating verb on the same path is
still budgeted.

The exact `POST /api/tasks/:taskId/room/attachments` upload, and the Project
room uploads `POST /api/projects/:slug/room/attachments` and
`/channels/:channelId/attachments`, keep the standard rate bucket but use the
22 MiB attachment-command body ceiling so bounded base64 image data fits.
Adjacent room mutations retain the standard body limit.
Room upload, reference resolution and byte reads also enforce their current
Task capability and incarnation; a paired route-family grant alone is insufficient.

Task Review Walkthrough list, manifest, frame and video reads inherit the Task
family's `orchestration:read` tier and independently recheck person-review
authority, the Task incarnation and the live Walkthroughs preview. They refuse
Station-internal requests and use `no-store`; video reads verify the retained
length and digest. The sensitive Browser recording tool requires a bound lead
Session and publishes only after authority and clean-workspace rechecks. A clip
can expose page contents and is served through that Task's authorized reads.
Device session enumeration, capture and recording require `terminal:operate`
in addition to current Task, Project and device authority. A Device recording
or agent log sample holds the device input lease and refuses a human-held lease;
log output is bounded and can contain private application data. Project app
staging and Task reproduction capture also require `terminal:operate`, plus
current Project, Device and Task authority. Workspace staging refuses symlinks
and escapes; uploads and host-side installation are bounded. A reproduction
attachment includes a screenshot and app logs, so Task readers can see those
contents. A lost response after installation or Task publication may leave the
effect unconfirmed; the caller must inspect the device or Task before retrying.

The default-off Browser artifacts preview admits element picking only from a
current person with Browser view authority. Requests that may originate from
an Agent are refused, even when page evaluation is enabled. A pick can expose
element attributes and computed styles beyond visible pixels, so sharing its
image and description with a conversation remains an explicit action. Network
diagnostics retain only bounded in-memory metadata, without headers or bodies;
URL credentials, query values and fragments are removed. Agent network reads
also require **Let agents run JavaScript in this Project's pages**
(`browserEvaluate`). These boundaries do
not establish hostile-page or released-package qualification.

Person-initiated Browser recording is a separate action behind the same
preview. Start, stop, status, cancellation and video reads require current
person and Browser authority; a recording ID is not authority. Capture is
bounded and rechecks its session, preview and authority before publication.
Temporary frames are private to a generated staging directory and are removed
on ordinary completion or cancellation. A process crash can leave that staging
directory; no automatic crash cleanup is claimed. A saved WebM can expose page
content and is not automatically published to a Task.

The exact `POST /api/projects/:projectSlug/walkthroughs/import` and
`POST /api/transcription` uploads also retain the standard principal rate
bucket. Their body ceilings derive from their owning upload limits: 512 MiB
for Walkthrough video and 32 MiB for browser audio. Adjacent paths and other
methods retain their ordinary ceilings; a large upload is not a rate exemption.
Only these media uploads get the extended receive policy: 60-second progress/idle
bounds, a two-hour Walkthrough total and a 60-second transcription total.
Authentication, principal rate admission and declared-size checks precede route
admission. Preview and Project/authority refusals, and the importer's two-slot
capacity refusal, precede body reads and close the connection. The middleware
passes a lazy byte-counting stream; admitted routes stream to disk with their
own bounds. Ordinary mutation ceilings and buffering remain unchanged.
The API and built-UI listeners retain header limits and socket timeout values.
Node's server-wide parser total is finite at two hours; a shared per-request timer
retains ordinary receives' 300-second total, counting header receipt. This timer
can fire before Node's periodic timeout sweep would have done so. See
[Walkthrough limits](../guides/walkthroughs.md#limits-and-storage) and
[local speech](../guides/local-speech.md) for processing and proxy deadlines.

**Defaults** (configurable via `RuntimeHttpSecurityOptions`):

| Option | Default | Notes |
|---|---|---|
| `maxMutationBodyBytes` | 1 MiB (1 048 576) | Standard mutation body ceiling |
| `maxStreamingBodyBytes` | 22 MiB (23 068 672) | `CHAT_ATTACHMENT_MAX_COMMAND_JSON_BYTES`; encoded chat attachment command envelope |
| `maxMutationsPerWindow` | 300 | Standard mutations per principal per window |
| `maxStreamingPerWindow` | 60 | Streaming mutations per principal per window |
| `mutationWindowMs` | 60 000 | Rate-budget window (shared) |
| `maxBudgetPrincipals` | 1 024 | LRU bound on tracked principal keys |

The streaming ceiling comes from the
[attachment contract](../../packages/contracts/src/chat-attachment.ts), not an
independent limit. It accommodates base64-expanded attachment data URLs and
command metadata across the attachment allowance. The
[security middleware](../../src-server/security/runtime-request-security.ts)
still counts actual body bytes and rejects oversized bodies; the larger
envelope is not an unlimited attachment or streaming exemption.

**Public routes** (`/.well-known/station/v1/**`, `GET /api/system/liveness`)
carry no authenticated principal and are never budgeted — they are
classified `'unbudgeted'` before the budget middleware runs.

**Telemetry.** `station.request_budget.outcomes` counts decisions by bounded
`outcome` (`allowed` / `oversized` / `rate_limited`) and `class`
(`standard` / `streaming`). Attributes never carry a path, principal id, or
method name. Like every OTel instrument in this repo the counter is a no-op
unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set; the HTTP status (`413`/`429`) is
the real signal.

## Scope model

Pairing is not all-or-nothing (station#1098). Every pairing grant and every
device session/credential exchanged from it carries an OAuth-style,
space-delimited scope string drawn from a fixed vocabulary. The starter set
was four scopes: `orchestration:read`, `orchestration:operate`,
`terminal:operate`, and `access:manage` (pairing/device management — creating
offers, confirming or denying requests, revoking devices). Station#1398 slice
2 added `inference:invoke` (fleet inference — see below). Later operator-only
promotions include `access:approve`, `coding:exec`, and `approval:full-access`;
they do not expand the default grant. This vocabulary has no relation to
DPoP proof-of-possession, an OAuth server, or relay scopes, all of which are
out of scope.

**The default grant is a curated constant, not "every scope."** Three
populations receive a scope string nobody chose per-device: an offer created
without an explicit `scope`, a credential migrated from a pre-scoping
registry, and the operator bootstrap credential. Until station#1398 that
string was computed as "join every known scope," which meant every future
vocabulary addition silently granted the new scope to all three *and* changed
the bytes older peers had to parse — and `parsePairingScope` rejects an
entire scope string on one unknown token, so those peers would refuse the
grant outright rather than degrade. `DEFAULT_GRANT_PAIRING_SCOPE` is now an
explicit four-token constant, frozen and pinned literally by test, so adding
a scope is inert for existing credentials and byte-compatible for existing
peers. Adding a scope to the *default grant* is now a separate, deliberate
act from adding it to the vocabulary.

A consequence worth stating plainly: the operator bootstrap credential is no
longer "full authority." It carries the historical four tokens and therefore
cannot reach `/api/inference/**` — that requires a grant minted with the
`inference` preset. Any surface labelling a four-token grant must describe
the tokens held rather than call it "full access," which is why
`describeDeviceScope` (packages/connect) renders it as "Standard + device
management" and reserves "Full access" for a grant that genuinely carries
every token.

**Station groups cap a device tied to a person (#3557).** A paired device
bound to a person (a verified Tailscale identity or an account) may use only
what that person's Station group allows: **Member** (the default) keeps
Standard, and **Admin** may also keep `access:approve`, `consent:decide`,
`coding:exec`, `approval:full-access` and `access:devices`. The cap applies to
those eight governed tokens only; every other token passes through, and no group ever
includes `access:manage`. It is computed per read in
`EnvironmentSecurityService.resolveGrantedScope` and every reader that does
not go through it (pairing approval, consent decisions, full-access grantor
liveness, native-device admission), so a demotion takes effect on the next
request, re-authenticates live terminal and voice connections, and resets
any full access the device had granted. The stored grant is never rewritten,
so a promotion restores it without re-pairing. Uncapped: a device tied to no
person (the operator's own, which includes every home-possession credential,
since those are never tied to a person), a peer Station delegation and the
operator credential. An unreadable groups record places everyone in Member
(fail closed). The first time a Station runs with groups, a person whose
tied device already held a governed token Member would remove starts as
Admin, so turning groups on takes nothing away. That groups have applied is
marked in a separate file, so a lost record is never reseeded: everyone sits
in Member until the operator reassigns them, rather than a stored grant
raised or capped since re-promoting someone. Accepted gap: losing both files
reads as a Station that never ran groups, and seeds again; whoever can remove
them from the owner-only security directory can rewrite the device registry
too. The operator, or the desktop's own local
grant, lists people (`GET /api/pairing/people`, the pairing family's boundary);
a group change requires the operator credential directly or an operator session
with a fresh per-action passkey confirmation. Device scopes may also be changed
by an explicitly granted `access:devices` administrator, except a device bound
to the operator when that administrator acts for a person (authority model v2
below).

**A private file others can open costs the owner nothing.** At its start, before
it reads who may use it, a personal Station takes other users' rights away from
its `config`, `security` and `authentication` folders and the private files in
them, and logs which. A home copied back from a backup is the usual case. It does
so only for what this user owns, never through a link, and not for a file others
could write: that one is still refused. Whatever stays unreadable means "unknown",
never "nobody", when Station decides whether somebody else has access.

**Personal access tokens act as their person, never as more (#3557).** A
person mints a token for a script from their own paired device tied to them
(`/api/access/tokens`); it carries `orchestration:read`, optionally
`orchestration:operate`, and never more than the minting device may use at
that moment. The owner does the same from a paired device of their own, never
from the app or browser on the Station's computer, whose credential any program
there can have. Their token acts as the owner within its scope, ends with that
device and stands in no group; so does one carrying a login they answered “It's
mine” for. No Agent's call makes a token. The operator may mint or revoke one for anyone known by such a
device; that token is bounded by the person's Station group, not by what
their devices happen to hold. A token resolves as a headless device of its
person, so request resolution, Project membership and the person's Station
group apply to it as to their phone, and a token tied to a Tailscale
identity is refused through any other tailnet identity, as their devices
are. It is not a device: it cannot manage tokens, reach `/api/pairing/**`,
decide a pairing request or consent, open a terminal or voice WebSocket
(refused there whatever its scope), receive push notifications, or administer a Project's members (invite, change a role,
transfer: the route table marks those leaves refused to tokens, so the
boundary answers `403` whatever the token's scope), which the person does
from a device. A token tied to a Station local account (#3586) needs no
account session: the pairing service accepts it only while that account
exists, is enabled, and has not been signed out everywhere since the token
was made, so disabling the account, "sign out everywhere" or deleting the
account ends its tokens on the next request. Re-enabling a disabled account
does not revive tokens made before it was disabled (re-enabling advances the
same sign-out time); an unreadable or closed account store accepts no
account-tied token. Only Station's own local accounts have the account
directory this check reads; with any other deployment provider an
account-tied person still cannot hold a token (`account_bound_person`). Such
a token resolves to the account principal and is held to that account's
Project membership. It must arrive alone: an account cookie or session
continuation (even the same account's) or an ingress identity beside it is
`401 account_identity_conflict`. Over HTTP it is confined to the
account-bound device allowlist, narrowed further: never the account surface, token management, or
any Project access leaf, the administration read included (the route table
marks that read refused to tokens too). It never takes the native Device
receipt self-read shortcut. The terminal and voice WebSockets, which run
outside these HTTP gates, refuse every account-bound device and every
personal access token, account-tied or not. Secrets carry an `stp_` prefix, are shown once, and are stored only
as a sha256 hash in `<home>/security/personal-tokens.json` (owner-only, apart
from the device registry so an older Station that ignores the file loses only
the tokens). Writes are made under a cross-process lock from a fresh read,
and every lookup follows the file, so a revocation holds for every Station
process on the home. A token may expire (at most a year) and is refused once
revoked or expired; dead records are dropped, and each person holds at most
20 active tokens. A token outlives its person's devices, so the people list
keeps showing its owner for the operator to revoke. An unsafe (not
owner-only, or a link) or unreadable token file authenticates no one, and
Station refuses to mint or revoke over it (`503 tokens_unavailable`). The
20-token limit is decided under the lock, so it holds across processes. An
environment reset revokes every token first, and fails without changing
anything if it cannot; it revokes them again once done, which catches a
token minted while it ran (a mint completing after that second pass is not
caught, though the person's devices are gone by then).

Telemetry producer tokens (`sti_…`) are a separate, write-only credential for
programs that report activity, such as Flow Agents' telemetry hooks. The auth
boundary recognizes one only on the exact leaves `POST /v1/agent-events`,
`/v1/traces` and `/v1/logs`; anywhere else it is an unknown bearer (`401`, or
`403` for an undeclared path). A presented producer token never falls through
to the paired-credential checks, and is refused beside a credential in the
query string. Only unknown tokens and query-string credentials (even a valid
token sent as `?token=`) spend the per-address failure budget, and only an
admitted token resets it, so a stale or misplaced token neither locks
out the other producers on that address (Tailscale Serve senders share the
loopback address) nor resets the budget for guessers. It is refused when expired (`403`), and when the sender is not on this
machine unless the token was created with remote access (`403`). "This
machine" is the same position test used for raw operator-credential use:
loopback socket and `Host`, and no forwarding, Tailscale or ingress-identity
evidence, or Station's attested UI proxy relaying a loopback client that
addressed loopback. Tailscale Serve dials the UI port from loopback, but the
proxy's forwarded-Host and forwarding-evidence attestations still mark its
requests remote (a real-socket test pins this). An
SSH local forward still looks local, so the default narrows exposure rather
than proving locality. Only the operator can create, list or revoke these
tokens (`access:manage` plus an operator check; a device of the operator's
paired with limited access is refused). A token made from a paired device ends
with it ([access a device prepared](#access-a-device-prepared)). Secrets are shown once and
stored as a sha256 hash in `<home>/security/telemetry-producers.json` under
the same owner-only, locked-write and fail-closed rules as personal access
tokens, with at most 32 stored. Each token records the
principal who created it, and the rows it ingests are readable only by that
principal: the producer-reported session id does not grant or decide
readership, the owner key is set from the admitted token rather than the body,
and insights never shares a per-session decision between a producer row and a
Station row with the same id. Every identity a producer reports, including its agent slug and engine, is
namespaced (`producer:<name>:<id>`), so a producer cannot attach rows to a
real Station conversation, agent or engine and so inject text into that conversation's monitoring timeline
or into what an agent reads about it; the station-control monitoring tool
also labels producer rows as external, unverified data. Paired credentials with
`orchestration:operate` keep their existing access to the ingest leaves.

[Project room standby setup](../guides/home-transfer-controller.md#start-from-the-project-room)
requires the operator credential or a current desktop local grant with
`access:manage` on each host. A launcher browser or paired Device cannot
approve a copy. Setup uses an existing `home:transfer` grant. It never creates
or expands one. The protocol rechecks the remote Station identity over HTTPS
(IP loopback is allowed for local tests) before transmitting the initial
shared key to the approved receiver. Both hosts retain that key outside their
Station homes. The approval expires after five minutes. Enrolled copies and
writer fences survive a restart. Setup creates a passive copy. Only an explicit
move after a fresh acknowledgement and a durable source seal allows activation.
Separate message authentication domains isolate this protocol from automatic
failover.

The pairing UI offers two presets when creating an offer: **Read-only**
(`orchestration:read` alone) and **Standard** (`orchestration:read
orchestration:operate terminal:operate`), the default *radio selection* in
that UI. Neither preset carries pairing management as a scope. A Standard
Device the owner paired for themself reaches it through
[owner-device standing](#owner-device-standing-2026-11-02); other paired credentials
are refused on the pairing family even if they carry inherited `access:manage`.
There are explicit exceptions in
[`EnvironmentSecurityService.authorizeCredential`](../../src-server/services/ssh/environment-security-service.ts):
a Device separately promoted with `access:approve` may list, confirm, and deny
pending requests, but cannot create offers, enumerate Devices, or revoke them.
Both exceptions stay within the limits of
[authority model v2](#principals-and-project-roles-authority-model-v2-2026-12-20):
an approver bound to a person binds the requester's verified identity, and no
approver but the operator in person or an owner device grants beyond its own
scope.
A Device separately granted `access:devices` may enumerate already-paired
Devices, change their scopes, revoke them and remove revoked records. Admission
is an exact method/path allowlist, not the whole pairing family; personal tokens,
delegation credentials and inherited `access:manage` do not qualify. The group
ceiling is applied on each request. Only the operator may grant or remove
`access:devices` itself, so device administration cannot delegate itself.
A native credential minted by proving local Station-home possession has a
separate pairing-family exception, still subject to the current route scope.
A launcher browser session bearing the private `home-possession` locality and
`ui-bootstrap` mint record may create/cancel Device invitations, decide pending
requests and administer paired Devices while its effective grant retains
`access:manage`. Its admission is an exact method/path allowlist; it cannot
administer passkeys, people, accounts or peer credentials. It cannot delegate
its private mint record or introduce scopes whose sole declared grant path is
operator promotion, except the Device-use permissions `coding:exec` and
`approval:full-access`. This restriction covers both invitation modes, the final
scope kept when confirming an existing request (including operator-created or
older browser offers), and newly added scopes on paired Devices. In particular,
a host session must not convey `relay:manage`, `access:approve` or
`consent:decide` authority to invitees. It can narrow a pending grant or remove
an existing permission; retaining an existing protected permission is not a new
promotion. Raw operator request-time approval and explicitly promoted
`access:devices` administrators retain their existing authority. Devices
without owner-device standing that carry inherited `access:manage` remain refused. This deliberately trusts
the host-issued browser session, including code on its origin, with Device
administration. The operator native-consent path still requires `local-grant`;
the separate personal-analytics requester path uses only its transaction-bound,
host-retained session and cannot borrow operator authority. Browser Device
administration custody grants neither native path. The chosen
scope is shown before the grant is created and again on the resulting offer.

Operator-created invitations can record approval at creation (`approval:
'on-create'`). The private offer stores that decision; its challenge authorizes
one recipient for exactly the recorded scope until expiry or cancellation.
A signed-in account or a Tailscale sign-in not confirmed as the operator's
still needs a matching number and approval.
The requester cannot choose this mode or enlarge that scope. Such invitations
must be ordinary Devices and cannot carry `access:manage` or protected
operator-promotion scopes. This service rule applies to operator callers too:
a preapproved bearer invitation bypasses the later decision where protected
promotion would be reviewed. `coding:exec` and `approval:full-access` remain
available as explicit Device-use grants. A leaked invitation can be redeemed by
its first holder; use request-time approval when the operator needs to identify the recipient
before granting access. Default API offers, unsolicited access requests, and
**Connect a device** use request-time confirmation. Publishing the Station on
the tailnet or entering another address in that panel still requires the
approver to type the device's matching number. The host CLI can explicitly
approve at creation.

Two other paths do not go through the preset selector at all, and both
default to the historical four-token grant rather than Standard:

- The server-side fallback when a caller creates a pairing offer without an
  explicit `scope` is the four-token default, not Standard or all current scopes —
  `DevicePairingService#createOffer`'s default. The pairing UI and
  `station environment offer` send an explicit scope (Standard), so this
  fallback is reached by the desktop SSH launcher's `--payload-only` offer, a
  caller bypassing the UI, or a pre-#1098 integration, and exists to keep
  those paths functioning rather than silently narrowing them.
- The Device same-origin "Request access" flow (the short-lived access request
  a browser or the Station app makes directly to the Station, described below)
  sends an explicit scope: Standard plus `coding:exec` and
  `approval:full-access` (full device access), never `access:manage`. Only a
  caller that sends no scope (the share-answer prompt, Station peers through
  `station environment access request`, older clients) still gets the
  four-token default including `access:manage`. The operator still sees the
  true requested scope and approves, trims or denies the named request on the
  host before any credential is issued. The approval surfaces leave the two
  elevated scopes out unless the approver ticks them, so a reflexive approval
  grants neither. The confirm route applies the same default to an approval
  that names no scope, except for scopes the operator put in a pairing code.
  Such an approval is still judged by what was asked for. Only the operator
  credential, a local grant, the host browser or an owner device may keep one,
  or a host shell that would give the new device owner standing, and every
  other approver is capped at its own scope. A device approved as the
  operator's own that may work and open a terminal has owner-device standing.
  The two scopes change nothing there, so the approval says what the device can
  do instead of offering them. That is the accepted residual of a reflexive
  approval by the operator.

Beyond the presets, the operator adds elevated scopes to an already-paired
device, never silently at pairing (a device may ask for `coding:exec` or
`approval:full-access`, and only the operator may keep them when approving),
using `station environment access scope <device> --add|--remove|--set <scope>`
(#1796). `POST /api/pairing/devices/:id/scope` accepts the operator credential
or a device deliberately granted `access:devices` directly. An operator session
instead receives a 202 transaction and must confirm that exact action with a
fresh passkey assertion on the consent origin. Remote CLI and UI calls use
their authenticated principal; the host CLI still proves Station-home possession
before sending its operator credential. Holding `approval:full-access` permits
using full access, not changing device grants. Legacy `access:manage` remains
ungrantable and confers no device administration.

`access:devices` is powerful: its holder can grant other device permissions,
including full access, even when it does not hold those use permissions itself.
The operator deliberately delegates administration, not a subset-copy operation.
A stolen credential with this explicit grant can therefore change device access
until the grant is removed or the credential revoked. There is no passkey
step-up on this scoped path. Operator passkey enrollment remains separate;
operator sessions add inventory reads and S4's per-action transaction path ([operator device access](../design/operator-device-access.md), #3257).
Account-bound guest principals remain restricted by their separate route
allowlist: it excludes device administration even with an Admin group and an
`access:devices` grant. Use an operator-approved personal Device or the host
operator channel. The CLI reports this policy refusal distinctly.

Scope, revoke and remove check current authority before their commit. The service
also revalidates the administrative credential; scope parsing that yields cannot
keep a grant after its holder has been revoked or demoted. Administrative changes
emit a credential-free audit event naming the actor Device and target Device,
and durable revocation provenance records `device-access` or `operator-passkey`
for those paths rather than claiming the raw operator credential performed it.

Each change is sent with the scope it replaces (`expectedScope`) and a
concurrent change returns 409 `scope_changed` instead of being overwritten;
the change drops the device's live terminal and voice leases. One such scope,
`approval:full-access`, is the only way a device may choose approval mode
`never`. Its refusal (403 `approval-full-access-not-granted`) names the
device, the refusing Station and the operator's grant command, derived from
the request's verified credential; it discloses no credential and grants
nothing. When the device's person is in the Member group (#3557), the refusal
says so (`grant.groupLimited`) and names People as the first step, adding the
grant command (as `grant.groupLimited.cli` and a final step, never as an
alternative) only when the device's own grant also lacks the scope. Removing the scope, or revoking the device, refuses the device's
next full-access request and resets the full access it had already granted:
each conversation it put at full access gets a new Ask decision attributed to
the operator. Attribution is exact, from the server-derived actor on the
decision or beside the start's `host` stamp. The sessions its grant unconfined
run confined again, because the stamp is checked against the grant at every
turn start and respawn. A running turn finishes; the next one is confined and
asks. With no decision standing, the confinement change itself makes the next
turn re-apply the engine's mode confined (#2898), so no engine keeps its start
posture past its next turn. A turn that started unconfined cannot be extended
by steering: Station refuses a steer into it (`confinement-changed`), so new
instructions wait for the confined next turn. Answers to that turn's own
questions and approval requests still reach it (an accepted residual; Stop
now ends it). Each session still running
unconfined is listed until then, and the operator can stop it at once from the
revocation notice. Full access from the
operator, another device, or an Agent or Station default on someone else's
session is listed and left alone. So are live sessions started before
grantors were recorded (at most 50, with the total).

Enforcement is a single route -> required-scope table
(`src-server/security/pairing-route-scopes.ts`) consulted by one piece of
middleware, never scattered per-handler checks. Every authenticated HTTP route
family and both the terminal and voice WebSocket upgrade paths are listed;
Ordinary GET/HEAD routes require `orchestration:read` and ordinary mutating
methods require `orchestration:operate`; explicit family and leaf rules can
require a different tier. Another Station's connection is also held to a fixed
[list of calls](../../src-server/security/station-connection-calls.ts), checked
before any route; any other request gets `403 station_connection_refused`, and
the connection opens no terminal or voice socket.
All `/api/registry/sources` methods require
`access:manage` plus a separate Station operator principal check in the handlers.
Child-work instruction history inherits `orchestration:read`, but the bounded,
separately paged read also checks current principal and Session/child ownership
before and after reading; unavailable ownership returns 404 with no-store.
The `steerChildWork` command requires current Session read and mutation authority.
For forwarded Station-control callers, the ingress guard re-resolves and
re-authorizes the caller after asynchronous adapter resolution and before
dispatch. A claimed instruction with an uncertain acknowledgement stays
indeterminate instead of being sent again. The Station-owned journal is deleted
with the Session while client-input key tombstones prevent cross-Session reuse.
These are source boundaries, not native-device or hosted journey qualification.
The #3994 socket at `/api/terminal/socket` uses the main API listener. Since
part b2 it is admitted before its upgrade by a single-use ticket minted by
`POST /api/terminal/tickets` through the ordinary HTTP admission pipeline (see
[Terminal socket on operator devices](#terminal-socket-on-operator-devices-3994)).
It admits the operator in person and the operator's own paired devices, even
on loopback. Project/binding
session checks, replay acknowledgement, strict input sequencing and bounded
credit apply before terminal effects/output. The `terminal:observe` token
is explicit operator promotion only and changes no preset or default grant.
Members' devices, account principals, personal access tokens, agents and
plugins remain refused. The
[transport boundary](../design/terminal.md#transport-implementation-boundary-3994-part-b1)
separates real-socket fixture evidence from live remote qualification.
The socket additionally admits only HTTP/HTTPS OSC 8 link metadata and
discards a current observer's complete mouse/focus input reports. Core retention
reserves configured journal/tail limits against global budgets; request-triggered
eviction requires operate authority on the victim's stored Project/binding and
never chooses a live session. POSIX scoped-session cleanup freezes and kills
discovered owned descendant groups. The retained legacy listener and raw history
remain separately owned during migration; these changes do not qualify
physical native, Windows/ConPTY, account or broker terminal admission. Personal
access tokens and account-bound Devices are refused at the ticket mint.

### Terminal socket on operator devices (#3994)

Owner decision (2026-10-31): every one of the operator's own paired devices
counts as the operator for `terminal:operate` and `terminal:observe`, whether
it reaches Station through a same-origin reverse proxy, a tailnet name, the
relay's HTTP route or a native shell. "Own" is server-derived on every check
([`isOperatorsOwnDevice`](../../src-server/security/coding-authority.ts)): a
`device` credential whose current record is tied to no person, is not a
delegation grant, is not a personal access token, is live and is not awaiting
ownership confirmation. A device
tied to another person (a member, #3557) is refused, as are the internal
principal and any request that may be an agent's; #2497 confinement for
non-operator members is a separate program and is not widened here.

- **Admission before upgrade.** A client first calls
  `POST /api/terminal/tickets`, which requires the operator test above, a
  current principal and at least `terminal:observe` (the pairing table refuses
  personal tokens). The response is a 32-byte random ticket, valid for 30
  seconds and redeemable once. The client offers it as a WebSocket subprotocol
  (`station.terminal.ticket.<ticket>`) beside the version subprotocols
  (`station.terminal.v2`, `station.terminal.v1`); the server selects only a
  version, so the ticket is never echoed, never
  enters a URL, access log or referrer, and only its SHA-256 digest is kept.
  Redemption consumes it whether or not the upgrade then succeeds. A change
  of user or loss of access invalidates the ticket. The gateway also checks
  open sockets on heartbeat and closes them with `1008 terminal_access_ended`
  if the user changed or lost access. An upgrade
  without exactly one valid ticket gets `401` before any socket, parser or
  timer exists, so an unauthenticated peer cannot hold a pending slot.
- **Not a credential.** The ticket is not an operator or Device credential: it
  authorizes one upgrade for 30 seconds and carries the minting Request as the
  socket principal. Every later operation re-checks that principal as current
  and re-reads its device record and scope; revoking or rebinding the device
  refuses the next operation and its output. A socket's maximum lifetime is one
  hour (close `4000`), after which the client reconnects with a new ticket.
- **Origin.** Ticket-bound upgrades do not consult the browser Origin
  allowlist. The ticket is obtainable only through an authenticated,
  CORS-governed HTTP request, so a cross-site page cannot ride ambient cookies
  to a socket; native WebViews and tailnet or proxy hostnames (whose Origin
  the old allowlist did not know, the cause of the phone's close `1006`/`403`)
  are admitted through the same HTTP decision that admits their other requests.
- **Native shells.** Desktop, iOS and Android fetch the ticket through their
  host-owned native HTTP transport, so the renderer never holds the bearer, and
  open the socket to the selected direct origin. No Rust WebSocket bridge
  exists. Physical-device qualification is recorded with the change, not here.
- **Fairness and reserved slots.** At most 64 sockets in total and eight per
  identity (a device id, else a digest of the credential). Eight slots are
  reserved for the operator in person, so the operator's own devices, or a
  runaway client, cannot lock the host's own browser or desktop out. Each
  identity may hold eight unredeemed tickets (256 in total).
- **Relay and shared addresses.** No admission state is keyed by network
  address. A relay, reverse proxy, tailnet exit or carrier NAT shared by
  several devices therefore cannot be blocked by one of them, and a failed
  redemption backs nothing off. Guessing a ticket is infeasible (256 bits);
  the mint itself sits behind the ordinary HTTP authentication limits.
- **Liveness.** The server pings every 15 seconds and terminates a peer that
  missed the previous pong. Every capacity or lifetime close terminates a peer
  that ignores the close handshake after one second.
- **UI server hop.** The CLI's UI server forwards only the
  `/api/terminal/socket` upgrade to the loopback API listener and strips every
  `x-station-*`, `tailscale-*` and forwarding header; it attests nothing. The
  ticket is the only admission, so a forged proxy header gains no authority.
- **Broker routes.** A browser broker route (WebRTC DataChannel) has no
  WebSocket path to Station; the client refuses raw terminal egress there
  before minting a ticket. That egress stays closed until a broker transport
  for the socket exists and this model is updated.
- **Agent commands and restart.** On a personal host an ACP engine's
  terminals are command sessions in the same store, recorded under the
  agent session's Project (or a reserved `.agent-terminals` Project) and its
  `thread:<id>` binding. The operator, and their own devices with
  `terminal:observe`, can therefore read an agent command's sanitized output,
  and with `terminal:operate` type into its input; no other principal gains
  either. The agent's requested directory must lie inside its session's
  directory. The engine chooses the program, so a command runs only under its
  session's execution authority (#2497): a session whose server-derived
  confinement is `host` (started by a caller who may grant full access) in
  its own `thread:<id>` binding, checked before the record and at the spawn.
  A `workspace` session's command is refused with the reason and nothing
  starts, on a host without terminal sessions too: Station has no sandbox for
  it. `restart` requires `terminal:operate`, re-resolves the launch
  profile instead of storing a program, keeps the directory inside the
  binding, and refuses server-owned launches and command sessions other than
  package scripts, which it resolves again by name.
- **History and restore (#3994).** `GET /api/terminal/history` needs
  `terminal:observe` and `DELETE` needs `terminal:operate`, both refusing
  personal tokens and requiring the same operator test; usage lists only
  sessions the caller may observe and clearing only those it may operate. The
  usage answer names the history directory, a host path the operator already
  sees in Settings. Moving that directory is a settings write an agent is
  refused; it must be absolute. Journals are private to the user Station runs
  as: on Windows, where file modes set no ACL, each is created under a
  protected current-user DACL, and a location where one cannot be established
  is refused in Settings and for new terminals. A session list or journal read
  under `terminal:observe` alone omits the launch directory and process id,
  and no read returns where history is stored. A shell reopened after its host
  restarted is a login shell in its recorded directory, only while that
  directory lies inside its binding as it resolves then, read under the
  binding's recorded owner (#492); otherwise it stays ended with the reason
  recorded and shown; no
  command, agent or server-owned launch is replayed. `adopt` on the existing
  open route grants nothing new: it returns a running shell in the same
  binding under the same operate check.
- **Scripts and agent runs (#3994).** Listing a binding's package scripts
  needs `terminal:observe`; running one needs `terminal:operate` and runs only
  a name the binding's `package.json` declares, through a package manager the
  server finds. An agent's `terminal_run` records a request and runs nothing.
  At most three requests wait per chat and 64 across all chats; past that a
  request is refused rather than queued.
  `POST /api/terminal/runs/:runId/approve` needs `terminal:operate`, the same
  operator test and sending to the conversation, refuses personal tokens and
  any request that may be an agent's, and starts that one command once as the
  approving person in the agent's thread binding. It refuses a directory that
  no longer resolves to the one shown, and remembers no approval. The command
  is the agent's text, run by the platform shell with the person's authority,
  so the exact command and directory on the card are the control.

### Owner-device standing (2026-11-02)

Owner decision (2026-11-02): on a personal Station, the owner's own paired
devices act as the owner within their granted scope. A device paired with
limited access can still receive an operator-only refusal. Multiplayer
authority (people, groups, sharing) starts mattering only once the owner
shares a Project or invites someone.

**Who holds it.** Server-derived on every request by
[`DevicePairingService.credentialHasOwnerStanding`](../../src-server/services/ssh/device-pairing-service.ts)
and bound once at the auth boundary as `standing: 'owner-device'`: a current
`device` credential that is tied to no person, is not a delegation, a
personal access token, a relay alias, a home-possession credential or a
device still finishing relay enrollment or awaiting ownership confirmation,
**and whose effective scope already
carries `orchestration:operate` and `terminal:operate`**. A hosted tenant
never grants it. Read-only and single-purpose grants (`read-only`,
`delegation`, `inference`, `home-transfer`) never hold it. Revoking,
rebinding or narrowing the device removes it on the next request.

**Why it adds little reach.** A device holding `terminal:operate` already
has an interactive shell on the host as the Station account (#3994). Anything
the operator in person can do through the API, that shell can already do.
The standing removes refusals rather than granting a new capability.

**What it grants.** Exactly the standing of Station's own launcher browser
on the host (`ui-bootstrap`):

- it resolves to `human:local:operator`, so operator-principal gates pass;
  every act still carries the device's id in its client origin (principals.md
  R1);
- it satisfies the home-operator checks (`isBoundRuntimeOwner`, the
  Project-membership `operator()` check, the telemetry-companion,
  relay-management and engine sign-in leaves), and "the operator in person"
  for commands, working folders and full access. A full-access grant still
  names the device as grantor, so revoking it resets what it granted (#1796);
- `resolveGrantedScope` reports `access:manage` for it, derived per request
  and never stored, so the `access:manage` route tier admits it. No other
  tier widens;
- `credentialMayManagePairing` admits it, so it can pair a phone (a
  pre-approved single-use offer), read pending requests and the device
  inventory, approve requests, and change or revoke ordinary devices, with
  the host browser's limits: device grants only, never a delegation, never a
  protected administration or consent scope
  (`isProtectedPairingPromotionScope`, and the existing `access:devices` and
  `home:control` refusals). Its ingress admits the reachability leaves
  (`/api/pairing/reachability` and `/tailnet`, `/tailnet/remove`), but the
  route refuses it: changing this computer's Tailscale Serve needs the
  operator credential or a credential held on this computer
  ([Connections](../guides/connections.md#make-this-station-reachable-from-connect-a-device));
- the [Paired Station chat bridge](../design/chat-composer.md#paired-station-foreground-chats)'s
  enumerated mutations under `/api/environments/peers/:id/chat-api`, matched by
  the shared [method/path/body policy](../../src-server/routes/environments/peer-chat-policy.ts) in
  [`EnvironmentSecurityService.authorizeCredential`](../../src-server/services/ssh/environment-security-service.ts),
  so the owner can chat on a paired Station from a phone. The bridge's own
  allowlist and agent-origin refusal still apply, and the receiver still
  checks the saved peer grant. The exact leaf
  `POST /api/environments/peers/:id/conversation-handoffs`
  (`isPeerConversationHandoff`) is admitted the same way: it sends history the
  caller can already read here to the paired Station under the saved peer
  grant. On that Station, `POST /agents/:slug/conversation-imports` accepts only
  an authenticated delegation Device (another Station's grant at the operate
  tier) and names the sender by the Device name it requested at pairing, which
  this Station's operator approved, never from the body. The imported rows are
  the sender's claim and carry `importedFrom`. Every seed built from them (the
  first turn, later Agent/engine handoffs, successor Sessions) and the target
  Agent's memory copy quote each line, including after a shortening cut, so
  none can pose as a turn. Conversation summaries (`POST
  /agents/:slug/conversations/:id/summary`) read the copied rows too and quote
  them the same way; context-compaction summaries read runtime events, which
  never include them. `read_conversation` returns `importedFrom` with each such
  row. A row the sender itself imported keeps its origin ("Laptop, via Studio
  Mac"): only the last hop is verified (this Station's own pairing record);
  earlier hops are the sender's claim. Origins and titles are cleaned of
  controls, terminal escapes, bidi embedding/override/isolate controls and
  invisible fillers; joiners, variation selectors, weak direction marks and
  emoji tag sequences stay, so real names in any script survive. A label left
  blank, or holding only joiners or marks, is refused, and any length bound cuts
  whole graphemes from the earlier hops, never the verified last one. Transcript views show
  them as ordinary user and assistant rows. Pairing a Station therefore
  lets it author a conversation's earlier history on this one. Owner standing
  alone does not authorize peer setup. A local launcher or desktop sign-in
  can use the [reviewed enrollment preview](#server-owned-station-peer-enrollment).
  Direct writes, replacement and removal require the operator credential.

The [tunnel boundary](../../src-server/routes/environments/peer-chat-routes.ts)
negotiates `peerChatTunnelV1` and receiver `delegationLocalConversationV1` through
an authenticated `chat-connection` descriptor. The descriptor exposes identity,
principal namespace and an operation ceiling, never the outbound credential.
Allowed families cover bounded conversation/history/request/usage/catalog/media
reads, the exact `GET /api/settings/managed-policy` approval-summary read, live
orchestration events and enumerated send, command, inbox, staging and
checkpoint mutations. Unknown methods, leaves, query keys and commands are denied.
Receiver schemas reparse bodies; foreground targets must be explicitly current.
The receiver's [orchestration locality guard](../../src-server/routes/orchestration/orchestration.ts)
also prevents continue and inbox operations from reaching an onward environment,
including a saved/default remote target. Agent-origin requests cannot use the tunnel.

The [stream forwarder](../../src-server/services/remote-stations/remote-station-forwarder.ts)
preserves event bytes and backpressure, owns cancellation and rechecks source and
peer currency before chunks and during idle periods. Revocation closes the stream;
the next authenticated request must establish current access. A close is not an
invented authorization-expired SSE event or proof that remote execution stopped.

Receiver authentication refusal is source-authored HTTP **424**, carrying the typed
[target refusal observation](../../packages/contracts/src/peer-chat.ts), original
target and mutation key. It never becomes a source 401 that retires S's Device.
Raw upstream responses remain relayed and cannot acquire S's verified envelope.
Only the current, target/key-bound source observation proves a pre-dispatch refusal;
unknown or lost responses retain uncertainty. A confirmed acceptance outranks a
later refusal. Receiver attachment upload grants travel only in the exact staging
header, separately from the source credential authenticating the tunnel. Binary
media uses bounded byte forwarding and validated response headers, not text decoding.

**What it does not grant.** No mint-time possession proof: everything keyed
on `isBoundLocalGrantMintedOperator` (native consent custody, outside-agent
host proof, Station-control external clients, plugin host approval while the
consent listener is down, binding a verified person at approval) stays
host-only or passkey step-up. The raw operator credential's device-admin
routes, operator passkeys, people, groups and tokens keep their S4 passkey
step-up. It never becomes an `operator-session`.

**Residual.** A stolen, unlocked owner device is the owner until it is
revoked, as it already was through its terminal. Same-origin plugin code on
an owner device's app origin can reach the same API the device can; that
residual is the host launcher browser's, now extended to the owner's other
devices. Revoke a lost device from any other owner device or from the host.

The voice ticket requires `orchestration:operate` and refuses an
account-bound device and any personal access token whatever its scope (#3586). The terminal socket ticket
requires `terminal:observe` or `terminal:operate` and refuses the same callers. Pairing-family routes
have additional credential-kind and explicit approval-leaf rules described
above; a generic operate grant cannot reach them. A
route the table does not recognize fails closed — denied, with a loud server
log — rather than defaulting to allowed; a test enumerates the live route
surface against the table so a new authenticated route shipped without a
scope entry is caught before merge. A read-only credential can therefore read
and stream permitted HTTP state but receives `403 insufficient_scope` for
pairing-scoped mutations. The terminal socket ticket mint refuses it because it
lacks `terminal:observe` and `terminal:operate`. Although the Station operator bootstrap credential
is not itself a pairing grant,
[`resolveGrantedScope`](../../src-server/services/ssh/environment-security-service.ts)
reports `DEFAULT_GRANT_PAIRING_SCOPE` for it: the frozen four tokens, excluding
`inference:invoke` and later promotions. Operator-specific route authority is a
separate check, not a claim that this credential carries every scope.

The engine sign-in exception admits a currently verified operator to the profile
index, account metadata, and the account-login leaves, and the person at the
host (the launcher's signed-in session) to the account-login and accounts leaves
only, not the profile-management ones, and the handler admits that person only
when no saved profile is addressed: a saved profile's sign-in still needs the
operator or an explicit `engine:login` grant. One predicate decides this for the
login routes and for the accounts read's `allowed.signIn`, so the read cannot
advertise what a route refuses. A paired device needs explicit
`engine:login`; agents and read-only devices are refused. Account metadata projects references, labels,
authentication state and observed login support; it excludes paths, commands,
environment, policy and diagnostics. Current authority is checked before private
work and publication. The account-login leaves also serve an engine's default account (Claude Code and
Codex, never Muse). What a default login runs and where it writes are not
steerable by a connection edit: the program is the one Station resolves for the
engine, its environment is Station's own scrubbed one (Station's boot secrets
are removed after every overlay) plus the credential namespace Station derives,
and a connection that keeps a config home of its own, or moves the credential store
with `CLAUDE_SECURESTORAGE_CONFIG_DIR`, or whose launch authenticates with a Connect
through proxy key or an explicit credential instead of the engine's CLI login, is refused. A login is
identified by its engine and canonical credential namespace, and by an attempt
id the sheet makes, so a cancel is effective before the start has registered
anything and never reaches another engine or attempt. The attempt is pinned, when
it starts, to its connection, account, engine and namespace: its status, code and
cancel use that pin and not the connection's current configuration, and editing the
namespace settings while it is live is refused. The default account's status check
runs from the same resolver, never the connection's saved overlay. Which namespace
a login lands in is chosen by saved connection settings (`useAppHome`, `configHome`,
and the same selector saved as a variable in the env map), so an edit that changes
any of them needs sign-in authority (`engine:login` or what the login routes accept
for the default account; otherwise 403) and is refused (409) while a login for that
connection is running or still starting. The Connections screen offers the switch
only to the operator or a device that may manage access, so nothing the screen
offers is lost; the pin keeps a login that was already started on its namespace.
Every default-account start, code and cancel names its attempt, a cancellation id
is remembered only after the caller and target are validated (and scoped to the
namespace the caller was authorized for), and every manager lookup by id is
constrained to the pinned namespace and connection. A default-account start also
names the namespace the person was shown and is refused if it is not the current
one. The namespace-affecting writes (PUT, and POST naming an existing
registration) and the sign-in start share one per-connection critical section, so
a write admitted first cannot commit during the start's capability probe. What a
held message may run on is enforced where the engine's credential selection is
made: the first send carries `expectedCredential` and the runtime refuses it, with
`execution_credential_changed`, when its own selection (the Agent's pin, the
connection's active saved account, the default account's namespace) differs or
cannot be read. The check is made again, from the same settings snapshot, where the
adapter builds the spawn environment (the app-home and the connection launch
reads), so no change between the early check and the launch can run a held message
on another account. A replay of the held message from the device's outbox states
the same account again. The same settings snapshot also says what will authenticate
the launch: a held first send is refused if the connection was switched to a proxy
key or an explicit credential after the sign-in was shown, since the account that
received the sign-in would not be the one the message runs on. Claude's login runs as an
owned process tree whose stop must be confirmed before a retry is accepted.
Codex and Muse device codes and Claude browser codes stay within the engine-owned login;
raw CLI output is private. Saved Claude profiles override both the config root
and secure-store root so an ambient Keychain namespace cannot select another
profile's account.

Engines run as commands (the `/acp/connections/:id/sign-in*` and
`/credentials/:name` leaves, [acp-sign-in.ts](../../src-server/routes/connections/acp-sign-in.ts))
have no profiles: their sign-in acts on the engine's own login on the host.
Starting, reading or cancelling one, and storing or removing an engine key, are
`engine:login` leaves whose exception is the operator in person: the operator
credential, a home-possession credential (the host browser's sign-in link,
the desktop app) or a Device with [owner-device standing](#owner-device-standing-2026-11-02), as the handler and its view's `allowed.signIn` read it. The
profile leaves above keep the verified-operator exception. A request that may
be an agent's is refused. A terminal sign-in runs the connection's own program
with arguments taken only from the engine's live handshake, never from the
request, so a paired device also needs both `coding:exec` and
`terminal:operate` to start it. Since #3994 b2 it is a server-owned
`TerminalSessions` launch under a scope no Project can take; a client attaches
to it by id through the terminal socket, with the operator test above and
`terminal:operate` to type. Its
session is closed at a 15-minute deadline and the view only attaches while
it runs (`attachOnly`), never opening a fresh shell. Any other
method goes to ACP `authenticate` on a short-lived process with a five-minute
deadline; only https links from its stderr are relayed, and the server opens
none. The attempt read is `engine:login` because it carries those links. A
stored key lives in `security/engine-credentials.json` (0600, its own document,
not the tool-server store), is accepted only for a variable the built-in
descriptor lists, is never returned or logged, and is added only to that
connection's engine processes and status command. Station answers an
engine's credential callback only through a reviewed engine-credential
binding, from its engine host-auth vault, for a process it launched from a
built-in descriptor with that binding's delegation arguments; every other
credential callback is still refused (ADR 0013, narrowed by the
[engine credential provider decision](../decisions/engine-credential-provider.md)).

An engine installer (the built-in recipes, Claude Code and Codex) is a
reviewed command run on the host as the account Station runs as. Only the
Station operator can start, watch or stop one, from the host's own browser or
from one of the operator's paired devices with owner-device standing (a device
paired with limited access is refused); an agent, an internal caller, an
automation or another device is refused with `operator_only`. Station checks
the credential each request carries, not who is at the keyboard, so a program
that holds the operator's credential can do the same. The terminal it runs in
lives under the reserved `.engine-install` scope, where `operate` is denied at
the session service, so a client can read what the installer prints but not
type into it. Stop checks the caller again inside the terminal service's own queue, just before the process is stopped, and the read reports `allowed` and `canStop` only for the pairing tier the start and stop routes require. Every installer starts with a replacement
environment (an allow-list per operating system, an empty npm user and global
config, the public registry and only the person's npm `prefix` carried over),
so Station's keys and the tokens in the operator's shell never reach them. The
installers still run with that account's access to its own files, and their
downloads are the vendor's: Station shows the exact command and checks nothing
about what the vendor serves. Only one npm install runs at a time, for the whole
attempt. A managed machine's engine policy decides which installers may run.

Remote task engines ([the decision](../decisions/remote-task-engines.md)) are a
different trust boundary: the work runs on the vendor's machines, so prompts
and repository code leave the host, and confinement and approval do not apply
there. The `/remote-task-engines` routes are behind a Feature Preview, the
managed policy's `limits.engines.remoteTasks` (off on a managed machine unless
it names the vendor), and a per-connection acknowledgement that names the
vendor. Reads are `orchestration:read` and changes `orchestration:operate`.
Storing or clearing a connection's vendor token
(`/remote-task-engines/connections/:id/credential`) is an `engine:login` leaf
with the same operator-in-person exception as an engine key. Every route refuses
a request that may be an agent's, so an agent cannot send host code off the
machine. The token lives in the engine host-auth vault in its connection's own
bucket, in a family (`remote-task-credential`) that removing an engine
connection of the same id never reaches. It is never returned or logged, and a vendor's error text and error code are
redacted of it. It reaches only that connection's vendor requests.

Quota reads remain `access:manage`: they borrow a selected account's stored token
for an outbound provider request. An engine-login grant alone admits neither
quota reads nor account creation or manual enrolment metadata. Activity uses the existing management-scoped rollup API even for local-only
reads; its engine filter does not lower that floor, grant access to another
principal's receipts or make them per-account billing.

### Principals and Project roles (authority model v2, 2026-12-20)

Owner decisions RD-1, RD-2, RD-4, RD-7 and RD-10 (see
[principals](../design/principals.md#principals-and-project-roles-authority-model-v2-2026-12-20)).
A transport carries a proof; the proof names a principal; the principal's
policies decide. A device's scope only narrows them.

- **Every device belongs to a principal.** A delegation credential is its
  remote Station, `station:<deviceId>`, a non-human principal that every
  human check refuses. A device with a person binding is that person. Every
  other `device` credential on a personal Station is the operator, narrowed
  by its scope; owner standing (above) is that binding plus a host shell, and
  only it passes the operator-in-person checks. There is no anonymous device
  principal.
- **Only the operator binds a device to the operator.** Approving a pairing
  without naming a person means "This is my device" for a request without a
  Tailscale login or under one recorded as the operator's. Under a login
  recorded as somebody else's the device waits. Under one nobody has answered
  for it waits too, once Station has read this computer's own login; until then
  it acts as the operator's. An approver acting for a
  person (an `access:approve` administrator's own person-bound device) is
  refused that answer with `approval_requires_operator`; it may approve only
  by binding the new device to the requester's verified Tailscale identity,
  recorded with the administrator as `approvedBy`. A request with no verified
  identity needs the operator. An administrator acting for a person may not
  change the scope of a device bound to the operator, so it cannot give one
  owner standing, and may not open a preapproved or delegation pairing offer,
  either of which mints a device with no person binding.
- **A narrower device never widens its principal (RD-1).** The operator's own
  device without owner standing acts as the operator, narrowed by its scope.
  Holding `access:approve` or `access:devices`, it may approve or rescope a
  device of the operator's only without a host shell: a decision that would
  give that device owner standing is refused with `approval_requires_operator`.
  Operator-only routes (plugin management, the registry, marketplaces,
  publishing and commit/push with this computer's git credentials) need owner
  standing as well as the operator's principal, and so does "This is my
  device". The Station app's local-grant session may answer it, on that route
  alone, after the app's own confirmation naming the device: the local grant
  proves the operator's authority, not their presence.
- **A device can't hand out what it doesn't hold.** Every approver but the
  operator in person and an owner device is capped at its own effective
  scope when it approves a pairing request.
- **An agent has the powers of the device that sent its work.** A turn sent or
  steered from a paired device without owner standing runs without
  bound-operator reach, though the chat stays the operator's; derived work
  (queued, scheduled, delegated) keeps the standing it was sent with. See
  [identity and access](../architecture/modules/identity-and-access.md).
  This rule governs what Station offers and accepts for a turn, not what a
  process could do by itself: an agent running without confinement runs as
  the Station OS user and can read the Station home, inside the accepted
  same-user boundary
  ([log redaction](#historical-pairing-approval-finding-pre-station2051-station1490),
  [host enrollment](#pinned-local-listener-and-host-enrollment-preview-2026-12-18)).
  For a limited device to have truly limited agents, its sessions must run
  confined ([scope model](#scope-model)).
- **One phone, one principal.** The operator credential, home possession and
  a device bound to the operator resolve to the operator whatever WhoIs
  identity rides along. A person-bound device whose WhoIs names someone else
  is refused, as before.
- **Project roles bind every principal but the operator.** A person, however
  they connect, holds exactly their Project role and sees no Project until
  added (`accountMemberCaller`). A remote Station holds no Project role and is
  refused the Project, `/api/coding`, Task and conversation routes; it runs
  only the work offered to it through the delegation path. Background work
  checks a session owner or job creator with the same rule; Station's own
  service work keeps view and execute, never approve.
- **The Project itself.** `edit` writes the brief (`goal`, `instructions`) and
  description. A Project owner can rename it. On a personal Station only
  the Station owner with full standing can delete it. A limited device of
  the owner gets 403 (`project_delete_owner_only`). Hosted Stations keep
  their tenant rules.
  Every other setting is the operator's. A principal-scoped agent request is refused
  every write to the Project itself, the operator's agents included.
- **Conversations.** The operator's personal conversations are shared only
  with the operator's own devices. Renaming, retitling, deleting, adding
  context to, clearing, forking, summarizing or reading the stats of a stored
  conversation needs its owner, or the operator outside an agent; a remote
  Station never may.
- **Scope still narrows the operator.** An answer kept for the operator that
  leads to a change (plugin proposals and plugin source statuses lead to an
  install) needs the change's scope too, so a read-only device bound to the
  operator does not see it. Relay management takes `relay:manage` alone.
- **Failures refuse.** A request whose principal cannot be resolved is 403,
  never a server error, as is another Station asking for the Project
  catalogue. A person's Task board list is empty, not refused.
- **Older peers.** A remote Station that does not declare the `station`
  principal kind reads its own principal as `human:device:<deviceId>` in JSON
  answers. The rewrite happens after every decision and names only that
  caller, so it widens nothing.
- **Notices.** A notice addressed to the owner (an approval request, for
  example) reaches only the devices bound to the operator; a notice for a
  session's readers reaches each device whose principal may read it.

**Existing devices.** No registry rewrite. Stored facts and this host's own
Tailscale login decide, never a request, and each decision is audited beside the
registry:

- **One record per Tailscale login**, the operator's or somebody else's, answers
  for everything that came under it: devices tied to it, devices tied to nobody
  that asked under it, chats, automations and personal access tokens
  (`DevicePairingService.whoseLogin`). The operator is asked once per login,
  under Needs you, and a later answer takes the earlier one's place.
- This computer's own login, as local tailscaled names it first, is the
  operator's without a question while nothing says that anybody else ever had
  access (another login, a Project member or invitation, a group assignment, a
  local account, a connected Station, a lost device list). The first login read
  is kept: a later one, after somebody else signed this computer in, proves
  nothing.
- A device tied to nobody whose login isn't the operator's is *unconfirmed*: it
  acts as itself (`human:device:<id>`, with no Project access) and administers
  nothing. While tailscaled gives no answer, one with the owner's standing
  goes on as before and a limited one waits; nothing is recorded as somebody
  else's, and Station asks again while it runs.
- A device without any login (paired with a code) stays the operator's while
  nobody else is known. Otherwise one without owner standing is unconfirmed until
  the operator answers "This is my device", or until the answers about the logins
  leave nobody else.
- Approving a new device asks whose it is whenever its login isn't recorded as
  the operator's, also while they are alone, and records the answer.
- A membership store that cannot be read counts as another person, and a decision
  that fails anywhere decides as if another person exists.

Only the operator answers (an operator passkey session confirms with a
passkey); an administrator acting for a person and an agent are refused.

Residual risks of the device owner review:

- Station trusts whatever login the host's own tailscaled names first, and
  records it for good. A host signed in to Tailscale as a housemate at that
  moment, with nothing else here that says somebody else was, makes what came
  under that housemate's login the operator's. A different login read later
  changes nothing.
- A verified login comes from the headers Station's own UI server accepts from
  this computer with Tailscale's marker. Any program on this computer can imitate
  that. It gives no access without a credential, but it can put the operator's
  login on a pairing request, which the operator sees when approving.
- No local account is exempt from counting as another person, because
  Station cannot tell a guest from the operator by name: an open invitation
  lets anyone sign up under any email, and `emailVerified` is only an OIDC
  provider's claim. On a Station with a local account the operator is
  therefore asked about this computer's own login too.
- Project sharing being off changes none of this: stored members and guest
  accounts are read from this home, and a file that can't be read counts as
  another person.

### Addresses outside Projects

Outside Projects, anyone held to Project roles (every person but the
operator, on a personal Station, with a credential) reaches only one list
of addresses,
[`personRouteAllowed`](../../src-server/runtime/bootstrap/account-bound-device-gate.ts):
their own Sessions, runs, operations, monitoring rows, usage export and
appearance; the live streams, whose frames are filtered by reader; member
search; the apps they may see; and the Agent surfaces the audience gate
answers for a member. Everything else is closed by default with
`403 station_owner_only`, decided by the address, never by a record, so it
reveals nothing about what exists. A person's token keeps the narrower
list it had. The operator's devices, Station's own server code, hosted
tenants and other Stations are not held to it. A credential that acts for
nobody (a principal that cannot be resolved, a token that stopped
resolving) reaches no more than a person. The gate decides a request with a
body exactly as one without: the HTTP layer's bounded-body copy of a request
carries the same principal resolution as the request it replaces. A test
takes the mounted routes and fails when one opens without review.

On those addresses a person may send only query names reviewed to narrow
the answer (`PERSON_QUERY_NAMES`); any other name, and the `x-user-id`
header, is refused the same way, so naming another owner (`userId` on
monitoring or insights) never widens it. A test collects the names the app
and the SDK send and fails when one sent to these addresses is not listed.
Behind the gate, monitoring and insights take a named owner only from the
operator in person with full standing; anyone else, an Agent included (it is
pinned to its Session's owner), reads their own rows. Sign-in and the app's own files
keep their query. A person's run list leaves out direct invocations and
voice turns, which are the owner's. The gate also runs after the body is
read: a request whose credential no longer resolves by then (a device or
token removed, an operator session ended, an account signed out) is
refused with `401 authentication_required`, never decided as someone it
can no longer be shown to be.

### Changing a chat

Reading a chat alone gives no right to change it. A caller may change their
own Sessions. The operator with full standing may also stop, rename or
remove a Session they can read that has a recorded owner. If the operator
has identified any part of the conversation as somebody else's, they cannot
write in it or approve a request there. They can still deny a request.
Station checks every linked Session for that answer. A send refused for
this reason returns 403 (`chat-part-somebody-elses`).

The [write check](../../src-server/services/orchestration/session-authorization.ts)
covers sending, steering, a turn's narrative and
assessment, moving the chat on the board, its context boundary, an Agent's
pull-request watch, the conversation id the Agent chat route writes
under, sharing one of its answers by link, what is pinned on its own board,
and a Task made from one of its answers, because the Task shows the chat's
words to everybody who sees the Task. A proposed change belongs to the chat it names: reading it follows
that chat's read rule, proposing and deciding it the change rule, and a
bulk decision decides nothing unless the caller may decide every change it
names; one naming no chat Station knows is the owner's alone, and deciding
it needs full standing. An ordinary access refusal looks like a missing chat.

Continuing (adopting) a Session follows the same rule when Station runs it.
A Session of an external engine lies on the owner's computer, so only the
owner continues it, never through a device paired with limited access; one
that Station doesn't know yet is treated the same. Nothing about it is
stored before that check.

Reading a chat is enough to keep one of its answers, messages or tool
results in a Task, together with the right to edit the Task's Project: each
reader of the Task still needs the chat's own read right. A Task's board
needs that edit right too.

### Open streams

A live stream is decided as it opens: who is asking, with what standing,
and so which records reach it. Before each frame, the general stream, the
Session stream, Project and Task rooms and monitoring ask again whether the
connection is still that principal, resolved afresh from the records, with
the same owner standing, and, where the sign-in provider can re-read a
session live, still signed in. Any change ends the stream at the next
record, which never reaches it; the client reconnects and is decided anew.
That covers a device removed, narrowed, answered as someone else's or
turned into a Station, and a login signed out. Rooms also ask the reader's
Project membership before each frame. Voice asks when its ticket is
presented, on every message and every five seconds. Nothing in
that check is cached between frames, except the sign-in result of a
provider that cannot re-read a session, which stands until the session's
own expiry.

### Access a device prepared

Access a paired device prepares rests on that device's right to manage
devices at the time it is used, not only when it was prepared.
[`DevicePairingService`](../../src-server/services/ssh/device-pairing-service.ts)
records the device that made an invitation (`madeBy`) and the device that
approved a request (`approvedBy`), each with its owner.

- **Not used yet.** An invitation, a code claimed from it and an approved
  request nobody has collected hold only while their maker is current: not
  revoked, still allowed to manage devices (owner standing, or a host-issued
  browser with `access:manage`; approving also allows `access:approve`), and
  still the same person's. Every change to device access cancels those that
  no longer hold, and claiming, approving and collecting each check again.
  The scope an invitation or approval gives is capped by what its maker still
  holds.
- **Tokens.** A personal token or telemetry producer token made from a paired
  device records it (`madeByDevice`), is checked again as it is saved, and
  ends when it is on record that the device was removed, given to somebody
  else or became another Station's connection. It never does more than that
  device may, and what narrowing took away does not come back. When Station
  can't tell (a file is missing, or the token is from before makers were
  kept and somebody else had access), the token opens nothing and stays
  listed until the owner keeps or revokes it: not knowing never deletes a
  token and never lets one through. A token the operator made in person, and
  another device's token of the same person, keep working.
- **Kept, and named.** Devices it approved or widened, and Autopilot and
  delegation grants it made, belong to their person and stay. A sidecar
  (`device-provenance.json`, written atomically, owner-only) records the
  approver, the devices that widened each device and the grant makers. The
  device list shows `approvedBy` and `widenedBy`; the removal answer lists
  the devices and grants in `preparedAccess` so the owner can remove them
  too.
- **The person's own work.** Chats, schedules, Agents, tool servers, SSH
  computers and share links belong to the person, not to the device, and
  stay.

Records from before Station kept the maker say it is unknown
(`approvedBy: { kind: 'unknown' }`), and tokens made then name no device, so
removing a device does not end them; revoke them separately when needed.

### Canonical usage export

`GET /api/analytics/usage-export` has an exact `orchestration:read` leaf and adds
its canonical verified-person/read-authority checks. Unbound Device attribution
and the shared local operator are refused as individual people. Explicit
personal-account selection requires the existing current membership owner set;
hosted reads retain exact owner+tenant. The response rechecks current
credential/account and owner/source facts before queued chunks leave. Cursor
fields and request-supplied identifiers confer no authority.

This source path is not a companion analytics grant. It does not reuse a peer,
provider, product or OTel credential for private sync. The separately enrolled
flow binds current source consent to one verified person/tenant/owner set and
receiving public keys, delivers a purpose-specific encrypted credential, then
requires separate exact-origin review before sending it. A key-possession proof
is not remote-person authentication. Explicit sync, invalidation replay and
bounded receiver indexing preserve source/receiver epochs and current access
checks; a saved view or historical receipt grants no read authority.

Normal home restore and in-place update rollback publish fresh recovery
provenance. Private approvals, receiving keys and export epochs bind to that
activation, so copied pre-revocation state cannot reactivate them. Legacy unbound
records refuse rather than being silently adopted. Generic stream identity is
unchanged. This negative fence is not canonical clone/mirror identity, source
shutdown proof or a companion database restore certificate.

Requester-only native consent retains the transaction secret and render nonce
in the native host, bound to profile, origin, request and expiry. Generic native
HTTP refuses the consent route family and requester-secret header; operator or
promoted Device authority cannot decide a personal transaction instead.
Current runtime/person/source checks fence queued private responses. Observed
source or person denial invalidates retained UI snapshots, so a later outage
cannot revive a known-denied copy.

Controlled mounted-route, recovery, receiver-store and SDK tests exercise these
boundaries. They do not establish real two-Station TLS enrollment, a new identity
assurance, arbitrary raw-clone detection, native OS-dialog behavior, deployed
storage durability or installed/release acceptance. Optional immutable
`terminal-outcomes/v1` grants now admit content-free completed/aborted/failed
retained summaries in Personal Insights and Profile. Reads require current
source/person authority and a synchronized checkpoint; coverage remains unknown.
See [private terminal observations](../guides/monitoring.md#optional-private-terminal-observations).
Personal incident detail remains unfinished. See
[the API reference](../reference/api.md#export-retained-canonical-usage-observations)
and [source approval](../guides/monitoring.md#source-approval-review).

### Coding routes: command execution and client paths (#2412)

`/api/coding/**` runs git, reads files and runs shell commands in a Project's
folder as the Station OS user, with that user's keys. Its family tiers
(`orchestration:read`/`orchestration:operate`) are necessary but not
sufficient, so the handlers narrow further (owner decision, 2026-09-23):

- **Project membership grants no coding workspace access.** The
  [Project-folder resolver](../../src-server/routes/projects/coding.ts) returns
  `404 Project not found` to an account member before looking up the Project,
  regardless of admission. A missing or failing membership resolver or an
  account credential that resolves to no caller receives the same response.
  The account-bound device allowlist can refuse the request earlier.
- **`POST /api/coding/exec` needs a per-device grant.** It stays at
  `orchestration:operate`, and a paired device ALSO needs `coding:exec`, an
  `operator-promotion` token: in no preset and never in the default grant, so
  no `standard`, `delegation`, collaborator-management or migrated credential
  gains it on upgrade, and older peers keep parsing every scope string they
  are issued. The operator grants it once, per device, with the device access
  editor's **Run commands** switch (`POST /api/pairing/devices/:id/scope`,
  operator or explicitly granted device administrator), and revokes it by turning the switch off; the grant is
  stored on the device's record in the pairing registry, like every other
  promoted token. The operator in person never needs it: the operator
  credential, credentials minted by proving possession of this Station's
  home (the desktop app's local grant or the host browser's bootstrap), and
  Devices with [owner-device standing](#owner-device-standing-2026-11-02), provided
  the request is not acting for an Agent. The
  [coding authority check](../../src-server/security/coding-authority.ts)
  rejects internal-token and Agent-originated requests before testing operator
  or promoted-device authority, including an internal request with no origin
  marker. The internal token is not operator-in-person coding authority.
  A refused request is `403` with code
  `coding-exec-not-granted` and a sentence naming where the operator turns it
  on; it is refused before the body is read, and nothing runs.
- **Every route that takes a client path is confined to a Project.** The
  request names `projectSlug`; the path (and `/exec`'s `cwd`) must resolve,
  through symlinks on both sides, to the Project's folder or a folder inside
  it, or to a checkout git reports as a registered worktree of the Project's
  repository (a worktree session, wherever its policy put it). A listed
  worktree counts only when its own `.git` leads back to that repository, so
  a repository cannot claim an arbitrary folder by writing
  `.git/worktrees/<x>/gitdir`. When the Project is one folder of a larger
  repository, the checkout that contains it from above is admitted for reads
  only (listings, file reads, status, log, diff, branches): git already
  reports that whole repository's status and diff from inside the Project,
  and a Task's workspace names the repository root. File edits, checkout and
  `/exec` are refused above the Project. Anything else is `403
  outside-project`, a request naming no Project is `400 project-required`.
  The one exception is `GET /api/coding/repos` without a Project, which the
  New Project form uses to ask about a folder that is not a Project yet: it
  answers the operator in person only.
- **git acts on the Project's own repository, never one a folder points
  at.** A Project's folders are member-writable, and git picks its
  repository from the folder it runs in. A `.git` file naming another
  repository, a symlinked `.git`, a git directory whose entries are links
  into another repository (down to a single linked loose object) or that
  borrows its objects (`objects/info/alternates`), and a git directory whose
  `core.worktree` names a folder above the Project would each make status,
  log, diff, branches or the repository listing report another repository on
  the host, and make checkout move that repository's branch and write its
  files into the Project. So those routes run one discovery, check the pair
  it reports with
  [the same verdict Commit and Push require](../../src-server/services/projects/git-directory-confinement.ts),
  and name that pair (`--git-dir`/`--work-tree`) on every later call
  ([`git-read-repository.ts`](../../src-server/services/projects/git-read-repository.ts)).
  The repository that contains the Project from above is used only when the
  folder above reports the same pair itself. A refused folder answers `409
  git-dir-outside-project` with a reason that names no host path; the
  repository listing still lists it, without a branch. Worktree
  provisioning, its preflight, the independent-review workspace and the
  review lens policy read require the same of the folder they are given.
  Checkpoint capture, restore, the checkpoint reads and the delete and
  prune paths resolve the folder's repository once the same way and run
  every git call on the Station-owned directory described below; the
  delete and prune remove files only under the common directory that
  check reported, through folders that are ordinary folders. STILL OPEN:
  the pull-request repository context, the workspace identity key, the
  Task workspace binding and the Project identity and resource reads of a
  checkout's remotes still let git discover the repository from the folder.
  They read (a branch name, a remote address, a repository root) and write
  nothing; through a planted `.git` they report another repository's.
- **A read runs git on a git directory Station owns, not the repository's.**
  A repository's config can name programs (a clean filter, a diff driver,
  an external diff), and it can be rewritten in place, or have a
  `config.worktree` created beside it, between Station judging it and git
  reading it. A read therefore builds a git directory of its own
  ([`git-read-repository.ts`](../../src-server/services/projects/git-read-repository.ts)):
  the repository's configuration as `git config --list` reported it once
  (includes resolved, per-worktree configuration folded in,
  `extensions.worktreeConfig` not carried, so git opens no included file
  and no `config.worktree` later), its HEAD, a copy of its index, and
  `objects`, `refs` and `packed-refs` linked back to the repository.
  `info/attributes`, hooks and reflogs are not carried; in-tree
  `.gitattributes` can only select a filter or driver the copy does not
  define. Every command that prints a diff also runs with `--no-ext-diff`
  and `--no-textconv`. The File Preview's per-file Changes read
  (`POST /api/projects/:slug/file-preview/changes`) is the same read: it
  resolves the file's folder against the Project (or the Session's own
  checkout) the same way, runs its `diff` on the same kind of directory,
  and answers `503 repository-busy` as below; deterministic tests drive a
  `.git` file, a linked `.git`, alternates, `core.worktree` above the
  Project, each program key, and a `config.worktree`, a `.git/config` and
  a `.git` swapped between the judgement and `git diff` through that route.
  Measured this round (git 2.50.1, APFS, a process
  flipping every 20 ms): with `.git/config` rewritten in place to name a
  clean filter, the planted program ran on 0 of 100 reads (51 answered
  `repository-config-refused`, 47 `repository-busy`, 2 read the clean
  config); with a `config.worktree` naming it created and removed under
  `extensions.worktreeConfig`, 0 of 100 (32 refused, 68 busy). Checkpoint
  capture, restore and the checkpoint reads run on the same kind of
  directory; with `.git/config` rewritten every 30 ms, a planted clean
  filter ran on 0 of 60 automatic captures (38 captured, 22 refused).
- **A write that must land in the repository (checkout, a `worktree add`
  for provisioning or the independent review) runs git with its own git
  directory named and Station's copy as the common directory**
  (`GIT_COMMON_DIR`). git reads its configuration from the common directory,
  so the judged copy is the only configuration it has, while HEAD, the
  index and the HEAD reflog are written where they live, and a new branch,
  its reflog and a new worktree's entry go through the copy's links into
  the repository (git names the entry by its real path; measured on
  git 2.50.1). Measured this round with `.git/config` rewritten in place
  every 30 ms to name a smudge filter: the previous round's checkout ran it
  on 41 of 100 checkouts, this one on 0 of 100 (68 checked out, 32 refused
  the config they met). Deterministic tests rewrite the config after the
  judgement and before `checkout` and `worktree add` start, and show the
  checkout, branch and reflog in the repository itself.
- **A read is checked again after it ran.** git opens the copy's links by
  path when it runs, so a `.git` swapped after the check, or a folder above
  the repository renamed away and another put in its place, would still be
  followed. After a read the routes compare the identity and change times
  of every folder from the member-writable root down to the repository, the
  `.git` entry, every directory the check listed, and the files that steer
  git (`commondir`, `config`, `config.worktree`, `info/attributes`,
  `packed-refs`, `HEAD`) with what they were before, discard the output on
  any difference and read again, up to four times; a repository that keeps
  changing answers `503 repository-busy` with `Retry-After`, which is not a
  refusal. Measured this round, 500 requests each over status, log, diff,
  branches and the listing, with nothing of the outside repository in any
  answer: `.git` flipped between the member's repository and a file naming
  another (2913 flips), a link to another (2779 flips), and the folder
  above the repository swapped for one holding such a file (633 flips). The
  cost: a repository being written continuously reads as changing. A commit
  every 0.5 s and a `git add` every 0.2 s were answered on 60 of 60 reads
  each; a tight loop writing a new object every few milliseconds was
  answered `repository-busy` on 60 of 60. This is a detection, not an
  atomic open. It relies on the file system recording change times: a
  folder directly inside the member-writable root is watched by its own
  change time, which a rename updates on APFS (measured). It does not cover
  a hard link to another repository's object, which takes an account that
  can already read it.
- **A write is checked immediately before it starts, not made atomic, and
  the moment between that check and git opening the path is open.** A
  checkout writes HEAD and the index by the repository's own path. Measured
  this round, 300 checkouts each, `.git` flipped with a 30 ms dwell on each
  side: swapped for a file naming another repository, the previous round
  moved that repository's HEAD on 39 of 300, this round on 0 of 300 (git
  failed on 113 of them); swapped for a link to it, 24 of 300 before and
  between 0 and 15 of 300 across six runs now (2, 3, 12, 0, 1 and 15; the
  rate rises with host load, up to about 5%), each reported as
  `repository-changed-during-write`;
  with a 200 ms/50 ms dwell, 2 of 300 before this round. No file of the
  other repository was written into the Project in any of these runs. The
  numbers fell because the pre-write check is now followed directly by the
  spawn; they are not zero and are not claimed to be. A checkpoint capture
  builds its objects in a Station-owned directory
  (`GIT_OBJECT_DIRECTORY`) and moves them into the repository only after
  the check: under the link flip the previous round wrote 43 of the
  Project's objects into the other repository over 80 captures and no ref;
  this round 0 objects and 0 refs (46 captures refused, 30 degraded, 4
  refused for HEAD state). The move and the ref write still go by path,
  as do a checkpoint delete or prune (`rm` under the common directory that
  was checked) and the branch and worktree entry a `worktree add` writes.
  Closing these needs git, and Station, to act on an already-opened
  directory, which neither does.
- **A nested repository is never entered or reported.** A submodule's git
  directory and config are the member's own, and with `diff.submodule` set
  git runs another git inside it. Every command runs with
  `--ignore-submodules=all`, `diff.ignoreSubmodules=all` and
  `status.submoduleSummary=false`, so a changed submodule does not appear in
  status or diff at all, and neither Commit nor a checkpoint records a
  nested repository's commit (a nested `.git` file can name any repository
  on the host, whose commit id would otherwise be published).
- **A Project has worktrees only when its repository is its own.** The
  registered-worktree reach above is git's worktree list as seen from the
  Project's folder. A `.git` planted at the Project's root naming another
  repository would make that repository's checkouts "worktrees of the
  Project", so
  [the listing](../../src-server/services/projects/verified-worktrees.ts)
  answers only when the Project's own repository passes the verdict above;
  otherwise the Project has none, and every route (file reads and edits,
  `/exec`, checkout, git reads, a session's workspace directory) answers
  `403 outside-project` for them. STILL OPEN, by choice: a linked worktree
  is vouched for by its registration in the repository it belongs to, and a
  registration left behind by a worktree that was removed without `git
  worktree prune` vouches for whoever recreates that folder's `.git` file.
  Station cannot tell that file from the one git wrote.
- **No git read fetches, and none runs a repository's credential helper.**
  A repository can declare itself a partial clone with an object missing;
  any command that touches the object would then fetch it from the
  repository's own remote and run its own `credential.helper` as the
  operator. [The git runner](../../src-server/utils/git-exec.ts) gives every
  command that is not itself a network command no transport
  (`GIT_ALLOW_PROTOCOL`), no lazy fetch (`GIT_NO_LAZY_FETCH`) and no
  credential helper. A genuine partial clone (`--filter=blob:none`) is
  therefore read like any other repository, and a read that needs an object
  it has not fetched answers `409 object-not-available` instead of fetching.
  The coding reads, checkout, checkpoints, worktree provisioning and the
  review workspace also refuse a repository whose own configuration sets an
  unrecognised `extensions.*` or a key naming a program, a network target
  or a file git reads by name
  ([the list and its basis](../../src-server/services/projects/git-repository-config.ts));
  an `include.path` of a file inside the repository is admitted (resolved
  once into the copy), one from outside is refused by that name. Commit and
  Push, which read the repository's configuration themselves and are
  network commands, refuse every include, a partial clone and every
  `http.*` key as well. A refusal names the keys and the command that
  removes them, and for `filter.lfs.*` (`git lfs install --local`) the
  global install that applies by design. Measured this round on git 2.50.1
  only. NOT_VERIFIED: older git (`GIT_NO_LAZY_FETCH` is ignored before
  git 2.45, where the refused transport and the cleared helper are what is
  relied on; the copy relies on `GIT_COMMON_DIR`, git 2.5 and later, and on
  `worktree add` naming the new entry by its real path through a link,
  seen on 2.50.1), newer git, and Git LFS itself (a global `filter.lfs.*`
  is the operator's configuration and runs as in a terminal; not run here).
- **Choosing a Project's folder takes the same authority as running
  commands.** The folder is what every route above is confined to, so setting
  `workingDirectory` on `POST /api/projects` or changing it on `PUT
  /api/projects/:slug` is allowed only for the operator in person or a device
  holding `coding:exec` (one derivation, `src-server/security/coding-authority.ts`,
  read by both gates). Anyone else gets `403 working-directory-not-granted`
  and nothing is saved; an update that sends the folder the Project already
  has is not a change. Turning `copyEngineChats` back on (`false` to `true`) on
  `PUT /api/projects/:slug` takes the same authority, because Station then
  copies chats that other tools keep on this computer; without it the answer is
  `403 copy-engine-chats-not-granted` and nothing is saved. Raising the
  full-access default has its own check, described below. Every other Project
  edit keeps its operate tier.
  The same rule is applied, as a separate check per route, to these routes and
  to no others
  ([`working-directory-authority.ts`](../../src-server/routes/working-directory-authority.ts),
  reading `mayChooseWorkingDirectory` beside the Project gate); a paired
  device that lacks `coding:exec` gets the same `403
  working-directory-not-granted` and nothing happens:
  - a session start whose `target.workspace` is `{ kind: 'directory' }`:
    `POST /api/orchestration/chat`, `/chat/delegated`, `/chat/background`,
    `/conversations/:id/handoff` and `/delegations`;
  - `POST /api/tasks/:taskId/dispatch` and `POST /api/starter-work/launch`
    (`start-task`) with a `runtimeConfig.cwd` other than the folder of the
    Task's own Project (naming that folder is not a choice, and the Project
    page sends it);
  - `POST /api/projects/attach` with a `workingDirectory`, and `PUT
    /api/projects/:slug/identity/execution-root` setting a path (clearing it
    is not a choice).

  The check fails closed: a request is refused unless it is Station's own
  server code or the operator in person or a device holding `coding:exec`, so
  a kind of caller added later is refused until it is decided. `terminal:operate`
  is not the authority by itself: a `delegation` device, a device tied to a
  person and any other `standard` device need the grant. The owner's own
  standard Device counts as the operator in person through
  [owner-device standing](#owner-device-standing-2026-11-02). A `kind: 'project'` target is already confined to that
  Project's folder and is unchanged, and a station-control tool call is
  confined by `scopeDispatch`. Not a folder choice, so unchanged: the
  Project-confined coding routes and the Task `workspaceBinding` paths (below).

  Choosing a command, or code Station will run, takes the same authority,
  decided by the same check (`refusesWorkingDirectoryChoice`), with its own
  code, `command-not-granted`, and nothing saved or run. It covers exactly:
  - `PUT /api/connections/:id` and `PUT /config/app` for a native engine's
    program setting, edits to environment variables whose names do more than
    supply credentials, and removal of variables that affect routing or
    execution. A save that changes the launch target or execution environment
    also requires the caller to re-enter the values they want to keep. A
    program value sent back unchanged, including the empty value a read shows
    for an invalid saved path, is not a change and is kept as saved. The
    `engine-launch-settings` Feature Preview gates choosing a program (a
    change answers 404 `feature_preview_disabled` while it is off); it grants
    nothing, and the command check above applies the same way with it on or
    off. Environment writes are not part of the preview.
  - `POST /acp/connections`, and `PUT /acp/connections/:id` when `command`,
    `args` or `cwd` change (an empty `args` or `cwd` is the same as none;
    renaming, toggling, listing, removing, reconnecting and checking are
    unchanged; reconnect and `POST /acp/connections/:id/check` re-probe the
    stored command and cannot change it);
  - `POST /acp/registry/:id/install` for a public agent registry listing,
    whose program name and arguments come from the registry rather than from
    Station's own catalogue (adding a built-in engine is unchanged);
  - `POST /integrations` and `PUT /integrations/:id` when `command` or `args`
    are set or change, when a record that holds a command but did not launch it
    (a URL transport) is changed to launch it, and when any value is submitted
    for `env` or `secretEnv` on a command-launching (stdio) server. The child
    receives `env` and the resolved secret env as its environment
    (`mcp-manager.ts` `withResolvedMCPEnvironment`, then the stdio transport),
    and any variable can steer a launched program (`NODE_OPTIONS`, `PATH`,
    `BASH_ENV`, `PYTHONPATH`, `LD_PRELOAD`), so there is no key list. Removing a
    stored key (`removeSecretEnvKeys`) and an empty `env` are not refused, and
    `env` on a server that launches nothing (a URL transport) is allowed;
  - `POST /api/plugins/install`, `POST /api/plugins/:name/recover`,
    `POST /api/plugins/:name/update`, `POST /api/registry/plugins/install` (also
    reached through `POST /api/registry/agents/install` for a plugin id) and
    `POST /api/registry/integrations/install` (a marketplace manifest names the
    command it stores). The operator-only plugin gate
    (`plugin-operator-authority.ts`) runs first; this check is in addition;
  - `POST /api/projects/:slug/flow/runs/:runId/evidence/command`, which runs the
    command line the body names;
  - `PUT /config/app` when `terminalShell` changes. An agent's station-control
    call (the Station-internal principal, otherwise exempt) may not change it,
    in the tool (`update_config`) and in the route, as it may not raise the
    default approval mode (the Station's, or a Project's new-chat mode through
    `PUT /api/projects/:slug`) to full access;
  - `/api/secret-bindings`, which the default grant reaches (it includes
    `access:manage`, which is not `coding:exec`): `POST /:id/bind` with an
    `integrationId`, `POST /integrations/:id/migrate-stored-env` and its alias
    `POST /:id/migrate-stored-env`, and `PUT /:id` for a binding that is
    already bound to a server, when that server launches a command (the same
    inference as above; a server that cannot be read counts as launching one).
    A bound value becomes the launched command's environment, so attaching one
    or changing the value of one that is attached chooses that environment.
    Unbind, revoke, create, list and get are not refused, and a binding to a URL
    server or an ACP provider header is not either. A bind is checked before the binding
    is read, for a missing or hidden binding too (a binding created between the
    route's read and the service's would otherwise attach unchecked), so a caller
    without the grant gets `command-not-granted` for a missing, hidden or visible
    instance binding alike, and one with it gets the service's 404. A bind of a
    person-owned binding is the one skip: it still gets the service's 400 (it
    can never be granted to a shared integration, and an owner never changes),
    because nothing can attach. There is no
    exemption for a person's own token on a command-launching server: person-owned
    bindings cannot be created or granted today, and an integration definition
    declares no per-principal environment variable name (`credentialOwnership` is
    a flag for per-person OAuth tokens on URL servers, with no env name; a stdio
    server's `env` keys are instance-level) One device cannot hold both
    `access:manage` and `coding:exec` (a scope edit cannot re-grant
    `access:manage`), so in practice only the operator passes these;
  - `POST /api/registry/agents/install` when the id is not a plugin the plugin
    resolver knows: the agent face delegates to the same provider `install`
    that copies a plugin tree into the plugins directory
    (`json-manifest-registry.ts` `install`, `agentRegistry().install`), which
    startup and `/api/plugins/reload` would then load, so it takes the same
    authority as a plugin install.

  The accepted cost: entering an API key for a command-launching tool server
  from a paired device without `coding:exec` now needs the grant, or the
  operator on the host. A secret binding is not a way around it.

  Checked and not run-new-code or a command choice: the ACP registry install
  (the command comes from the built-in registry or an installed plugin), ACP
  provider settings (a URL and headers), `/api/connections` and `/api/providers`
  (their `config` names no executable that is read; Claude's executable is the
  installed copy), scheduler jobs (a prompt for an Agent), Agent definitions
  (they reference tool servers by id), Skill `command` (a slash-command word),
  marketplace source management (it lists and fetches; nothing is executed
  until an install, which is guarded), `POST /api/plugins/preview` (it fetches
  and reads a manifest; it is operator-only under the plugin lifecycle rule
  below, because it reads host folders and dependency facts), `POST /api/projects/:slug/plugin-draft/lease` (it starts a bundler
  build of the Project folder: the build is Station's own esbuild run in a
  disposable child (`plugin-draft-build-process.ts`, `plugin-draft-build-child.ts`)
  with a minimal environment (`PATH`, temp and Windows basics), a Station-owned
  plugin list and the tsconfig parsed rather than run (`packages/shared/src/build.ts`),
  so no script, config or package hook from the folder is executed; the bundle is
  only served, and runs when a viewer's tab loads it), `POST /api/plugins/reload` (reconciles plugins already installed),
  plugin command effects (they act on already-installed code; plugin grants
  and settings, which steer it, are operator-only under the plugin lifecycle
  rule below), and the Agent and skill registry installs (prompts and text).

- **Station plugin lifecycle is the operator's.** Every installed plugin is a
  Station plugin whose screen code loads in the operator's own window, so
  preview, install, recovery, update (direct, managed and registry), removal
  (including through a plugin-provided registry layout or agent id), settings
  and secret fields, contribution overrides, permission grants and
  withdrawals, and Turn off and Turn on need the operator in person or one of
  their own devices with owner-device standing, and never an agent
  (`src-server/routes/plugins/plugin-operator-authority.ts`, built on
  `isOperatorInPersonNotAgent`). The check runs before any lookup, so installed,
  hidden and absent plugins answer a refused caller identically. Another
  person's device is refused even with `coding:exec`; this narrows the earlier
  "a person's own device may install" rule (#2323 S5 review M6), which comes
  back only as user plugins a person installs for themselves. A person asks the
  operator instead, through the existing plugin proposal; only the operator and
  Station's own agents may name a host folder as its source. Bundle delivery
  follows the caller's visibility projection. Turning a plugin off emits
  `plugins:browser-admission-changed`, and open shells rebuild their plugin
  registry, so code that is off stops in windows that had already loaded it.
  Every read addressed by plugin name (settings, changelog, providers,
  overrides, permissions, the plugin's server routes, Kits inside its folder)
  answers a hidden plugin exactly as an absent one; retained generations,
  trusted-permission approvals and layout-catalog and Kit writes are
  operator-only. `POST /api/plugins/validate` reads a host folder only for the
  operator or `coding:exec`, otherwise only uploaded `plugin.json` text, and
  names installed conflicts only to the operator.
  Withdrawing the Home role, removing by registry agent id, sight grants,
  marketplace sources and `POST /api/plugins/reload` are the operator's too;
  Station's internal token resolves as the operator but is refused on them
  (RD-10).
  Agents never write a person's apps: every write under `/api/me/layouts`
  refuses a request that may be an agent's, including Station's internal token.
  Residual, accepted: JavaScript that already ran in a window cannot be
  force-unloaded. Withdrawing a plugin (turning it off, removing it, hiding it
  from a viewer, or it no longer being ready) disposes it in every open shell
  that receives the change. A shell that missed it re-checks whenever its
  event stream opens again, including after a long sleep or a rebuilt stream,
  and retries a check that failed; until that check succeeds, withdrawn code
  can keep running there. A bundle that ignores disposal keeps running until
  the window reloads: the window says "{name} is no longer available" with
  Reload, and tries to reload each time it is hidden, through the browser's
  normal unload, so an unsaved-work prompt can keep it open.
  Route tests: `plugin-operator-lifecycle.routes.test.ts` and
  `personal-layouts-agent-proposes.test.ts`. Task
  `workspaceBinding` paths are not a folder choice either: Task creation
  (including the starter launch's task) derives the binding from the Project and
  refuses a contradicting path (`task-graph-service.ts`, pinned by its test), so
  the folder the Task output reader later reads is always the Project's.

  A saved SSH Environment's dispatch that names no Project is pinned by the
  sender to a `{ kind: 'directory' }` workspace at the verified project path and
  travels with this Station's outbound peer credential. The sender cannot know
  whether the receiver's operator granted that device `coding:exec`, so the
  folder is still sent, which keeps the granted path working, and a receiver's
  `403 working-directory-not-granted` is answered here with a fixed sentence
  (the receiver's own text is never relayed) naming a Project or the grant.

The same owner also gates elevation to the `never` approval posture through
`mayGrantFullAccess`: an Agent cannot grant full access to itself or another
session. A non-Agent operator-in-person request or an explicitly promoted
`approval:full-access` Device is required. This does not remove an Agent's
separately admitted engine shell or make same-OS-user execution isolated.

What this does not close, stated so nobody assumes it does:

- **Still exposed in the git confinement**, each measured as stated above
  unless marked NOT_VERIFIED: a `.git` swapped in the moment between the
  pre-write check and git opening it moves another repository's HEAD on a
  checkout (0 to 15 of 300 under a 30 ms link flip, rising with host load); the move of a checkpoint's
  objects, its ref write, its delete and prune, and the branch and worktree
  entry a `worktree add` writes go by path after the check (0 of 80
  captures reached another repository under that flip; the `worktree add`
  writes were not flipped this round); objects are read through links, so a
  swap during a checkout can serve another repository's content into the
  files it writes (0 of 600 checkouts wrote one here); a hard link to
  another repository's object is not a link to the check; a continuously
  written repository is answered `repository-busy`; a FIFO planted as
  `.git/config` holds a read for git's 10 s deadline and answers 504; a
  git failure's `400` body quotes git's command line, host paths included,
  as it did before this work. NOT_VERIFIED: Linux file systems (ext4, XFS,
  Btrfs document the change-time behaviour relied on, and a coarse-clock
  stamp could miss a swap-and-restore inside one tick), Windows (the tests
  skip there; junctions stand in for links), git other than 2.50.1,
  hard-linked object stores, Git LFS, reftable repositories as linked
  worktrees (refused), a Project that is a submodule's checkout.
- **Accepted, and the only thing this rule leaves open at the
  `orchestration:operate` tier**: enabling, reconnecting or starting a tool
  server or engine connection whose command was chosen earlier (by the operator
  or by a granted device). A device can start what was already stored, and
  cannot change the command, its arguments, its folder or its environment. It
  runs no code that was not chosen under the authority above.
- `terminal:operate` (in the `standard` preset) already opens an interactive
  shell on this host. A `standard` device therefore runs commands whatever the
  Run commands switch says: the switch narrows only devices without the
  terminal, such as `delegation` peers and collaborator-management browsers.
  It does not take the terminal away from a device that has it.
- Confinement binds a request to the Project it names. A device allowed to
  run commands may point a Project's folder anywhere, and the containment
  follows; that device could already reach anywhere through `/exec`.
- The registry stores the current scope, not a durable scope-change history.
  Successful access mutations also emit `station.device_access.changed` through
  the runtime logger, with actor/target attribution and no credentials. A
  dropped observation cannot undo a committed decision. Session `host` stamps
  and full-access resets remain separate per-conversation attribution.

### Cross-station reads

An SSH environment's local tunnel (`GET /api/environments/ssh/sessions`,
station#1097) lets this Station's server process read another, remote
Station's orchestration session summaries — titles, project slugs, assigned
agents, and models — for the Home work list's remote-session cards. The tunnel
only transports bytes. The
[remote session reader](../../src-server/services/ssh/remote-session-reader.ts)
resolves the environment's enrolled outbound peer bearer and sends it to the
remote Station. The [runtime route wiring](../../src-server/runtime/routes/runtime-routes.ts)
supplies the peer credential store. A missing credential or remote authentication
rejection is reported as `authenticationRequired`; loopback arrival does not
bypass the remote Station's authentication.

**Machine load.** A connected Station can read how busy this machine is
(CPU, memory and disk space levels with the numbers behind them) only while
the owner shares it with that connection. The
[load route](../../src-server/routes/system/resource-posture-routes.ts)
checks the [stored choice](../../src-server/services/peers/machine-load-sharing.ts)
before and after it samples. Its answer has no process, path, Project or
Session details. Delegation credentials are refused on
`GET /api/system/resource-posture`, which their read scope used to admit.
The choice starts on when the owner approves a new connection with the box
ticked, and off for every other connection. Only the owner in person can set
it, at the host, through an operator passkey session, or on one of their own
devices with owner-device standing. `access:approve` and
`access:devices` alone cannot, and an agent request is refused. A missing or
unreadable store shares no load. The choice does not cover the stable facts on
`GET /api/system/machine`: a grant with `orchestration:read` can read the
platform, architecture, total memory and CPU count. The [sending
relay](../../src-server/services/peers/peer-machine-load-service.ts) presents
its credential only after the saved address identifies itself as the same
Station. It accepts no caller address, refuses redirects and bounds the
answer at 4,096 bytes.

Opening one of those SSH session rows reads its history through the same tunnel and
bearer (`GET /api/environments/ssh/sessions/:environmentId/:threadId/history`,
[route](../../src-server/routes/operations/ssh-environments.ts)). This
includes external Claude, Codex, OpenCode and Grok sessions. The remote
Station discovered those on its own host with its own follower, so no
transcript path, source handle or provider home crosses the tunnel: the remote
answers its ordinary bounded `window-v1` session read, and the remote Station
authorizes it. The relay never dials an environment that is not already
connected. It refuses a page that names a different session, carries more
than 2,000 events, or whose response passes 262,144 bytes. The byte limit
covers a remote that ignores `view=window-v1` and sends its whole detail. A
current remote's window answers at most 64,000 bytes. These pages are
refused, not truncated. It caps a page at the remote route's own 20-turn and
512-character cursor bounds. The list asks the remote for its newest 200
sessions (`limit=200`) and is capped at 8,388,608 bytes, which holds 200
summaries at the largest measured size. An older remote that ignores `limit`
sends every session. The cap would hold about 2,000 typical ones, but the
list's 2-second fetch deadline usually expires first on a remote that large,
so such a remote mostly reads as unavailable. One Home list read fans out to
at most 16 connected environments at once, and there is no server-side
single-flight across overlapping reads. The accepted worst case is therefore
16 × 8 MiB (128 MiB) of buffered remote answers per read in flight. A remote's
search answer is capped at
262,144 bytes. Past either cap the answer is not parsed. The existing status
then reports the remote as unavailable (list) or unreachable (search), even
though it did answer, and this Station logs the refusal by environment id
alone. Only the page's own top-level fields cross. The
session summary and each event are relayed as the remote's authorized read
returned them: the events are the transcript, and the summary has the same
shape, working folder included, that the list already relays to this caller.
The environment name on the result comes from this Station's profile, never
from the remote's answer. A remote 401 is reported as `authentication_required`
with a 409, never as a 401 from this Station, which a client would read as its
own credential being refused. The read is view-only: this Station offers no
continuation of a remote session.

The remote Station authorizes the outbound peer bearer, and that bearer is
Station-wide: it does not say which local caller asked. So every read of
another Station through this one admits only the person that bearer stands
for: the list, the history read, and the remote part of message search
(`GET /api/conversations/search`). This is the same rule the paired Station
chat relay applies over the same credential. One
[read authority](../../src-server/security/remote-station-read-authority.ts)
decides all three. The caller
must be the bound owner, the request principal must still be current, and the
request must not be one an agent could have sent (an agent tool origin or the
internal token). Any other paired device, including an operate-scoped device
bound to another person, gets 403 and nothing is sent to the remote. A Station
whose runtime composed no read authority fails closed the same way. A hosted
Station has no tenant binding for the bearer, so it serves neither read
(404) and searches no remote Station. Its handshake withdraws
`remoteSessionHistory` to match. A refused caller's message search still
returns their local results. The remote part is withheld entirely: no remote
Station is named and no bearer is sent.

Separately, disclosing that read to a caller of this Station is gated at
`orchestration:operate` here — deliberately stricter than the
`orchestration:read` the rest of the `/api/environments/ssh` family uses for
this Station's own SSH profile/connection metadata, which carries no other
station's data. A Read-only-preset paired device can see this Station's own
state but not another station's, until the operator (or a Standard-or-above
device) chooses otherwise. This is an owner decision to tighten now — it can
be loosened to `orchestration:read` later if that turns out to be overly
strict in practice, but the reverse (loosening first, discovering the
cross-station exposure later) is not how this shipped.

Mechanically, this endpoint is `pairing-route-scopes.ts`'s worked example of
a leaf override: the route table normally classifies at route-FAMILY
granularity (one entry per mount prefix — see that file's module docblock),
so a new endpoint added under an already-covered prefix silently inherits
the family's tier by default. That is the wrong outcome for an endpoint
materially more sensitive than its family, so this one instead has its own,
longer-prefix table entry that wins under the scope table's longest-prefix
matcher.

At exchange, a device session's granted scope can never exceed the scope of
the grant (offer) it was exchanged from — a session cannot accumulate more
authority than what was offered and confirmed.

Every device paired before this feature shipped is migrated to the default
grant (the historical four scopes) the first time its registry loads, in
place, with no forced re-pairing: the pre-scoping registry format recorded a
single fixed scope marker meaning "every capability," and the four scopes
that existed then are the faithful reading of that marker. It is deliberately
*not* re-read as "every capability that exists now" — a migration is a
faithful translation of an old record, never a re-grant.

### Fleet inference (station#1398)

`inference:invoke` gates the `/api/inference/**` family: read which local
models this Station contributes to its owner's fleet, and ask for a model
completion on one of them. It is not `orchestration:operate`, and the
distinction is the point — that scope authorizes starting arbitrary agent
sessions and driving turns here, and "let my laptop use my workstation's GPU"
must not imply "let my laptop run agents on my workstation." The family is
completions only: no tools, no filesystem, no session creation, and no
`delegate_task` reach. Full design in `docs/design/inference-fleet.md`.

Only the `inference` preset grants it, and it is absent from the default
grant, so no credential in existence before this shipped gained fleet
invocation by upgrading. Contributing is separately operator-opt-in and
default-off (`AppConfig.fleetContribution`), so the scope alone reaches
nothing: a peer holding it against a non-contributing Station receives a
named refusal saying so.

Two hardening decisions specific to this family:

- **`GET /api/connections/model-inventory` is raised to `inference:invoke`
  AND narrowed to the contributed subset.** Both halves, deliberately
  together. The scope raise uses the same leaf-override mechanism as the
  cross-station read above; the payload is now `station.fleet-contribution/v1`,
  identical to `GET /api/inference/manifest`.
  Raising the tier alone would have been worse than doing nothing: it hands
  the full launchable enumeration to precisely the fleet-peer class the
  completion route's refusal parity exists to keep from learning what this
  Station has but has *not* contributed. A peer that cannot discover a
  withheld model through `POST /api/inference/completions` must not read the
  whole list here.
  This narrows a shipped route — the measured blast radius is the SDK's two
  inventory functions with no in-repo call sites (renamed to
  `fetchContributedModelManifest()`/`useContributedModelManifestQuery()` so
  the payload change cannot land silently), plus any out-of-repo SDK embedder
  holding a `read-only`/`standard`/`delegation` credential. Same reasoning as
  cross-station reads: tightening now is reversible, discovering the exposure
  later is not.
  station#2051 resolves the residual tunnel disclosure: this route, like every
  protected route, rejects a bare loopback or SSH-forwarded request with
  `401 authentication_required`. The contributed subset remains the only
  credentialed HTTP projection; the un-projected inventory is in-process only.
- **Historical distinction, retired by station#2051.** `/api/inference/**`
  previously opted out of a generic loopback compatibility floor. The runtime
  now applies the credential requirement to every protected family, including
  IPv4, IPv6, IPv4-mapped loopback, and malformed `Authorization` requests.

A third decision belongs with these two, on the WRITE side. Enabling
contribution is an ordinary `PUT /config/app` write at `orchestration:operate`
(see `docs/design/inference-fleet.md` §5.4 for why that tier was accepted
rather than narrowed), and that acceptance rests on the flipper gaining
nothing — true only while it cannot also invoke. So a presented credential
holding `inference:invoke` is refused any write to `fleetContribution`,
covering `connectionIds` as well as `enabled`. Without that guard, a single
`orchestration:operate inference:invoke` grant could enable contribution, name
a billable hosted connection, and spend the owner's money with no operator
involved at any step.

A caller that presents no credential is rejected by runtime authentication;
this guard is reached only for a verified bearer, device session, or exact
Station-internal token attestation. In particular, a bare SSH forward cannot
enable contribution or name a billable connection. The guard remains necessary
because an authenticated peer carrying `inference:invoke` must not authorize
its own serving capacity.

Whether this Station is *currently* contributing is never on the public,
unauthenticated handshake. The handshake carries only the static
`fleetInference` protocol-support flag ("this build understands the
`inference:invoke` token"); participation is readable only after
authenticating, from `GET /api/inference/manifest`. Advertising participation
publicly would let any LAN or tailnet scanner enumerate which of the owner's
machines have GPUs.

### Local model gateway and language servers

The `local-v1-gateway` preview admits the three exact model gateway paths
through runtime HTTP admission. All require a current `inference:invoke`
bearer grant, a directly connected loopback socket, and a loopback Host.
Forwarding evidence, cookie-only authentication, internal attestation, and
general personal access tokens cannot authorize the gateway. The Anthropic
API key header carries a Station credential and goes through the same
verification as a bearer. An enabled gateway can spend credits on the default
models of configured connections. Station resolves the model again at
execution, and gateway responses and observations omit provider credentials.

The `lsp-code-intelligence` preview uses the native Project turn's private
workspace binding. The operator chooses an absolute server command and a root
that resolves to the session workspace in the Station process environment. Tool callers
cannot select either one. Station confines requested files and returned
navigation locations to the bound workspace and owns the server trees.
The server runs as the Station user, so binaries, plugins and workspace
configuration must all be trusted by the operator. See
[gateway and language server setup](../reference/local-v1-gateway.md).

### SSH environment host alias, and the host key that actually gates it (station#1144, revised)

`POST /api/environments/ssh` (`SshEnvironmentService#add`, mirrored by the
`create_ssh_environment` station-control tool) registers a profile that a
later `connect_ssh_environment`/`.../:id/connect` call uses to open an
outbound SSH tunnel authenticated with **the operator's own ambient SSH
identity/agent** — the same identity a human would use from a terminal on
this machine. `hostAlias` accepting any string matching
`/^[A-Za-z0-9_][A-Za-z0-9._-]*$/` is not the same guarantee as `hostAlias`
naming a host the operator's own SSH config actually knows about: `ssh -G
<alias>` resolves an alias with no matching `Host`/`Match` stanza just as
cleanly as a configured one, echoing it back as a literal hostname with the
current user and port 22. Left unconstrained, `create` + `connect` together
are an SSRF-shaped primitive — an outbound TCP/SSH connection attempt to any
host reachable from the Station machine, requested purely by a string.

The Station-control create and connect tools require the centrally verified
`OPERATOR_MUTATION` policy: a bound caller acting for the operator. The
[policy table](../../src-server/tools/station-control-policy.ts) is enforced
by the [authority guard](../../src-server/security/station-control-authority-guard.ts)
mounted before the [runtime routes](../../src-server/runtime/routes/runtime-routes.ts).
Possessing `orchestration:operate` alone does not admit an Agent to these
operations; caller assurance and recorded principal ownership matter.

This still permits an admitted operator-bound Agent context to invoke the
tools without a separate person-only confirmation for each call. Prompt
injection reaching that context remains a threat, and an admitted connection
uses the operator's ambient SSH identity. The central guard neither replaces
host-key verification nor isolates arbitrary code running as the same OS user.

**The control is the host key, not the config stanza.** Station never writes
host trust. EVERY process Station starts that can open a session pins the
same policy on its own argv, where no ambient `~/.ssh/config` can relax it —
the server's two, and the desktop app's:

- the probe (`buildSshReachabilityArgs`, `openssh-reachability.ts`):
  `BatchMode=yes`, `StrictHostKeyChecking=yes`, `UpdateHostKeys=no`, and an
  explicit `UserKnownHostsFile` carrying the store list `ssh -G` resolved for
  THAT host;
- the master session (`buildOpenSshMasterArgs`,
  `openssh-environment-adapter.ts`): `StrictHostKeyChecking=yes` and
  `UpdateHostKeys=no`. The known_hosts LOCATION is deliberately not
  overridden there — an operator's configured `UserKnownHostsFile` is their
  trust store, and replacing it would reject hosts they legitimately
  confirmed.
- the desktop SSH launcher (`ssh_args` / `forward_args`,
  `src-desktop/src/ssh_launcher.rs`, reached by the Tauri `ssh_env_probe` and
  `ssh_launch_start` commands): the same
  `StrictHostKeyChecking=yes` + `UpdateHostKeys=no` pair, before the `--`
  terminator so `ssh` reads them as its own configuration, and likewise no
  `UserKnownHostsFile` override. This path opens a remote shell and a port
  forward as directly as the server's does; until sol's D5 delta review it
  was the one Station SSH surface still inheriting ambient policy, so under
  `accept-new` it could accept and record an unseen key.

The server's two therefore read the SAME store. The probe used to force
`~/.ssh/known_hosts`, which made the two paths ask different questions about
the same host: one trusted only in a configured store failed the creator's
probe, and appending to the default file could make the probe pass while
CONNECT still refused because its store stayed empty. The probe already runs
`ssh -G`, so the resolved `UserKnownHostsFile` list comes from that single
resolution and is passed explicitly — the trust store stays the operator's
choice, and stays legible in the argv rather than ambient. When `ssh -G` is
unusable the probe falls back to OpenSSH's own default rather than guessing.

Without those two options the master session inherits the ambient policy,
and under the widespread `StrictHostKeyChecking=accept-new` (or `no`)
OpenSSH silently accepts *and records* the key of a host nobody confirmed.
Pinning them makes registering a profile inert on its own: a profile for an
arbitrary host cannot become a session unless that host's key is already in
the operator's known_hosts, which only the operator can put there.

An unknown host is therefore a first-class, actionable outcome rather than
an error. The probe reads (never writes) the presented key with a bounded
`ssh-keyscan` and returns `unknownHost { fingerprint, keyType,
knownHostsLine, trustCommand }`; the Connections creator renders the
fingerprint to verify out-of-band and a Copy button for `trustCommand`. The
`action` sentence is composed from `trustCommand`, so the text the user reads
and the command they paste cannot diverge.

`trustCommand` appends the EXACT bytes that produced the displayed
fingerprint — `printf '%s\n' '<knownHostsLine>' >> <the first resolved
store>`, shell-quoted — and reaches no network. It deliberately is NOT a second
`ssh-keyscan … >> known_hosts`: nothing would bind that scan's result to the
fingerprint on screen. The host can answer differently the second time, and
an unrestricted scan appends every algorithm it offers, so a user who
carefully verified an Ed25519 fingerprint could end up trusting an ECDSA key
they never saw and that `ssh` may then negotiate. The verification ritual has
to bind, or it is theatre. The line is also rebuilt from the three validated
fields (host pattern, key type, base64 key) rather than passed through
verbatim, because `ssh-keyscan` output is remote-controlled text on its way
into a shell command a human will paste.

A **changed** host key never gets this treatment — offering to append the new
key would be one click to trust exactly the interception OpenSSH just refused
— so it keeps the `ssh-keygen -R` + review-in-a-terminal path.

**Retired: the configured-alias gate and `allowUnknownHost`.** The earlier
control required `hostAlias` to match a concrete `Host` stanza found by
`discoverOpenSshAliases`, unless the caller set `allowUnknownHost: true`.
Two problems retired it. First, a `Host` stanza is not a trust decision
about a machine — it is a convenience record, and the check could not read
`Match` blocks or wildcard patterns, so it rejected aliases that were
genuinely configured. Second, the flag was a caller-set boolean in front of
the gate: any caller willing to type it (including the agent-tool path this
section is about) turned the gate off, while the Connections UI sent it
automatically. It read as an audit signal and derived nothing. The alias
format guard (`requireOpenSshAlias`) stays — it is what stops a flag-like or
metacharacter-bearing string reaching argv.

**Residual, disclosed.** This paragraph describes server profile
registration followed by server CONNECT specifically; the desktop launcher is
a separate entry point, pinned above, that profile registration does not
mediate at all. Registration itself is no longer gated: an
`orchestration:operate` credential can store a profile naming any
format-valid host. `connect` cannot establish an authenticated SSH session when
the host key is unconfirmed. The handshake can still contact that host before
refusing its key; host-key verification is not an outbound network allowlist.
A hostile registration can add a profile row and, for an already trusted host,
attempt an authenticated connection using the operator's SSH identity.
Probe-driven outbound attempts are bounded separately by the admission control
described below.

### SSH probe admission control (sol review, D5 finding 4)

`POST /api/environments/ssh/probe` starts real `ssh` processes against a
caller-named host. Unbounded, an authenticated `orchestration:operate`
credential could use it as an internal port-22 scanner and as a process
amplifier — every request holding processes for up to
`SSH_PROBE_MAX_SECONDS`.

Two bounds, both in `ssh-probe-admission.ts` and applied by the route:

- **one in-flight probe per principal**, keyed by the same
  server-established `BudgetPrincipal` the mutation budget uses (a hash of
  the verified credential, never a caller-supplied header), and
- **three in flight across the whole server**, so many principals cannot sum
  to an unbounded process count.

A refusal is `429` with `Retry-After: SSH_PROBE_MAX_SECONDS`, the SUM of the
probe's three sequential legs — `ssh -G` resolution, the connection attempt,
and (for an unknown host) the key scan. It used to be the attempt's ceiling
alone, so a caller who waited exactly that long could arrive while the first
probe was still scanning and collect a second 429: a header that tells you
when to come back, and is wrong. Each leg is derived from the constant its own
runner applies, so re-timing or adding a leg moves the header with it.

Each attempt runs as its own **process group** (`detached: true`) and is
killed as a TREE. `execFile`'s `timeout` signals only the direct child, and
`ssh` is rarely the only process it started: a `ProxyCommand` (which
`ProxyJump` compiles to) is an arbitrary program — `nc`, `cloudflared`,
`aws ssm start-session` — that OpenSSH does not necessarily reap. Killing the
tree is what makes the probe's time bound a bound on processes rather than
only on the `ssh` binary.

How that is done is per platform, chosen by `planProcessTreeKill`: POSIX
signals the group with `process.kill(-pid)`; Windows has no process groups
and does not support negative-pid signalling, so it runs `taskkill /T /F
/PID`. Before that branch existed the Windows path fell into the same
catch-and-kill-only-`ssh` fallback, which is precisely the leak this bound
exists to prevent. Disclosed test coverage: the real-process test uses
`pgrep`/`ps` and genuine POSIX process groups and proves only that path; the
platform SELECTION is unit-tested with a mocked platform, and no run on a
real Windows host backs the `taskkill` behaviour itself.

### Matching numbers on access requests

A requester controls its device label and can send a look-alike request while a
person is connecting their own device. The receiving Station assigns six random
decimal digits, including leading zeros, to each request that waits for human
approval. The Station keeps values distinct across pending requests and recently
decided requests until their original expiry, at most five minutes. Only the
requester’s response carries the value. Approver lists, notifications, attention
items and consent reads expose the request and its entry requirement.

An approver types the digits displayed on the device. The Station establishes
approval authority before comparing and requires deny authority before a
mismatch can turn a request down. A complete entry gets one comparison against
the pending request. A correct entry approves it and a wrong entry ends it.
Missing or malformed input leaves the request pending. Operator sessions and
account-bound reviews collect the digits on the separate consent origin. They
verify the session, origin, nonce and fresh passkey assertion before comparing.
At commit they recheck the session, target and the passkey used for the
assertion. An account-bound review also revalidates the provider session
before these final checks. A mismatch records a bounded audit outcome
and is reported only to an exchange with the matching request and proof.

Waiting delegation requests follow the same rule. Preapproved offers and
provider-verified relay enrollment retain their distinct approval paths.
A requester that cannot display a number is refused before a waiting request
is created. Current clients check the Station’s capability before starting a
new access request. An older requester can still redeem a preapproved code when no further
approval is needed. If the request now needs a number and the device cannot
show one, Station refuses it with `update_required`.
Older approvers receive a refusal when they attempt a human approval without
entry. A requester with a saved numberless request can update and start again.

The match depends on the approver taking the digits from the device in front
of them. A trusted approver can still type digits supplied by an attacker.
A transport attacker who can rewrite the requester’s response can also obtain
its exchange proof. The number check does not establish transport integrity.
See [pairing service](../../src-server/services/ssh/device-pairing-service.ts)
and [operator device access](../design/operator-device-access.md).

### Historical pairing approval finding (pre-station#2051, station#1490)

**Historical evidence, before archive#2051.** The investigation and intermediate
mitigation below describe the former unauthenticated loopback compatibility
floor. They retain its rationale, observed probes, and residual network-namespace
risks; they are not current setup instructions or claims about today's pairing
authority. The phrases about an unenrolled approval panel, remaining floor
exposure, and missing desktop wiring belong to that checkpoint. Current
protected routes require authentication as described under
[Trust boundary](#trust-boundary), and current promoted-device/local-home
exceptions are described under [Scope model](#scope-model). The same-OS-user
and credential-disclosure limits remain accepted boundaries.

Pairing **approval** is the one step that converts a position into authority
that outlives it. Every other step is either public by design (the joiner's own
request and exchange) or reversible by the operator; a confirmed request is
exchanged for a device credential that keeps working after the caller's access
to this machine ends.

Before station#2051 it was reachable on the compatibility floor. A probe then
showed that a caller presenting no credential sent `POST
/.well-known/station/v1/pairing/access-request` (a non-browser client passes
`isTrustedBrowserPairingOrigin` by sending an allow-listed `Origin` with no
`sec-fetch-site` at all, which the guard reads as same-origin), then `POST
/api/pairing/requests/:id/confirm`, then `POST .../exchange`, and held a
persistent credential carrying `DEFAULT_GRANT_PAIRING_SCOPE`. Four requests,
self-issued, broader than any pairing preset grants. A second shape needed no
`Origin` header at all: `POST /api/pairing/offers` on the floor, the challenge
read straight out of its response, then the public pairing-request route.
`confirmRequest` had no caller-identity input in either case: the "a request
cannot approve itself" property `DevicePairingPanel` states in its own copy was
*entirely* the HTTP boundary, which the floor bypasses.

**Intermediate mitigation at that checkpoint.** `DevicePairingService
.confirmRequest` took a required `PairingApproval` as defense in depth
for exact Station-internal callers. The predicate is `isDefinitelyOffBox`
(`src-server/security/off-box-peer.ts`), stated positively: it refuses
loopback, link-local, the unspecified address, **every address this host
currently holds on any interface** (subject to the container caveat below), an
unreadable peer, and anything it cannot parse. Addresses are compared after
being reduced to one spelling — IPv6 canonicalised, the whole IPv4-mapped
family (`::ffff:7f00:1`, `0:0:0:0:0:ffff:127.0.0.1`, `::ffff:127.0.0.1`)
unwrapped to its dotted quad, and an IPv4 carrying leading zeros refused
outright rather than resolved to whichever host a given parser thinks `010`
means. It is not `classifyRuntimePeer`, whose `remote` verdict is the *safe*
answer for authentication and the *permissive* answer here — that reuse would
have granted on `fe80::1%lo0`, the loopback interface's own address. Interfaces
are re-enumerated on every evaluation, because a cached list fails open the
moment a VPN or container bridge appears. The verdict is recorded on the offer
at request time and is deliberately not on the wire `DevicePairingRequest`,
which carries no network identity.

Station's own loopback UI proxy would otherwise erase exactly this fact —
everything behind it reaches the API from 127.0.0.1, which is how a phone
normally reaches a Station. The proxy therefore attests the address it saw (`x-station-proxy-peer`,
stripped from inbound like its sibling attestation headers), and the API
accepts that report only behind a trusted internal token from a loopback direct
peer — the same anchor `readVerifiedIngressIdentity` uses. The attested address
is judged by the same predicate, so the proxy hop is transparent rather than a
second, weaker rule.

**Tailscale Serve is not an address question at all.** Serve terminates the
tailnet connection on this host and re-dials the UI port from loopback — which
`trustedTailscaleIdentity` requires — so the truthful attested address for a
Serve request is `127.0.0.1` and always will be. Judging those by address
refused precisely the requests carrying the strongest provenance Station has. A
server-verified ingress identity is therefore a positively-earned position in
its own right, alongside `off-box`: `identifyIngress` demands the per-boot
internal token from a loopback direct peer over a payload the proxy minted
after stripping every client-supplied `tailscale-*` header, so it is no more
forgeable from the floor than the attested address is.

**Reported closure at that checkpoint.** The whole self-dial class, which the first version of
this fix only disclosed. Re-probed after: the four-request access-request chain
403s at approval and 409s at exchange; so does the offer/pairing-request
recombination; and so does a request dialled at this host's own LAN address,
with or without the UI proxy in front of it. No SSH is required to attempt any
of them, and none now converts.

**Operator cost assessed at that checkpoint.** Nothing in the journey the floor existed for:
a phone, tablet, or second laptop reaching this Station over the LAN
contributes its own source address, and one arriving over Tailscale Serve
carries a verified identity instead, so the operator still approves either from
an unenrolled browser at the machine, presenting nothing — QR/manual code
flow and per-connection "Request access" alike. What it costs is
**same-machine pairing**, whichever address that browser dials: a second
browser or a native shell on the host itself must be approved by something
holding a credential — `station environment access approve <id>`, which reads
the operator credential from the Station home. The personal pairing panel can
show the host command. Invited guests see the matching number. The operator
reviews the [account-bound request](../guides/operator-passkeys.md#change-device-access-from-the-browser)
separately in Devices.

That case is not a regression a smarter check could avoid. Two processes on one
machine are byte-identical to the operator and to an adversary holding an SSH
local forward; refusing it *is* the property. The two-context mobile pairing
E2E (`tests/device-pairing-mobile.spec.ts`) is exactly that shape and now
presents the operator credential from its host context, which is what a human
at that machine would do.

**Residuals recorded for that mitigation.** "Not this network stack" is weaker than "another
machine", and the difference is the residue, stated without softening:

- A **container, VM, or other network namespace on this same box**. Its source
  address is its own, so it is off-box by this definition. An adversary who can
  start a container on the host can still convert.
- **Any second machine the adversary holds** — a LAN foothold, a compromised
  phone. Approval still has to be triggered from the floor, but the requester
  leg is genuinely elsewhere.
- **NAT hairpin**, where the port is externally reachable and the source is
  rewritten to an address this host does not hold.
- **Station itself running in a container, VM, or WSL2.** This is the mirror of
  the first item and the commoner one: `os.networkInterfaces()` enumerates only
  that namespace, so the *host's* LAN address is not in the set, and the whole
  self-dial class re-opens for every process on the host with no adversary
  container required. "The self-dial class is closed" is therefore
  deployment-conditional — true when Station shares a network namespace with
  the processes that can reach its port, which is the ordinary desktop and
  bare-metal case.
- **Anything holding the internal API token.** The token is strong (256 bits
  per boot, compared by SHA-256 + `timingSafeEqual`) and lives in the Station
  server process as `process.env.STATION_INTERNAL_API_TOKEN` (and the sibling
  per-boot `STATION_UI_BOOTSTRAP_TOKEN`). Spawned PTYs and generic engine
  subprocesses do **not** inherit those keys: `childProcessEnvironment()` /
  `scrubBootInternalSecrets()` delete them at every production spawn/PTY
  seam. Since #2377 slice D no child receives it, the built-in
  `station-control` MCP server included: Station's own engine and
  in-process Claude serve station-control in-process as the session's
  verified caller, and `withStationControlRuntimeEnv` strips the token from
  every child. A holder of the bare token is refused by the station-control
  authority guard on every route except the CLI readiness probes.
- **Accepted boundary (UX audit D6).** A paired principal with
  `terminal:operate` (or agent execution) runs as the Station OS user. That
  principal can read `<STATION_HOME>/logs/server/` from disk even when the
  HTTP diagnostics route redacts. The unredacted local store is inside that
  existing trust boundary — the same user can already read the local-grant
  secret and operator credential files. API redaction defends paired
  principals **without** terminal/agent authority (a phone using Developer →
  Logs or a scoped grant that cannot spawn a shell). Agent `read_logs` calls
  require a verified bound session and operator authorization. The operator
  can grant access through the existing API; that standing grant does not
  read the chat setting. When **Log requests in chat** (`chatServerLogApproval`)
  is on, on a personal Station, the owner can approve one query or grant
  subsequent reads in the same session from the active chat. Only the owner
  in person can change the setting. Chat-approved reads always use redacted
  output. Station clears the in-memory grant when the session ends or resets,
  and turning the setting off clears every such grant and cancels open cards.
  Caller-less and weaker-assurance channels cannot use either path.
  Scrubbing the token from PTY/engine env closes the cheaper path that used
  to turn `printenv` into an ephemeral `home-possession` principal.

The proposed full closure at that checkpoint was to require a
presented credential on `POST /api/pairing/requests/:id/confirm` (and `POST
/api/pairing/offers`) via `PAIRING_CREDENTIAL_REQUIRED_PREFIXES`. It was
assessed and not taken at that point, when this family had no enrolment
escape hatch: `EnvironmentSecurityService.authorizeCredential` then refused
paired-device credentials on `/api/pairing/**`, leaving the operator's bootstrap
credential. The assessed cost was that a **browser-only first run**
loses its Approve button until the operator runs the CLI once. The desktop
shell need not — it supervises the server, resolves `STATION_HOME`, already
reads credential files, and runs as the operator, so it *could* present the
same credential the CLI does. At that checkpoint, no such wiring existed
(`HostDevicePairingPanel` is mounted from `ConnectionManagerModalContent`, and
nothing reads a credential from `STATION_HOME`), so this is a feasibility claim
about then-unbuilt capability and the cost analysis rested on it being built. That trade was recorded in
`src-server/security/pairing-route-scopes.ts` beside the list, and station#1490
carries a third option (a first-run enrolment token printed to the terminal
that started Station) that would remove the browser cost entirely.

**Detection recorded for the old floor.** `station.device_pairing.requests`
carries `approver` alongside `source`/`outcome`, and an approval granted to a
caller that presented no credential emits `station.pairing.approved` at warn
volume, and a refusal emits `station.pairing.refused` under its own name so
grepping for approvals does not return both. Neither carries device or network
identity. That is the only signal distinguishing an ordinary first-run approval
from the residue being exercised, which is why it is covered by tests rather
than left to inspection.

**Detection for off-host operator-credential use (#2894 S1).** The four
device-admin routes (`GET /api/pairing/devices`, scope change, revoke and
record removal), and the Station group change
(`PUT /api/pairing/people/:principalId/group`, #3557, recorded once the
change is applied), and the operator's token mint and revoke for a person
(`POST`/`DELETE /api/pairing/people/:principalId/tokens…`, recorded once the
operator credential is confirmed), record each raw operator-credential use
with its host position.
A use that is visibly off-host (a non-loopback peer, a non-loopback `Host`, or
any forwarding header, including Station's UI proxy reporting that its client
sent one) is still allowed. It is logged at warn with the message `Operator
credential used off-host for device administration` and the record's `event`
field `station.pairing.operator_credential_used`, carrying a per-process
count, and every use is counted in
`station.device_pairing.operator_credential_uses` by route and position, with
no device or network identity. The position is telemetry, not proof: a
same-host proxy or tunnel that strips forwarding headers makes a remote caller
read as on-host. Refusing the raw credential is a later step of
[operator device access](../design/operator-device-access.md) and must rest on
proof of a host-only secret.

**The rest of the family, assessed then.** These were reachable on the
old floor, each because it was the operator's own panel doing its job before any
device is paired:

- `POST /api/pairing/offers` — creates the pairing code the panel renders.
- `GET /api/pairing/requests` and `GET /api/pairing/devices` — the panel's
  inbox and paired-device list. The first discloses pending device names and
  request ids; the second the full inventory (names, ids, scopes, `lastUsedAt`),
  which is an activity side channel and the id source for the revoke below.
  Neither yields authority: exchange needs a secret neither read carries.
- `DELETE /api/pairing/requests/:id` (deny), `DELETE /api/pairing/offers/:id`
  (cancel an in-flight offer, killing the operator's QR mid-scan), and `DELETE
  /api/pairing/devices/:id` (revoke). All three are denial of service against
  the operator, none gains the caller authority, and `revokeDevice` is a soft
  revoke that does not enable re-pairing as the revoked device.

Approval was singled out because it is the only one whose effect survives the
position.

## Credential transport and storage

CLI, API, native, and cross-origin HTTP and fetch-based SSE use
`Authorization: Bearer <credential>`. A same-origin paired browser sends its
device credential only as a host-only, persistent `HttpOnly` `SameSite=Strict`
cookie. JavaScript cannot read that cookie. Cookie-authenticated mutations also
require an exact allowed browser `Origin`; originless mutations fail closed.
Operator and Device credentials in URLs, query parameters, logs, screenshots, WebSocket negotiated
subprotocols, or public handshake responses are forbidden.

The voice WebSocket sends the single-use ticket from `POST /api/voice/sessions`
as the first application frame (the terminal socket sends its ticket with the
upgrade; see [Terminal socket on operator devices](#terminal-socket-on-operator-devices-3994)):

```json
{"type":"auth","protocolVersion":1,"credential":"<ticket>"}
```

No voice business state is allocated before successful
authentication. Success returns
`{"type":"authenticated","protocolVersion":1}`. Invalid, oversized, late,
or repeated frames, and a ticket that is unknown, used or older than its short
life, close the socket with a deterministic secret-free reason;
rate-limited attempts use close code `4429`. Never paste a real credential into
a WebSocket URL or diagnostic command.

Station Connect learns identity from the unauthenticated public handshake and
keys authorization state by the stable environment ID, not only by the mutable
URL. Browser connection profiles use `localStorage`. A manually supplied
operator bearer remains in the conservative `sessionStorage` credential
adapter and disappears with the tab session. Same-origin pairing instead asks
the server to retain the independently revocable device credential in a
persistent `HttpOnly` cookie; the exchange response contains only device and
environment metadata. Clearing site data requires pairing again. Use a
dedicated trusted browser profile and treat an origin compromise as authority
to act through that paired session even though scripts cannot extract its
credential. Native clients should inject a keychain-backed credential adapter.

A browser using code pairing at an added HTTPS address normally keeps its
device bearer in the tab. The device’s Station routes preview offers an
explicit **Remember this device** choice on that exact origin. It uses one
origin-local IndexedDB record with AES-GCM ciphertext and a non-extractable
Web Crypto key. The origin, Station identity, profile, credential authority
generation, device ID and fixed 30-day expiry are authenticated with the
ciphertext. Same-origin script can still use the key to recover the bearer.
Use a trusted browser profile and a dedicated origin. The expiry limits
automatic restoration. It does not shorten the underlying device grant or
sign out open tabs.

The browser asks Station to verify the device before saving and restoring.
It refuses operator authority and drops a rejected saved sign-in on a 401.
Clearing site data removes the local copy. Revoking the device on Station
denies subsequent authenticated reads regardless of local storage. There is
no change to allowed origins, cookie admission or the approval ceremony.

The preferred browser path creates a short-lived access request directly from
the Station origin. It requires an exact configured Origin, is limited to five
attempts per direct peer per minute, returns only the one-time exchange proof to
the requesting browser, and cannot confirm itself because confirmation remains
behind operator authentication. The server also prunes expired offers before
every allocation and enforces a global cap of 256 active offers, so distributed
or changing peer addresses cannot grow the in-memory queue without bound.
Metrics contain only the fixed source and outcome dimensions—not names,
addresses, proofs, environment IDs, or network identity.

Pairing offers expire after five minutes and are single-use. QR payloads contain
an environment ID, intended HTTPS endpoint, random challenge, scope, and
expiry—never a bearer credential. Manual entry uses the same flow with a
10-character one-time code. A named request must be explicitly approved on the
host before exchange. An authenticated host may instead deny it; denial is
final for that offer and returns only a fixed error code to the requester. An
issued device credential can use ordinary HTTP, SSE, and WebSocket surfaces up
to whatever scope its grant carries (see "Scope model" above), except that an
account-bound device never opens the terminal or voice WebSocket (#3586). Ordinary
presets do not carry pairing management; only
[owner-device standing](#owner-device-standing-2026-11-02) admits it for the owner's own Devices. An explicit `access:approve` promotion
opens only pending-request list/confirm/deny, while local-home minted credentials
have their separate route-scoped exception. Neither exception follows merely
from carrying inherited `access:manage`. Per-device
revocation is checked on every new authorization without rotating other
credentials.

The server record is created in the selected Station home with restrictive
directory/file permissions. Do not copy it into a repository, support ticket,
shell history, or shared note. The preferred bootstrap is an already-authorized
host confirming a one-time pairing request. Revealing the operator credential
into Station Connect's masked advanced field is the recovery fallback, not
normal browser onboarding.

### Pinned local listener and host enrollment (preview, 2026-12-18)

With the `pinned-local-host` Feature Preview on, a personal Station also
listens on `127.0.0.1` over TLS 1.3. Its certificate is signed by an identity
key kept in `<STATION_HOME>/security`, so a client that pins that key learns
from the handshake that it reached this Station and not another program
holding its port. [How the desktop app trusts a local Station](../design/local-host-trust.md)
is the design; [What is built](../design/local-host-trust.md#what-is-built)
lists the implementation and its tests.

Two public routes on that listener issue a credential through
[host enrollment](../reference/api.md#enroll-a-local-client-preview). The
caller proves that it can write to the owner-only Station home: it places a
single-use nonce there and proves it twice within 60 seconds. The routes
refuse the plain listener, any request that carries a credential, an
`Origin`, an internal token or a forwarding header, and any request after
the first for one nonce.

- A `desktop-host` credential holds `home-possession` locality. On its
  own, as a bearer, it is a local operator that may not decide for the
  person: it does not reach the `/api/pairing` family or the approval
  checks this document gives the desktop local grant. A request that also
  carries a device proof does. The proof is a signature by the device key
  the app enrolled with, over that request's method, path and query, body
  and a single-use nonce the pinned listener issued to that device
  ([device proof](../reference/api.md#device-proofs-and-local-host-administration-preview)).
  A copied bearer therefore does not carry the authority without the
  key. A `cli-host` credential holds `home-possession` locality and never
  that approval authority; it cannot make a device proof.
- Each surface that requires the desktop approval authority keeps its own
  scope and person checks. That includes native consent. Its own tests
  cover the local grant; this change was checked only at the shared
  approval check and the routes above, not separately through the consent
  broker.
- Either kind authenticates only on the pinned listener, under the identity
  it was issued for, as a bearer, and only if used in the last 90 days. On
  the plain, Wi-Fi, terminal, voice and consent listeners and through any
  proxy it is refused as an unknown credential, including on a listener
  opened while a pinned request was being handled.
- The `browser` purpose issues no credential. It mints the same
  single-use launcher sign-in token as the local-grant secret's
  `pairing/mint-ui-bootstrap`, into the same slot, and the browser redeems
  it on the ordinary route with its distinct UI-bootstrap mint kind. The
  `api-docs` purpose does the same into the API docs slot, so neither link
  spends the other (#1259). Both need the same proof of home access, so
  they give a caller nothing the local-grant secret did not.
- A terminal ticket fetched on the pinned listener opens a socket only on
  that opening of the listener. It is refused on the plain listener and
  after a restart, and a plain listener's ticket is refused there.
- The accepted same-user boundary is unchanged: a program running as the
  Station OS user can read the Station home and could enroll. The preview removes the standing secret a
  passive reader could copy and authenticates the listener; it does not
  defend against software the person runs.

With the preview off, the Station creates no identity key, binds no extra
port and both routes answer `404`.

**Cutover (owner decision, 2026-12-20).** Until a home is cut over, the
per-boot local grant is unchanged. Cutover is one explicit step that is
never the default: `POST /api/pairing/local-host/cutover`, taken by the
operator credential or a proven `desktop-host` request while the pinned
listener serves. There is no compatibility window. From then on:

- the Station writes no `local-grant.secret` and removes an existing one;
- its five exchanges answer `410 local_access_retired`, with a remedy
  telling the person to update the Station app or CLI and connect again;
- every `local-grant` credential is refused on every request, including
  one a restored registry brings back;
- every browser session minted at or before the cutover is refused, and
  unspent sign-in links are cleared;
- requests pending at the cutover are denied.

The record `<STATION_HOME>/security/local-host-cutover.json` keeps it.
Turning the preview off does not undo it, and a record the Station cannot
read refuses every browser session until the cutover is taken again.
Restoring the whole `security` directory from before the cutover undoes
it. Ordinary paired devices and the operator credential are unaffected.

### Server-owned Station peer enrollment

A Station peer grant is separate from the browser or native Device grant. The
[enrollment routes](../../src-server/routes/environments/peer-credential-routes.ts)
start, observe, complete and locally cancel a retained enrollment under
`/api/environments/peers/enrollments`. Direct credential writes, replacement
and removal require the operator. The **Local task connections** preview on
personal Stations lets a home-possession Device with a current `local-grant`
or `ui-bootstrap` mint request an add-only [sender review](../../src-server/routes/environments/peer-enrollment-review.ts).
An ordinary paired Device, an agent or a Device with inventory access alone
cannot use that path. The native dialog requires the native host. The browser
requires the separate consent origin and an HttpOnly cookie scoped to that
transaction’s review path. Other tabs can review different requests. A saved
request ID helps resume setup after a reload but carries no authority.
The review binds the sender, initiating credential, enrollment ID, destination
origin and identity, label and delegation purpose. A denial or cancellation
before approval sends no request. The sender stores only an opaque owner hash
in the private enrollment journal, restricting continuation to the original
sign-in or operator. Turning off the preview blocks further Device operations.
It leaves already saved connections in place.

Mutations recheck current request authority after lock acquisition and when
publishing the outbound credential. New enrollment refuses the
sender's own environment and an existing destination. The store checks for
a competing save under its cross-process lock. A conflict keeps the earlier
connection and directs the operator to revoke an unused grant at the receiver.
An explicit operator credential upsert can still replace an entry.

A removal confirmation binds to the operator's sending Station and a
process-keyed digest of the entire private record. The server checks the
current operator, preview and revision under the mutation lock. A stale
confirmation cannot delete a replacement. The conditional route has a
separate path so older servers cannot treat the request as unconditional.
The remote forwarder compares the original credential and endpoint after
a readiness probe or SSH connection and when preparing request headers.
The private store keeps the highest issued update timestamp across removals,
so replacing a destination within the same clock tick or after a clock
correction invalidates a previous selection. It retains no deleted peer
identifier or credential for this check.
Removing the sender's credential cannot recall requests already sent.
Only the receiver can revoke the underlying grant. Its device list reports
the caller's eligibility for this operation without authorizing the write.

A Device's `access:approve`
promotion permits deciding a receiver's pending request; it does not permit
configuring the sender's outbound peer credentials.

The [server owner](../../src-server/services/peers/peer-enrollment-service.ts)
requests access from the chosen receiver using `kind: "delegation"`. The
[receiver route](../../src-server/runtime/routes/runtime-routes.ts) chooses exactly
`orchestration:read orchestration:operate`; arbitrary requested scopes,
account binding and Device replacement IDs do not upgrade that request. The
receiver-owned kind is disclosed on the pending request before the existing
operator approval. The sender's display name is a label, not verified identity.
Device grants are never copied into the outbound peer store, and reciprocal
access requires its own independent grant.

The sender pins the selected bare origin and expected environment ID, checks
the public handshake around exchange, refuses redirects and validates the
issued kind and exact scope. These checks preserve origin and environment-ID
continuity; they do not establish independently approved signing-key trust.
Public addresses require HTTPS; the owner's explicit local/private HTTP profile
is a transport allowance, not approval or Project authorization. The server
HTTP seam declares the canonical client API protocol header.

Exchange proofs and issued credentials stay in the server's bounded enrollment
records under `security/peer-enrollments`, outside renderer responses and saved
Device profiles. Responses and serialized records are limited to 16 KiB;
accepted offer IDs, proofs, request IDs and credentials have bounded v1 shapes.
POSIX directory/file modes are `0700`/`0600`, with symlink/hardlink refusal and
atomic publication. This source does not establish Windows ACL qualification.
A common durable file lock serializes reservations, exchange, cancellation and
publication across runtimes sharing a home. Mutations reload current records,
cap retained enrollments at 32 and prune after offer expiry plus 15 minutes.

A stable client enrollment ID reconciles the same intent without another
receiver request. A missing receipt or abandoned remote-operation phase is an
unknown outcome, not permission to repeat a single-use exchange. An issued
grant is retained privately for a bounded local publication retry; an exact
credential/origin/scope match in the peer store is reported as connected even
if the enrollment journal's final acknowledgement failed. Local cancellation
clears pending sender state and warns to reconcile or revoke any receiver
grant; it does not revoke that grant. An already-installed matching peer cannot
be cancelled as pending. Removing a local peer and revoking receiver access
remain separate actions.

This enrollment grants neither Project membership nor receiver resource
execution consent, and it does not enable unsupported foreground peer routing.
See [Device access and remote work](../guides/machine-relationships.md) and
[the SDK enrollment contract](../reference/sdk.md#station-peer-enrollment).
The [route keeper](../../src-server/services/peers/__tests__/peer-enrollment-routes.test.ts)
exercises the HTTP/approval/publication seams and transport faults; it does not
establish a packaged-client, physical-device or complete Project execution
journey.

### Fleet comparison and admission

The [sender](../../src-server/services/projects/fleet-placement.ts) accepts
only selected saved task connections. It checks Project incarnation, owner
standing, destination revision, operate scope, direct transport and the
matching public handshake before sharing Project identifiers. An identifier
may itself disclose a repository name. No prompt, local checkout path or
caller-supplied origin crosses this boundary. Responses are size and time
bounded. A stale capacity reading, mismatched Project or Agent, or a change
to the grant cannot produce a new recommendation. The comparison can race
other submissions, so the [receiver](../../src-server/services/orchestration/runner-capacity.ts)
admits portable turns under the durable turn writer transaction. Unknown
turn outcomes remain occupied. Restoring a home must preserve the policy
and turn records together. Restoring a backup cannot prove that remote work
has stopped. Reconcile affected attempts before resuming.

[Flow dispatch](../../src-server/services/projects/flow-fleet-dispatch.ts)
checks the local owner, current Project, canonical ready issue and destination.
Only the issue reference and fixed work instructions enter the prompt. Treat
remote issue content as untrusted. The sending
[assignment store](../../src-server/services/orchestration/flow-assignment-store.ts)
stores a request and attempt ID, a workspace digest, the grant binding and
receipt references. It excludes the bearer, issue body and worker output.
The local Flow claim excludes competing work in the same claim store.
For issues verified against a Project board, the sender also checks its
active assignments across Projects before local or remote dispatch.
Separate Stations with independent claim stores have no common lock.
When a receiver loses a slot after opening a Session, only a persisted
capacity rejection for the same initial turn can close the started attempt.
A full attempt ledger refuses new keys before recording any claim.
A lost reply or a changed grant must never cause a second dispatch.

The [capacity migration](../../src-server/domain/migrations/033-runner-capacity.ts)
marks existing active portable turns in one transaction. A fresh policy is
unlimited. The [SQLite backup test](../../src-server/services/orchestration/__tests__/runner-capacity.test.ts)
checks a restored pause and an uncertain slot. This does not establish that
an older sender backup includes later remote work. Preserve the Station
database and the Project’s Flow claim files together and check the receiver
before reactivating a restored sender. Avoid running two restored copies of
the same Station identity.

## Attached terminal transcripts

An externally created terminal transcript is untrusted local input, not an
authority grant. The runtime registers both the
[Claude transcript source](../../src-server/providers/sessions/claude-transcript-session-source.ts)
and [Codex rollout source](../../src-server/providers/sessions/codex-rollout-session-source.ts).
Discovery is confined to each source's configured roots;
it accepts regular non-symlink JSONL files only (for Codex also zstd-compressed
ones, refused when damaged or past 1 GiB decoded), applies byte/line/event bounds,
and keeps source paths, raw transcript content, and external identifiers out of
telemetry and public errors. Unknown or incomplete records are ignored or
deferred rather than interpreted as commands.

The original attached session is read-only at the
[orchestration service boundary](../../src-server/services/orchestration/orchestration-service.ts).
Commands that would control it are rejected before adapter lookup, so hiding
UI controls is defense in depth. `adoptSession` is the deliberate exception:
it [authorizes the source and creates an adopted child](../../src-server/services/orchestration/attached-session-adoption.ts)
under the adopting caller's authority and execution policy. Adoption does not
make the source transcript or its external process controllable. The read model
retains the last imported transcript after a source disappears but does not
infer external-process liveness from that fact.

## Failure handling and audit data

Malformed or missing bearer credentials return `401`; a rejected Origin
returns `403`; bounded repeated failures return `429` and `Retry-After`.
Authentication failure accounting is in memory, bounded by peer count and time,
and keyed by the normalized direct peer.

Structured audit events contain only event type, denied outcome, reason class,
route class, peer class, transport, and timestamp. They must never contain the
credential, authorization header, query string, raw URL, environment ID, user
path, or workspace details. Public liveness and handshake responses are also
secret-free.

### What a refused browser keeps

A 401 for this browser's credential removes what the browser saved from that
Station: cached queries for every person who used it there, offline reading
copies, and pane layouts naming its Projects. A layout does not record its
Station, so one whose Project name also appears in another Station's cache is
kept. An outage, a restart, a 429 or a 503 removes nothing.

This also happens when a refused browser opens the Station again and gets only
the access screen, in native apps, and for every other saved Station when it is
opened. The browser first asks the refusing address for its public Station
identity. If that is not the Station it knew there, or no identity can be read,
nothing is removed; the next refusal asks again. The same holds when the browser
knew no identity there and another saved connection already has the one reported.

A Station reset gives the Station a new identity. A browser refused after that
no longer recognizes it, so what it saved before the reset stays until its site
data is cleared. To have a browser clear itself, remove its access and let it
open Station once before the reset.

These stay:

- Unsent Task messages, thread replies and Project room messages, in the tab's
  session storage until the tab closes. They are the person's own writing, so
  Station does not delete them. Each is saved under its confirmed writer and
  offered to nobody else. Until the Station confirms who is there, the words
  stay on the page only. They go to the person that page last knew or, if it
  never knew anyone, to the first person it confirms, in every room. When that
  person already had a draft and the two can't be one message, both are saved
  under their name and offered one after the other.
  When somebody signs in or out in one tab, every open page of that Station asks
  who is there and starts over unless it is the same person. A tab can't hear of
  a sign-in at another address of that Station; its rooms and Tasks notice when
  they next answer for somebody else.
- A chat draft's typed words, in this browser's local storage, whether it is
  still in its chat or kept under **Saved drafts**. The person's words stay, but
  on a confirmed refusal the quotes they had added from that Station — its
  terminal output with the folder it ran in, comments on its changes, and answer
  excerpts — are removed, and a draft that was only such a quote is removed with
  it. Other Stations' quotes stay. Files, chats and pull requests picked into
  the text stay as part of it: a file with its path and the chat's folder, a
  chat or pull request with its title. A quote records the address it came from,
  so one saved through an address this browser does not list for that Station
  stays, for example `localhost` when only `127.0.0.1` is saved. Another open
  tab that shows a different Station keeps its own copy of a draft, and editing
  that chat's draft there writes the quote back.
- Files attached to a draft under **Saved drafts**. The person put them there,
  and nothing saved with a file says which Station it was meant for. That
  includes a file they had sent in a chat and took up again with **Edit and
  resend**.
- The chats that were open in a tab, in its session storage until the tab closes:
  their titles, messages still waiting or not sent with anything quoted in them,
  and for some chats a copy of the conversation.
- Personal settings, which can include a Project's short name.
- Anything already copied, photographed or read from the device's disk.

Content from a second Station shown inside a page of the first (a shared Task,
a linked conversation) is not covered when that second account's session ends;
the first Station's page stays as it is. Closing or reloading the page clears it.

Clearing depends on the page running again. A browser that never reopens Station
keeps its saved data until then, or until the browser clears it.

### Account checks with a slow provider

Station verifies an account session before counting anything against its address.
Each address has its own bounded number of checks in progress. A verified
session has places of its own and is remembered until it expires, for at most a
day.

Limits:

- A session that is not remembered shares its address's places. It can wait up
  to five seconds and then get 503. The page keeps asking by itself.
- Several people share one address behind one public address, or behind a
  reverse proxy that is not Station's own.
- Limits are per address, with none across all addresses. IPv6 callers count by
  their /64, except on private and link-local networks.

## Bootstrap, rotation, reset, and recovery

Run lifecycle commands locally from a private terminal. Avoid command tracing,
screen sharing, transcript capture, and redirecting credential output.

1. Inspect non-secret identity with `./station environment show`.
2. Prefer **Connections → Pair a device** and confirm the named request on the
   host.
3. For recovery bootstrap, reveal the operator credential only when ready to
   enter it with `./station environment credential show`.
4. Verify the remote protected connection before closing the local terminal.

`./station environment credential rotate` preserves the environment ID and
rotates the operator bootstrap credential and invalidates all operator sessions,
keeping enrolled passkeys; independently issued device
credentials remain valid until individually revoked or the environment is
reset. It prints the new operator credential after confirmation. `--force` is
required without an interactive terminal.

`./station environment reset` rotates both identity and credential. It does not
print the credential; use the explicit credential show command afterward.
Reset also clears every paired-device credential and personal access token.
Use it only for identity
compromise or intentional re-provisioning: clients see a new environment and
must be bootstrapped again. Keep local shell access until remote recovery
succeeds to avoid lockout.

A running Station creates its identity record (`security/environment.json`) only
when it starts, and reads it without a lock on every request. A rotation or reset
counts at the next request. If the record goes missing while Station runs,
discovery answers 503 with `station_identity_missing`, and nothing is created.
Restarting creates the record again. It keeps the identity the paired devices
belong to, so they and other Stations keep their access. The operator credential
is new, and the old one is refused. If the paired-device file is damaged too,
Station does not start, writes nothing and names both files. Restore both from
the same backup only, and then review the paired devices: one that was removed
after the backup was made has its access back.

If remote access is lost, use loopback access or a local shell to inspect the
environment, reveal/re-enter the credential, and check the public handshake.
Do not weaken the boundary, add a credential to a URL, or broaden
`ALLOWED_ORIGINS` as an authentication workaround.

## Rollback

Application rollback is an exact-SHA deployment rollback or PR revert. Do not
delete or replace the Station home: preserving it preserves environment
identity and the current credential. After rollback, verify public liveness,
the public handshake, loopback access, unauthenticated remote denial, and an
authenticated protected read. If a release changed the credential or identity,
restore access through the local CLI rather than copying an old security record
over a newer one.

## Opt-in local offline reading

The browser can explicitly retain recent message text for offline reading. This
is plaintext IndexedDB data available to anyone controlling that browser profile;
it is not account verification, encryption, or an offline extension of server
authorization. The [user disclosure and limits](../user/getting-started.md#read-recent-conversations-offline)
and [implementation boundary](../design/offline-outbound-queue.md#offline-reading-and-the-browser-shell)
own this exception. It is off by default, retains one authority at a time, and
clears on explicit deletion, sign-out or authority changes. A disconnected browser
cannot learn about a remote revocation until reconnect. Live protected query
shelves still require fresh authority observation. The worker caches an anonymous
static shell and anonymous assets, never authenticated navigation or API bodies.
The browser's own HTTP cache may keep authenticated JSON reads and attachment
bytes under `private, no-cache` with `Vary: Authorization, Cookie`. Each reuse
is revalidated at the host, which authorizes the request before answering
`304`, so a kept copy is never shown to a caller the host would refuse. The
bytes remain on that browser profile's disk like any other cached response.


## Outside-agent OAuth remains inert

The [R3 OAuth protocol contract](../reference/outside-agent-oauth.md) adds an
isolated server composition behind the compiled R6 release refusal. No setting
or operator session enables it. Metadata, registration and token routes do not
create operator authority, and the `/mcp` transport and Connections management
journey remain later slices. The reference records the exact loopback predicate,
Serve suspension, HTTPS ingress requirements, quotas and raw-forwarding/cookie
residuals; it is not a deployment or end-to-end compatibility qualification.

## Operator-owned Device Browser viewing

The personal-host Browser and Device agent-reveal reads may opt into distinct operator-device view standing for a current unbound Device paired by the operator, subject to its granted scope. This view standing is not operator authority: Task Review captures, Browser input and mutations, Device drive and administration remain separately authorized. A Device that also holds [owner-device standing](#owner-device-standing-2026-11-02) is the operator for those checks. Revocation, rebinding, person binding, delegation and agent-originated credentials do not retain this standing; publication rechecks the current credential and Device record.
