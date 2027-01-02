# Identity, access and remote connections

[Module map](../module-map.md)

| Module | Intent | Primary source |
| --- | --- | --- |
| [AccountPreferences](#accountpreferences) | Keep personal choices account-scoped and hardware preferences device-local. | `src-server/services/identity/account-preferences.ts` |
| [DeploymentAuthentication](#deploymentauthentication) | Resolve operator-configured account identity independently of device and Project authorization. | `src-server/services/identity/deployment-authentication-service.ts` |
| [VirtualApplicationIngress](#virtualapplicationingress) | Dispatch encrypted connector requests into ordinary application authorization without socket or cookie authority. | `src-server/services/connections/virtual-application.ts` |
| [NativeApplicationSignaling](#nativeapplicationsignaling) | Own a native peer transcript and one bounded Device request proof for the opt-in application transport. | `src-desktop/src/native_application_peer.rs` |
| [Native relay enrollment](#native-relay-enrollment) | Enroll one explicitly approved Device without exposing its credential to the WebView. | `src-desktop/src/native_enrollment_host.rs` |
| [Native relay link intake](#native-relay-link-intake) | Review untrusted routing intent and keep bound invitation secrets in native custody. | `src-desktop/src/native_relay_link_intake.rs` |
| [Native relay account and requests](#native-relay-account-and-requests) | Compose selected Device transport with separate person sessions and bounded member reads. | `src-ui/src/platform/native/nativeRelayConnectionOwner.ts` |
| [NativeRelayGrantRenewalSupervisor](#nativerelaygrantrenewalsupervisor) | Maintain existing saved-route grants while a native renderer is visible, without granting new trust or application access. | `src-ui/src/platform/native/nativeRelayGrantRenewalSupervisor.ts` |
| [PendingPairingCompletion](#pendingpairingcompletion) | Complete one accepted device-pairing request once, with shared subscribers and bounded retry. | `packages/connect/src/core/pendingPairingCompletion.ts` |
| [StationControlDispatchScope](#stationcontroldispatchscope) | Resolve server-owned dispatch targets for the shared Station-control scope rule. | `src-server/runtime/mcp/station-control-dispatch-scope.ts` |
| [ConnectionInspector](#connectioninspector) | Return one bounded, provenance-aware connection inventory. | `src-server/services/connections/connection-inspector.ts` |
| [SecretBindingAdministration and IntegrationSecretResolver](#secretbindingadministration-and-integrationsecretresolver) | Keep binding metadata authority separate from one child-establishment materialization capability. | `src-server/services/secrets/secret-binding-administration.ts` |

## AccountPreferences

**Purpose.** Portable display and interactive-start preferences follow one verified
person across devices connected to the same Station. Hardware choices, grants
and geometry remain device-local; Project and Station configuration retain their
existing owners.

**Interface and persistence.** The [contract](../../../packages/contracts/src/account-preferences.ts)
and [personal route](../../../src-server/routes/me/account-preferences.ts) expose
GET/PATCH without a caller-supplied owner. The canonical principal resolver and
trusted tenant context partition the [account store](../../../src-server/services/identity/account-preferences.ts).
Atomic field patches preserve unrelated settings; model-picker replacements use
a revision precondition. Migration fills missing portable choices explicitly.

**Client and authority.** The [provider](../../../src-ui/src/contexts/AccountPreferencesProvider.tsx)
binds requests and pending projections to their originating authority. The
[settings facade](../../../src-ui/src/lib/device-settings-store.ts) keeps account
values out of origin-wide local storage. First-send approval choices retain their
account namespace through outbox replay; unknown authority holds them, while a
different verified account retires inherited choices. Preferences grant no
execution authority and provide no cross-Station synchronization.

**Evidence route.** [HTTP persistence tests](../../../src-server/routes/me/__tests__/account-preferences.test.ts),
[real account-device admission](../../../src-server/routes/system/__tests__/authority-observation.routes.test.ts),
and [client lifetime tests](../../../src-ui/src/contexts/__tests__/AccountPreferencesContext.test.tsx)
cover distinct storage, authentication and projection boundaries. They do not
establish physical-device or hosted release behavior.

## DeploymentAuthentication

This boundary answers who signed in to a Station. Account identity augments Device and
Project authorization; it does not replace either. Follow the [authentication
service](../../../src-server/services/identity/deployment-authentication-service.ts),
[application-session
service](../../../src-server/services/identity/application-session-service.ts) and [HTTP
admission](../../../src-server/runtime/bootstrap/runtime-http.ts).

`ApplicationSessionService` owns the proof-bound continuation store and current
provider-session/Device composition. `application-session-routes.ts` exposes its bounded
control surface, and `application-session-runtime.ts` installs it before request
admission. `account-response-guard.ts` rechecks delivery with zero prefetch. The SDK
application-session client owns key/proof construction; a relay only carries the
authenticated encrypted request/response stream. Provider hooks resolve private session
references; no virtual response installs a browser cookie.

Host-issued `ui-bootstrap` browser sessions can create and cancel Device
invitations, decide pending requests and manage paired Devices while their
current grant retains `access:manage`. Because the credential was minted on this
computer, it can also make the Station reachable on the tailnet
([Connections](../../guides/connections.md#make-this-station-reachable-from-connect-a-device));
no paired Device can, whatever its standing. Admission uses the private mint record
and exact route leaves. On a personal Station the owner's own paired Devices that
already hold a host shell get the same standing (owner-device standing,
`DevicePairingService.credentialHasOwnerStanding`,
[threat model](../../security/remote-access-threat-model.md#owner-device-standing-2026-11-02));
other paired Devices do not inherit it. A preapproved
invitation records its access decision privately at creation and permits one
redemption before expiry or cancellation. A signed-in account or a Tailscale
sign-in that Station hasn't confirmed as the operator's still requires a
matching number and approval. The native consent broker still
requires the desktop approval authority: a `local-grant` credential, or,
behind the `pinned-local-host` preview, a `desktop-host` credential on a
request with a device proof. A `desktop-host` bearer alone does not hold it
([device proofs](../../reference/api.md#device-proofs-and-local-host-administration-preview)).

Explicit device administration is independent of operator identity.
`EnvironmentSecurityService.authorizeCredential` admits `access:devices` only
on specific routes for existing devices. The scope check also admits
requests to identify the owner of a device or Tailscale sign-in, but
`ownerAnswerAccess` requires the operator in person for those answers.
`DevicePairingService` checks the current device credential and group
ceiling before mutations. Only the
operator may grant or remove `access:devices`. A holder acting for a person
cannot change a device of the operator's, and a holder without owner standing
(other than the host browser) cannot give a device of the operator's both
`orchestration:operate` and `terminal:operate` (`approval_requires_operator`). The machine-load leaf sits in the
same family, but only the Station owner may change what a connected Station
sees. [MachineLoadSharing](../../../src-server/services/peers/machine-load-sharing.ts)
keeps that choice in its own file. The device registry refuses unknown
keys, so a field there would lock out every device after a rollback. CLI and Devices with access UI use the
same authenticated principal. See the [CLI reference](../../reference/cli.md#environment)
and [threat model](../../security/remote-access-threat-model.md).

[RoutePublications](../../../src-server/services/connections/route-publications.ts)
owns the default-off `dynamic-route-publications` preview's live app/approval
origin split and persisted operator override/legacy environment precedence.
It reads existing host Serve mappings, not browser-provisioned infrastructure.
LAN TXT `appOrigin` is an untrusted connection hint, not approval or saved-route
merge authority. See the [route design](../../design/station-routes.md#dynamic-https-publications-preview)
and [HTTPS deployment guide](../../guides/deployment.md#reaching-the-consent-origin-over-https)
for failure behavior and physical-device verification limits.

[Native route authorization](../../../src-desktop/src/native_route_authorization.rs)
owns `station_profile_refresh_routes`: authenticated canonical-anchor discovery,
credential-free candidate proof and temporary same-Station HTTPS admission.
The credential dispatcher in [lib.rs](../../../src-desktop/src/lib.rs) enforces
binding epoch, profile revision, exact origin and expiry before scoped credential
use and pooled-agent reuse; the saved canonical credential binding is unchanged.

Operator passkeys are a separate operator identity (#3257). The
[enrollment service](../../../src-server/services/identity/operator-passkey-enrollment.ts)
owns the confirm-by-code request and the single-use WebAuthn ceremony, and the
[registry](../../../src-server/services/identity/operator-passkey-registry.ts) owns the
private SQLite file of public keys. The browser half is mounted on the consent
listener ([routes](../../../src-server/runtime/consent/operator-passkey-enrollment-routes.ts));
the host half is the [operator-only route set](../../../src-server/routes/operator-passkeys/operator-passkey-host-routes.ts)
behind `station environment operator passkeys`. The
[session service](../../../src-server/services/identity/operator-sessions.ts) verifies
single-use sign-in assertions on the [consent origin](../../../src-server/runtime/consent/operator-sign-in-routes.ts)
and stores hashed, device-bound sessions in that same private registry.
Signing in to or out of a Station account ends the operator session on
that device. A signed-in account prevents passkey sign-in as operator.
WebAuthn initialization waits for the first ceremony. Its code remains in the server bundle.
The HTTP
boundary admits exact session read leaves, including pending pairing requests,
and per-action access-change requests.
Those writes return 202 without mutation. The
[consent store](../../../src-server/services/consent/consent-transactions.ts) owns the
single-use transaction and target fingerprint; the separate consent listener
requires a UV passkey assertion from its owning session before commit. Cancel
uses that session and the render nonce on the consent origin to record terminal
denial without a passkey; it cannot commit. For ordinary and account-bound
Device pairing approval, the consent page collects the six digits displayed by
the requester and the Station compares them after authenticating the assertion.
Device scope/revoke/removal, people groups, personal tokens and different-passkey
revocation share this boundary. Turning on Project sharing
([step-up](../../../src-server/runtime/routes/project-sharing-step-up.ts), #4306) uses
the same store and listener, but its request is admitted as the paired Device
itself, and the session must be bound to that Device. Token secrets appear once in the commit response,
never in transaction reads. Server-side idle/absolute expiry and live pairing,
passkey and credential-rotation checks remain enforced; step-up and its status
polls do not extend session lifetime. See
[Operator passkeys](../../guides/operator-passkeys.md) for the origin boundary,
plugin-readable inventory and host recovery limits.

Outside-client management (#4115) is still inert through the R6 release gate.
The [passkey adapter](../../../src-server/services/outside-agent/consent-service.ts)
wraps [shared host decisions](../../../src-server/services/outside-agent/management-service.ts)
in [typed targets](../../../src-server/services/outside-agent/consent-targets.ts).
Its [request/status registrar](../../../src-server/routes/outside-agent/consent-routes.ts)
is composed only in isolated tests; the production consent listener additionally
refuses outside targets on its shared review/decision paths. See the
[R2b evidence and limits](../../design/outside-agent-mcp-r2b-evidence.md).
The [R3 protocol composition](../../../src-server/routes/outside-agent/oauth-routes.ts)
adds metadata, public registration, browser wait/completion and token endpoints
only in isolated builds. Its [ingress policy](../../../src-server/security/outside-agent-ingress.ts)
checks raw Host/socket/header evidence before any protocol effect; the
[OAuth reference](../../reference/outside-agent-oauth.md) owns budgets and lifecycle
contracts. The released runtime remains inert; `/mcp` transport belongs to R4.

The opt-in native continuation uses a separate protocol and headers. Its
challenge/exchange routes require server-owned provenance from an admitted
native application peer, an approved account-bound Device and provider session
verification. Missing browser `Origin` alone never selects native authority.
The [native Connect transport](../../../packages/connect/src/core/nativeApplicationTransport.ts)
and [SDK client](../../../packages/sdk/src/client/application-session-native.ts)
consume host-supplied trust and structured peer/account operations. The ordinary
selected native route now composes these owners for separate account sign-in,
invitation acceptance and bounded member reads. This source integration does not
establish physical iOS or released Nightly qualification.

The [relay management routes](../../../src-server/routes/system/relay-management-routes.ts)
compose the runtime-owned [connector invitation issuer](../../../src-server/services/connections/relay-invitation-owner.ts)
with exact native-surface approval/revocation and pending Device decisions. The
[actor currency owner](../../../src-server/security/relay-management-actor.ts)
retains the canonical human actor, account state and Device binding;
[management authority](../../../src-server/security/relay-management-authority.ts)
rechecks explicit Device scope and provider currentness after asynchronous work.
Target approval/revision is rechecked before issuance or revocation. Public SDK
projections expose route/trust facts, never issuer credentials. The
[SDK read owner](../../../packages/sdk/src/relay-management.ts) validates every
wire row's Station scope before excluding legacy Beta approvals and pending
Devices from actionable arrays and reporting their counts. Active setup links
use Stable/Nightly; the protocol-1 wire response retains the old public Beta
route-intent link only for old readers, without enrollment authority.

The [operator panel](../../../src-ui/src/views/connections-hub/RelayOperatorPanel.tsx)
serves desktop and selected native relay views. `relay:manage` (**Manage remote
access**) requires explicit operator promotion and is excluded from default
and preset scopes. Only closed relay and Project access management leaves are
admitted; Project `manage-members` remains independently necessary. A dedicated
native account host operation prepares the management POSTs without widening
the generic GET/HEAD signer. Agent, terminal and Task share/unshare authority
are excluded. The [account-bound gate](../../../src-server/runtime/bootstrap/account-bound-device-gate.ts)
uses the same exact relay-leaf classifier and admits account-bound management
only with current native proof/account binding and separate `relay:manage`.
Credential-only account-bound Devices remain gated; capabilities are neutral
false without management authority. Without a relay connector only the
capability probe is mounted, answering `configured: false`. This source composition has no released Nightly,
physical-device or two-human qualification receipt.

The native [account-proof key owner](../../../src-desktop/src/native_account_proof_key.rs)
is a separate foundation. It stores a software P-256 key through the existing
OS keyring adapter, under an account-proof namespace distinct from broker
routing keys. Its owner tuple names the app, channel, client instance, Station
and approved Device; validating that tuple's shape does not establish actual
Device approval. The separate [account operation owner](../../../src-desktop/src/native_account_operations.rs)
registers bounded commands for public-key/challenge preparation, local
username/password exchange-body preparation, supported GET/HEAD account proofs,
and fixed invitation-acceptance and session-revocation bodies. The prepared
context exposes its actual host deadline; the SDK clamps the continuation's
usable expiry to that deadline and the server's expiry. It derives identity/hashes/JTI/time from the reconciled host owner,
fences handles/replay/expiry/key identity and exposes no raw signing input.
The SDK's typed proof-provider path validates and retains the ordered body before
the Device transport signs its complete bytes. Commands are registered on desktop
and mobile, and the ordinary selected-route owner uses them. OS-keyring software
custody does not establish hardware-backed non-exportability; physical iOS and
process-lifecycle qualification remain separate. Follow the
[native capability boundaries](../../design/native-capabilities.md).

The [Device proof key vault](../../../src-desktop/src/native_device_proof_key.rs)
uses a separate keyring namespace and adds the Device binding ID to its owner.
Both vaults share a [private custody core](../../../src-desktop/src/native_proof_key_core.rs)
while preserving the account vault's stored format. The native
[candidate manager](../../../src-desktop/src/native_device_binding_candidate.rs)
persists a provisional owner snapshot and binding ID in a separate private
Keychain namespace before it creates the Device proof key. The main-window
`station_native_device_binding_candidate` command joins the selected relay-route
profile to the separately host-authorized Device profile under one profile-store
snapshot; both must share its revision, client instance and exact Station
origin. Approved Station trust, route grant and surface come from the selected
route; the current paired Device comes from host authority. It returns only the
public JWK and thumbprint. Reauthorization resumes the same key while the
profile revision, Station, Device, trust, route and surface remain exact. The
command does not submit approval, reconcile a receipt, authorize a peer session
or sign a request; no renderer caller currently consumes it. The native Device
path also has a [binding sidecar](../../../src-server/services/ssh/native-device-proof-binding-service.ts),
[JWS verifier](../../../src-server/services/identity/native-device-proof-verifier.ts),
[replay store](../../../src-server/services/identity/native-device-replay-store.ts)
and a separate credential-free Request principal. The
[native runtime factory](../../../src-server/runtime/bootstrap/native-device-proof-runtime.ts)
composes server admission behind explicit opt-in and provider/native connector
checks. The [binding management routes](../../../src-server/routes/system/native-device-proof-binding-routes.ts)
require current operator credentials and expose historical/current binding
readback. A separate [Device self-receipt route](../../../src-server/routes/system/native-device-proof-self-receipt-routes.ts)
admits only the owning current ordinary Device bearer. The Desktop
`station_native_device_binding_self_receipt` command restores its existing
candidate and reads that fixed endpoint through the native HTTP owner. It
rechecks owners under the profile/authority locks before recording an
observation, distinguishes cached history from fresh readback, and retains the
key on unknown outcomes. The [peer owner](../../../src-desktop/src/native_application_peer.rs)
and account operation owner require a positive observation scoped to the current
owner/epoch; cached history is not returned as fresh reconciliation.
Native proofs authorize only the pilot account and Project-read
surface, with independent account and membership checks. Host peer/Device and
account proof commands are registered, while ordinary native route selection,
actual IPC/packaged acceptance and fresh relay-only enrollment remain unqualified; the
[broker design](../../design/connection-broker.md#native-device-proof-on-the-application-channel-2893)
owns their integration and acceptance requirements.

The separate [paired-Device custody owner](../../../src-desktop/src/native_device_custody.rs)
captures authenticated pairing identity in an app/channel-bound keyring
companion and resolves it under current profile authority. Its retirement
journal permits cleanup retries without restoring credential authority.
See [native capability boundaries](../../design/native-capabilities.md#desktop-paired-device-identity-custody)
for legacy, crash-recovery and platform qualification limits.

**Intent and Interface.** The public `deployment-authentication` contract lets an
operator supply a versioned authentication module at startup. Its factory receives the
selected Station identity, public origin, fixed authentication base path and private
state directory. It declares exact account cookies and operation paths; Project plugins
and requests cannot install an authority. Verified issuer/subject pairs produce bounded
stable principals; contact and display fields grant no access.

**Implementation and callers.** `deployment-authentication-loader.ts` validates explicit
startup configuration and storage custody. `DeploymentAuthenticationService` validates
provider results, bounds authentication and declared-operation response waits, rejects
expired/malformed credentials and keeps request identity through bounded-body
replacement. `runtime-http.ts` composes this before personal-device admission, while
`runtime-routes.ts` refuses conflicting verified people and supplies the actual account
principal to existing execution and room authority.
`deployment-authentication-routes.ts` owns the narrow login/self surface, its
origin/body/attempt bounds and declared-operation dispatch. Account authentication does
not bypass device scope or implement Project membership. The ten-second request
acceptance deadlines do not bound module import, provider startup or provider close, and
do not undo an external effect already invoked.

`local-account-runtime.ts` composes the built-in username/password provider, private
persistent signing authority and real Project enrollment eligibility. With the
Member passkeys Feature Preview on, `local-account-passkeys.ts` adds member
passkeys through Better Auth's passkey plugin, with Station deciding the account
for each ceremony; while it is off, `DeploymentAuthenticationService.describe()`
withholds the passkey operations and the provider refuses them.
`local-account-administration-routes.ts` exposes operator-only account disabling,
session revocation and recovery links. `ProjectMembershipService` holds the current
local Project revision while `ProjectMembershipStore` atomically manages scoped members,
invitation acceptance and ownership transfer. The SDK's `project-access`,
`local-accounts` and `account-authentication` subpaths serve the Project/admin controls
and the separate browser account entry. Account entry does not mount personal connection
providers or persisted Project caches.

Without deployment configuration, the operator can also choose the built-in provider in
Settings (#4305). `account-sharing-setting.ts` owns the stored choice in
`<home>/config/account-sharing.json` and its boot protocol: a change is staged unarmed,
armed after supervisor drain begins, then `StationRuntime` marks it attempted before use,
commits it after initialization, and rolls back
an attempted change that never committed; a stored choice that fails to load starts the
Station with sharing off. `account-sharing-origins.ts` derives the offered sign-in
origins from UI ingress and UI-targeted Serve evidence, filtered by browser admission. `account-sharing-routes.ts`
(`/api/operator/account-sharing`, operator only, `project-sharing-setting` Feature
Preview) creates an action-bound consent transaction. Browsers review it on the
separate consent origin; native apps use a host-held requester session and OS
dialog over the main API connection. Approval validates and stages a change and
asks the process supervisor for a handoff.
Deployment variables lock the setting; the stored shape cannot name a module.

**Evidence and limits.** External-module HTTP fixtures and the real runtime
principal-composition suite exercise refusal and identity propagation. They do not prove
a production identity provider, email delivery, visual design or physical two-human
acceptance. See [deployment authentication](../../guides/deployment-authentication.md) for
the operator contract and the remaining account/member delivery boundaries.

### Optional local-account OIDC

`local-account-oidc.ts` reads bounded operator configuration and secret references. The
local account provider composes pinned Better Auth verification and server-controlled
invitation state with the private session/administration owners. The descriptor, SDK and
account entry view expose configured browser choices alongside passwords.

The [Better Auth patch](../../../patches/better-auth-1.7.16.patch) runs startup
discovery in parallel with a five-second abort signal per issuer. Station
records availability once at startup. A timeout, failed lookup or issuer
mismatch disables that choice until restart. Keep the patch until upstream
bounds startup discovery and the [HTTP issuer tests](../../../src-server/services/identity/__tests__/local-account-oidc.test.ts)
pass without it. These tests cover cancellation, password fallback and verified
callbacks. They do not qualify a production issuer or Windows custody.

## VirtualApplicationIngress

[VirtualApplicationIngress](../../../src-server/services/connections/virtual-application.ts)
lets an admitted connector call the protected application without inventing a local
socket or bypassing its middleware.

**Intent and Interface.** A trusted connector receives the protected Station application
through `StationRuntimeOptions.virtualApplication` only after startup completes. Its
Fetch-compatible dispatcher and retirement signal do not supply account, Device or
Project authority. The canonical Station origin is fixed at composition time; the
connector supplies actual client Origin and the existing scoped credentials inside its
authenticated encrypted channel.

**Implementation and callers.** `services/connections/virtual-application.ts` under
`src-server` constructs fresh Requests, refuses cookie and proxy authority, limits open
response custody to 32 requests, and fences late or streaming delivery. Abort rejects
delivery; a handler that has not settled still occupies its request slot. This is not a
guarantee that its application effect stopped. `runtime/bootstrap/station-runtime.ts`
captures the already protected Hono app at route composition, publishes after
initialization, and retires it at replacement or shutdown. No Node socket metadata is
synthesized. See [protected application
dispatch](../../design/connection-broker.md#protected-application-dispatch) for lifecycle,
limits and the remaining encrypted-path acceptance.

## NativeApplicationSignaling

Desktop clients need to exchange connection offers and answers through a broker
without exposing routing credentials to their renderer. The native shell's
[peer owner](../../../src-desktop/src/native_application_peer.rs) uses the existing
[relay custody](../../../src-desktop/src/native_relay_redemption.rs) and registers
prepare/open/read/sign/close commands in [lib.rs](../../../src-desktop/src/lib.rs).
The existing binding command supplies public profile, surface and approved-trust
metadata. The retained diagnostic signaling path cannot mint peer proof authority.

**Interface and custody.** Prepare names a saved profile and exact revision;
the host derives current Device/binding/receipt, trust and grant and mints an
opaque handle and nonce. Open adds only the exact bounded offer SDP; read names
the handle. Rust verifies Station's signed nonce, connection identity, both SDP
digests and DTLS fingerprints before accepting the transcript. A verified
transcript does not establish browser DTLS connectivity or account authority.
Sign constructs one Device proof for an allowlisted method/path/query and bounded
body, using current host owners. No caller supplies claims, hashes, signing bytes,
keys, bearer or a fabricated connected assertion.

**Results and recovery.** The handle exists before network opening, so an
uncertain open is recovered by reading the same handle. Each peer admits one
proof; owner/epoch changes, stale transcripts, replay and expiry refuse. The
client may shorten a read deadline but cannot extend a prior one. Bounded handle
tracking retires failures, late completions, cancellation, close and expiry.

**Integration boundary.** The [native adapter](../../../src-ui/src/platform/native/nativeApplicationSignalingBridge.ts)
and [Connect transport](../../../packages/connect/src/core/nativeApplicationTransport.ts)
consume the host lifecycle. Browser RTC remains client-owned; Connect verifies
the Station proof before applying the answer, then adds the exact Device proof
through the post-open request hook. Independent structured account operations
prepare the complete account exchange body before that hook freezes/signs it.
These opt-in libraries do not select a default route, enroll a Device or bypass
server account/Project checks. The browser/Node diagnostic lab does not exercise
this Tauri interface. Source and service tests do not establish
executed IPC, native keyring behavior or a packaged/device journey. See the
[native command contract](../../design/native-capabilities.md#desktop-application-signaling-commands).

## Native relay enrollment

The [host coordinator](../../../src-desktop/src/native_enrollment_host.rs) owns one
profile-bound enrollment attempt, its OS journal, recipient key, exact Device
candidate and activation publication. The
[contract](../../../packages/contracts/src/native-relay-enrollment.ts) exposes
public preparations and opaque operation handles. The
[UI controller](../../../src-ui/src/platform/native/nativeRelayEnrollmentClient.ts)
and [wizard](../../../src-ui/src/views/connections-hub/NativeRelayEnrollmentWizard.tsx)
use fixed host operations through a fresh verified encrypted peer. Network
cleanup does not cancel a staged or committed enrollment. Explicit cancellation
retires only the owned attempt. Recovery reads host state; an active transition
must pass the host's currentness lookup before accepting its profile revision.
Expired candidates can use a newer routing generation only for signed terminal
cleanup under the unchanged broker, Station, enrollment, installation and trust.
The original ceremony remains bound to its old generation; no active or staged
Device can use this exception.

The [Station service](../../../src-server/services/identity/native-relay-enrollment-service.ts)
requires supported pending account verification and a real operator's approval
of the exact person/Device candidate. Signed, HPKE-encrypted delivery contains
the Device credential only. Activation grants neither an account continuation
nor Project membership. The [native enrollment record](../../design/native-relay-enrollment.md)
traces cryptography, journals, revocation and the evidence boundaries. Combined
Rust tests and mounted frontend/server composition pass; fresh packaged iOS,
actual process recovery and two-person public delivery remain unqualified.

## Native relay link intake

The public [link codec](../../../packages/shared/src/native-relay-link.ts) belongs
to `@kontourai/station-shared/native-relay-link`. SDK and server consumers use
that published leaf; Connect retains a compatibility re-export of the same
implementation. Moving its package owner preserves parsing, wire format and
refusal rules; it does not grant trust or move native secret custody.

The [host intake](../../../src-desktop/src/native_relay_link_intake.rs) owns bounded
invitation custody, public pending handles, cancellation and expiry. The
[typed envelope](../../../packages/contracts/src/native-relay-link.ts) separates a
public first-contact route intent from an invitation bound to an already
approved native installation. The application address is an untrusted routing
hint. Opening a link grants no trust, Device, account, Project or execution
authority and does not select a Station.

iOS uses a distinct relay scheme and a
[Station-owned delivery boundary](../../../src-desktop/src/native_relay_ios_launch.rs)
instead of the generic deep-link runtime, which retains its last raw URL. The
owned boundary captures cold launch options and consumes relay URLs before
the upstream warm URL parser. Pairing remains a separate journey. Android
does not register these relay schemes. Existing native candidate comparison,
explicit trust approval and grant redemption remain the authorization owners;
cancelled late grants use exact-grant retirement and durable cleanup.

The invitation review has its own React Query client so cold intake can precede
the main providers. [Native setup refresh hints](../../../src-ui/src/platform/native/nativeRelaySetupState.ts)
notify the mounted [saved Station list](../../../src-ui/src/views/connections-hub/RelayRouteProfiles.tsx)
when confirmation, redemption, Device activation or cleanup operations settle.
The hint names only the saved profile. Consumers refresh native profile metadata,
invalidate that profile’s trust, routing-grant and enrollment-recovery queries,
and validate fresh host responses; the hint
contains no credential, approval result or application authority. Closing the
review does not remount the protected root, and late replies still trigger
the host-state refresh.

Host and codec tests qualify their recorded source boundaries. The iOS-specific
callback ABI, installed cold/warm delivery, secret-log inspection and physical
collaborator journey require separate evidence. See the
[enrollment design](../../design/native-relay-enrollment.md#native-link-intake)
for those limits.

## Native relay account and requests

The [selected connection owner](../../../src-ui/src/platform/native/nativeRelayConnectionOwner.ts)
composes an opaque host Device binding with the
[application runtime](../../../src-ui/src/platform/native/nativeRelayApplicationRuntime.ts).
Each request obtains fresh short-lived ICE and a verified Station peer; there
is no direct HTTP fallback. Exact supported health, authority and member Project
reads are admitted before allocation. Operator Workspace resources and writes
remain unsupported. The CLI does not select these routes as defaults.

The [account bridge](../../../src-ui/src/platform/native/nativeAccountSessionBridge.ts)
uses the SDK native continuation client and fixed host proof operations. The
person session is independent of Device custody. The public account scope
qualifies query caches and requests by the current selected owner and session;
account rejection retires that scope without erasing the approved Device.
Changing the saved route, trust or binding fences prior results. The
[ApiBaseProvider](../../../src-ui/src/contexts/ApiBaseContext.tsx) mounts this owner
into ordinary SDK requests and health probes. Its executed composition tests
mock native IPC and peers; they do not prove an installed client, arbitrary
provider support or a physical iPhone journey.

## NativeRelayGrantRenewalSupervisor

**Purpose and Interface.** The [supervisor](../../../src-ui/src/platform/native/nativeRelayGrantRenewalSupervisor.ts)
maintains already redeemed native broker routing grants across the saved route
set. `start()`, `stop()`, `refresh()` and `getIssue()` expose lifecycle, fresh
observation and the route-limit outcome. The storage and renewal adapters are
constructor inputs; the currently selected Station does not choose which grants
are maintained.

**Composition and lifetime.** [ApiBaseProvider](../../../src-ui/src/contexts/ApiBaseContext.tsx)
constructs it for desktop and mobile Tauri, starts it from the owning effect and stops
it on cleanup. It listens for saved-profile changes, online, focus, pageshow and
visibility changes. The work pump runs while the renderer is visible; waking
requests fresh host status. Visibility is rechecked after asynchronous status
lookup before a renewal starts. A host RPC already issued may finish after
hiding; this is foreground scheduling, not background continuity.
`stop()` removes listeners and timers and invalidates
route entries. More than 64 saved routes pauses all maintenance and reports a
route-limit issue, rather than silently maintaining a subset. The saved-route
view explains that limit.

**Renewal authority.** The [typed adapter](../../../src-ui/src/platform/native/nativeRelayGrantRenewalAdapter.ts)
admits one existing grant with no pending cleanup and validates its exact saved
profile and host revision. The supervisor schedules renewal in the last 12 hours of the
24-hour renewal window and re-reads host status immediately before renewing.
Retries are bounded; removed/replaced profile generations cannot publish a stale
renderer result. This does not cancel a host request already in progress. The
[Rust renewal owner](../../../src-desktop/src/native_relay_redemption.rs) serializes
renewal with retirement, records an exact retry intent in keyring custody before
network I/O, and checks profile/trust/grant identity again before accepting the
receipt. The renderer receives no routing credential or signing key.

**Evidence boundary.** [Supervisor tests](../../../src-ui/src/platform/native/__tests__/nativeRelayGrantRenewalSupervisor.test.ts)
and [adapter tests](../../../src-ui/src/platform/native/__tests__/nativeRelayGrantRenewalAdapter.test.ts)
exercise lifecycle, stale observations and bounded renewal decisions. They do not
prove background/suspended delivery, OS keyring parity or a deployed broker. This
module never approves Station trust, redeems an invitation, selects a native
application route, pairs a Device or grants Project access. See the
[broker lifecycle](../../guides/self-hosted-broker.md#native-routing-grant-foundation-v2).

## PendingPairingCompletion

[The completion owner](../../../packages/connect/src/core/pendingPairingCompletion.ts)
shares one exact pending exchange across screens and hands the accepted credential
to the first subscriber's durable completion policy.

**Intent and Interface.** `completePendingPairing(pending, { completePaired,
signal?, isCurrent?, onProgress? })` returns a total outcome, including `paired`,
`indeterminate` when an exchange may have been consumed, and `not-started` when
local recovery storage cannot admit a send. The cached dynamic loader shares an
in-flight import and permits a failed import to be loaded again without spending
the request.

**Contract.** The [exchange journal](../../../packages/connect/src/core/pendingPairingExchangeJournal.ts)
serializes claims across tabs with an origin-and-request-kind IndexedDB
readwrite transaction. Strict durability support is required and transaction
completion precedes the send. The caller's signal, exact intent and currentness
are checked after that asynchronous claim; a flight stopped by that check has
sent nothing, releases its claim as unconsumed and reports `aborted`; when the
journal cannot record that release, the claim stays held and the outcome is
`indeterminate`. The first subscriber owns durable completion; later
subscribers share it rather than competing.

Only exact `request_not_confirmed` 409 and `rate_limited` 429 responses release a
proven unconsumed claim for bounded retry. A lost response, redirect refusal,
malformed response, changed environment or failed local custody leaves the
attempt held; abort and expiry do not erase that uncertainty. A failed-custody
`indeterminate` outcome carries the completion owner's `failure`. Approved access
must reach durable local custody before a successful receipt permits pending-slot
cleanup. Held entries survive ordinary clear/save and reload. Completed and
explicitly retired receipts remain through the original offer expiry; the server
remains the expiry authority. Recovery inventory distinguishes available empty,
unavailable and corrupt/partial results. Explicit retirement follows review of
paired devices on the computer and does not revoke remote access. Persistence
relies on browser storage and does not promise recovery after site-data deletion
or storage/device loss.

**Callers and evidence.** Join and `PendingPairingReconciler` supply local custody
and currentness. `pendingPairingCompletion.test.ts` covers coordinator behavior;
`pendingPairingExchangeJournal.test.ts` exercises the storage authority; the real
Chromium `scripts/__tests__/pending-pairing-journal.browser.test.ts` covers
independent tabs on a nonsecure HTTP origin. These checks do not establish native
WebView or physical-device persistence. Do not reintroduce per-screen polling,
transport-error replay, competing completion policies or a localStorage admission
lock.

## StationControlDispatchScope

An agent tool can cause the server to resolve an Agent, use a Connection or
contact another Station. The scope decision must happen before those later
server operations. [StationControlDispatchScope](../../../src-server/runtime/mcp/station-control-dispatch-scope.ts)
reads the target facts used by the shared
[caller policy](../../../src-server/tools/station-control-policy.ts).

**Interface and ownership.** `target(ref, action)` resolves a new Session,
thread or Conversation from Station-owned records. The caller supplies a
reference, not trusted owner/Project facts. The result identifies the recorded
owner, effective Project/global scope, remote placement, required Project
action and whether the Conversation lineage includes host execution. A
Conversation target uses its newest started Session. Directory scope uses the
deepest containing canonical Project directory; missing or unreadable paths
cannot establish a target. This does not rewrite a Session's stored Project.
`ownProjectSlug(caller)` names the slug of the caller's own session-record
Project when that Project has a working directory, the slug still leads
back to it and the caller's owner holds `execute` there; any other caller
gets none.

**Turn standing (RD-1).** A chat's owner stays its owner whichever device
sends to it, but its agent's powers come from the device that sent the work.
Station stamps a person's send from a paired device without owner standing
(`standing: 'narrowed'` on the device client origin), and a turn so sent, or
steered, runs without bound-operator reach: no operator-only Station Control
tool, Computer access or the operator's browser profile. It still reads and
owns as its owner. Station's own sends (a retry, a resumed or delegated
result, a wake-up) keep the standing before them; queued and scheduled work
keeps the standing it was queued or scheduled with, and a session an agent
starts from a narrowed turn stays narrowed for its life (`narrowed-device`).
A turn the operator sends from the host, a standard device or an operator
passkey session (recorded as the operator in person, with its browser's
device) has the powers again. An operator tool refused for this reason says
so, in the agent's tool result the chat shows. Records from before the stamp read as they did:
[OrchestrationService.isTurnNarrowed](../../../src-server/services/orchestration/orchestration-service.ts).

**Admission.** A bound operator retains operator reach under ordinary route
authorization. Other callers must target the same recorded owner, stay local
and satisfy the required Project action. A caller without bound assurance must
also stay within its own Session's Project/global scope and avoid host
execution. Approving a global target requires the operator. These are verified
Station-control caller rules, not additional restrictions on every paired
person UI request. A scope refusal of the caller's own owner's target,
including one whose Project Station cannot confirm, is
`station_control_out_of_scope` with a `reason` and fixed copy that names no
Project; a target Station cannot read at all, or another owner's, keeps the
refusal that reads like a missing Session. For a new Session, a named Project
the owner may not dispatch in reads as one Station cannot confirm.

**Composition and evidence.** [Runtime routes](../../../src-server/runtime/routes/runtime-routes.ts)
supply record readers and Project authorization. The
[dispatch route helper](../../../src-server/routes/orchestration/dispatch-scope.ts)
applies the shared rule before privileged downstream hops and passes the
resolved directory rather than the caller's original alias. Before that, for
`/chat` and its siblings and `/delegations`, it gives a new Session on this
Station that names no workspace the caller's own Project
(`withCallerProjectWorkspace`), so the rule, the dispatch and the start-time
repeat all see that Project's workspace. The
[execution-target resolver](../../../src-server/services/execution-target/execution-target-resolver.ts)
also requires local Project cwd overrides to exist inside that Project when
there is no separately verified remote path. Source tests include the
[scope reader](../../../src-server/runtime/mcp/__tests__/station-control-dispatch-scope.test.ts),
[mounted route composition](../../../src-server/runtime/routes/__tests__/runtime-routes-station-control-dispatch-scope.test.ts)
and [target resolver](../../../src-server/services/execution-target/__tests__/execution-target-resolver.test.ts).

**Not only dispatch.** `rename_session`'s
[route](../../../src-server/routes/chat/agent-conversation-title.ts) holds a
caller to the same rule for a stored conversation, which has no Session record
to read: it asks `target` for the Project named in the conversation's own
metadata (global when it names none) and passes that to the shared rule, after
the owner check (which a bound operator caller skips). A named Project Station cannot read refuses.
The [fork route](../../../src-server/routes/chat/conversations.ts)
(`fork_conversation`) applies the rule twice before it writes: the source as a
Conversation target with Project `view`, then the fork's Project as a new
Session target with `execute`, so an agent forks only what its scope admits
and only into a scope where it could start a Session. The
[mounted fork test](../../../src-server/runtime/routes/__tests__/runtime-routes-station-control-fork-conversation.test.ts)
drives each caller kind through it.

**Start-time repeat.** The resolved directory is still a string when the engine
starts. For a new Session and any caller except a bound operator, the route
helper also returns its decision as a
[DispatchCwdAdmission](../../../src-server/services/orchestration/dispatch-cwd-admission.ts).
The dispatch carries it in the start's command context, never in a request
body or to another Station. `OrchestrationService` runs it when it prepares
the start and again directly before the adapter call, outside the start
boundary so a refusal is recorded as a rejected start rather than an uncertain
one. It decides on the directory the start is bound to: the Session's own
`cwd`, or, when the Session has none, the directory its ACP connection
configures (`resolveConnectionDefaultCwd`, wired by
[runtime initialization](../../../src-server/runtime/bootstrap/runtime-initialize.ts)
from the config the adapter reads). For a delegated worktree, the scope
check uses the source Project directory and separately verifies the worktree
path. Station records the canonical execution directory in the Session's
start metadata as `dispatchCanonicalCwd` after removing any caller-supplied
value. Recovery and the credential-profile restart compare
the re-resolved folder with that record before starting an engine, and a
continuation child in the same folder inherits it. An adopted attached-session
child (Continue in Station, #3386) records its resolved folder the same way,
so its recovery gets the same comparison. The same record binds a
conversation's follow-up: a `/chat` request whose workspace names only the
conversation's Project continues it in the recorded folder rather than the
Project folder ([continuation check](../../../src-server/services/execution-target/execution-target-execution.ts), #3429). The refusal reaches the
dispatch route as an error with a station-control code and becomes a 403.
The repeat does not hold a directory handle: the adapter resolves the path
once more when it spawns the process. Conversation forks and non-engine uses
of the folder are outside it. So is a later start for a Session that carries
no record, one the operator started or one started before the record existed:
a constrained caller's follow-up to it gets the route's admission check only,
not the check before the engine starts. The
[spawn composition test](../../../src-server/runtime/routes/__tests__/runtime-routes-station-control-dispatch-spawn.test.ts)
drives both dispatch routes into a real `OrchestrationService` with a recording
engine double, and the
[runtime wiring test](../../../src-server/runtime/bootstrap/__tests__/runtime-initialize-connection-default-cwd.test.ts)
covers the connection reader. The retained-workspace recovery suite exercises
credential restart, direct replay and cold materialization with a recording
provider; it does not qualify a real provider or remote device.
Their presence is not a new executed or remote-device receipt. See
[agent configuration](../../guides/self-configuring-agent.md#dispatch-authority) for tool-level
restrictions and caller binding.

## ConnectionInspector

### Engine setup handoff

The [ACP routes](../../../src-server/routes/connections/acp.ts) expose a bounded,
owner-only setup read on personal Stations.
[engine-setup](../../../src-server/services/acp/engine-setup.ts) projects existing
catalog, saved configuration and recorded probe facts into destinations for the
existing engine pane, without executable configuration or credential values.
Station Control's `list_engine_setup` and `open_engine_setup` use that read;
`station acp setup` is its CLI counterpart. Navigation preserves its refusal,
and install/sign-in remain in the person's existing authority boundary.
The [instruction composer](../../../src-server/runtime/agents/station-orchestration-instructions.ts)
names these tools only when offered. Reconnect recovers a persisted-only
connection through the configuration mutation owner and the same probe/register
path as **Connect again**; it preserves authored Agent content.

The [person-owned actions](../../../src-server/routes/connections/engine-setup-actions.ts)
choose only reviewed built-in installer recipes, preserve a saved alias during
launch repair, and update Station-tool selection under the existing Agent
persistence owner. Installer attempts use durable terminal operation ids;
Stop names its exact attempt. `TerminalSessions` and the supervisor's workload
host own lifetime and cleanup, including a core restart. Protocol 1.4 requires
a deadline capability observation before an installer can start.

[Route/process tests](../../../src-server/routes/connections/__tests__/engine-setup-actions.routes.test.ts),
[MCP caller tests](../../../src-server/tools/__tests__/station-control-platform-tools.test.ts),
[mounted action tests](../../../src-ui/src/__tests__/EngineSetupActions.test.tsx), and
[fixture-backed browser journeys](../../../tests/guided-engine-setup.spec.ts) exercise
these seams. They do not establish real provider login or native-device
qualification. See the
[setup journey](../../guides/acp.md#set-up-an-engine-from-chat).

[ConnectionInspector](../../../src-server/services/connections/connection-inspector.ts)
turns adapter observations into an inventory with explicit freshness and gaps.
[ConnectionService](../../../src-server/services/connections/connection-service.ts) owns
when that observation may be published.

**Intent and Interface.** `inspect(request)` returns a total inventory: `inspected` with
freshness/provenance/partial facts, or `timed-out`, `aborted`, or `unavailable` with an
honest empty partial inventory.

**Contract.** Each call performs a fresh Adapter observation with bounded concurrency
and result projection. Cancellation and a deadline come from the optional caller signal;
the inspector does not start its own timeout. It distinguishes a `TimeoutError` abort
from other aborts. A second optional signal, `checkSignal`, limits only the readiness
checks, all of them together. An engine that has not answered when it ends is
`degraded` with a required row in `error` ("could not verify"), never `missing`, and is
not asked for models or commands. The engines that answered keep their result. Built-in adapters declaring awaited abort settlement get a separate
bounded cleanup wait; arbitrary asynchronous work is not forcibly stopped. The
ordinary engine inventory routes supply a five-second deadline and propagate client
cancellation through the model and engine reads. A deadline refuses the incomplete
inventory without publishing fresh rows. `ConnectionService` therefore gives every read
a `checkSignal`: 3.5 seconds on the routes that wait, so a
server that accepts connections and never answers costs its own row and can still be
turned off, and 12 seconds elsewhere. An engine's program may take 30 seconds and
goes on while any read still waits for it. One that stays silent is no answer, not a
failure. The two lists a page opens with, `/api/connections/agents` and
`/api/connections/models`, wait for nobody: they say what is known and which rows are
still being checked. Engines and model connections are checked at the same time under it. A provider
that is turned off is not checked, so turning off a silent one does not wait for it. An abandoned adapter operation remains owned
until actual settlement. Later reads report that operation as unavailable. Healthy
overlapping reads retain separate results. A sibling that fails within budget keeps its own unavailable catalog
and does not overwrite live observations from other engines.
ACP rows carry the last measured handshake time and the current probe state. Command,
model-catalog and prerequisite inclusion and discovery policy are
explicit inputs. The boot-time built-in agent binding excludes model discovery and
commands, because either can start an engine's program and readiness comes from
prerequisites alone. It also skips the model connections, which it reads from saved
settings. Startup asks no engine at all: a saved choice stays whatever its engine
answers, and with none Station opens first and looks right after, every engine at once
under the 12-second limit. A reload asks only while nothing is chosen, for 5 seconds,
and waits for a silent engine only once, inside its ten-second activation deadline.

A check that did not answer never chooses an engine. With no saved choice, nothing is
bound or recorded while an engine that could run the built-in Agent is unverified. A
saved choice stays saved, and stays bound if it already was.
[BuiltinEngineRecheck](../../../src-server/runtime/bootstrap/builtin-engine-recheck.ts)
asks again after 5, 15, 30 and then every 60 seconds and reloads the built-in Agent
once the engine answers, so no restart is needed. Until then `builtinEngineUndecided()`
is true and the Agent stands on Station's own engine only as a stopgap. Whoever starts
it waits for `settleBuiltinEngine()`, which looks at once or joins the running look.

Inspection detects an engine without starting it unless the engine is added and
turned on. For any other engine (turned off, or in the engine catalogue without
a registry entry), `ConnectionService` passes `engineAdded` and the inspector asks
the Adapter for `getPrerequisites({ detectOnly: true })`: the program is found on
the path and the sign-in is read from files, and no `--version`, sign-in status
command, SDK query or model-catalogue read runs. The catalogue then says its
models were not listed, instead of claiming none exist. The system status route
applies the same rule to the engine readiness and prerequisite reads, passing
each saved command engine's registration and effective switch
(`mayStartConnection`) so one saved after a failed first add is not run. The
inspector checks registry identity before it asks a Station-signed-in command
engine for its sign-in rows. The account, sign-in-profile, saved-profile and ACP
sign-in-panel reads and the quota read refuse to start a turned-off or
unregistered engine and answer from its credential files, the Station vault or
what was last recorded (a turned-off Codex reads `auth.json`). The connection
save path reads the connection without inspection, so turning one off starts
nothing before or after the save. It reads the registry binding and every other
refusal before it writes anything, asks the registry whether the identity can
ever be registered (a retired id, an Agent that owns it) before saving the
settings, and puts the settings back if a native engine's registration still
refuses at write time, so the two stores move together. The settings are written
first on purpose: an engine the person turned off is never registered on its
default (on) settings, so a settings write that fails registers nothing. It
never registers an already-registered identity again. A command-backed connection the person added
is not saved by this path at all: the save refuses it before reading anything for
writing (`EngineRouteRequiredError`, 400 `use_engine_route`), because its name,
switch and default model are the ACP route's (`PUT /acp/connections/:id`), which
also owns its process and registration. That route merges only the connection's
own `config` keys into the stored settings under the settings file's mutation
authority, registers nothing when only settings change, and keeps them under
`acpConnectionSettingsId` (the connection's id, or `acp-connection:acp` for a
connection called `acp`) so they never land in the global ACP adapter's entry.
The settings are written before the connection's record; if the record write
fails, the route takes its own settings keys back, so a failed save leaves no
model committed. A model-only save never touches `acp.json`, and a record save
normalizes only the fields it sent. A model an earlier version saved for a
connection called `acp` under the global entry is read as that connection's
model until it has its own key, and moves to it on the first save that changes
anything (a rename included): that locked write also removes it from the global
entry, which keeps its switch and other fields, and leaves no empty placeholder
key, so nothing can bring a cleared model back. Every later changing save removes
a model left on the global entry the same way and keeps the own value. A failed record write restores
both model fields and keeps a peer's commit to other keys.
The inspector projects the default model back on the connection. Boot warms Claude Code's probe only when it
is added and turned on. Background ACP probing (boot, a registry
reload, the periodic sweep) admits only a registered connection that is turned
on under a turned-on ACP switch, and `ACPManager.addConnection` retires the
probe of one that is turned off; the running periodic sweep reads the live ACP switch from the saved
settings before every round and starts nothing while it is off (`setSwitchReader`); an explicit Add or Retry still runs. The engine
page's sign-in panel does not check on open for an engine that is turned off
(`autoCheck`), only its own "Check again" does.
Adapters with no program to start (Station's own engine, Ollama, Bedrock) ignore
`detectOnly`.
Public connection identity is mapped at the composition Seam from the Adapter's
canonical EngineId. Partial results state whether facts came from live observation,
built-in fallback, or neither. Adapter failure cannot throw through the total Interface
or make diagnostics break inspection.

**Seam, Implementation, callers, and tests.** `ConnectionService` composes provider
Adapters, app/ACP configuration readers, public identity mapping, and clock, then keeps
`ConnectionInspector` private to its inventory publication path. A non-`inspected`
outcome rejects publication with an explicit retry-before-publish error; routes receive
the resulting projection rather than classify inspection facts themselves.
Engine attribution does not depend on that publication: the inspection is total, so one
failing Adapter or a timed-out read would erase every connection's engine.
`listEngineConnectionIdentities` derives each registered connection's `engineId` from the
Adapter (`engineIdForAdapter`; for an ACP connection, `'acp'`, or the engine of an
ACP-backed Adapter that claims it now) through the same public-identity
resolver, per Adapter, with no probe; the Agent catalog and `/:slug/binding` read it, while
readiness keeps the live read (#3355). An Adapter whose `metadata.connectionBacking` is
`acp-registry` (`OpenCodeAdapter`) has no connection of its own: it is not inspected,
listed or readiness-checked as one, and reserves no connection id. Its
`claimsAcpConnection(config)`, asked at each projection
(`acpConnectionRuntimeAdapter`, `adapter-identity.ts`), decides whether a saved ACP
connection projects its `engineId` and `provider`, and so which provider a new chat on
that connection starts with; the execution-target resolver reads that `provider`, and
`keepConversationProvider` keeps an existing conversation on the provider it started with.
See [the OpenCode native transport decision](../../decisions/opencode-native-transport.md).
The projected `AgentConnectionView` carries the Adapter's declared `modelLaunch`
(#2266), so a consumer reads model selection from the declaration rather than
from whether the catalog listed anything.
`src-server/services/connections/__tests__/connection-inspector.test.ts` covers timeout,
abort, provenance, partiality, identity isolation, and bounded concurrency. **Do not
reintroduce:** route-local Adapter loops, runtime-id-as-public-id, a cache that claims
freshness it did not observe, or route-level mapping of inspection failure.

## SecretBindingAdministration and IntegrationSecretResolver

[Secret binding
administration](../../../src-server/services/secrets/secret-binding-administration.ts)
stores references and grants. The [MCP establishment
adapter](../../../src-server/services/secrets/mcp-secret-child-env.ts) materializes
selected secrets only for a new child connection; metadata reads do not fetch secret
bytes.

**Intent and Interface.** `SecretBindingAdministration` owns metadata-only create,
replace, grant, ungrant, revoke, list, and get operations.
`IntegrationSecretResolver.resolveForIntegration` is a separate, narrower capability
that resolves only the exact bindings selected for one MCP child establishment.

**Contract.** The private file Adapter accepts only a bounded v1 document at
`<STATION_HOME>/security/secret-bindings.json`, with a private real directory/file,
strict ids/grants/timestamps, and Datum-parsed `AuthRef` values. Binding ids are never
reused; revoke is terminal. Replacement, grant changes and revocation compare the
expected revision under the file mutation lock and increment that binding revision;
creation allocates a new identity. List/get derive non-secret backend availability with
Datum only; they never materialize. Resolution requires one current, non-revoked exact
integration/env grant, materializes each distinct binding at most once per call, returns
no cache, and maps Datum failures to Station-safe reason codes.

`TelemetrySecretResolver.resolveForTelemetry` is a separate narrow capability
for an instance binding with an exact `instance-telemetry-destination` grant.
The transport (`product` or `otel`) and normalized complete destination must
both match. MCP/ACP grants confer no telemetry authority, and person-owned
bindings cannot supply a shared emitter. Materialization rechecks revision,
revocation and the exact grant before returning; the result carries an
`assertCurrent` check for dispatch and response settlement. The product sender
consumes that check and refuses stale authority without environment fallback.

Environment material resolves through Datum without a process. Keychain and
1Password materialization runs in a fixed private child with a three-second
deadline, bounded response and process-tree cleanup; the child carries only
platform/secret-backend environment, no Station bootstrap credentials. Backend
output and errors are not logged. Its entry is built beside the server bundle.
The owning process controls are
`src-server/services/secrets/__tests__/telemetry-credential-materialization.process.test.ts`;
their source does not certify packaged or native execution. Saved OTLP
bootstrap observes only the existing bounded app document before synchronous
provider registration, then dynamically loads the resolver on the first
export. Metrics imports therefore remain after provider registration. An
export's async-local authority supplies its headers and validates callback
settlement; a revoked grant cannot report an accepted export. Saved collector
changes require restart and fence the old owner immediately. Standard
environment-header inheritance is refused for saved destinations/references.

The mounted config writer applies the validated persisted telemetry settings
before unrelated Agent activation. External/default-Agent reconciliation also
applies them after its validated read, without publishing an Agent generation
early. Since HTTP starts before the product service is constructed, late
construction captures a current ConfigLoader snapshot, checks its revision and
assigns the service before awaiting disclosure restoration. Three superseded
captures reject before sender construction. These source boundaries need
executed interleaving controls; they do not establish generic embedded-runtime
service cleanup after a late startup failure.

`IntegrationSecretResolver.resolveOAuthClientSecret` materializes one remote
integration's OAuth client secret for its token requests. It requires an exact
`mcp-integration-oauth-client` grant for that integration on a non-revoked
instance binding; environment grants confer none. The integration records only
the binding id at `oauthClient.clientSecretRef`, written by
`SecretBindingIntegrationService.bindOAuthClientSecret` (grant first) and
removed by `unbindOAuthClientSecret` (reference first). Binding requires the integration's declared
`oauthClient.issuer`; the provider never presents the secret to another issuer. The grant
records the `issuer`, the resource identity and the integration's instance id
(`.station-instance`, created by `writeIntegrationConfigLocked` on first write
and removed with the integration directory) at binding.
`resolveOAuthClientSecret` reads the current instance id itself and releases
the secret only for that triple. The provider resolves it at every token
request and never caches it in a consent flow. A definition rewritten by any
path cannot redirect the secret, and an integration deleted and recreated
under the same tuple cannot reuse its grant, so grants are not tied to the
delete paths. A leftover grant stays visible as binding metadata until
unbound. Without a declared issuer, `claimIntegrationOAuthIssuerPin` records
the authorization server of the first completed consent for the resource
(`.station-oauth-issuer`, under the integration lock); the provider then
refuses any other issuer before registration or redirect. Unbind
removes every client-secret grant the binding holds for the integration. The
issuer/endpoint pin and the no-foreign-reference rule
(`assertToolOAuthClientWritable` in [the tool contract](../../../packages/contracts/src/tool.ts))
run in `writeIntegrationConfigLocked`, the writer behind
`ConfigLoader.saveIntegration`/`updateIntegration` and `saveIntegrationConfig`.
`assertPluginIntegrationsWritable` runs before `copyPluginIntegrations`, which
copies bundles without that writer. The CLI portability import also calls the
check. Plugin backup restores put back bytes that were already on disk. The secret is never
cached or written to the credential store; see
[Use your own OAuth client](../../guides/connections.md#use-your-own-oauth-client).

The v1 document retains legacy records unchanged and adds optional
`telemetryDestinationGrants` only when a telemetry grant is written, and
`oauthClientGrants` only when an OAuth client-secret grant is written. Older
strict readers reject that new property; an upgrade/rollback must preserve and
restore a compatible binding document, never delete grants to bypass admission.

**Ownership (#3279).** A binding has an owner: `instance` (absent on records written
before #3279, which keep their behavior), `principal`, or `principal-project`. The
owner id is an existing human `PrincipalRef.id` from request resolution; a
device with no person binding owns as the operator, while an unconfirmed device
(`human:device:<id>`), a non-human principal, or a hosted request owns none
([connected-account owner](../../../src-server/services/identity/connected-account-owner.ts)).
`create` currently refuses any owner but `instance` (`owner: "self"` on
`POST /api/secret-bindings` returns a typed 400, "Person-owned secret bindings are not
available yet."), because no consumer can use one; the rules below govern person-owned
records that already exist and the future single-principal consumer. List, get, replace, revoke, and integration bind/unbind (including the grant and
ungrant inside them) take the request principal as viewer. One typed not-found refusal
covers a missing binding and another person's, and `/api/secret-bindings` returns it as
the same 404 body on get, replace, revoke, bind, and unbind; request validation that
runs before the lookup still returns 400 for both. An instance-owned `create` with
an id already in use is refused, so it reveals that the id exists, including one held
by an existing person-owned record; that follows from the single global id namespace
and is accepted for now. A person-owned `create` is refused before the id check, so it
reveals nothing. A caller without a viewer, including
stored-env migration, sees and grants only instance bindings. Resolution refuses a
person-owned binding with `owner_mismatch` unless the invocation names that principal
(and Project). Stdio MCP children and ACP providers are shared and name none, so
`grant` refuses a person-owned binding for either consumer (a typed 400, checked after
the not-found lookup) until a child can serve a single principal; integration bind
always goes through `grant` for such a binding, even when a grant is already on
record. New integration env
references therefore name only instance bindings, and the integration binding
projection lists every reference, unfiltered, for every caller.

**Seam, Implementation, callers, and tests.** Runtime bootstrap constructs
`FileSecretBindingAdministration`, retains administration for `/api/secret-bindings`,
and injects the narrow resolver into MCP establishment. `establishMcpSecretChild()`
resolves fresh child-only environment values and records success only after
connection/handshake succeeds; unsupported transports and the built-in station-control
child refuse authored injection. Attaching a binding to a command-launching
server (bind, migrate-stored-env, or replacing a binding already bound to one) takes
the operator or a device holding `coding:exec` at the route (`routes/secret-bindings.ts`),
because the value becomes that command's environment. Changing grants does not erase values already delivered
to a running child. The same store separately implements `resolveForAcpProvider()` for
exact connection/provider/header grants, consumed by the ACP provider-configuration
route; that is not generic MCP header injection. The Datum adapter is the contracts
subpath `datum-secret-reference`, keeping Datum's public reference grammar and runner
private from the contracts root and browser consumers. Focused storage/resolution proofs
are `src-server/services/secrets/__tests__/secret-binding-administration.test.ts`. **Do
not reintroduce:** inline secret bytes in the binding store, local AuthRef parsing or
backend switches, a resolver list/get capability, materialization during inspection,
unscoped grants, process-wide secret caches, delete/reactivate, or raw Datum error
messages beyond this module.

### Engine identity boundaries

`EngineId` is the single canonical engine-implementation identity used by Adapters,
connection types, and capability-matrix keys. `EngineConnectionId` remains a separate
branded identity for a configured, navigable connection instance, and `AgentId` remains
a distinct branded Agent namespace. `adapter-identity.ts` derives an Adapter's canonical
EngineId and optional public connection identity without a private runtime selector.
`ConnectionService.listEngineConnectionStates()` publishes canonical `engineId`,
navigable `engineConnectionId`, and enabled state directly. The enriched-Agent API, SDK
query, and UI share `EnrichedAgentProjection`, which likewise carries capability
`engineId` separately from `execution.agentConnectionId`. Built-in Adapters use the
contract factories, while the plugin loader validates untyped metadata at admission and
ACP connection identities are validated before persistence and again on load.
Two engines run saved ACP connection records, `acp` and `opencode`
(`isAcpFamilyEngine`, `@kontourai/station-contracts/provider`); shared code asks it
where a behaviour belongs to the ACP connection a session runs on (its folder, its
Agent scoping, its usage family), never to tell the engines apart. The Adapter shape's
optional members `claimsAcpConnection` and `listedInProviderInventory` (an Adapter behind
an off Feature Preview leaves the provider inventory) are documented on
[`ProviderAdapterShape`](../../../src-server/providers/adapter-shape.ts). `OpenCodeAdapter`
answers the generic session actions (`rewindSession`, `sessionContinuity`,
`reconnectMcpServer`) natively on OpenCode's own server and through its inner ACP
adapter otherwise.
**Do not reintroduce:** a generated runtime suffix, a second Adapter engine selector,
provider-name reconciliation, or read-time identity aliases.

### Finish-reason clear authority

`providers/finish-reason-authority.ts` owns `PROVIDER_PROVEN_FINISH_REASONS`: the
allowlist of `turn.completed` finish reasons that positively prove a provider ran a
whole turn — the single decision point for every "does this completion clear a recorded
failure" question. Runtime auth-health clearing (`runtime-auth-health-monitor.ts`),
session-scoped supersession in the event store, and same-turn failure
supersession in the session and run projections all use it. The bounded
projection retains displaced decisive facts for a turn when a late cancellation
occupies its latest-terminal slot. The full event log retains every observation.
A different turn determines its own outcome. Membership is typed against the
contracts `finishReason` union, and each consumer pins its own stake with tests, so
widening the set is a decision made once, visibly, for all of them. **Do not
reintroduce:** a per-consumer copy of the set, an exclusion-list ("everything except
`cancelled`/`other`") formulation (fail-open — station#3509), or clear authority granted
to `'other'`/absent reasons without a decision recorded here.
