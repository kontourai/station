# @kontourai/station-connect

Multi-device connectivity package. Handles stable Station identity, host-
confirmed one-time device pairing, scoped credential storage, revocation, and
connection persistence. The source contains a framework-agnostic core and React
bindings; the package root exports both. This is a private workspace package,
not a separately published installation contract. The root and `/health-probe`
exports require the package build; other declared subpaths point to TypeScript
source. See the [package README](../../packages/connect/README.md) and
[export map](../../packages/connect/package.json).

For how this pairing relationship differs from an SSH environment's
delegated-execution relationship — direction, trust model, and what persists
where — see
[docs/guides/machine-relationships.md](../guides/machine-relationships.md).

---

## Checking an HTTPS route

The package root exports [`checkPairingEndpoint(fetcher, endpoint)`](../../packages/connect/src/core/pairingEndpointCheck.ts).
Supply a fetcher bound to the current Station. It posts the candidate HTTPS
origin to `/api/pairing/endpoint-check` there. The result is `same-station`,
`different-station` or `unreachable`. A refusal, missing route, network error,
malformed answer or mismatched response origin yields `unchecked`. Callers
decide whether to continue. The helper neither saves the address nor sends
Station credentials to it.

## Native relay link publication

The `/native-relay-link` source entry re-exports `nativeRelayLinkScheme`,
`encodeNativeRelayLink` and `parseNativeRelayLink` from the published
[`@kontourai/station-shared/native-relay-link`](shared.md#native-relay-link-codec)
leaf. Connect retains this entry for compatibility; Shared owns the single
canonical codec used by SDK and server consumers. It publishes or inspects the
closed `station-native-relay-link/v1` envelope: public first-contact route
intent, or an untrusted application-origin hint wrapping an unchanged native
v2 installation-bound invitation. The distinct URI association carries the
complete bounded envelope in its fragment, with no query payload. Production
origins require canonical HTTPS; explicit development links permit only exact
numeric loopback HTTP.

The codec grants no authority and is not the receiving native secret boundary.
iOS receives the invitation in [host custody](../../src-desktop/src/native_relay_link_intake.rs)
and emits only `NativeRelayLinkDelivery` metadata and a pending handle. The
renderer does not parse or retain a received link's secret. Saved-route review,
public-proof/operator approval, independent Station-key comparison, person
authentication, Device approval and Project membership remain separate.
Android does not register the relay-secret association. Source composition
does not qualify an installed native or collaborator journey.

## Native Device setup failure diagnostics

The `/native-enrollment` exchange retains the primary operation failure while
attempting both channel and host-peer cleanup. Cleanup failures remain separate
and a cleanup-only failure rejects the operation. Existing `Error` objects retain
their identity; primitive native rejections normalize to an `Error` containing
an allowlisted code or `unknown`. The native Device setup UI
can show an optional troubleshooting disclosure containing a fixed operation
stage, an allowlisted code (or `unknown`), an integer HTTP status when a response
was received, and at most two cleanup stage/code entries. It displays no raw
error text, response body, URL, proof, credential or owner identifier.
Non-success HTTP responses are refused before native host acceptance. Only a
closed error envelope with an allowlisted server code contributes its code;
other bodies become `native_enrollment_application_refused`. The diagnostic
retains the `application-response` stage and HTTP status.

After an uncertain activation, **Check Device status** remains available through
pending or refused status checks. Expired saved deliveries also reconcile status
before terminal cleanup. The UI reports configured only after active status
passes the host's transition currentness check; it does not retry activation.

The automatic saved-setup recovery check uses the same disclosure, including
failures before client construction: route status, saved-route currentness and
Station trust have distinct fixed stages. Host resume refusals retain their
existing fixed code at the `recovery` boundary; no protocol call is repeated to
obtain diagnostics.
Multiple saved routing grants report the fixed
`native_enrollment_saved_connections_ambiguous` code at `route-status`. The UI
directs the user to a fresh owner-issued invitation for explicit connection
review and cleanup; it does not select or remove a grant automatically.

These fields identify the local failing boundary, not a verified server cause.
`peer-open` includes binding, ICE and peer admission; a missing HTTP status does
not establish whether the server received an earlier request. This diagnostic
adds no retries, admission authority or native command inputs. Caller tests
exercise rejection and cleanup through application channels and the mounted
setup UI; they do not diagnose an earlier installed attempt or prove a successful
Device enrollment.

Fixed `browser_transport_timeout` and `browser_transport_failed` codes identify
local transport timing or failure without exposing the browser's raw error.

## Application channel request preparation

The `/application-channel` entry exports `ApplicationChannel`,
`ApplicationChannelRequestPreparation` and `ApplicationChannelPreparedHeaders`.
A channel owner can implement optional `prepareRequest(request)` to add headers
after its peer opens and before the request is sent. This permits per-peer
preparation without changing the broker or application-frame protocol.

`createApplicationChannelFetch` first reads and validates the bounded request
body. The callback receives immutable method and path fields (including the
query), independent body bytes of at most 16 KiB, copied original headers and
the owned request signal. Mutating these copies cannot change the transmitted
target, body or original headers. The callback returns additional header pairs;
case-insensitive collisions with original headers or previous additions are
refused, including attempts to replace caller-supplied proof or credential
headers. Existing header-count, byte and frame limits still apply.

The adapter checks endpoint trust, cancellation and caller authority before
preparation and after its asynchronous result. Cancellation settles a hanging
callback and closes the channel; a late result cannot dispatch. Preparation or
framing failure after opening also closes without sending a request. Channels
without the method keep their existing request behavior. No operation retries
automatically.

This is an opt-in transport contract. It exposes no native peer handles,
signing keys or proof claims, and installs no signer. The native host signer
and ordinary UI composition require separate integration and verification.
The [application-channel tests](../../packages/connect/src/__tests__/applicationChannel.test.ts)
exercise the Fetch adapter through frames and the server request boundary;
they do not establish physical native-client or relay-only acceptance.

The [self-hosted browser adapter](../../packages/connect/src/core/selfHostedApplicationTransport.ts)
opens at most six application channels per transport and queues up to 128
additional opens in order. Waiting counts toward the existing 15-second open
deadline. Cancelling a queued request removes it before dispatch. Closing a
channel releases its slot, including on failure or response cancellation.
A full queue refuses the request without replay or direct HTTP fallback.

### Bounded response credit window

The reliable ordered `station.application-channel/v1` frames retain their exact
shapes. A window-capable server reserves the response header
`x-station-application-flow: credit-window-v1`, overwriting any application value.
The Fetch adapter consumes that advertisement and removes it from the returned
headers. Without that exact value it uses the original one-credit behavior;
an older client can continue sending one credit at a time to a newer server.
This is an additive v1 extension, not a binary-frame protocol or a larger request
body allowance.

A negotiated client keeps at most four chunk credits in flight, bounded by its
response stream's remaining capacity. Each credit still permits one 16 KiB chunk
or EOF. An unread response has at most four chunks (64 KiB) of client read-ahead;
the server retains its existing 1 MiB producer-chunk bound and channel send
capacity. Credit received while an asynchronous producer read is pending is
queued within the four-credit bound. Trailing credits already in flight at EOF
are bounded and ignored. Cancellation closes the channel and cancels the
producer; errors, unauthorized extra chunks and credit floods still refuse.
The shared application channel serves browser and native relay transports.

The simulated 128 KiB transfer in the application-channel tests uses 100 ms RTT:
request/headers plus nine data/EOF rounds take 1,000 ms with one credit, versus
request/headers plus three rounds (400 ms) with the window. This excludes ICE,
signaling, DTLS, real congestion and native IPC. Request bodies remain capped
at 16 KiB; base64 remains canonical, with padding bits checked directly rather
than decoding and re-encoding for comparison.

## Optional native application transport

The `/native-application` source entry exports
`createNativeApplicationTransport({ signaling, origin, signal, trust, ... })`
with an independent `NativeApplicationSignaling` contract. The host prepares an
opaque peer handle, nonce and connection ID before SDP creation; the client
opens and reads that same handle, verifies the signed Station answer before
setting the remote description, and uses only the reliable, ordered
`station-application-v1` DataChannel. After opening, the channel's
`prepareRequest` calls the host signer with the exact bounded method, path and
body and returns only the native Device-proof header. Caller-supplied
Authorization, Cookie and Device-proof headers are refused. Abort, failed
preparation or retired trust closes owned work. There is no direct HTTP
fallback, grant-bearer exposure or signing-key exposure.

ICE gathering has a 10-second bound. If gathering stalls on a relay-only peer,
the client can submit its current local offer only when its active application
media contains a valid UDP relay candidate. Missing, malformed, non-relay or
unusable candidates do not enable this fallback; every candidate in the snapshot
must be a valid UDP relay candidate, even under relay-only policy. Cancellation, failed or closed
transport, and retired Station trust still prevent submission. The one captured
SDP string is used for signaling, its digest and Station proof verification;
later candidates never cause a second offer. These source-level conditions do
not establish connectivity or installed iOS enrollment success.

Pending native signaling answers are read immediately, then after 100, 200,
400, 800 and at most 1,000 ms between reads. A shortened host deadline remains
binding; a delay that would reach it refuses without another read. Cancellation
and authoritative trust checks remain active between polls. Slower pending polls
trade up to one second of answer-discovery latency for fewer broker requests.

The native broker request transport shares a bounded TCP/TLS agent across
signaling, ICE and grant-maintenance calls for the exact serialized grant digest
and timeout. Any grant, routing scope, installation surface, trust generation,
credential or expiry change replaces the cached agent. Only one current pool
is retained, with at most two idle connections and a 15-second idle reuse limit.
Credentials and signed request proofs are supplied afresh on every HTTP call;
no application authority is cached in this pool. Existing fixed targets,
redirect refusal, response limits and post-I/O authority checks still apply.

Host transcripts and browser RTC connectivity are separate observations. The
host permits one Device proof per handle; this change retains one request per
native peer. Reusing it would require a versioned host lifecycle with fresh
per-request proofs, a server-enforced single Device identity per peer, account
and grant retirement, and liveness/network-change handling. Keeping the current
RTC object alive alone cannot safely provide that contract. Account proofs come from the separate
structured provider and their complete exchange body is prepared before this
transport freezes it. Host read expiry may shorten a prior deadline, while an
extension or expired read is refused. The adapter retains bounded peer leases
and retires cancellation, failed/late preparation and expired handles.

The library does not enroll or activate a Device, authenticate an account or
grant Project access. Station's native saved-route owner now composes this
transport for a configured host-owned Device binding, obtaining fresh ICE for
each peer. Its separate account bridge supplies continuation proof for bounded
Project and authority reads, plus a dedicated fixed native account operation
for the closed relay-management and Project access administration leaves.
Unsupported resources and writes fail before peer creation; this is not a
general operator Workspace transport. Management does not replace Project IAM
or grant terminal, Agent or Task publication authority. Account-bound relay
management requires current native Device/account proof and explicit
`relay:manage`; a credential-only account-bound Device remains gated. The CLI
continues to exclude these routes from default selection. Focused source tests do not establish executed
Tauri IPC, packaged-client, physical-device or complete authenticated
Project-journey evidence.
See the [package README](../../packages/connect/README.md#optional-native-application-transport)
and [native account continuation](sdk.md#native-station-account-continuation-opt-in)
for the separate caller responsibilities. No physical native-client result is
implied by these source contracts.

## types

### `SavedConnection`

A persisted server connection entry. This excerpt shows the main fields; import
the canonical type for host-injected, broker-route and recovery metadata.

```ts
interface SavedConnection {
  profileVersion: 4;
  id: string;
  name: string;
  url: string; // compatibility alias for the selected endpoint
  endpoints: AccessEndpoint[];
  selectedEndpointId: string;
  accessMethods: EnvironmentAccessMethod[];
  selectedAccessMethodId: string;
  environmentId: string | null;
  authProtocolVersion: number | null;
  credentialRef: CredentialRef; // lookup reference, never bearer material
  capabilities: EnvironmentCapabilities | null;
  credentialState: 'not-required' | 'required' | 'saved' | 'device-session';
  lastConnected?: number; // unix ms
  lastSuccessAt?: number;
  lastBootId?: string;
  lastError?: ConnectionFailure;
}
```

The public `/.well-known/station/v1` handshake supplies the stable
`environmentId`. The endpoint URL may change without changing that identity.
Credentials are stored in a separate credential adapter and keyed by
environment identity after a validated handshake.

`SavedConnection.capabilities` (`EnvironmentCapabilities` above) is a
client-local summary derived from the handshake's `transports` block — not
the same thing as the raw handshake document's own optional `capabilities`
field (station#1095), which is a server-advertised map of named boolean
feature flags (e.g. `sshEnvironments`, `webPushNotifications`) used for
feature detection across a rolling client/server upgrade. Station-to-Station
senders read it too: `delegatedInputAnswers` gates sending a bound answer
(`expectedInputRequest`) to another Station's delegated task, as described in
the [session API](session-api.md#bound-answers-to-a-paired-stations-question). See
[docs/security/remote-access-threat-model.md](../security/remote-access-threat-model.md#surface-matrix)
for that field's schema and absence-means-unsupported semantics, and
`hasCapability()` from `@kontourai/station-sdk` for reading it.

Changing a verified environment's endpoint stages a candidate for explicit
confirmation. The current confirmation path requires a saved credential, sends
a fresh 256-bit nonce to `POST /.well-known/station/v1/proof`, and checks the
returned environment ID, nonce, protocol version and HMAC before committing the
candidate. The request does not include the bearer credential. Use an endpoint
whose ownership you have independently established; the public handshake and
this response check are not a replacement for trusted endpoint selection.
This confirmation path accepts HTTPS, or HTTP on strict loopback hosts. See the
[confirmation caller](../../packages/connect/src/react/ConnectionManagerModalContent.tsx)
and [proof parser](../../packages/connect/src/core/environmentProof.ts).

Version 4 migrates older URL-only and endpoint records idempotently. One verified
environment can retain typed same-origin, tailnet HTTPS, LAN HTTPS/HTTP, and
manual access paths. Selection is deterministic; an HTTPS browser never
silently downgrades to HTTP. Identity, authentication, capability-version,
timeout, offline, reachability, and server-restart outcomes remain distinct and
redacted.

`ConnectionHealthCoordinator` shares one sequential probe across UI consumers,
uses bounded exponential retry with jitter, cancels when the environment or
subscriber set changes, and wakes on browser online/visibility signals. In a
hidden document it pauses polling and retries; `useConnectionStatus` probes
again on foreground visibility, focus or pageshow. Non-DOM consumers keep their
normal polling cadence. The
last verified profile/session data may remain visible during a transient
outage. Health snapshots do not themselves make all consumers read-only. The
SDK transport can reject non-safe HTTP methods before dispatch when a host's
credential resolver supplies `mutationAllowed: () => false`. Station's native
broker credential owner supplies that guard for its bounded read transport;
other resolver paths retain their existing behavior. Individual
features still own their availability checks. See the
[SDK transport](../../packages/sdk/src/client/http.ts) and
[Station resolver](../../src-ui/src/contexts/ApiBaseContext.tsx).
[#2815](https://github.com/kontourai/station/issues/2815) tracks the decision
about a shared stale-connection mutation policy. The optional guard's absence
alone does not establish that a particular stale operation can succeed.
This health coordinator does not queue mutations.

Each run also records `routes` on the snapshot: one `ConnectionRouteResult`
per route with `in-use`, `failed` (with its reason), `blocked` (the page cannot
use it, with its reason) or `not-checked` (ranked after the route that
answered, so never probed). When the route in use fails and another one answers,
the connection goes over to it, unless someone chose a different address after
the run began: a success on its own is evidence for its address and selects
nothing. `connectionRoutes.ts` classifies a route by its
address (`connectionRouteKind`, `CONNECTION_ROUTE_LABELS`) and backs three
`ConnectionStore` operations: `applyAdvertisedRoutes` merges a Station's own
report only when its `environmentId` matches the saved one, marking learned
endpoints `source: 'advertised'` and pruning those it stops reporting except
the one in use; `addRoute` and `removeRoute` change the routes a user added.
Relay and SSH-tunnel profiles keep their single route. Native shared profiles
persist one canonical endpoint; their runtime projection can additionally expose
temporary HTTPS routes admitted by the native host, not by advertisement merging
or a matching public identity alone
([Station routes](../design/station-routes.md#native-host-authorized-alternate-origins)).
Each completed probe run, success or failure, also stamps `checkedAt`, so a
surface can say how old the status it shows is; Station's switcher prints it as
"checked 2m ago" beside the active Station. A managed-loopback server is
trusted to its supervisor without a probe and reports `checkedAt: null`.
`completedProbes` counts completed runs for both kinds (an aborted run does not
count), and `onHealthyProbe` is called once per run that completes healthy
after the consumer mounted; Station's plugin registry uses it to re-read a
plugin inventory it could not read.
Station's separate chat outbound queue has its own admission and replay rules;
this is not a promise that the whole application has no queue.

### `ConnectionSupervisor`

A standalone, transport-agnostic connection state machine: `available ->
connecting -> connected`, with `backoff` (transient failure, retry scheduled
on a default 1/2/4/8/16s ladder with 20% jitter that resets after 30s of stable
connection), `blocked` (a caller-classified terminal failure, which never
retries automatically), and `offline` (no network). It is driven by typed
signals (`connectRequested`, `disconnectRequested`, `retryRequested`,
`networkChanged`, `wakeup`, `credentialChanged`, `attemptSucceeded`,
`attemptFailed`, `transportClosed`) rather than ad hoc booleans, and it owns
the *only* retry timer for whatever `attempt` function it is given — that
function gets exactly one try per tick and must not retry internally. While
`connected`, a `wakeup` signal (the app/tab becoming active again, e.g. after
laptop sleep) runs a lightweight `probe` to catch a half-dead socket the OS
never reported as closed; a failed probe drops back into the normal
`connecting` cycle. Data-sync health (`sync: 'idle' | 'ok' | 'error'`) is a
separate dimension from connection state, set via `reportSyncStatus()` — a
healthy transport with a failed subscription stays `connected` with
`sync: 'error'`, never regresses to `connecting`.

`classifyConnectionFailure(reason: ConnectionFailureReason):
'transient' | 'terminal'` maps this package's failure vocabulary onto the
supervisor's generic classification. Only `authentication-failed` is
terminal. Station's detailed probe retains the response status, an observed
error code when available, and whether it answered the public handshake or
an authenticated request. Local relay authority failures carry the local code
without an HTTP status. The probe keeps its original `reason` for compatibility.
The coordinator uses the additional evidence to keep rate limits, scope refusals
and verification failures out of the pairing state. It
consults this classifier on each failure and, for a terminal reason, stops
scheduling automatic retries and reports `blocked: true` on
`ConnectionHealthSnapshot` and `ConnectionStatusResult`. When an application
request rejects a browser Device session between probes, the hook stops the
pending check and timer. Returning to the tab leaves polling paused. **Try now**,
regaining network connectivity or pairing again can start a new health check.
The separate authority observation retries transient errors on reconnect.
If a protected request already returned 401, a throttled follow-up check
keeps the workspace closed and leaves **Review Station** available. Pairing
again verifies the replacement grant. Shared consumers start one health check
for the new credential. The coordinator owns multi-endpoint polling
independently of `ConnectionSupervisor`.
The hook shares coordinators through a registry, which is separate from the
proposed reusable supervisor registry (#1096). See the
[supervisor](../../packages/connect/src/core/ConnectionSupervisor.ts),
[coordinator](../../packages/connect/src/core/ConnectionHealthCoordinator.ts),
and [hook registry](../../packages/connect/src/react/useConnectionStatus.ts).

### `StorageAdapter`

Interface for pluggable storage backends.

```ts
interface StorageAdapter {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}
```

### `ConnectionStatus`

```ts
type ConnectionStatus = 'connected' | 'connecting' | 'error' | 'idle';
```

### `ConnectionCandidate`

An unverified, secret-free reachability hint returned by a registered native or
trusted-host provider.

```ts
interface ConnectionCandidate {
  candidateVersion: 1;
  id: string;
  url: string;
  name: string;
  source: 'lan-dns-sd' | 'tailnet' | 'desktop-host';
  providerId: string;
  discoveredAt: number;
}
```

---

## storage adapters

### `LocalStorageAdapter`

Wraps `window.localStorage` for non-secret data. `set` and `remove` return
whether the operation succeeded. `get` returns `null` when a key is missing
or storage is unavailable. `keysWithPrefix(prefix)` lists matching keys and
returns an empty array when storage is unavailable.

```ts
import { LocalStorageAdapter } from '@kontourai/station-connect';

const storage = new LocalStorageAdapter();
storage.set('key', 'value');
storage.get('key'); // 'value'
storage.remove('key');
```

### `defaultStorage`

A pre-constructed `LocalStorageAdapter` singleton. Used by `ConnectionStore` when no custom adapter is provided.

```ts
import { defaultStorage } from '@kontourai/station-connect';
```

### `SessionStorageAdapter` and `defaultCredentialStorage`

The web default keeps manually supplied bearer credentials in `sessionStorage`,
separate from profile `localStorage`. They survive reloads in the same tab but
are discarded with the tab session. This remains a conservative advanced
fallback, not an OS keychain: same-origin script can read it. Same-origin web
pairing does not use this adapter; the server places the device credential in a
persistent `HttpOnly` cookie that JavaScript cannot read. Supplying `storage`
without `credentialStorage` makes that custom adapter the credential fallback
too; pass both explicitly when they need different custody. Station's native
host owns credentials and supplies authenticated transport plus secret-free
profile state. A renderer-readable keychain adapter would not preserve that
host-only boundary.

---

## ConnectionStore

Framework-agnostic store for managing saved connections. Compatible with React's `useSyncExternalStore` via the `subscribe` method.

```ts
import {
  ConnectionStore,
  LocalStorageAdapter,
  SessionStorageAdapter,
} from '@kontourai/station-connect';

const store = new ConnectionStore({
  storage: new LocalStorageAdapter(),
  credentialStorage: new SessionStorageAdapter(),
  storageKey: 'my-host-connections',
});
```

Profile and credential adapters must remain separate in production. A device
credential is never serialized in a `SavedConnection`, endpoint URL, QR value,
query string, or ordinary connection-profile localStorage record.

### methods

#### `getAll(): SavedConnection[]`

Returns the composed connection list, including a host-injected entry when it
has not been folded into its matching saved profile. Injected entries are not
persisted. The result is cached between invalidations.

Stored rows are read one at a time. A row this build cannot read, such as a
shape written by a newer build, is left out of the list and written back
unchanged, in place, by later writes. A stored value that is not a JSON list
reads as an empty list.

#### `getActive(): SavedConnection | null`

Returns the resolved usable active connection. Resolution considers explicit
selection, host-injected selection, a matching managed-loopback profile,
then a non-broker saved fallback. It can return `null`; an unprepared
broker route is not automatically activated.

#### `add(name: string, url: string): SavedConnection`

Adds a new connection, selecting it when no active ID exists. If a non-broker
connection with the same URL already exists, activates and returns that entry.
Call `setActive` explicitly when the new connection should replace a selection.

#### `remove(id: string): void`

Removes a saved connection and its saved credential. If it was active, selection
falls back to the first remaining non-broker saved profile, then the normal
host-aware active-resolution rules.

#### `update(id: string, changes: Partial<Pick<SavedConnection, 'name' | 'url' | 'sshForward'>>): void`

Updates supported profile fields. A URL change for a verified environment
stages an endpoint candidate for proof and confirmation. A broker route's URL
cannot be replaced this way; it requires a new invitation.

#### `reconcileHandshake(id, handshake): SavedConnection | null`

Validates the public bearer-auth handshake, binds the profile to its stable
environment ID, and merges a duplicate profile for the same environment. A
credential provisionally saved against a connection is moved to the stable
environment reference.

#### `setCredential(id: string, credential: string): void`

Stores a manually supplied credential separately from the renderable profile.
This is an advanced recovery adapter, not the normal browser onboarding path.
Prefer a host-approved device session so reusable operator credentials never
cross the browser boundary. The credential must never be put in the endpoint
URL.

## one-time device pairing

The Station host's **Connect a Station** journey can save Device access without
activating the destination. `completeVerifiedPairing` accepts `activate: false`
on its target; persistent approval requests carry `activateConnection: false`
through completion. Both paths preserve an existing selected Station and keep
native credential custody with the host. Hosts that omit the option retain
the existing activation behavior.

The new journey uses `bindApprovedEndpoint: true` to bind a browser grant to its
exact approved address before saving the credential. Setup keeps an existing
controller's Device access, including at the same address. Use the explicit
Stations reconnect/repair flow to replace that access. An alternate address
cannot replace the controller's route during setup. First-device identification does not require
an existing controller, while peer management still does.

Connect's root exports `savePendingExchange` alongside `loadPendingExchange`
and `clearPendingExchange`. A host can retain the verified destination, target
connection and activation policy before transferring the request into persistent
approval chrome. These are Device-flow records, not the server-held peer journal.
When a request for access runs out, the panel says so and offers **Ask again**,
also when it is opened again within a day. `hasExpiredRequest` answers that from
the time and the account alone; the proof, the request and its number are gone.

Pairing offers and pending requests can disclose `kind: 'device' | 'delegation'`;
absence in an older response means Device. A server's requested delegation kind
does not grant it approval authority. The public access-request route accepts
the delegation intent only with the fixed delegation preset and without account
binding or client-instance inputs. The receiving trusted approver sees **Station
peer** separately from Device access.

A Device's access request may also name `scope`: exactly one base from
`DEVICE_REQUESTABLE_BASE_PRESETS` (Read-only or Standard) plus any of
`DEVICE_REQUESTABLE_EXTRA_SCOPES` (**Run commands**, `coding:exec`, and **Skip
approval prompts**, `approval:full-access`). Anything else, and any `scope` beside a
delegation, is refused with `invalid_request`. The device-pairing panel asks
for all of it (full device access: Standard, `coding:exec` and
`approval:full-access`), never the default grant's `access:manage`; an
account-bound access request asks for Read-only; the server caps older or
overbroad account-bound access requests to Read-only as well.

Every approval surface (the **Devices with access** inbox, **Needs attention**, and
`station environment access approve --scope=<scope,…>`) lists what the request
asks for, and approves it without the elevated extras unless the approver ticks
them under **Change** (or names them with `--scope`). The operator's own device
that may work and open a terminal has [owner-device
standing](../security/remote-access-threat-model.md#owner-device-standing-2026-11-02),
so the two change nothing there: the surface says so and doesn't offer them. In
**Needs attention** the request is a one-line card whose **Review** opens a
dialog with that summary, Deny, and an approval action. Direct approvers type
the six digits shown on the requesting device. An operator-session action
continues to entry and fresh confirmation on the passkey consent page. An
account-binding-required request instead opens pairing management. Its attention
item does not disclose the account identity. The confirm
route takes the kept scope as `scope`, which must be a non-empty subset of the
request; omitted, the device gets what it asked for without the elevated
extras, except those an operator put in the pairing code. Requested extras are the
operator's to grant: an approval that keeps one, or a host shell that would
give the new device owner standing, needs the operator credential, a local
grant, the host browser or an owner device, never an `access:approve` device
or the unauthenticated at-the-machine approval, which may still approve the
rest with the extras left out. Every other approver is capped at its own
scope. The same rule covers an operator-created offer whose scope
carries one. A delegation, relay or account-bound grant cannot be trimmed: a delegation's
**Needs attention** item carries its `delegationScope` and `requestKind:
'delegation'` so the approver sees what it grants, with no list to limit it (a
delegation never carries `requestedScope`, the field a client reads as a list to
trim), and a relay or account-bound item carries none; an account binding review shows the
read-only grant. The pairing panel requests a fresh operator
passkey confirmation on the consent origin; the host CLI retains its direct
operator-credential path. An operator can separately promote a Device after
pairing when its role and use require more. Pairing with a Station
that predates `scope` ignores it, and that Station's own approval surface shows
the default grant it would issue. A request that names no scope still receives the historical
default grant, which Station peers (`station environment access request`) and
older clients rely on; a Station that predates the field ignores it. The 202
response, and an approval refused with `approval_requires_operator`, carry
`operatorCli`: the operator CLI command on that host
(`npx @kontourai/station-cli@nightly` for a nightly Station, otherwise
`npx @kontourai/station-cli@latest`). Connect shows it in the approve command
it prints, and accepts only `station` or the published package through `npx`,
so a Station cannot put other text in a command a person is asked to run. The
202 response of an access request also carries `deviceName`, the name the
request was accepted under, which differs from the requested name when that was
taken (`Browser (2)`). The waiting screen shows it, so the person approving
sees the same name; a Station that predates the field omits it and the screen
shows the name the device asked for.

Ordinary Device invitations keep their existing encoded payload shape: default
Device kind is omitted so older strict invitation parsers remain usable.
Delegation invitations remain distinguishable and cannot be saved as interactive
Device access.

The server-held peer ceremony is composed by
[PeerEnrollmentService](../../src-server/services/peers/peer-enrollment-service.ts)
and the [peer routes](../../src-server/routes/environments/peer-credential-routes.ts).
The sender submits a stable UUID, exact origin and expected environment
identity. The operator can start directly. On a personal Station, a local
launcher or desktop sign-in can request a separate
[review](../../src-server/routes/environments/peer-enrollment-review.ts)
before the sender requests task access from the receiver. Only that sign-in or the operator
can continue the resulting exchange. Proofs and exchanged bearers stay in
private server records. Only enrollment metadata crosses the API. A reported environment ID is
not signing-key verification. Redirects are refused, and public addresses require
HTTPS; private/loopback HTTP remains supported for personal setup.

Enrollment mutations use a shared durable lock and refresh their records before
reservation, exchange, cancellation and pruning. Concurrent runtimes cannot
consume the same proof or overbook the retained-record limit. Receiver fields
and serialized private records are bounded before writing.

An explicit completion checks the same receiver and exchanges once after
approval, then publishes to the existing peer store under current authority.
Duplicate starts with the same UUID and intent return the same record. A restart
or lost response during a remote effect can leave **outcome unknown**, which does
not authorize another exchange. If publication fails after the credential is
retained privately, completion can retry publication without exchanging again.
Local cancellation does not revoke a receiver grant. This enrollment neither
offers a Project resource nor implements operator elevation, reciprocal access,
provider-process migration or foreground peer execution.

After an interrupted operation, a status read can report an unknown outcome
without replaying it. Local cancellation remains available after reacquiring the
durable lock. If the peer was already installed before its journal acknowledgement
failed, status reconciles to connected and cancellation directs the operator to
remove the saved peer instead of claiming the pending request was cancelled.

For a browser already open at the Station URL, choose **Connections → Request
access to this Station**. Station creates a rate-limited, five-minute request
for that same origin without asking for a URL, camera, code, or operator
credential. The waiting device shows a six-digit number. Whoever reviews the
request checks the device name and scope and types that number to approve.
Deny is a separate action. A different number turns the request down. If the name is already reserved or in use, Station may
add a numeric suffix when it accepts the request or exchanges the approved
request for access, and approval still applies to the request ID. The host inbox shows the remaining lifetime and removes
expired requests automatically. It distinguishes same-origin requests from
pairing-code requests. A deployment with the explicit Tailscale Serve identity
adapter also labels a request with the verified tailnet account returned by
Serve; raw client headers never create that label, and the account is not
recorded in metrics. A denial stops requester polling with a specific,
non-secret-bearing result. After approval,
the browser receives the durable HttpOnly device session described below.

An invited guest sees the browser name and six-digit number. The operator
[reviews that account request](../guides/operator-passkeys.md#change-device-access-from-the-browser)
in Devices. The guest does not need a terminal.

For personal pairing when no browser is trusted yet, the waiting screen
includes a local operator command containing only the short-lived request ID.
Run it in a terminal on the Station host or over SSH. Approve prompts for the
number shown on the device. For an ordinary request with a verified Tailscale
sign-in, Station may first ask whose sign-in it is. Type `mine` (`--my-device`)
only for your own, or `theirs` (`--bind-person`) for another person's. The
answer applies to every device under that sign-in.

```bash
station environment access list
station environment access approve <request-id>
```

Use `./station` instead of `station` when running from a source checkout. A
custom instance must be targeted with the same home and server port that
started it, for example:

```bash
STATION_HOME=/path/to/station-home STATION_PORT=4141 \
  ./station environment access approve <request-id>
```

The equivalent explicit form is `--api-base=http://127.0.0.1:4141` together
with the matching `STATION_HOME`. Before sending authorization, the CLI compares
the public environment identity and checks a fresh nonce/HMAC response against
that home's operator credential. These checks do not make an independently
untrusted destination safe. Select the home and listener you operate.

With no explicit target, host approval first discovers the live loopback listener
in the CLI's selected Station home. This takes precedence over project and
saved-default Stations. `--station`, `--api-base`, and `STATION_TARGET` remain
explicit selections; a remote target is refused rather than redirected to a
local instance. If discovery finds no listener, existing saved-local and port
selection still applies. The CLI verifies the listener's environment identity
and fresh proof before sending any operator credential.

The command loads the operator credential inside the host process, sends it
only to the loopback Station API, asks for interactive confirmation, and prints
only request metadata. It refuses a non-loopback `--api-base`. For scripted SSH,
review `access list` first. Approving requires `--number=<six digits>` and
`--force` plus an ownership flag if Station needs a choice. If several
requests are waiting, name one by ID. `--latest` cannot choose between them.
`access deny` uses the same local, non-secret boundary.

The host's launcher sign-in session on the same computer may create invitations, decide pending
requests and manage paired devices while its grant retains `access:manage`.
This authority comes from the server's private host-possession and
`ui-bootstrap` mint record, not from an ordinary paired Device carrying that
scope. On a personal Station, one of the owner's own Devices that already holds
a host shell gets the same standing and limits
([owner-device standing](../security/remote-access-threat-model.md#owner-device-standing-2026-11-02)); other
invited Devices do not inherit it. It does not grant the operator credential,
passkey management or the native desktop consent broker's local-grant
authority. A device waiting for ownership confirmation acts as itself until
the owner confirms it in **Manage Station → Devices with access**. Even the
owner's device needs owner standing to act as the operator in person.
The host browser cannot introduce protected management or consent scopes into
an invitation, a pending request's final approved scope, or another Device's
permissions. Ordinary Device-use grants, including running commands and full
access, remain available; protected promotions keep their separate operator path.

In the Station menu, choose **Connect a device** to open the **Connect a phone or
computer** step and invite a device to the selected Station server. A host that cannot pair other devices (its
[managed policy](../guides/managed-policy.md#network-exposure) allows no
remote clients) passes its explanation as `pairingRefusal`: the modal then
disables **Connect a device** in the Station menu and the Devices list, and shows
the explanation in place of the pairing panel. The panel asks the Station for its reachable
routes (`GET /api/system/routes`) and opens straight to a pairing code on
the first HTTPS one (a code carries a secret, and the phone's decoder accepts
only HTTPS, so cleartext LAN and Tailscale IP routes are not listed). With
several routes, a full-width **Reach this Station through** list sits above the
code, and choosing another route replaces the code and cancels the old one;
with one, its address and hint sit under the QR instead. The
code card shows the QR, the manual code, a countdown, **Copy link** and
**Copy code**; an expired code offers **New code**. The scan target, app channel,
browser link and access sit under **More options**. If no HTTPS route exists or
the code cannot be created, the panel says why and opens the address and access
form. On a host that serves `GET /api/pairing/reachability`, a missing HTTPS
route instead shows the host's diagnosis (`GET /api/pairing/reachability`) and one
fix, such as **Make reachable on my tailnet**, which publishes the Station with
Tailscale Serve and opens the code on the new origin and shows only when the
host app passes `developerTools` (Developer tools on); the address form moves
under **Use another address**, and **More options → Stop sharing on my
tailnet**, shown whenever the Station shares an origin, undoes it. A change that may have left the address
shared keeps it on screen with **Stop sharing** and the command that removes it
by hand
([Connections](../guides/connections.md#make-this-station-reachable-from-connect-a-device)). The existing client and the phone both connect
to that server; the existing client does not become a server. Check the visible
server address: the phone needs a reachable HTTPS address, not localhost.
The panel warns when the address is a loopback one, and remembers the last
reachable address an offer was created with for that Station, offering it back
as the field's starting value the next time (#2228).

If the desktop app’s own access needs review, choose **Reconnect this
Station**. The pairing panel pauses its request and device checks while the
app tries to reconnect. Any code already on screen still expires on time.
If reconnecting fails, the checks stay paused and you can try again.
If the app still cannot load the reconnect action, quit and reopen
Station. A successful reconnect refreshes the lists. It does not repeat a
failed request to create a code.

Scan the code with the phone's Camera app to open the selected
installed Station channel. Under the code the panel says which app it opens
(**Opens Station** or **Opens Station Nightly**), and **Change** opens **More
options** at **Station app on your phone**. The receiving Station assigns a
matching number when the phone requests access. Review the request on the
receiving Station and type the six digits shown on the phone. This applies to a
published tailnet address and to an address you enter yourself. If the digits
do not match, Station ends the request. Create a new pairing code on the
receiving Station and enter it on the phone. Station’s in-app scanner (**Scan a
QR code** on the phone) reads that same QR (the app link of any channel), so
**Scan with → Station app: Scan a QR code** under **More options**, which shows
the raw payload instead, is optional.
**Devices with access → Connect a device** also opens the invitation panel. The step
ends with **Done**, and says new devices appear in **Devices with access** once
approved; on a phone it is a full-height sheet.
The selected client channel controls both the app-opening QR and any published
mobile download links. Public store and TestFlight invitation URLs are maintained in
`packages/connect/src/core/mobileAppDownloads.ts`; absent destinations have no
install link. Native clients default to their own release channel. Station
creates a five-minute, single-use offer containing an environment ID, endpoint,
one-time challenge, selected scope and expiry. The interactive UI defaults to
**Standard** (`orchestration:read orchestration:operate terminal:operate`) and
also offers **Read-only** (`orchestration:read`). `station:interactive` is a
legacy marker migrated to the historical default grant, not the new UI's
scope string. HTTPS is accepted; the offer service also accepts local/private
HTTP endpoints. The current in-app QR decoder is narrower: it accepts HTTPS or
strict-loopback HTTP, and rejects a nonloopback LAN HTTP offer even if the server
created it. Use a reachable HTTPS endpoint for that scan flow. Browser camera
and mixed-content restrictions still apply. The
QR contains that offer only—never a bearer credential. A 10-character manual
code plus the Station address is available when camera access is unavailable.
Without a camera API, the Stations dialog keeps the address and pairing code
options and omits **Scan a QR code**. The pairing dialog opens on **Enter a
pairing code**, and **Connect a Station** omits **Scan QR**. On an insecure page,
code entry explains that scanning requires HTTPS or localhost. If a scan finds
no camera, both dialogs switch to code entry and announce “No camera here.
Type the code instead.”

For another browser, set **Browser app address** to a reachable Station web
address and choose **Copy browser link**. That address must serve the web UI
and proxy this same Station’s API. Its origin can differ from the API listener;
the browser invitation uses the selected web origin for pairing and the session
cookie. The link carries the offer in its fragment, opens the invitation review even in an
unpaired browser and removes the proof from visible history before proceeding.
The CLI equivalent is `station environment offer --browser-url=<web-origin>`.
App links and raw scanner payloads remain available for installed Station apps.

On the other device, choose **Scan a QR code** or **Enter a pairing code**, and
name the device. For a CLI invitation, `station environment offer` asks
`mine` (`--my-device`) or `theirs` (`--bind-person`). Only `mine` approves in
advance. A signed-in account or a verified Tailscale sign-in that isn't
known as the owner's still needs approval. An approved invitation can be
exchanged once for a random device credential. **Connect a device**,
legacy offers, and offers created with
`station environment offer --require-approval` require the host to review the
displayed name and scope and enter the digits shown on the requesting device
before exchange. Unsolicited **Request access** requests use the same ceremony. When
the Station endpoint is the browser's own origin, the server returns only safe
device/environment metadata and stores that credential in a host-only,
persistent `HttpOnly` `SameSite=Strict` cookie. Closing and reopening the phone
browser can therefore retain the pairing while that cookie remains present,
valid and unrevoked. Cross-origin and native exchanges support bearer delivery;
Station's native host captures and holds it outside the WebView. A page on an
address the operator only added to the Station's allowed list is always given
the bearer in the response, never a cookie: the Station refuses cookie delivery
there, and the client asks again for the bearer.

By default that sign-in lasts for the tab session. In the Station routes
preview, [Remember this device](../user/settings.md#developer-tools)
can restore the approved browser device on the page’s own HTTPS address.
The [browser store](../../src-ui/src/lib/remembered-device.ts) checks
`/api/auth/authority` before saving and again before restoring. The
`ConnectionStore.restoreTabCredential` method fills only an empty separate
tab store for the same selected profile, environment, origin and credential
authority generation. It leaves the shared profile and grant generation
unchanged. The session gate then checks identity as usual. Other origins,
relay routes and native connections keep their existing behavior.

The exchange also tells the device what it may use now (`access`: the grant capped by its person's group,
and whether it holds owner-device standing) and the Station's name.
Expired, denied, cancelled, altered, replayed, and unconfirmed offers are
rejected.

A web host that only permits pairing by code can add
`<meta name="station-pairing" content="code-only">` to the head of its web
app's index. The welcome page fills in its own address and hides **Ask for
access** for that address. The Station still enforces its allowed addresses,
pairing policy and approval requirements.

The typed-code form asks the Station about this page's address before it
spends a code (`GET /.well-known/station/v1/pairing/address-status`, one
yes or no with no name). The Name this device field appears once the address is
accepted. A Station built before the
check has no such route (`404`/`405`) or refuses it through its scope gate (`403`
with no CORS headers, which a browser reports as a failed fetch). When the check's
fetch fails, or it answers `403` with a body that is not an address-check answer,
`checkPairingAddress` (`packages/connect/src/core/pairingAddressCheck.ts`, loaded with the pairing panel) reads the public handshake
(`/.well-known/station/v1`) within the same 6-second deadline: a `200` Station
handshake there means the address check is `unchecked` and the form offers
**Connect**. Anything else, including a page that is not a Station, is
`unreachable`. Any other refusal (`400`, `429`, `5xx`) comes from a Station
that has the check and stays `unreachable` without the handshake read, so a
rate limit never lets a code go to an address that may be refused. A failed
read is never `accepted`, and a Station that answers the check with
`accepts: false` stays `blocked`. Both bodies are read in chunks and dropped
past their size cap. Before a code or access request goes out, the Station
must advertise matching-number support in its public handshake. If it
doesn't, update the Station you are connecting to and try again. The form
keeps the unsent code. A browser page asks for
access only from the Station's own address: from another address the dialog
offers the way there and sends nothing. After a code, a scanned link or an
approved request, the connect screen's `onPairingSucceeded` is told the
device's name, granted scope, address and that `access` receipt, and
`describeConnectedAccess` says what the device may do from them: only what the
known scope proves, so a device with just its grant is told no more than the
grant bounds. The compatibility handshake that follows carries the device's own
bearer, so a Station that isn't updated yet answers a page on an added address
too.

With a code or scanned invitation, the dialog's action is **Connect**; only an
address-only request reads **Request access**. When the code still needs
approval, the dialog stays open on a waiting view that names the Station,
shows the time left above the matching number and offers **Stop waiting**.
Keep the pairing page open until it connects. Approval and delivery must
both finish before the code expires. If time runs out, the form clears the
code and keeps the address for a new one. The
application shell owns the exchange from that point
(`src-ui/src/components/PendingPairingReconciler.tsx`): it keeps polling with
the existing backoff while the Stations dialog is open, the dialog is closed,
or the saved Station is renamed, and stops only on approval, decline, expiry,
or **Stop waiting**. Stopping clears that request's number from the toolbar,
even during a check. A newer request for the same Station keeps its number.
If a check was already sent and its outcome is unknown, the device keeps
the attempt for review. A signed-in guest's own request is asked again
instead, after a second: the Station spends a request once and refuses it
afterwards. A hidden or offline page waits until it is visible
and online to start the next check. Once the Station refuses cookie delivery
for an added address, subsequent checks for this request use bearer delivery
directly. On approval during a normal wait, the device connects
and the dialog closes automatically.

`completeVerifiedPairing` (`packages/connect/src/react/pairingCompletion.ts`)
refuses to save access that would replace the selected Station's access or
route, except when the selected Station is the target and this device holds no
access to it (no saved credential or device session, and no differing reported
identity). `observePendingPairingApproval` skips records marked
`exchangeAttempt`. **Pairing interrupted** means the device cannot verify
the result. **Connect again** retires a held direct request and sends a new
one. For a code, choose **Use a new code** and enter a fresh code from the
Station. A code-only page can show this warning again after a reload without
sending the old code. Approving the new request
supersedes the unsaved grant for the same client instance.

If the Station refuses access to the device list, **Device list restricted**
directs you to the computer running Station. Other devices can still use the
access they already have. A temporary load failure offers **Retry**.

Use the paired-device inventory in the same host panel to revoke one device.
Revocation makes the credential fail subsequent authenticated HTTP, SSE and
remote WebSocket admission without rotating the operator credential or revoking
other devices. Existing streams have their own revalidation boundaries; this is
not a guarantee that revocation closes every already admitted socket. It does
not recall data already delivered or guarantee cancellation of effects already
dispatched. Revoking a device also ends what it prepared that nobody has used
yet and the personal and telemetry tokens it made; devices it approved or
widened and grants it made stay, and the removal lists them in
`preparedAccess`. Paired credentials without owner-device standing cannot create
pairing offers. An explicitly promoted
`access:devices` Device can list, change scopes, revoke and remove revoked
records using the same authenticated principal in the Devices with access panel.
Only the operator can grant or remove `access:devices`; a person-bound holder
also needs the Admin group ceiling, and account-bound guest route restrictions
remain independent. Other scopes, including `approval:full-access`, do not
confer administration. See [device administration](api.md#administer-paired-device-access).
A paired browser can also sign in with an operator passkey on the separate
consent origin for inventory reads. Its device-bound session can request an
access-change transaction (202); only a fresh passkey confirmation on the consent
origin commits it. The panel opens that review and polls its server-owned status,
without a credential paste field or a reusable step-up window. **Cancel** on the
review records terminal denial, and the panel shows **Cancelled**. See
[Operator passkeys](../guides/operator-passkeys.md).
An operator session can also request a passkey review for an ordinary Device
pairing approval. The review binds the pending request and selected scope;
the approver enters the six digits on that origin and confirms with a fresh
passkey assertion.
A device explicitly granted `access:approve` can list and decide pending requests (a
device tied to a person only while that person's Station group is Admin); that
does not grant device-inventory or offer-management access. A device tied to a
person approves only by binding the requester's verified identity (otherwise
`403 approval_requires_operator`), and never beyond its own scope. The native desktop's local grant, minted using proof of Station-home possession, can manage pairing within its current scope. With the `pinnedLocalHost` setting on, the desktop's `desktop-host` credential can do the same only on requests carrying a device proof; after a home's cutover the local grant no longer authenticates ([device proofs](api.md#device-proofs-and-local-host-administration-preview)). A host-browser `ui-bootstrap` grant has only the exact Device-administration leaves described above; it does not gain the native desktop consent broker's `local-grant` authority.

The host-managed `station environment credential rotate` path replaces the
operator credential, preserves the environment ID and paired-device registry,
invalidates operator sessions while retaining enrolled passkeys, and prints the
new secret to stdout after confirmation. Keep that output out of
logs and shared terminals. `station environment reset` replaces the environment
ID and operator credential and clears paired-device authority and personal
access tokens; its output is
metadata rather than the new credential. Both support explicit `--force` to
bypass the prompt. The separately installed CLI refuses these operations when
no host security service is supplied; use the host's repository launcher or
management UI. If a web session is revoked or its site data is cleared, pair
again. The owners are the
[CLI dispatcher](../../packages/cli/src/commands/environment.ts),
[security service](../../src-server/services/ssh/environment-security-service.ts),
[pairing service](../../src-server/services/ssh/device-pairing-service.ts), and
[scope contract](../../packages/contracts/src/environment-security.ts).

#### `markDeviceSession(id: string): void`

Records that a same-origin profile is authorized by its server-owned browser
session without serializing credential material into the connection store.

#### `removeCredential(id: string): void`

Removes the saved credential and returns a remote Station to the
credential-required state.

#### `setActive(id: string): boolean`

Selects a saved direct connection and stamps `lastConnected`; returns `false`
for an unknown ID or a broker route. Selecting the injected host entry clears
the saved active pointer and returns `true`. Broker routes use the React host's
asynchronous preparation path before the store marks them active.

#### `subscribe(fn: () => void): () => void`

Registers a change listener. Returns an unsubscribe function. Used internally by `ConnectionsProvider`.

```ts
const unsub = store.subscribe(() => console.log('changed'));
unsub(); // cleanup
```

#### `migrate(legacyKey: string): void`

Reads a URL stored under a legacy single-URL key and imports it when no saved
entry has the same URL. It retains the legacy key, so repeated calls do not
delete the old client's fallback or duplicate the same entry. It imports nothing
while `hasUnreadableStoredList()` is true.

```ts
store.migrate('project-station-api-base');
```

#### `hasUnreadableStoredList(): boolean`

True when storage holds a saved-connection value that is not a JSON list. The
store then reads as empty, and `ConnectionsProvider` skips its `Default`
seeding so the stored value is not replaced; `apiBase` falls back to
`defaultUrl`. An explicit `add` still replaces the value.

### example

```ts
const store = new ConnectionStore();
const conn = store.add('Local Dev', 'http://192.168.1.10:3141');
store.setActive(conn.id);
console.log(store.getActive()?.url); // 'http://192.168.1.10:3141'
```

For a remote connection, Station Connect first fetches the public handshake
without authorization. It then uses the saved credential for protected HTTP
and fetch-SSE requests. Voice and terminal WebSockets each use a single-use
ticket from authenticated HTTP. For voice, send the ticket returned by
`POST /api/voice/sessions` in the first application frame. On a personal
Station, only the Station owner can get a voice ticket. A change of person
or loss of access ends the connection. A `401` returns the connection to its
masked credential-required recovery state. Reconnect/session continuity beyond this
credential recovery is tracked in #303.

The desktop app is the one exception to that first step for a Station it
enrolled over the pinned local listener: its webview can neither trust that
listener's certificate nor hold the credential, so the shell reads the
public handshake for it over the pinned connection, with no credential, and
carries its requests, sockets and uploads too
([trust design](../design/local-host-trust.md)).

The pairing client and UI health probe observe
`compatibility.capabilities.clientProtocolHeader` in the public handshake
before protected requests. The shared
[header policy](../../packages/shared/src/client-protocol.ts) sends
`X-Station-Client-Protocol` cross-origin in a browser only after that host
advertises a numeric capability of at least 1. An absent capability removes
the process-local observation; it is not persisted across page loads. The UI
also clears the previous observation when a handshake starts. Only the
latest-started handshake per origin may restore acceptance. Its non-OK
response, invalid JSON or transport error leaves acceptance cleared, even if
an older overlapping handshake succeeds. The next cross-origin request then
carries no protocol header.
Same-origin, Node and host-owned transport requests can carry the header
without CORS negotiation. The SDK replaces any caller-supplied copy with its
build's protocol. These declarations grant no credential or scope.

The host checks paired-scope HTTP and the public pairing request,
access-request and exchange before credentials: below `minClientProtocol` is
`426 client_protocol_unsupported`, malformed is `400 client_protocol_invalid`,
and absent means protocol 1. The handshake remains reachable. A protocol
refusal requires correcting/updating the client rather than re-pairing to gain
authority. Protocol refusals use a separate direct-socket-peer audit budget
(default: 10 per 60 seconds), reusing the existing limiter and its 1,024-peer
cap. Exhaustion suppresses only audits while every refusal receives 400/426.
Refusals neither consult nor consume the authentication budget.
The separate native Rust pairing exchange and direct fetch callers
remain undeclared; the voice WebSocket is outside this HTTP check.
The terminal socket's ticket is minted through ordinary HTTP admission
(`POST /api/terminal/tickets`) and admits the operator's own paired devices;
the browser broker route stays refused. See the
[operator-device admission](../design/terminal.md#operator-devices-and-coding-cutover-3994-part-b2).

See the [remote access threat model](../security/remote-access-threat-model.md)
for the protocol, public/protected surface matrix, and operator recovery steps.

---

## react

### `ConnectionsProvider`

Context provider that wraps a `ConnectionStore` and exposes it to the component tree. Creates a module-level singleton store on first render if no `store` prop is passed.

```tsx
import { ConnectionsProvider } from '@kontourai/station-connect';

<ConnectionsProvider
  defaultUrl="http://localhost:3141"  // used when no persisted data exists
  store={optionalCustomStore}         // optional: bring your own store
>
  {children}
</ConnectionsProvider>
```

**props**

| prop | type | default | description |
|---|---|---|---|
| `defaultUrl` | `string` | `'http://localhost:3141'` | Fallback URL when no connections are saved |
| `store` | `ConnectionStore` | module singleton | Custom store instance |
| `onActiveConnectionSelected` | `({ previousId, id }) => void` | — | Called synchronously when a selection through the provider (`setActiveConnection`, `setApiBase`, `resetToDefault`) commits a different active connection, before the selecting caller resumes. Not called when the store settles on another connection by itself (an injected connection appearing or going, a removal, another tab's selection). |
| `children` | `ReactNode` | — | — |

---

### `useConnections()`

Returns the full connections context. Must be called inside `ConnectionsProvider`.

Use `captureRequestAuthority()` to build a query key while rendering. It reads
the live selection, origin, authority generation, credential state and route
identity without reading the credential or its dispatch generation. It returns
`null` when there is no active connection. A request still needs the full
`captureCredentialEvidence()` at dispatch. Both snapshots support
`isCredentialEvidenceCurrent()` to reject a superseded selection.

```ts
const {
  connections,        // SavedConnection[]
  activeConnection,   // SavedConnection | null
  apiBase,            // string — active URL (backward-compat alias)
  addConnection,      // (name, url) => SavedConnection
  removeConnection,   // (id) => void
  forgetConnection,   // (id) => Promise<void>; a shared profile goes through the host, and rejects when none can forget it
  canForgetConnection,// (id) => boolean; false for the host-supplied Station, a native relay route, or a shared profile no host can forget
  updateConnection,   // (id, changes) => void
  setActiveConnection,// (id) => Promise<void>; host transport preparation can reject
  setApiBase,         // (url) => void — upsert by URL and activate
  resetToDefault,     // () => void — activate or create the defaultUrl connection
  isCustom,           // boolean — true when active URL !== defaultUrl
} = useConnections();
```

**example**

```tsx
function ServerPicker() {
  const { connections, activeConnection, setActiveConnection } = useConnections();
  return (
    <select
      value={activeConnection?.id}
      onChange={(e) => setActiveConnection(e.target.value)}
    >
      {connections.map((c) => (
        <option key={c.id} value={c.id}>{c.name}</option>
      ))}
    </select>
  );
}
```

---

### `useConnectionStatus(options)`

Polls a health-check function against the active connection URL and returns the current status.

**signature**

```ts
function useConnectionStatus(options: UseConnectionStatusOptions): ConnectionStatusResult
```

**types**

```ts
interface UseConnectionStatusOptions {
  checkHealth: (url: string, credential?: string) => Promise<boolean>;
  probeEndpoint?: (
    url: string,
    credential: string | undefined,
    expectedEnvironmentId: string | null,
    signal: AbortSignal,
    brokerRoute?: NonNullable<SavedConnection['brokerRoute']>,
  ) => Promise<ConnectionHealthCheckResult>;
  pollInterval?: number; // ms, default: 10_000
  onHealthyProbe?: () => void; // once per run that completes healthy, after mount
}

interface ConnectionStatusResult {
  status: ConnectionStatus;
  checking: boolean;          // true while a check is in flight
  reason: ConnectionFailureReason | null;
  failureStreak: number;
  failureWindows: ReadonlyArray<{
    start: string;
    end: string;
    reason: ConnectionFailureReason;
  }>;
  blocked: boolean;           // true on a terminal failure (e.g. authentication-failed);
                               // the automatic retry ladder is paused until recheck(),
                               // a credential change, or the browser regaining network
  routes: ReadonlyArray<ConnectionRouteResult>; // per-route outcome of the last check
  checkedAt: number | null;   // epoch ms the last probe run finished, whatever its outcome;
                               // null until one has; unchanged by an aborted run, and null
                               // for a supervised managed-loopback server, which is not probed
  completedProbes: number;    // completed runs of either endpoint kind; aborted runs excluded
  recheck: () => void;        // manually trigger a check
}
```

**example**

```tsx
const { status, recheck } = useConnectionStatus({
  checkHealth: hostCheckHealth,
  probeEndpoint: hostProbeEndpoint,
  pollInterval: 15_000,
});
```

The two callbacks above are supplied by the embedding host; they are not
package exports. The host must preserve selected-connection authentication,
identity checks, cancellation and failure reasons. Station's own caller uses
authenticated `/api/system/status`, not an unauthenticated `/api/health`
endpoint. See [the host health adapter](../../src-ui/src/lib/serverHealth.ts).
The coordinator sets no deadline of its own and queues later triggers behind a
running check, so a `probeEndpoint` must always settle. Station's adapter ends
the whole probe, route resolution included, at `HEALTH_PROBE_TIMEOUT_MS`.

---

### `useHostUrl(options)`

Attempts to derive an address from `RTCPeerConnection` ICE candidates and
returns a URL hint. Falls back to `localhost` if detection fails or times out
(3 s). This does not prove that a Station server is listening or reachable,
and a URL hint is not a pairing offer accepted by `QRScanner`.

**signature**

```ts
function useHostUrl(options: UseHostUrlOptions): UseHostUrlResult
```

**types**

```ts
interface UseHostUrlOptions {
  port: number;
  fallback?: string; // default: `http://localhost:${port}`
}

interface UseHostUrlResult {
  hostUrl: string;      // e.g. 'http://192.168.1.42:3141'
  isDetecting: boolean; // true while ICE gathering is in progress
}
```

**example**

```tsx
const { hostUrl, isDetecting } = useHostUrl({ port: 3141 });

return isDetecting
  ? <span>Detecting IP…</span>
  : <span>Candidate address: {hostUrl}</span>;
```

---

### One-time exchange recovery

`completePendingPairing` atomically commits an IndexedDB claim before sending an
exchange. Strict transaction durability must be supported; unavailable storage
blocks the send. Independent tabs share this authority on nonsecure HTTP origins
without depending on Web Locks. Redirects are refused. A lost response, abort,
invalid response or failed local credential/profile custody retains an
`indeterminate` hold. Ordinary pending-slot clear/save does not erase it. A
failed-custody outcome also carries the completion owner's own `failure`. A
flight that stops after its claim but before sending anything releases that
claim as unconsumed and reports `aborted`; nothing is held. If the release
cannot be recorded, the outcome stays `indeterminate`.

Only the exact unconsumed `request_not_confirmed` 409 or `rate_limited` 429
response permits a retry. Held attempts survive expiry. Completed/retired
receipts are retained until their original offer expiry, with the host remaining
the expiry authority. `restoreHeldPairingExchanges` returns `{status, held}`;
available empty inventory differs from unavailable/corrupt or partial recovery.
Explicit retirement follows operator review/revocation and does not itself revoke
remote access. Browser storage or device loss is outside this persistence guarantee.

Before a typed address goes into a code, **Create pairing code** asks the host
whether it answers as this Station (`checkPairingEndpoint`,
`POST /api/pairing/endpoint-check`). A different Station or no answer stops
with a message and **Create anyway**; a host without the check, or any other
refusal, creates the code unchecked. An answer that arrives after the address
field was edited is dropped, with no message and no code. An address the
Station already reported as a route is not checked
([Connections](../guides/connections.md#check-a-typed-address)). The
host-owned `renderPairingEndpointSuggestions` slot was removed: the routes
list already offers every Serve origin this Station owns. Host QR creation
requires a reachable HTTPS address that is neither loopback nor unspecified
(`isLoopbackOrUnspecifiedHost`, the rule the check route also applies), matching the decoder, which retains HTTPS and strict HTTP loopback
compatibility. The offer service also accepts private-network HTTP, but the panel
does not create a secret-bearing code for it. Native LAN
HTTP uses the separate direct access flow instead of secret QR invitations.

### Connection candidate providers

Native shells and trusted host adapters can register LAN DNS-SD, tailnet, or
desktop-host providers. A provider returns secret-free reachability hints; it
does not grant trust. The connection manager still performs the public Station
identity handshake and pairing flow before saving or using a new environment.

**signature**

```ts
function registerConnectionCandidateProvider(
  provider: ConnectionCandidateProvider,
): () => void

function useConnectionCandidates(): UseConnectionCandidatesResult
```

**types**

```ts
interface ConnectionCandidateProvider {
  id: string;
  discover(context: { signal: AbortSignal }): Promise<Array<{
    candidateVersion: 1;
    name: string;
    url: string;
    source: 'lan-dns-sd' | 'tailnet' | 'desktop-host';
    discoveredAt: number;
  }>>;
}

interface UseConnectionCandidatesResult {
  discovering: boolean;
  candidates: ConnectionCandidate[];
  providers: ConnectionCandidateProviderResult[];
  providerCount: number;
  refresh: () => void;
}
```

Candidate URLs are reduced to HTTP/HTTPS origins. URLs containing credentials,
invalid names, and malformed results are discarded. Tailnet candidates
rank ahead of LAN and desktop-host hints, and duplicate origins collapse to one
suggestion. A failing provider is isolated from healthy providers. Provider registration is
reactive: removal or replacement cancels stale scan results. Scans default to an
18-second outer deadline. Providers distinguish available, empty,
permission-required, permission-denied, unavailable, timed-out, cancelled and failed.
A provider error may carry a one-sentence remedy (at most 200 characters) that
the panel shows with that status; macOS desktop names System Settings ›
Privacy & Security › Local Network for denied access.

Trusted Windows and macOS Tauri shells register the native DNS-SD provider and separately
check the selected authorized controller's default-off `desktopNearbyDiscovery`
setting (formerly the `desktop-nearby` Feature Preview) through its admission
route before preparation and browsing. The provider's `available()` check asks
the same admission when a hosting surface opens or the selected Station changes;
the Nearby entry point stays hidden until it answers yes.
The browse window is five seconds with up to 1.5 seconds for confirmed shutdown;
unconfirmed shutdown blocks another scan until restart. The desktop browser returns at most
32 untrusted private/link-local IPv4 hints through the same registry and access
review. Linux desktop browsing is not enabled.

Native iOS and Android 14+ shells register the system DNS-SD provider for
`_station._tcp.local.`. It validates TXT version/transport and resolved private
host/port hints, cancels on background or disposal, and sends no HTTP probes.
Android 17 first runs native permission admission, without creating a scan.
Returning from its local-network prompt leaves an explicit **Check again**;
permission completion cannot publish candidates or begin browsing. Missing
permission is refused by `discover` itself. Hide/pause cancellation remains
mandatory for an actual scan. Earlier Android versions keep QR/manual connection paths. The host publishes only
when its local operator enables discovery; current publication uses the bound API
port and private IPv4 interface. Selecting a result enters the existing access
review, including explicit exact-origin consent for LAN HTTP and host approval.
It never navigates directly to an advertised page or grants trust.

**example**

```tsx
const unregister = registerConnectionCandidateProvider(nativeDnsSdProvider);
const { candidates, refresh } = useConnectionCandidates();
```

Plain browsers do not register a provider by default and never enumerate a
guessed subnet or probe a hard-coded port. Manual address and pairing-code
entry remain available on the phone welcome screen (**Enter a pairing code** and
**Enter Station address**).

The former `useNetworkDiscovery` and `DiscoveredServer` exports remain as
deprecated source-compatibility adapters. The hook reads the same registered
providers and does not perform its former browser subnet scan. New callers
should use `useConnectionCandidates`.

---

## components

### `ConnectionManagerModal`

The optional `renderConnectionDetails(connection)` callback renders host-owned
controls inside an expanded saved Station row. It receives the row's public
connection metadata and does not select the Station or grant access. Station uses
it for extension management on the current Station.

`ConnectionManagerPage` renders the same panels in a page's own column (no
overlay, focus trap or title bar) for the Station page's Stations you can open:
the list, then the inline Open another Station form. Each saved Station is
checked when the page opens, and a row that is not the current one shows a visible
**Switch** (it answered) or **Retry** (it did not). The form offers two choices,
**Use it from this device** (today's add-and-request flow) and, only when the
host passes `peerSetup`, **Let this Station send work to it**: that one hands the
address and both choices to `peerSetup.onSetUp`, and the host opens its own
consent step. Its `onOpenStep(panel)`
hands the steps that need the dialog's approval hand-off (a code, a QR scan, an
access request, nearby discovery, pairing a device) to the dialog, and
`connectionLabel(connection)` lets the host name an entry by the Station's own
name instead of the stored label.

Full-featured modal for managing connections. Includes one-time host/device
pairing, manual endpoint add, and provider-backed connection suggestions.

**selected props**

```ts
import type { ReactNode } from 'react';

interface ConnectionManagerModalProps {
  isOpen: boolean;
  onClose: () => void;
  checkHealth: (url: string, credential?: string) => Promise<ConnectionHealthCheckResult>;
  checkCompatibility?: (url: string, signal?: AbortSignal) => Promise<StationCompatibilityResult>;
  activeHealth?: {
    connectionId: string;
    status: 'connecting' | 'connected' | 'error' | 'idle';
    reason?: ConnectionFailureReason | null;
  };
  guardConnectionChange?: (proceed: () => void) => void;
  initialPanel?: 'list' | 'add' | 'request-access' | 'pair-device' | 'pair-code' | 'pair-host' | 'devices' | 'discover';
  initialPairingPayload?: string;
  listFooterContent?: ReactNode;
}
```

Must be rendered inside `ConnectionsProvider`.
`listFooterContent` lets a host render optional, host-owned setup content in the
Stations list footer. It appears only on the list panel; the connection manager
does not interpret the content or change pairing and address flows.

**example**

```tsx
<ConnectionManagerModal
  isOpen={showModal}
  onClose={() => setShowModal(false)}
  checkHealth={hostCheckConnectionHealth}
  checkCompatibility={hostCheckCompatibility}
  activeHealth={hostActiveConnectionHealth}
  guardConnectionChange={hostGuardUnsavedWork}
/>
```

`hostCheckConnectionHealth` is the host's authenticated adapter. Prefer a
structured failure reason to a bare `false`; credential refusal and an
unreachable server need different recovery. See the
[complete prop contract](../../packages/connect/src/react/ConnectionManagerModal.tsx)
for compatibility checks and native-host integration options.

The compatibility checker is required for adding a Station or completing
pairing: omitting it blocks those flows with an integration error. Bind
`activeHealth` to the selected connection's ID and its live health snapshot;
the manager ignores it for another connection. Without that snapshot, an
unchecked row is idle rather than claiming an in-progress connection.
Opening a row reveals details without changing the selected Station. Its
explicit **Switch to this Station** action passes through
`guardConnectionChange`; the host calls `proceed` only after its unsaved-work
decision allows the change. Hosts that omit this optional guard supply no
unsaved-work interception at this boundary. The manager offers an access
request for a missing or rejected credential, rather than for every saved
connection.

The [store](../../packages/connect/src/core/ConnectionStore.ts),
[profile normalizer](../../packages/connect/src/core/connectionProfile.ts), and
[React context](../../packages/connect/src/react/ConnectionsContext.tsx) own
selection and migration. A broker profile has no direct HTTP endpoints and
requires the host's `prepareActiveConnection` callback; failed preparation does
not select it. The native host's
[pairing transport](../../src-ui/src/platform/native/pairingTransport.ts) and
[profile storage](../../src-ui/src/platform/native/stationProfileStorage.ts)
own its credential custody. These source boundaries do not prove a completed
pairing or reconnection on a physical device.

---

### `QRDisplay`

Renders a QR code canvas for a supplied value using the `qrcode` package. The
historical `url` prop name remains for compatibility; device pairing passes an
opaque short-lived offer payload.

**props**

```ts
interface QRDisplayProps {
  url: string;
  size?: number;  // px, default: 160
  label?: string; // optional caption below the QR code
}
```

**example**

```tsx
<QRDisplay url={pairingPayload} size={200} label="Scan pairing invitation" />
```

Here `pairingPayload` is the short-lived offer returned by the host's pairing
flow. Displaying a raw address as a QR code does not create such an offer.

---

### `QRScanner`

Opens the device camera and decodes QR codes using `jsqr`. Calls `onScan` only
for a schema-valid, unexpired `station-pairing:v1` offer, always with the raw
payload. `readPairingCode` reads it from every form a host shows: the raw
payload, the `station-<channel>://pair?linkVersion=1&…` app link that the host
QR shows by default, and the `#station-pairing=` browser link. A browser link
pairs through its own origin only when it is read on a page at that origin,
as it does when opened in a browser; read anywhere else (the app, another
browser or computer) it keeps the offer's own endpoint, because its browser
address may be the host's `localhost`. A link whose final payload the decoder
refuses (a plain-HTTP LAN page pairing through itself) is named, never
accepted. The app
link's channel is not checked: the channel only tells the phone which app to
open, so it does not matter once a person scans the code inside an app. The OS link
association (`parsePairingDeepLink`) still requires the app's own channel. The
scanner keeps scanning past any other code and names why it was not used: an
expired code, a damaged one, one that needs a newer Station app, or a code that
is not a Station code. The panel's **Paste pairing code** and the Connect
Station dialog's pairing-code field use the same reader and show the same
reasons. Raw endpoint URLs are not accepted. Camera access requires a secure context (HTTPS or localhost); the
connection modal always exposes the accessible manual-code fallback.

With `onUnavailable`, a browser with no camera is not shown an error: no camera
API, or a capture refusal that means no camera (`NotFoundError`,
`NotSupportedError`, `OverconstrainedError`), calls `onUnavailable` instead.
The device list is not consulted, because before a grant some engines list no
camera even when one exists. A camera that exists but is refused or busy still
shows the error as an alert, with **Enter the pairing code manually** when
`onManualEntry` is set. Only the capture request can report a missing camera: a
granted camera whose video fails to play shows its error whatever the error
name. `JoinDevicePairingPanel` opens on code entry without mounting the scanner
when there is no camera API, and drops the scanner when capture reports no
camera; either way the cursor goes to the first empty field. A screen that
opens straight on code entry below other content passes `focusOnOpen={false}`
(the phone welcome does), so the panel opens without moving the cursor; a
later switch to typing still does. `hasCameraApi()`
reports whether the browser exposes the capture API at all; it does not prove a
camera exists.

**props**

```ts
interface QRScannerProps {
  onScan: (payload: string) => void;
  onCancel: () => void;
  onManualEntry?: () => void;
  onUnavailable?: () => void;
}

function hasCameraApi(): boolean;
```

**example**

```tsx
<QRScanner
  onScan={(payload) => joinPairingOffer(payload)}
  onCancel={() => setShowScanner(false)}
/>
```

---

### `ConnectionStatusDot`

A small status indicator. Pairing/repair states use a triangle; the remaining
states use a circle. Hosts should also show an accessible label and remedy.

**props**

```ts
interface ConnectionStatusDotProps {
  status: ConnectionIndicatorState;
  size?: number;            // px, default: 8
}
```

`ConnectionIndicatorState` includes `connected` (green), `connecting` and
`busy` (yellow), `error` (red), `idle` (gray), and `needs-credential`,
`awaiting-approval`, `needs-repair` (amber). The two `needs-*` states use the
triangle. This richer UI state is distinct from `ConnectionStatus`.

**example**

```tsx
<ConnectionStatusDot status="connected" size={10} />
```

## Browser session isolation on one host

New browser sessions use an HttpOnly cookie whose name includes a stable hash
of the Station environment identity. Signing in to another Station on the same
host no longer replaces that cookie. HTTPS retains the `__Host-` prefix,
Secure, Path=/ and SameSite=Strict; loopback HTTP retains its separate naming.
The name is a namespace, not authentication: each Station still validates the
credential, scope, locality and revocation through its own authority.

Legacy cookie names remain readable. With several Station cookies present,
the reader accepts exactly one credential recognized by the current Station;
ambiguous current credentials, duplicate names and malformed Station cookies
are refused. The same selection is used by consent, notification registration
and secure application-session adoption. Unrelated browser cookies do not
grant Station authority. A fresh launcher link can also be opened in an
existing access screen without reloading; consumed links are never replayed.
