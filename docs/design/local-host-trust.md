# How the desktop app trusts a local Station

> **Status: proposal (2026-12-08). Independent security review (2026-12-09,
> [#6019](https://github.com/kontourai/station/issues/6019#issuecomment-7542386446)):
> approve with changes. Revised 2026-12-14 for B1–B3 and the owner's
> confinement decision. Independent confirmation is pending.** The host
> side and both client libraries are implemented behind the default-off
> `pinnedLocalHost` setting (the `pinned-local-host` Feature Preview until
> 2026-12-21); see
> [What is built](#what-is-built). The desktop app uses them for one route,
> **Use the Station already running on this computer** (L10), offered only
> when that Station has the setting on. The CLI uses them for every request
> to a local Station whose home has an identity key, and `station open` mints
> its sign-in link there.
> Under the [lifecycle decision](../decisions/desktop-host-lifecycle.md#l9-the-app-trusts-a-local-service-only-through-a-credential-it-was-given),
> background connections remain blocked. Adoption of an existing service is
> built behind the `pinnedLocalHost` setting (#6689, #6698). App-only setup
> can ship separately with its existing startup proof.
>
> **Evidence.** Every claim about current behavior below comes from reading
> source at `origin/main` a5ac952d5, with the migration inventory refreshed at bd7dfcd1ed. None of it was exercised against a
> running build unless a line says so. Claims about operating-system behavior
> that this repository does not test are listed under
> [NOT_VERIFIED](#not_verified).

## Summary

The app trusts a local Station through two things, kept in the OS keychain:

1. A **host identity pin**: the public half of a key pair that belongs to the
   Station home. The app talks to a local Station only over TLS whose
   certificate chains to that key. A listener that cannot prove the key gets
   nothing: no credential, no request body, no proof.
2. A **paired-device credential** with a new mint kind, `desktop-host`. One
   mint protocol, **host enrollment**, issues it. It serves every case: a
   service the app installed, a service already running (L10), the app-only
   sidecar, and reconnecting after a keychain reset.

Enrollment requires a fresh, single-use proof of access to the owner-only
Station home. The client writes a request there and proves possession of its
nonce over pinned TLS within 60 seconds. The client binds the pin to the
credential in native storage before allowing any authenticated requests.

The [owner decision](../decisions/desktop-host-lifecycle.md#l9-the-app-trusts-a-local-service-only-through-a-credential-it-was-given)
requires OS confinement by default. Only explicitly trusted exceptions may
run with the user's access. See [Finding 3](#finding-3-unconfined-agents-are-inside-the-same-user-boundary)
for the limits of that choice.

## Contents

- [What is built](#what-is-built)
- [Background: what exists today](#background-what-exists-today)
- [Findings that affect the decision or today's security](#findings-that-affect-the-decision-or-todays-security)
- [Threat model](#threat-model)
- [Recommended protocol](#recommended-protocol)
- [Alternatives compared](#alternatives-compared)
- [The credential and its lifecycle](#the-credential-and-its-lifecycle)
- [Failure states](#failure-states)
- [Per operating system](#per-operating-system)
- [Migration: `local-grant.secret`, `station open` and the sidecar](#migration-local-grantsecret-station-open-and-the-sidecar)
- [Evidence plan for the implementing slices](#evidence-plan-for-the-implementing-slices)
- [NOT_VERIFIED](#not_verified)
- [Questions for the owner](#questions-for-the-owner)

## What is built

As of 2026-12-18 the following exists behind the `pinned-local-host` Feature
Preview, the default-off `pinnedLocalHost` setting since 2026-12-21. With it
off, a Station creates no identity key, binds no
extra port and refuses both enrollment routes. Turning it off preserves an
existing home identity. The CLI continues to require that identity even
when the private listener is down. The [recovery steps for station open](../reference/cli.md#open)
restore the listener on the same home without a plain HTTP fallback.

| Part | Where | Tested by |
| --- | --- | --- |
| Identity key and certificates | [`host-identity.ts`](../../src-server/security/host-identity.ts), [`host-identity-certificate.ts`](../../src-server/security/host-identity-certificate.ts) | [`host-identity.test.ts`](../../src-server/security/__tests__/host-identity.test.ts): real TLS handshakes with the right and the wrong anchor |
| Pinned listener | [`pinned-host-listener.ts`](../../src-server/services/connections/pinned-host-listener.ts) | [`pinned-host-enrollment.test.ts`](../../src-server/runtime/__tests__/pinned-host-enrollment.test.ts) |
| Enrollment requests and routes | [`host-enrollment-requests.ts`](../../src-server/security/host-enrollment-requests.ts), [`host-enrollment-routes.ts`](../../src-server/runtime/routes/host-enrollment-routes.ts) | [`host-enrollment-requests.test.ts`](../../src-server/security/__tests__/host-enrollment-requests.test.ts) and the suite above |
| Credential kinds and where they are accepted | [`pinned-host-scope.ts`](../../src-server/security/pinned-host-scope.ts), [`host-enrolled-devices.ts`](../../src-server/services/ssh/host-enrolled-devices.ts) | [`host-enrolled-devices.test.ts`](../../src-server/services/ssh/__tests__/host-enrolled-devices.test.ts) |
| Node client (CLI, tests) | [`pinned-host-client.ts`](../../packages/shared/src/pinned-host-client.ts), [`owner-only-file.ts`](../../packages/shared/src/owner-only-file.ts) | the listener suite: impostor TLS key, plain listener, redirect, closed port |
| CLI requests, self-authorization and `station open` | [`pinned-local-host.ts`](../../packages/cli/src/commands/pinned-local-host.ts), [`local-self-auth.ts`](../../packages/cli/src/commands/local-self-auth.ts), [`profile-credentials.ts`](../../packages/cli/src/commands/profile-credentials.ts), [`local-browser.ts`](../../packages/cli/src/commands/local-browser.ts), the `browser` purpose in [`host-enrollment-routes.ts`](../../src-server/runtime/routes/host-enrollment-routes.ts) and [`ui-bootstrap-capabilities.ts`](../../src-server/security/ui-bootstrap-capabilities.ts) | [`pinned-host-cli.test.ts`](../../src-server/runtime/__tests__/pinned-host-cli.test.ts): the CLI against the production host, including a moved port, an impostor key and a plain listener that record every byte |
| Desktop client | [`pinned_host.rs`](../../src-desktop/src/pinned_host.rs) | its own tests, which start the production host and check the same refusals from `rustls` |
| Desktop browser links and companion | `open_browser` in [`local_access_watch.rs`](../../src-desktop/src/local_access_watch.rs), `mint_api_docs_capability` in [`tray.rs`](../../src-desktop/src/tray.rs), the first write in [`desktop_companion.rs`](../../src-desktop/src/desktop_companion.rs) | tests in each that start the production host, redeem both links, refuse with the preview off and count zero requests to a plain mint holding the per-boot secret |
| Offer and connect (L10), request broker | [`pinned_local_service.rs`](../../src-desktop/src/pinned_local_service.rs), the broker in [`lib.rs`](../../src-desktop/src/lib.rs), the host binding in [`native_device_custody.rs`](../../src-desktop/src/native_device_custody.rs) | the same harness: the broker's own agent and request rebase reach the moved listener and send nothing to another key or a plain listener; a missing, unbound or other-bearer record and a replaced home key are refused |
| Sockets and uploads | [`pinned_socket.rs`](../../src-desktop/src/pinned_socket.rs), [`pinnedSocket.ts`](../../src-ui/src/platform/native/pinnedSocket.ts), [`pinnedUpload.ts`](../../src-ui/src/platform/native/pinnedUpload.ts), the voice upgrade in [`voice.ts`](../../src-server/routes/operations/voice.ts) | the harness above for the bridge against the production ticket route, terminal gateway, voice upgrade and upload leaf; [`pinnedSocket.test.ts`](../../src-ui/src/platform/native/__tests__/pinnedSocket.test.ts), [`pinnedUpload.test.ts`](../../src-ui/src/platform/native/__tests__/pinnedUpload.test.ts) and [`NovaVoiceSessionAdapter.pinned.test.ts`](../../src-ui/src/providers/voice/__tests__/NovaVoiceSessionAdapter.pinned.test.ts) for the webview side |
| Connection probe for a pinned Station | [`publicHandshakeTransport.ts`](../../src-ui/src/platform/native/publicHandshakeTransport.ts), the health route in [`ApiBaseContext.tsx`](../../src-ui/src/contexts/ApiBaseContext.tsx) | [`serverHealth.test.ts`](../../src-ui/src/__tests__/serverHealth.test.ts), [`publicHandshakeTransport.test.ts`](../../src-ui/src/platform/native/__tests__/publicHandshakeTransport.test.ts), and the manual shell lane below |
| The whole desktop path in a running app | [`native-local-service.e2e.ts`](../../tests/tauri-shell/native-local-service.e2e.ts) | the real shell, the production server in an isolated home and the mock credential store; see its limits below |
| Device proof for privileged requests | [`host-device-proof.ts`](../../packages/shared/src/host-device-proof.ts) (wire format), [`host-device-proof.ts`](../../src-server/security/host-device-proof.ts) (nonces and check), the authentication boundary in [`runtime-http.ts`](../../src-server/runtime/bootstrap/runtime-http.ts), the nonce route in [`local-host-authority-routes.ts`](../../src-server/runtime/routes/local-host-authority-routes.ts) | [`pinned-host-device-proof.test.ts`](../../src-server/runtime/__tests__/pinned-host-device-proof.test.ts): over real sockets, no proof, another key, another device's nonce, another path or body, a replayed nonce, a proof on the plain listener and a listener restart |
| Terminal tickets bound to the issuing listener | [`terminal-tickets.ts`](../../src-server/services/terminal/terminal-tickets.ts), the listener's opening id in [`pinned-host-scope.ts`](../../src-server/security/pinned-host-scope.ts) | [`pinned-host-terminal-tickets.test.ts`](../../src-server/runtime/__tests__/pinned-host-terminal-tickets.test.ts): HTTP mint and WebSocket upgrade across the plain and pinned listeners in both directions, and across a restart under the same key |
| Cutover from `local-grant.secret` | [`local-host-cutover.ts`](../../src-server/security/local-host-cutover.ts), `retireLegacyAccess` in [`device-pairing-service.ts`](../../src-server/services/ssh/device-pairing-service.ts), the cutover route in [`local-host-authority-routes.ts`](../../src-server/runtime/routes/local-host-authority-routes.ts) | the device proof suite above: who may take it, what it retires, what it keeps, a restart with the preview off and a registry restored from before it, and an unreadable record |
| Credential rotation and self-revocation (server) | `rotateHostEnrolledCredential` and `revokeOwnHostEnrolledDevice` in [`device-pairing-service.ts`](../../src-server/services/ssh/device-pairing-service.ts), the overlap in [`host-enrolled-devices.ts`](../../src-server/services/ssh/host-enrolled-devices.ts), the rotation route in [`local-host-authority-routes.ts`](../../src-server/runtime/routes/local-host-authority-routes.ts), the self branch of `DELETE /api/pairing/devices/:deviceId` in [`runtime-routes.ts`](../../src-server/runtime/routes/runtime-routes.ts) | [`pinned-host-credential-rotation.test.ts`](../../src-server/runtime/__tests__/pinned-host-credential-rotation.test.ts) over real sockets: the overlap, a retry and crash recovery, refusals without a proof, for another value, for the CLI and for a malformed body, and revoking only its own record; the overlap's expiry and a restart in [`host-enrolled-devices.test.ts`](../../src-server/services/ssh/__tests__/host-enrolled-devices.test.ts) with a controlled clock |
| Fail-closed service identity | `identityVerified` in [`instance-registry-bridge.ts`](../../src-server/tools/instance-registry-bridge.ts) | [`instance-registry-bridge.test.ts`](../../src-server/tools/__tests__/instance-registry-bridge.test.ts) |
| First-run and Add Station choice | [`DesktopSetup.tsx`](../../src-ui/src/components/first-run/DesktopSetup.tsx), [`localServiceOffer.ts`](../../src-ui/src/platform/native/localServiceOffer.ts) | [`OnboardingGate.test.tsx`](../../src-ui/src/__tests__/OnboardingGate.test.tsx) drives both entry points through the one dialog |

The implementation follows the [recommended protocol](#recommended-protocol)
with these differences. Each keeps the property the proposal asked for.

- **The port is published by the host, not in the registry.** The host
  writes `<home>/runtime/host-tls.json` when the listener binds and removes
  it when the listener closes. The registry has several writers (the CLI,
  the service supervisor, the app) and none of them is the process that
  binds the port. The file is still only a hint: a wrong port fails the
  handshake. The listener is not held across a supervisor handoff, so its
  port can change; a client reads the file again when a connection fails.
- **No certificate library.** The host encodes its two certificate shapes
  itself. Both clients verify them with their stock TLS stacks, so an
  encoding mistake can only fail a handshake. This settles the certificate
  dependency question.
- **A credential is accepted by scope, not by a check at each route.** The
  listener runs every request and terminal upgrade inside a request scope
  that names the identity pin. The pairing store finds a `desktop-host` or
  `cli-host` credential only inside that scope and under the pin it was
  issued for. Every other listener and every lookup outside a request fails
  closed, including ones added later.

  Node passes an asynchronous context on to anything created inside it,
  including a server. A listener opened while a pinned request was being
  handled, as when the app turns on the Wi-Fi listener, would otherwise
  serve every later connection as pinned. So each scope ends when its
  request's connection closes, the plain listeners leave the scope
  explicitly, and code that checks a request's principal again later does
  so by the request itself, which the listener recorded, and not by the
  context it happens to run in. An independent review of the implementation
  found this before it shipped; the listener suite reproduces it.
- **The registry keeps an ordinary record.** The paired-device registry
  refuses unknown fields, so a new field would make it unreadable to an
  earlier Station after a rollback. The record stays ordinary, its
  credential hash is an HMAC under a fixed domain, and the kind, pin and
  device key live in `security/host-enrolled-devices.json`. An earlier
  Station can read the registry and can never match the bearer. A record
  that has lost its entry in that file authenticates nowhere. The hash is
  keyed rather than prefixed because a prefixed hash equals the ordinary
  hash of the prefix followed by the credential, which a caller could
  present. A host-enrolled device is never given a relay alias, which would
  be an ordinary bearer, and a revoked one loses its entry.
- **Completion also proves the device key.** The client signs the completion
  transcript with the key it asked the host to record. A client id belongs
  to the key it enrolled with: the same key replaces the earlier record, and
  another key is refused.
- **Nothing is counted before a proof holds.** A request that names no
  request file costs one file lookup. The limits of five reservations a
  minute and three pending apply to proven requests, so a local caller that
  cannot write to the home cannot use them up and lock the owner out. The
  HTTP server's own receive limits bound the transport.
- **Idle expiry** is 90 days for a host-enrolled record, as proposed. The
  owner kept it (2026-12-20).
- **Privileged requests need a device proof.** A `desktop-host` bearer
  alone is a local operator that may not decide for the person. A request
  carrying `station-device-proof: v1.<nonce>.<signature>` gains the
  desktop's authority to approve, deny, manage device access and take the
  cutover. The signature is P-256 ECDSA by the enrolled device key over the
  domain `station-host-device-proof/v1`, the pin, the device id, the method,
  the path and query, the nonce and the SHA-256 of the body, each
  length-prefixed. The nonce comes from `POST /api/auth/device-proof/nonce`
  on the pinned listener, issued only to that device, good once for 60
  seconds, eight outstanding per device, and discarded when the listener
  restarts. The check runs once, at the authentication boundary, before the
  credential is admitted. A proof that does not hold refuses the request,
  and its nonce is spent either way. Credential-level checks no longer
  count `desktop-host` as desktop authority. Pending pairing requests are
  reviewed through `GET /api/pairing/requests` and
  `DELETE /api/pairing/requests/:id` with a proof, in place of
  `pairing/local-access`.
- **A terminal ticket opens a socket only on the listener opening that
  issued it.** A ticket from the pinned listener is refused on the plain
  listener and after a restart under the same key, and a ticket from a
  plain listener is refused on the pinned one.

The desktop side of L10 works as follows.

- **The offer.** The app offers a running Station only when the registry
  names exactly one live Station, a service or one that `station start`
  runs, whose process is proven to be the one that registered, and a
  handshake pinned to the home's key succeeds. The
  registry's `pidAlive` stays fail-open because it fences a second writer;
  the offer reads a separate `identityVerified` that is false on any
  uncertainty (Finding 4). A managed app with no host installed has no
  registry reader, so the pinned handshake is its only proof. The offer
  sends no credential.
- **The binding.** The credential's keychain companion record, at version
  3, adds the identity pin and the home. The broker reads it beside the
  exact bearer, and a record for another bearer, without a binding, or
  missing refuses the request. Only references named `host-enrolled:` are
  bound this way. Route discovery, which does not pin the listener, refuses
  them.
- **The app's own readers.** The tray's client count, the notification
  feed, the nearby admission check and plugin bundle delivery
  ([`pinned_native_consumer.rs`](../../src-desktop/src/pinned_native_consumer.rs))
  read a host-enrolled Station the way the broker does: the binding must be
  for that exact bearer, the home's key must still be its pin, and each read
  is a fresh handshake pinned to that key at the port the home publishes
  now. Any refusal leaves the reader unavailable; none falls back to the
  plain listener, and none enrolls again. The tray count and plugin bundles
  read only the Station this app runs, so they also require the binding to
  name the desktop runtime's own home. A plugin bundle request names its
  transport (`transport=pinned` for the enrolled `https://127.0.0.1:<port>`
  origin), Rust serves it only from the matching owner, and it checks that
  owner again before handing the bundle over. A pinned Station's bundles get
  no device activity port or other native grant. Every other Station's
  readers are unchanged.
- **The port.** The saved Station keeps the origin it enrolled under. The
  broker sends each request, and any replay, to the origin the home
  publishes now, over a connection pinned to the key, so a restart on a new
  port needs no reconnect.
- **The enrollment key.** The app keeps one P-256 key per install, channel
  and home in its own keychain service. The client id is derived from the
  install id and that key, so enrolling again with the same key replaces
  the device record, and a new key after a keychain reset gets a new id.
- **Sockets and uploads.** The webview cannot trust the listener's key, so
  for a host-enrolled Station the desktop opens terminal and voice sockets
  itself ([`pinned_socket.rs`](../../src-desktop/src/pinned_socket.rs)),
  over TLS that trusts only that key, and relays frames to the webview. It
  opens only the terminal and voice socket paths and sends no credential:
  a terminal socket is admitted by the ticket the webview fetched through
  the pinned request broker, and voice on the pinned listener is
  credential-free speech, as desktop voice is on its own port. Attachment
  uploads go through `station_native_attachment_upload`, which sends the
  stage grant, never the credential, over the same pinned connection.
- **The connection probe.** The app checks a Station by reading its public
  handshake and then its identity. For a host-enrolled Station the webview
  can do neither itself, so `station_native_public_handshake` sends the
  handshake over the same pinned connection, with no credential, and the
  identity read already went through the request broker. `useApiBase()`'s
  `pinnedConnection` says whether the selected Station is reached this way;
  the terminal store, related panes and voice read it to choose the shell's
  socket.
- **The saved Station** has setup source `existing` and no `localService`,
  so the sidecar and service paths never treat it as one they own.
- **The CLI** shares the saved Stations and the keychain. For a local
  Station whose home has an identity key (`security/host-identity.crt`;
  anything at that path counts, so a link or an unreadable file is refused
  rather than read as "no key"), it never uses `local-grant.secret`.
  Self-authorization enrolls over the pinned listener with purpose `cli`,
  and the credential is stored under a `host-enrolled:cli:<uuid>` reference
  together with the identity pin, the home and the device key. The pin and
  home stay in the keychain, not `profiles.json`, so a profile edit cannot
  redirect the credential. Every request for that saved Station then goes
  over a TLS connection pinned to that key, at the port the home publishes
  at the time of the request. A failure says why and is not retried any
  other way. Re-authorizing with the same home and key reuses the device key
  and client id, so the Station replaces the device record instead of adding
  one. The CLI's general credential store never returns a `host-enrolled:`
  value. It still reports the app's own as unavailable and refuses them,
  matching the prefix without regard to case. The desktop's self-provision
  probe, which sends a credential over plain loopback HTTP, refuses both.
- **`station open`** for such a home mints its single-use sign-in link
  through host enrollment's `browser` purpose. That purpose needs the same
  proof of home access as `cli` and issues no credential. It writes into
  the same slot as the local-grant secret's `pairing/mint-ui-bootstrap`, so
  the browser redeems the link on the ordinary `pairing/ui-bootstrap` route,
  and a new link replaces an unspent one whichever exchange minted it. The
  launcher's own browser open takes the same path, and on a refusal it opens
  the browser without a link.
- **The app's browser links** for such a home take the same exchange, from
  Rust (`request_browser_sign_in` in
  [`pinned_host.rs`](../../src-desktop/src/pinned_host.rs)), with a fresh
  client id and key that are kept nowhere. The `open-browser` handoff asks
  for the `browser` purpose. The tray's API docs item asks for `api-docs`,
  which mints into the separate API docs slot so neither link spends the
  other (#1259). A refusal is shown or logged with its state and nothing is
  asked over plain HTTP; the API docs launcher then opens without a link
  and says sign-in did not complete. A home without an identity keeps the
  per-boot secret's mint.
- **The tray's access review** for such a home lists and denies over the
  pinned listener: `GET /api/pairing/requests` and
  `DELETE /api/pairing/requests/:id`, each with a fresh device-proof nonce
  and a signature by the enrolled key (`signed_pinned_request` in
  [`local_access_watch.rs`](../../src-desktop/src/local_access_watch.rs)).
  The credential comes from `for_local_station`, and its binding must name
  exactly the watched home. The tray's own **Deny** button is the person's
  confirmation; approving stays in Station › Devices with access.
- **Decisions from the app's pages**
  ([`pinned_decisions.rs`](../../src-desktop/src/pinned_decisions.rs)). The
  request broker hands a pinned Station's `/api/pairing` devices, requests,
  allowed-addresses, endpoint-suggestions and cutover routes to this module.
  It also signs the inbox read (`GET /api/attention`) so the same pending
  requests appear there. Reads need no confirmation and carry no query or
  body. Inbox mutations receive no signature. Decisions are limited to
  approval with the six-digit number, denial, removal, renaming, access
  changes and the cutover. The app rebuilds each body from validated fields
  and known scopes. It reads the request again before approval. When the
  host asks whose device it is, the dialog shows the host's verified login
  and whose device the answer will make it. The app refuses an answer it
  cannot display in full or the host no longer offers. Sharing machine load
  is a separate choice shown only for an eligible Station delegation.
  Any other shape of those routes is refused and never sent. A decision is
  taken only for the main window's bundled renderer, one at a time, with the
  credential the saved profile's custody record binds to this device, pin
  and home. A native dialog names the request or device as the host reports
  it over the pinned connection, with reordering and invisible characters
  removed; a rename the dialog could not show as sent is refused. Nothing
  is signed if the person cancels, if the page stopped waiting, or if the
  saved profile was removed or switched during the dialog (checked again as
  the broker checks before sending). A write whose answer is lost is
  reported as uncertain, not refused, and the page reads the state again. A
  Station from before device proofs (its nonce route answers 404 without
  the private connection refusal) or without the cutover route is reported as
  needing an update and is not retried another way. The cutover reads its
  state first and accepts only the host's exact contract,
  `{ cutOver: false, cutoverAt: null }` to retire. `{ cutOver: true,
  cutoverAt: null }` is a record the host cannot read, which refuses every
  browser sign-in. The same request repairs it, after a dialog worded as a
  repair: the old sign-in stays retired and browsers may sign in again.
  The state is read again after either dialog and the request is sent only
  if it would still do what the person was asked. A missing or malformed
  field, a time while not cut over or a time no calendar holds is refused. The cutover's
  dialog says it cannot be undone and that older apps and CLIs must be
  updated and connected again, browser tabs must sign in again and waiting
  requests are denied. Station › Devices with access offers **Retire the
  old local sign-in** only for a pinned connection.
- **The desktop companion's first registration** in such a home is admitted
  by the identity: a private, parseable identity certificate and a runtime
  directory private to this user. It does not read the per-boot secret.

An independent review of this slice found the CLI and self-provision paths
above before it shipped; tests for both fail when their refusal is removed.
A connect that fails after its first saved-Station write removes that
entry, its pending credential and any credential it wrote, so the next
attempt saves under the same name. One gap remains: an earlier app build
has no prefix refusal, so after a downgrade it would
send the credential over ordinary TLS to the enrolled origin, which only a
certificate the person's own trust store accepts for `127.0.0.1` could
answer.

Known gaps in what is built: on Windows the desktop client checks a file's
access list by path and does not compare the opened handle with it, and
neither client can require TLS 1.3 by itself (the listener offers nothing
else). Where a file system has no hard links, creating the identity key is
a check followed by a rename.

Replacing the host identity key is built for the operator on this
computer: `station environment identity [show|rotate]` previews and replaces
it through the
[identity routes](../../src-server/runtime/routes/host-identity-rotation-routes.ts)
and the [replacement](../../src-server/security/host-identity-rotation.ts).
Only the operator credential is accepted, and never on the pinned listener
itself; Station Control has no counterpart (`person-only` in
`scripts/cli-mcp-parity.json`). A replacement is approved for the pin its
preview showed, and that pin is checked again, in memory and on disk,
inside the listener's queue before anything changes, so of two
replacements approved for one identity only one runs. It closes the pinned
listener and ends its connections at once, replaces the key in one rename,
derives the certificate, removes enrollment request files, revokes every
host-enrolled record bound to another pin and reopens the listener under the
new key. When the key cannot be written, the key, records and request files
stay, though the listener has restarted. Evidence:
`pinned-host-identity-rotation.test.ts` drives the routes and the CLI
against the real listener and pairing store in temporary homes, including a
concurrent pair, a key changed on disk behind the listener and a failed key
write. Not verified: the Station app's Reconnect after a replacement in a
packaged app, the replaced key's access list on a Windows runner, and a
crash between the key's rename and its certificate (the next read writes the
certificate for the new key). `station environment reset` still resets the
environment id and operator credential separately.

Background setup's controls are built but never offered:
`TRUST_QUALIFIED` in
[`host_lifecycle.rs`](../../src-desktop/src/host_lifecycle.rs) stays false
until the owner qualifies this design after its signed-build evidence, and no
signed background build has been qualified. The host refuses the app's renaming, access
changes and removal of other devices, because a `desktop-host` credential
holds no device-access standing; the app asks before rename only when the
host says the device may be renamed, and the person manages devices with
their passkey as before. Changing allowed addresses, People and other
`/api/pairing` routes outside the closed set carry no proof from the app, so
the host refuses them for a pinned Station. Nothing here widens a grant.

What the decisions and cutover above are checked by: Rust tests that drive
the production pairing and cutover routes through the test harness (approve,
wrong number, deny, cancel, a page that stopped waiting, another key, a plain
target, removal refused, cutover), unit tests of the closed shapes, caller
check, dialog text and lease, and UI tests of the Devices row. None of this
ran in the packaged app: the native dialogs, the broker's channel path end
to end and a signed build on any operating system are unverified.

**The app-only sidecar** ([`pinned_sidecar.rs`](../../src-desktop/src/pinned_sidecar.rs)).
The app keeps the readiness line of the current child generation only, and
trusts its pin and port only when the home's identity certificate has that
pin, the home publishes that port and a handshake pinned to that key
succeeds on the port the child reported. With such a line, the sidecar's
startup proof is that handshake, and the Station must name the environment
the channel's own saved local Station records; nothing else is sent.
Without one, a home that took the cutover cannot be proven, so startup
refuses and names the recovery (turn the private connection back on with
`station open`); any other home keeps the local-grant proof. On a home that
took the cutover, the channel's own saved local Station enrolls once over
the sidecar's pinned listener, under that same saved Station, so the
sidecar never gets a second entry. The app's boot reaches this on every
launch, and the first refused request after a cutover taken while the app
runs reaches it once. The saved Station keeps its name, its plain endpoint,
its local service and its place as the default; other saved Stations are
untouched. Its client id changes once, with the credential kind: the host
binds a host-enrolled id to the key it first enrolled with, and the app
derives that id from the install and the key, so every later enrollment of
this install with this home, such as a reconnect, keeps it. The native
authority then follows the new credential, so the broker, the feed, the
tray count, plugin bundles, sockets and uploads all reach the pinned
listener through the credential's binding, while the saved Station's
endpoint stays the plain origin. A host-enrolled credential it already holds
is kept; after a revocation, **Reconnect** is the person's choice. With the
private connection off on such a home, provisioning refuses and the app shows the same
recovery once at launch. Neither path falls back to the secret.

**Reconnect** ([`pinned_reconnect.rs`](../../src-desktop/src/pinned_reconnect.rs)).
When a host-enrolled Station's credential is refused, its credential banner
offers **Reconnect** in place of **Request access**, as does the host
pairing panel. The command is refused outside the main window, and the
renderer names only the saved Station. Under the bound key it proceeds only
after the Station, over that key, refuses the credential and still names
the saved environment; a working credential is left alone. A changed key or
a missing binding needs a native confirmation that names the saved Station,
the home, the new key and whether the environment changed; cancelling it
changes nothing. If saving fails after the Station issued the new
credential, the app revokes that device with its own credential and a
device proof, then clears the saved Station to `unconfigured`, which retires
any keychain entry it wrote. If the Station cannot be told, the person is
told to remove the newest "Station app" entry in Devices. No reader or
request enrolls again on its own.

Evidence item S6 has
one real-app run, described next; S3, S4 and S7 are open, and S5 and S6 are
otherwise covered at the broker and command boundaries, not in a packaged
app.

The manual shell lane `native-local-service.e2e.ts` runs the desktop path in
the real app against the production server in an isolated home: the offer
arrives before anything is sent, one click enrolls over the pinned listener
and records one device, the app's own probe settles the connection, a second
click mints nothing, and the socket bridge refuses a path outside its list.
Its limits: a debug build with the mock credential store (S7 is not
covered); the app pauses its probe while its window is hidden, so on a
locked or asleep screen the lane reports the window visible as a named
fixture seam; and a WebView on a locked screen runs no animation frames, so
the screenshots it saves show unpainted content and are not visual
evidence. Terminals, voice and uploads are not driven through the running
app there; their evidence is the bridge harness and the webview tests.

## Background: what exists today

### Prior attempts

[ADR 0015](../adr/0015-restore-desktop-owned-command-station-sidecar.md)
removed attach-to-existing after four designs failed review. #212 (batched
into #566) lists them:

1. Publishing the resolved home path leaked the username on an
   unauthenticated route.
2. Arguing that registry scoping is structural failed against a stale entry,
   PID reuse and colliding instance ids.
3. An opaque per-home capability compared for equality was a bearer. An
   observer could replay it from an impostor bound to the port after the real
   service stopped.
4. `HMAC-SHA256(capability, nonce ‖ instance ‖ port)` was judged sound, but
   its key reached agent subprocesses through the server environment.

Lessons this design keeps: the service must prove possession of a key it
never sends (3); that key must not travel through `process.env`, argv or any
file Station hands an agent (4); and a registry entry is a hint, never trust
(2).

### Mechanisms this design replaces or reuses

| Mechanism | Where | What it does today |
| --- | --- | --- |
| Per-boot local grant | [`local-grant-file.ts`](../../src-server/security/local-grant-file.ts), routes in [`runtime-routes.ts`](../../src-server/runtime/routes/runtime-routes.ts) (`configureDevicePairingPublicRoutes`) | Writes 32 random bytes to `<home>/runtime/local-grant.secret` (0700/0600; a protected DACL on Windows, applied by an external trust command). Any direct-loopback caller presenting it can mint a durable paired-device bearer (`pairing/local-grant`, 5 per minute), mint a single-use browser sign-in token (`pairing/mint-ui-bootstrap`), test a bearer (`local-grant-eligibility`) prove startup (`local-grant-startup-proof`) or list and decide pending pairings (`pairing/local-access`). The route comment says it "deliberately adds nothing against a same-user malicious process". |
| `station open` | [`local-browser.ts`](../../packages/cli/src/commands/local-browser.ts) | Picks the one live registry entry, reads the secret with a plain `readFileSync`, POSTs it to `http://127.0.0.1:<port>`. |
| Desktop self-provisioning | `station_local_self_provision` and `read_local_grant_secret` in [`lib.rs`](../../src-desktop/src/lib.rs) | Reads the secret with owner, mode and symlink checks (`service_state::read_owner_only_file`), checks local bookkeeping (supervisor status, port, instance id), then POSTs to `pairing/local-grant` and stores the bearer in the keychain. |
| Sidecar startup proof | `prove_bundled_startup_identity` in `lib.rs` | Sends the local-grant secret, instance id and boot id to `local-grant-startup-proof` and accepts `{"ready":true}`. Behind the preview, a sidecar whose readiness line names a pinned listener is proven by the pinned handshake instead (see [What is built](#what-is-built)). |
| Station proof (CLI) | `verifyLocalOfferHost` in [`environment.ts`](../../packages/cli/src/commands/environment.ts) | The CLI challenges the listener with a nonce. The listener answers with an HMAC keyed by the operator credential in `<home>/security/environment.json`. This is attempt 4's sound construction, keyed by a file instead of the environment. |
| Spawn scrubbing | [Shared credential filter](../../packages/shared/src/child-workload.ts), [server environment](../../src-server/utils/child-process-environment.ts), [stdio transport](../../packages/shared/src/mcp-connection.ts) | These paths remove Station boot credentials, retired caller and tenant authority, and collector keys by name. The server helper also removes supervisor settings. The filter preserves credentials under other names. S3 still requires verification at every launch site. |
| Keychain | `keyring-core` with the Apple, Windows and Secret Service stores; names in [`native_secure_entry.rs`](../../src-desktop/src/native_secure_entry.rs) | Bearers live under service `io.kontourai.station`, account `profile:station-bearer:<reference>`, shared by every channel. Custody metadata and proof keys use channel-scoped accounts. There is no plaintext fallback. |
| Native broker | `lib.rs` native HTTP broker, [`authenticatedTransport.ts`](../../src-ui/src/platform/native/authenticatedTransport.ts) | The webview loads bundled `dist-ui`. Its API traffic goes through Rust (`ureq` with `rustls`), which adds `Authorization: Bearer` from the keychain. |
| OS confinement | [`confinement-provider.ts`](../../src-server/security/confinement/confinement-provider.ts), `seatbelt.ts`, `bubblewrap.ts` | Only a `workspace` start that will run with no approvals requires an OS profile. Every other start resolves to `host`, which makes no Station guarantee about OS isolation. An engine may still sandbox itself. Seatbelt and bubblewrap apply to Claude and hide the Station root and home. File restrictions alone do not establish that credential APIs are inaccessible. |

## Findings that affect the decision or today's security

These come first because some need action independent of this design, and
one changes what #6019's acceptance can promise.

### Findings 1 and 2: existing exposures, reported privately

Two existing exposures in today's local credential handling were found while
writing this design. Following [SECURITY.md](../../SECURITY.md), their
details are kept in private draft security advisories until they are fixed;
maintainers can find them under the repository's Security tab. They are
fixed independently of this design (slice S0 below). This design's pinned
TLS listener and spawn-environment evidence plan are the full remedies.

### Finding 3: unconfined agents are inside the same-user boundary

Most agent starts currently have no Station requirement for an OS sandbox (`requiredConfinementLevel` returns
`host` unless a `workspace` start runs without approvals). An unconfined
agent runs as the user. Engine approval prompts may stop a particular
command, but they are not an OS boundary. Such an agent can:

- read `<home>/security/environment.json`, which holds the operator
  credential the CLI uses (`openLocalOperatorChannel`). That credential is
  stronger than anything this design mints;
- read `local-grant.secret` today, and any request nonce stored by this design;
- on Windows, read any generic credential in Credential Manager. On Linux,
  read any item in an unlocked Secret Service collection. Neither store
  isolates one application from another for the same user (NOT_VERIFIED on
  each current release, but long-standing behavior);
- read other same-user processes' environment and argv, on all three
  operating systems (see [Per operating system](#per-operating-system));
- stop the service, rewrite `paired-devices.json`, and start it again.

The remote-access threat model already accepts this: "the same user can
already read the local-grant secret and operator credential files". So
#6019's acceptance item "an agent subprocess cannot obtain or trigger the L10
mint" can be met **for confined agents and for every channel Station itself
provides**. It cannot be met for an unconfined agent that deliberately reads
the Station home. This design does not claim otherwise.

**Owner decision, 2026-12-14.** Require OS confinement by default. Protect
credential files, mint authority and the OS credential store. Allow only
explicit trusted exceptions. These are the proposed implementation rules.

- Check the actual engine, platform and workspace before starting, resuming
  or delegating. Require verified isolation before giving an agent work.
  Deny access to Station security and runtime files, native credential APIs,
  and privileged deputies even under a broad workspace grant. Never pass
  Station credentials to an engine, even with an exception. An engine may
  receive its own model credential. Treat it as exposed to that process and
  keep it separate from the person's login and Station's authentication data.
- If the provider is missing, fails or cannot demonstrate protection, refuse
  the affected start. Offer a compatible engine and keep local data and other
  work available. Do not infer consent from old sessions, approval mode,
  local-only use, relaunch, automation or a provider fallback.
- Bind an exception to one interactive session, its named agent, the engine
  binary identity and the workspace. Set a short deadline and end the grant
  on sleep, quit or relaunch. Require a separate person-only confirmation explaining that
  the agent may read Station credentials as the user. Show it while active,
  log the decision without secrets and allow immediate stop. Never inherit
  the exception in a child or scheduled job. On expiry or revocation stop the
  process tree. If access is suspect, revoke the device, replace exposed
  credentials and re-enroll. Stopping cannot undo a read.
- Current enforcement is partial. A full-access workspace start must resolve
  a sandbox, including when the mode is inherited. Claude refuses missing
  confined credentials and unsafe workspace or resume bindings. ACP and
  OpenCode refuse this start before launching. Auto, Ask and existing host
  grants still need a separate isolation policy. The bounded exception
  described above is not available yet.
- This is a release condition for local service enrollment. Current profiles
  need verification, including Codex read scope and OS credential access.
  Test both app-only and background starts with the same policy.

### Finding 4: smaller defects in the current mechanism

Reported with Finding 1 in the same private advisory. One matters to this
design: the registry's process-birth check must fail **closed** wherever it
decides trust.

## Threat model

### Assets

- **A1.** The app's `desktop-host` credential (operator-level scope).
- **A2.** The ability to mint one: the enrollment routes and their
  challenge.
- **A3.** The host identity private key. Whoever holds it can impersonate
  the Station.
- **A4.** The confidentiality and integrity of app traffic: prompts,
  approvals, terminal input, decisions shown to the person.

### Adversaries

| Adversary | Scope | Why | What stops it |
| --- | --- | --- | --- |
| **Loopback observer** without root | In scope | Ordinary users cannot capture another user's loopback traffic, but packet capture permissions vary and Windows has broad tooling. | TLS on every app connection. |
| **Impostor listener**: any process that binds the recorded port while the real Station is down, including another OS user and a sandboxed app | In scope | This is attempt 3 and Finding 1. Ports are not per user. | The app sends nothing until TLS proves the pinned host key. A port held by an impostor gives it only a refused handshake. |
| **Another local OS user** | In scope | The OS separates users. Station must not undo that through loopback. | Owner-only Station home (mode checks on POSIX, DACL checks on Windows); pinned TLS; mint authority requires a private home write. |
| **Agent subprocess Station starts, through Station's channels**: environment, argv, inherited handles, files Station writes into a workspace or temp directory, logs, transcripts, tool results, Station Control and MCP tools, HTTP with the agent's own token | In scope on every OS | Attempt 4 failed here. Station controls every one of these channels. | Nothing secret enters the server environment or argv; enrollment routes refuse any request carrying a Station credential or internal header; nothing is logged; canary tests at every spawn site. |
| **Agent under OS confinement** (Seatbelt, bubblewrap, Codex's sandbox) | In scope where the profile applies | The profile is an OS boundary Station sets. | The profile hides the Station home and the credential store. Each profile must be tested to deny the challenge directory, the identity key and the credential store. The Codex command profile denies Station paths. Its parent process and OS credential access still require separate confinement (see NOT_VERIFIED). |
| **Unconfined agent, or any other same-user program, that deliberately attacks Station** | Outside protection once explicitly trusted, or independent of Station | It can read and rewrite the Station home, replace the service definition, read the credential store on Windows and Linux, inject into same-user processes on Windows, ptrace descendants on Linux, and send input to windows on Windows and X11. Station cannot defend a same-user boundary the OS does not draw. | Defense in depth only: no standing mint secret, so the trivial path (`cat local-grant.secret`) is gone; a mint leaves a visible Devices entry; macOS keychain prompts depend on the item ACL. |
| **Malware with full same-user code execution** | Out of scope | Same as the row above, with intent. | Nothing in this design. |
| **Root or administrator, physical access, a compromised OS keychain, a compromised Station build** | Out of scope | These defeat every local control. Build integrity is ADR 0020 D4's job. | None. |

### What same-user isolation can and cannot do

- **macOS.** Hardened runtime and code signing stop other same-user programs
  from attaching a debugger to the signed app or injecting libraries into
  it. Keychain items carry an access-control list that prompts when a
  different program reads them. That holds unless the person approves the
  prompt (see NOT_VERIFIED for how the current keyring crate creates items).
  It does not protect files: anything the user can read, a same-user process
  can read. Synthesizing clicks in another app needs the Accessibility
  permission. The service is a Node process running a script, so its code
  signature (if any) says nothing about the code it runs: anyone can run the
  same Node with a different script.
- **Windows.** Processes of the same user at the same integrity level can
  open each other with full access, read memory, inject code, and send input
  to each other's windows. Credential Manager has no per-application access
  control. The only same-user boundaries are integrity levels and
  AppContainer, which Station does not use for agents.
- **Linux.** Same-UID processes can read each other's `/proc/<pid>/environ`
  and `/proc/<pid>/fd` unless the target is non-dumpable. Yama
  `ptrace_scope=1`, the default on Ubuntu, limits attaching to descendants,
  so an agent cannot attach to the server that started it. Fedora and others
  default to `0`. An unlocked Secret Service collection serves any client on
  the session bus. X11 lets any client inject input; Wayland does not.

So on every OS the only same-user boundary Station can rely on is OS
confinement it sets up itself. On macOS, keychain access control and the
signed app are a useful second layer.

## Recommended protocol

### Overview

```text
             owner-only Station home (<home>)
             ├─ security/host-identity.key     (private, 0600 / protected DACL)
             ├─ security/host-identity.crt     (public, 0600)
             └─ runtime/host-enrollment/requests/<id> (client nonce, 60 s)

  Desktop app (Rust)                               Station host (Node)
  ──────────────────                               ───────────────────
  1 resolve home, read registry (hint only)
  2 read host-identity.crt (owner-only reader)
  3 TLS to 127.0.0.1:<tlsPort>  ───────────────►  presents leaf cert signed by
    verify chain to pinned key ◄───────────────   host identity key
  4 write owner-only nonce
  5 POST request + initial proof ──────────────► verify file, reserve once
                                ◄────────────── return fresh host challenge
  6 POST completion proof        ──────────────► consume before comparing
                                ◄────────────── mint desktop-host credential
  7 keychain: credential + pin
```

### The host identity key

- The host generates a P-256 key pair the first time it starts with a home
  that has none. P-256 matches the existing native proof keys (`ring` in the
  app, `node:crypto` in the host). The private key goes to
  `<home>/security/host-identity.key`, created with `O_EXCL`, 0600 in a 0700
  directory. On Windows the directory gets the protected current-user DACL
  before the file exists, using the same `windows-path-trust` command and
  ordering as `writeLocalGrantSecretFile` (#2805). The self-signed CA certificate goes to
  `host-identity.crt` beside it.
- The key belongs to the **home**, not to a process or a supervisor. App-only
  and background modes share it, so switching modes (L3) does not change the
  identity or invalidate the app's pin.
- It never appears in `process.env`, argv, logs, diagnostics bundles,
  backups, transfers, exports, status, or any network response. Exclude it
  from Time Machine and document exclusions for other backup tools. Keep
  the private key in host memory and out of every child. Disable SIGUSR1
  inspector activation and refuse inherited inspector flags at launch.
- The **pin** is the SHA-256 of the public key's SubjectPublicKeyInfo.

### The TLS listener

- The host adds a loopback-only TLS listener for native clients, bound to
  `127.0.0.1`, owned by the supervisor's listener custody like the existing
  listener. The registry entry records its port (`tlsPort`) beside `port`
  and `uiPort`. The registry is a hint: a wrong port fails the handshake.
- Generate a short-lived leaf at boot and renew it before expiry in memory.
  Give the leaf only the IP SAN `127.0.0.1` and server-auth usage. Neither
  certificate may identify a user, instance or home. Use TLS 1.3. Disable
  early data, proxies, redirects and session resumption. Use a fresh client
  configuration per connection, including on reconnect and SSE retry. Use no optional TLS exporter.
- Both clients check the SHA-256 SPKI of the single CA certificate against
  the stored pin before building the trust store. Reject extra roots.
  Rust uses `ureq` with `RootCerts::Specific`, stock rustls WebPKI checks,
  `proxy(None)` and `max_redirects(0)`. A fresh agent per exchange keeps
  session caches separate. The server disables tickets and session caching.
  Node uses `https.request` with only this certificate as `ca`,
  `rejectUnauthorized: true`, `agent: false` and the standard IP check.
  Both stacks verify the chain, dates, address and handshake signatures.
  A certificate byte comparison alone never proves key possession.
- **Client enforcement.** Resolve the credential reference in native custody
  first. That record owns the credential kind, home, pin and authority.
  Missing or mismatched metadata fails closed. Route all uses, including
  IPC, streams, retries, rotation and tray calls, through the pinned client.
  Accept only literal `https://127.0.0.1:<tlsPort>` with the validated
  registry port, no userinfo or alternate names. Reject profile rewrites,
  arbitrary absolute URLs and redirects. Never export the bearer to the
  webview or generic transport. Only write authorization, proofs and bodies
  after the verified handshake. A profile edit cannot reclassify a reference.
- Refuse these credentials on the plain listener and forwarded paths, even
  if the request has a valid bearer. A copied bearer can still be replayed
  locally to a genuine host. Require the native device-proof key for
  privileged desktop requests and bind the proof to the request and a
  single-use host nonce. A device key proves continuity only.

**Why TLS rather than a signed handshake.** A signed nonce at the start of a
session (the station proof, made asymmetric) proves the listener once. The
native broker pools connections, streams SSE and reconnects. A port taken
over between connections would receive the next request. TLS binds every
connection to the key, protects streams, and is reviewed code on both sides
(`node:tls`, `rustls`). The cost is a certificate-generation dependency in
the host, which needs dependency approval.

### Host enrollment: the one mint

Every route uses it: L9 (after the app installs and starts the service), L10
(a service already running), the app-only sidecar, and reconnecting.

1. **Resolve the home.** The app uses the channel's default home or the one
   the person chose. It reads the registry through the existing bridge and
   requires exactly one live owner whose PID and birth both check. The birth
   check must fail **closed** here (Finding 4). The entry only supplies the
   port.
2. **Pin.** The app reads `host-identity.crt` with
   `service_state::read_owner_only_file`, which refuses symlinks, foreign
   owners, group or other bits on POSIX and an untrusted DACL on Windows. Extend the reader
   with the handle checks in step 4, including for CLI reads. A missing key means the host is too old (see [Failure states](#failure-states)).
3. **Connect.** TLS to `127.0.0.1:<tlsPort>` with the pinned anchor. On
   failure the app stops and sends nothing.
4. **Prepare.** Only after a person initiates enrollment, the client creates
   an exclusive owner-only request file under `runtime/host-enrollment/requests`
   named by a random 256-bit lowercase hex id. It contains a separate 32-byte
   random nonce and an expiry no more than 60 seconds ahead. Protect the
   directory at startup and recheck owner, permissions and ancestry on every
   use. Desktop, host and CLI reject links and reparse points. Compare
   pre-open identity with the opened handle, require a single-link regular
   file and bounded size, and read from that handle. Use `O_NOFOLLOW` on
   POSIX and verify the DACL and file ID on Windows. Enforce inherited ACLs
   without launching a helper in response to unauthenticated requests.
5. **Reserve.** POST to `/.well-known/station/v1/host-enrollment/requests`
   over the direct pinned connection. Refuse cookies, authorization, internal,
   agent or forwarding headers on both routes. Require the exact id format
   before file access. The client supplies the id, client id, environment id,
   purpose, public device key, display metadata and an HMAC-SHA256 over these
   fields and the pin keyed by the file nonce. Use length-prefixed UTF-8
   fields in that order with domain `station-host-enrollment/v1/request`.
   Validate the private file, expiry and MAC before allocating pending state
   or charging enrollment quotas. Atomically claim the request by renaming
   it to a private consumed name and checking the same identity. Only the
   winner proceeds. Delete it before replying. Apply one pending per client,
   three total and five reservations per minute, with independent bounded
   transport limits. Return a fresh 32-byte host challenge and expiry.
6. **Complete.** POST to `.../requests/<id>/complete` over a fresh pinned connection.
   The second MAC uses the same transcript with domain
   `station-host-enrollment/v1/complete` and the challenge appended as
   lowercase hex. Store pending state only in memory, bound to the request transcript and pin.
   Synchronously take and remove the pending entry before any await or
   comparison. Check expiry and compare once in constant time. Never
   re-read the file. Only success mints the requested kind through
   `DevicePairingService`. Return the environment, device and credential.
   Discard pending entries on expiry and clean abandoned files
   on startup and periodically. A retry starts a fresh request.
7. **Store.** The app writes the credential and, in its custody metadata, the
   pin, environment id, home path and channel, using the existing two-phase
   commit (`credential_vault_commit_pairing_internal`, then the
   `profiles.json` compare-and-swap).
8. **Record.** The host adds an activity entry, "Station app on this computer
   connected (channel, device name)". The device appears in the Devices list,
   where it can be revoked. Notify the user through the OS on every mint.
   Flag unfamiliar desktop enrollments in the app. Display fields supplied
   by a client are untrusted.

**User initiation.** The app starts step 4 only from a person's action:
**Use the Station already running on this computer**, **Add Station → On
this computer**, the install step of background setup, or **Reconnect**.
This keeps the mint explicit and single-use, as L10 requires. It is intent,
not a security boundary: the authority is the private file and proof in steps 4–6.

**Why this is not a standing secret.** A request nonce exists only while a
request is pending, for at most 60 seconds, for one use. Reading the home
when no request is pending yields nothing that mints. Compare
`local-grant.secret`, which mints for the whole life of a process and stays
on disk afterwards.

### What reaches the keychain, and how

The credential is created in the host process (step 6) and travels only
inside the pinned TLS connection to the app's Rust process, which writes it
to the keychain. It never touches the Station home (the host stores only
`credentialHash`), `process.env`, argv, logs or a file. The client nonce is the
only enrollment secret on disk, and it is useless after one attempt or 60
seconds. The app never sends the credential anywhere except the pinned TLS
listener.

### App-only (sidecar) mode

The app starts the host as its own child, as today. The readiness line the
child already writes on its stdout pipe (`readiness-handshake.ts`) gains
`tlsPort` and the pin. The pipe is an inherited handle that only the app
holds, so this is alternative (a) used where it fits. The app checks that
the pin matches `host-identity.crt`, then enrolls once through the same
protocol if it has no credential for this home. After that, the sidecar's
startup proof becomes the TLS handshake itself: a child that cannot present
the pinned key is not ready. `local-grant-startup-proof` goes away.

## Alternatives compared

### (a) Install-time credential over an inherited pipe

The app runs the host's own one-shot `provision` command as a child, before
the service exists, and reads the credential from the child's stdout.

- **For:** no network and no listener to verify; the app launched the exact
  binary it verified under D4.
- **Against:** a second mint path beside the one L10 needs, against the
  decision's "one path". It writes pairing state while no host runs, which
  races the supervisor's home-writer lease and `claimHostOwner`. It covers
  only L9, so the L10 path still needs everything in the recommendation. Its
  authority is still "can run Station code with this home", which any
  same-user process has.
- **Outcome:** rejected as the provisioning path. Adopted for the sidecar's
  pin handoff, where the pipe already exists.

### (b) A mint approved through a channel agents cannot drive

The person approves in an OS prompt or desktop-owned UI, and the approval
authorizes the mint.

- **For:** the right instinct: tie the mint to a human.
- **Against:** the host must be able to verify the approval, and the app is
  not yet authenticated to it. On Windows and Linux a same-user process can
  start the app and inject into it, or skip the app and call the host, so
  an app-side approval proves nothing to the host. An OS prompt run by the
  host would need a native helper in the host and a channel back to it. On
  Linux it needs a polkit action installed with root, which per-user and
  AppImage installs cannot do. Desktop UI can receive injected input on
  Windows and X11. An agent able to trigger a prompt can also phish the
  approval.
- **Outcome:** rejected as the security boundary. Kept as the intent step:
  only a person's action in the app starts enrollment.

### (c) OS peer-credential checks

The host serves the app on a Unix socket or named pipe and checks the
connecting process: `LOCAL_PEERTOKEN` and a code-signing requirement on
macOS, `SO_PEERCRED` on Linux, the pipe client's process on Windows. Or the
app checks the server's process the same way.

- **For:** on macOS, the signed, hardened app is a real identity. A host that
  checks the app's audit token against Kontour's team ID and bundle
  identifier knows the app is talking.
- **Against:**
  - The host is Node. It cannot read peer credentials, audit tokens or code
    signatures without a native addon or helper, and the process-supervisor
    record already notes that Node cannot identify a named pipe's server on
    Windows.
  - Checking the *host* is meaningless: it runs a Node binary with a script,
    and anyone can run that binary with another script.
  - On Linux, `SO_PEERCRED` gives a PID. Checking `/proc/<pid>/exe` is
    defeated by `LD_PRELOAD` or by tracing a child the attacker started. On
    Windows a same-user process can inject into the app it launched.
  - Even on macOS, an unconfined agent can read `environment.json`, so the
    check would not raise the boundary while Finding 3 stands.
- **Outcome:** rejected now. Recorded as future macOS hardening if the operator
  credential moves out of the home. The
  recommendation avoids named pipes entirely, so it does not depend on
  verifying a named pipe's server.

### (d) Harden or replace `local-grant.secret`

Hardening would keep the per-boot file but add a listener check before it is
sent, delete it at shutdown, and rate-limit every route.

- **Against hardening:** it remains a standing secret that mints for a whole
  process lifetime. L10 forbids that. The listener check still needs a host
  key, which is most of the recommendation anyway.
- **Outcome:** replace. Host enrollment takes over its uses, and the file and
  its five routes are retired in the
  [migration](#migration-local-grantsecret-station-open-and-the-sidecar).

### Others considered

- **Device proof alone.** It does not authenticate the listener or hide
  request bodies. Use it alongside TLS for privileged desktop operations.
- **The symmetric station proof (`environment.json` HMAC).** Sound, but the
  app would hold the operator credential, the strongest secret on the
  machine. The asymmetric pin gives the app nothing that could impersonate
  the host or act as the operator.

## The credential and its lifecycle

| Property | Value |
| --- | --- |
| Kind | An existing paired-device record in `DevicePairingService`, bearer verified by `credentialHash`. Authorization also checks the current home pin, transport and purpose. |
| Mint kind | `desktop-host` proves private home access over pinned TLS. It does not attest to a signed application. A separate `cli-host` cannot approve desktop consent. Browser links are single-use and never receive either kind. |
| Scope | `DEFAULT_GRANT_PAIRING_SCOPE`, as `local-grant` gives today. The app is the person's own operator UI. |
| Where accepted | Only a direct-loopback socket on the TLS listener. Refused on the plain listener, the UI proxy, Tailscale Serve and the relay. |
| Binding | Persist the home pin, device key and client id per record. Require proof of the existing key for replacement or explicit revocation. App identifier and channel are labels only. |
| Expiry | No absolute expiry, like other device bearers. A host-enrolled record unused for 90 days expires (owner decision, 2026-12-20). |
| Rotation | Requires the `pinnedLocalHost` setting. `POST /api/pairing/devices/self/rotate` on the pinned listener, authenticated by the current credential and a device proof. The [desktop](../../src-desktop/src/host_credential_rotation.rs) generates the new value and stores it as pending in the keychain before sending it. The host accepts the old value until the first use of the new one or for 5 minutes. The app then commits under the saved-Station lock, after confirming that the Station, credential and device are unchanged. A crash resends the same pending value, and the host treats the resend as a no-op. A record left by an earlier enrollment is discarded, never resent. The app rotates every 30 days under the same pin. A changed pin requires explicit re-enrollment. Rotation is not a mint, so it needs no person. |
| Revocation | From the Devices list (`DELETE /api/pairing/devices/:id`), or **Forget this Station** in the app, which revokes its own record over TLS and then deletes the keychain entries. |

### Lifecycle events

- **Keychain reset or a new user keychain.** The credential and pin are
  gone. `profiles.json` survives with the `clientInstanceId`. The app shows
  **Reconnect**. Revoke the old record before enrolling without its key.
- **App reinstalled.** If the app's data directory survived, as above. If
  not, a new enrollment creates a record. The old record stays in
  Devices with its last-used date until revoked or until idle expiry.
- **Switch to app-only and back (L3).** Same home, same identity key, same
  record. Nothing is re-minted. Only the supervisor changes.
- **Compromise or reset.** The operator replaces the host key with
  `station environment identity rotate` (built; agents have no counterpart).
  It revokes old-pin records, discards pending enrollments, ends
  connections, discards the leaf key and restarts the listener, and runs
  only for the identity its preview showed. A restore without the key
  creates a new identity. A backup that
  included it must be treated as a possible compromise. When the pin changes,
  the app refuses and says the Station's
  identity changed. **Reconnect** re-reads the pin from the home only after
  the person chooses it. It never re-pins on its own.
- **Service uninstalled.** The record stays usable for app-only mode on the
  same home. Removing Station and its data revokes it.
- **Several desktop installs or channels on one machine.** Channels use
  separate homes, ports and identity keys (the CLI already treats Stable and
  beta homes as separate). Each app install has its own `clientInstanceId`
  and record. The keychain reference id should include the channel
  (`desktop-host:<channel>:<uuid>`), so one channel's cleanup cannot match
  another's entries. Two copies of the same signed app share a keychain and
  data directory, so they share one record.
- **Several Station homes on one machine** (developer instances): one pin
  and one record per home. The registry entry and home path select which.
- **Older host that predates this protocol** (L10 with a service installed
  long ago): no `host-identity.crt` or `tlsPort`. The app refuses and offers
  an update. It never falls back to `local-grant`.
- **Unverified local-checkout host (L8).** Enrollment works the same way,
  because trust comes from the home, but the app keeps L8's label.

## Failure states

Each refusal is a state the app shows, with one remedy. None falls back to
trusting a listener, to `local-grant.secret`, or to plain HTTP.

| State | Cause | What the person sees | Remedy |
| --- | --- | --- | --- |
| `no-local-station` | No live registry owner for the home | "No Station is running on this computer." | Set up Station on this computer, or start it. |
| `ambiguous-owner` | More than one live owner | "More than one Station claims this home." | Open diagnostics; stop the extra one. |
| `owner-unverifiable` | PID alive but birth unknown or different | "Station's process could not be confirmed." | Restart Station. |
| `host-too-old` | No identity key or TLS port | "This Station is too old to connect safely." | Update Station; or use app-only mode. |
| `home-unsafe` | Identity or request path is a symlink, foreign-owned, has group or other bits, or has an untrusted DACL | "Station's files are not private to you." | Shows the path and the fix (`chmod 700`, or the Windows repair command). |
| `identity-mismatch` | TLS handshake does not chain to the pin | "Something other than your Station is answering on its port." | Retry after Station restarts. If it persists, show the listening process where the OS allows, and offer **Reconnect** only when the home's key itself changed. |
| `unreachable` | No TLS listener on the port | "Station is not responding." | Start or restart Station. |
| `enrollment-expired` | 60 seconds passed, or the challenge was already used | "The connection request expired." | Try again. |
| `enrollment-limited` | Rate or pending limit | "Too many connection requests. Wait a minute." | Waits, then offers retry. |
| `enrollment-refused` | Proof wrong | "Station refused this app." | Try again; check that the app and Station use the same home. |
| `credential-store-unavailable` | Keychain locked, Secret Service absent | "Your system's credential store is not available." | Unlock it, or install a Secret Service provider on Linux. No plaintext fallback. |
| `credential-revoked` | 401 from the TLS listener | "This app's access to Station was removed." | Reconnect. |
| `requires-approval` | macOS `SMAppService` status | "Allow Station in Login Items." | Open Login Items (`openSystemSettingsLoginItems`). |

## Per operating system

### macOS (13 and later, `SMAppService`)

- **Supervisor.** The app registers a LaunchAgent whose `BundleProgram` is
  the in-bundle launcher (L5). The launcher execs the verified host install
  and passes only non-secret settings. The host reads its identity key from
  the home after it starts.
- **Order of install (L9).** Verify the host (D4), claim the home
  (`claimHostOwner`), register, wait for the registry entry and a TLS
  handshake that chains to the key in the home, then enroll. If enrollment
  fails, the service stays installed and the app shows the failure state.
  The person can retry without reinstalling.
- **Keychain.** The bearer stays under the existing service name, with the
  pin in custody metadata. The access-control behavior of the items that
  `apple-native-keyring-store` creates (legacy keychain or data-protection
  keychain, and whether app updates keep access) must be confirmed on a
  signed build.
- **Same-user exposure.** Another same-user program can read a process's
  environment and arguments (`KERN_PROCARGS2`, as `ps eww` shows). This is
  why nothing secret goes there.
- **Agents.** Both Station Seatbelt network modes restrict Mach lookups.
  The [process test](../../src-server/security/confinement/__tests__/seatbelt.process.test.ts)
  checks the credential service and the data protection Keychain API on a
  direct network. It queries a random service without requesting any data
  or allowing prompts. This covers the wrapped process. Other engines,
  unconfined sessions and access control for signed builds still require
  independent verification.

### Windows (per-user Task Scheduler)

- **Supervisor.** `station service install`'s per-user task, unchanged.
- **Order of install (L9).** As on macOS, with the host's own
  `station service install` in place of `SMAppService` registration. The
  task's command line carries only non-secret settings.
- **No named pipes.** The design uses TCP loopback with TLS and inherited
  stdout pipes only, so it does not rely on identifying a named pipe's
  server.
- **No ACL from Node.** Node cannot set a DACL itself. The host already
  shells out to the `windows-path-trust` command to protect
  `local-grant.secret`'s directory before creating the file. The identity
  key and request directories inherit protected ACLs established at startup
  through the PowerShell trust helper. Verify the opened file handle on each
  read to prevent path swaps.
- **Port reuse.** If the host's socket lacks `SO_EXCLUSIVEADDRUSE`, a
  same-user process might bind the same port. With pinned TLS this can only
  deny service; it cannot capture anything. Whether libuv sets that option
  is NOT_VERIFIED.
- **Same-user exposure.** Credential Manager does not isolate applications,
  and same-integrity processes can read each other's memory. An unconfined
  agent can read the credential (Finding 3). Station has no Windows agent
  sandbox today.
- **Signing.** Nightly Windows builds are unsigned (ADR 0015 addendum), so
  real keychain custody on a signed Windows build cannot be shown until
  signing exists.

### Linux (`systemd --user`)

- **Supervisor.** `station service install`'s user unit, unchanged.
- **Order of install (L9).** As on macOS, with the host's own
  `station service install` in place of `SMAppService` registration. The
  unit file carries only non-secret settings; `systemctl --user show` would
  reveal anything placed in `Environment=`.
- **Credential store.** Secret Service through `zbus`. Minimal sessions,
  headless machines and some window managers have none, or have it locked,
  which is the `credential-store-unavailable` state.
- **Same-user exposure.** `/proc/<pid>/environ` and `/proc/<pid>/fd` are
  readable by the same user unless the process is non-dumpable. Marking the
  host non-dumpable (`PR_SET_DUMPABLE`) would block that, but Node cannot do
  it without native code. It is optional hardening, NOT_VERIFIED.
- **Agents.** bubblewrap hides the Station home and `XDG_RUNTIME_DIR`.
  It also masks filesystem sockets in the host and engine
  `DBUS_SESSION_BUS_ADDRESS` lists and refuses a launch if any advertised
  alternative cannot be masked. The shared network namespace still exposes
  unadvertised abstract sockets. Verify Secret Service isolation separately
  before enabling enrollment.
- **Distribution.** No Linux desktop artifact has been published (#1243), so
  every Linux claim is unexercised.

## Migration: `local-grant.secret`, `station open` and the sidecar

The [source inventory](../../scripts/local-grant-inventory.mjs) lists each
tracked production reader and mint-kind reference by path and migration
group. The verification policy gate rejects references in new files and
increases in matching lines per existing file. This is a textual check.
Review renamed helpers, constructed paths and same-count replacements too.

| Current use | Required replacement |
| --- | --- |
| Secret creation, Windows trust helper, shared route contracts and scope registry | Stop writing the secret. Reuse protected directories and handle checks. Retire all five exchanges below and their public scope entries. |
| `pairing/local-grant`, desktop self-provisioning and CLI self-heal | Pinned enrollment with separate desktop and CLI purposes. CLI profiles, setup, lazy start and core API use the CLI resolver. |
| `pairing/local-grant-eligibility` and the authenticated eligibility probe | Remove both. Check live custody and handle revocation on the pinned connection. |
| `pairing/local-grant-startup-proof`, sidecar, service state and desktop companion | Match the inherited readiness pin and the verified home anchor. Replace secret-file presence checks with verified ownership and identity. |
| `pairing/mint-ui-bootstrap`, `station open` (including `--print`), tray API docs and watcher's open-browser action | Keep one-use links. Mint through the pinned browser-purpose exchange. Never give a browser a host bearer. |
| `pairing/local-access`, tray polling, listing, approval and denial | Move every operation to pinned desktop requests with device proof. Record the actual decision maker. No legacy secret or CLI authority here. |
| Pairing service, environment security, request binding, verified identity, scope expansion, device inventory, decision authority and attention routes | Centralize the live record, pin, transport, proof and scope checks. Legacy provenance never authorizes a new grant. CLI scope cannot exceed its existing access. |
| Native consent, transactions, outside-agent consent, external MCP clients, plugin approvals and home roles | Require verified desktop authority for native decisions. Preserve additional person and scope checks. Keep unwired outside-host CLI and server proof paths disabled pending a separate replacement. |
| Native profile storage, types, consent broker, permission manager and plugin UI | Migrate display state and prompt for reconnect. Authorize only on the server. |
| Bench and seed scripts, mutation test tooling | Use isolated pinned enrollment and target the replacement authorization check. Keep redaction for historical logs and regenerate help. |

**Cutover.** Before enabling service connections, atomically revoke all
legacy `local-grant` records across desktop, CLI and outside clients, invalidate
derived sessions and pending approvals, and disable the five exchanges.
Reject legacy records on every request even if cleanup fails or a backup
restores one. Purge obsolete keychain references on next use. Require fresh
enrollment or ordinary pairing. Never relabel or silently upgrade a bearer.
An older client needs an update. Unrelated remote pairings keep their
existing scopes.

**Owner decision, 2026-12-20.** There is no compatibility window: an older
client must update at cutover. Cutover is never the default
and does not turn on background connections. As built, it is one explicit
step, `POST /api/pairing/local-host/cutover`. Only the operator credential
or the Station app with a device proof may take it, and only while the
pinned listener is serving. It writes `security/local-host-cutover.json`
before anything else changes. From then on:

- no secret is written and the five exchanges refuse;
- every `local-grant` credential is refused on every request, including
  one a restored registry brings back;
- every browser session minted at or before the cutover is refused, since
  nothing tells which exchange minted it, and unspent sign-in links are
  cleared;
- requests pending at the cutover are denied.

Turning the setting off does not undo it, and taking it again changes
nothing. A record that cannot be read counts as a cutover after every
session until the cutover is taken again. Live streams and sockets lose a
retired principal on their next recheck, whether or not the revocation
reached the registry. Restoring the whole `security` directory from before
the cutover restores the state before it; the record is not kept anywhere
else. Ordinary pairings, the operator credential and host-enrolled
credentials are unaffected.

The station proof for `environment offer` stays as it is; it is not a mint.

## Evidence plan for the implementing slices

Every item runs real code across a real process boundary. Helper tests do
not count, and the shell fixture's mock credential store
(`keyring_core::mock::Store`, `STATION_TAURI_E2E_MOCK_CREDENTIAL`) does not
count as keychain custody (#5618). Fault injection follows AGENTS.md: commit
a clean tree, inject, restore, and report all three outcomes.

| Slice | Acceptance item | Evidence |
| --- | --- | --- |
| **S0. Close today's gaps** (private advisories; not blocked by review) | — | Each fix lands with a test that reproduces the exposure and fails when the fix is reverted, per the advisories. |
| **S1. Host identity and TLS listener** | Service identity | Real `tls` server with a generated key; a Rust client pinned to it completes a handshake; the same client pinned to a different key fails before sending a byte. File checks run on POSIX, and on a Windows runner the DACL is read back. A log and diagnostics scan with a canary key finds nothing. |
| **S2. Host enrollment routes** | Agent cannot obtain or trigger the mint (Station channels) | Challenge single use, 60-second expiry, rate limit, simultaneous completion yields exactly one winner, reservation races, wrong proof consumes the request, no quota use or subprocess for missing files. Requests carrying an agent's Station Control token, the internal token, a cookie or forwarding headers are refused. A request through the UI proxy or the plain listener is refused. A `desktop-host` credential is refused on the plain listener. |
| **S3. Spawn-environment absence** | Credential absent from every agent and adapter child | One test per spawn site in the [inventory](#mechanisms-this-design-replaces-or-reuses): Claude, Codex, Muse, ACP engines and sign-in, OpenCode's serve pool, terminals in-process and supervisor-hosted, the vended bash tool, git, MCP through `MCPManager` and the Strands loader, plugin draft builds and workers. Each spawns the real child, which dumps its environment and argv. The server's environment and home hold canaries in place of the identity key, challenge and credential. Assert no canary appears. Trace child processes including sync variants, SDK spawns, PowerShell, forks, PTYs and worker threads at runtime. Inspect logs and telemetry for canaries including response bodies. |
| **S4. Confined agents** | Agent cannot obtain or trigger the mint (confined) | Run Claude under Seatbelt on macOS and bubblewrap on Linux with the default profile. Inside, attempt to read the challenge directory, the identity key, `environment.json` and the keychain or Secret Service, and to complete an enrollment. All fail. Repeat with Codex's sandbox. Test credential APIs, missing providers, explicit exceptions, revocation and refusal on unattended starts. Exercise terminal, project library, plugin and browser deputies. Block credential access through tools, flag Station-home terminal requests and include the TLS port in every listener exclusion. |
| **S5. Desktop client** | Impostor-listener refusal | Bind a real TLS listener with a different key, then a plain HTTP listener, on the recorded port. The app shows `identity-mismatch` or `unreachable`. The impostor records every byte received; assert it received no `Authorization` header, no request body and no proof. Exercise each profile-writing IPC, HTTP, a changed port, redirects, wrong anchor, wrong SAN, expired leaf, replayed leaf without its key and resumption after port reuse. Require zero authenticated bytes. Inject a pin failure and verify the test detects it. |
| **S6. L10 and Add Station** | Pre-installed service | A CLI-installed service on a home the app never saw: enrollment succeeds after the click, the Devices list shows the record, revoking it produces `credential-revoked`. Enrollment never starts without the action. |
| **S7. Keychain custody on signed builds** | Real custody per OS | macOS signed and notarized build: the item exists, `security find-generic-password` from Terminal prompts or is refused, an app update keeps access. Windows: requires a signed build, which does not exist yet; record NOT_VERIFIED until it does. Linux: a real GNOME or KDE session; the item exists in the collection and a locked collection gives `credential-store-unavailable`. |
| **S8. Retire `local-grant`** | `station open` outcome | `station open --print` works against the new host with pinning. Repeat the S5 matrix for the CLI and check old records and derived sessions are denied after cutover. The old routes are gone after the compatibility release. |

### Transport feasibility check

On 2026-12-14 an isolated macOS loopback test used Node 24.23.0 HTTPS
and a Rust client built with ureq 3.4.2 and rustls 0.23.42. Both accepted
a TLS 1.3 leaf signed by the sole configured P-256 CA with IP SAN
`127.0.0.1`. Each rejected the same subject signed by another key and a
trusted leaf for `127.0.0.2`. The server received two HTTP requests in the
valid case and zero in each refusal case. This tested library behavior only.
S5 and S8 still require production clients.

## NOT_VERIFIED

1. That `apple-native-keyring-store` creates items whose access control
   prompts other programs, which keychain (legacy or data protection) it
   uses, and that a signed app update keeps access.
2. That Windows Credential Manager and Secret Service give any same-user
   process access to the app's items on current releases (assumed, as the
   threat model's worst case).
3. That macOS `KERN_PROCARGS2` exposes another same-user process's
   environment on current releases.
4. That unconfined agents can read `<home>/security/environment.json` and
   `runtime/` on each OS (assumed; same-user file access).
5. Codex isolation beyond commands running under `station-workspace`.
   The [sandbox probe](../../src-server/providers/__tests__/codex-project-config.process.test.ts)
   covers synthetic Station files, a linked credential directory, a
   workspace alias and the selected engine credential. Verify each OS,
   read-only sessions, the engine process itself, tool servers and native
   credential services separately before enabling enrollment.
6. That a confined agent cannot reach Secret Service through any session bus.
7. End-to-end enforcement of the pin, redirect and resumption rules by
   the native broker and CLI, including every profile mutation.
8. Resolved: the host needs no certificate-generation library. See
   [What is built](#what-is-built).
9. That libuv sets `SO_EXCLUSIVEADDRUSE` on Windows listeners.
10. Two items about today's exposures, recorded in the private advisories.
11. That a LaunchAgent registered through `SMAppService` reads the home and
    serves TLS the same way a CLI-installed one does (inherits the decision
    record's NOT_VERIFIED list).
12. That no webview surface (plugin panes, previews, the staged reply
    listener) sends a credential to a loopback origin directly rather than
    through the native broker.
13. That an agent spawned by a background service inherits no macOS TCC
    permission that would let it drive the app's UI.
14. Everything on Linux desktop packages and signed Windows builds, which do
    not exist yet.

## Questions for the owner

1. **Findings 1 and 2.** Prioritise the fixes tracked in the private
   security advisories.
2. **Idle expiry.** Decided 2026-12-20: keep 90 days for `desktop-host`
   records.
3. **Certificate dependency.** Resolved: none is needed, because the host
   encodes its own certificates.
4. **Compatibility release.** Decided 2026-12-20: none. An older client
   updates at cutover; see [Migration](#migration-local-grantsecret-station-open-and-the-sidecar).
