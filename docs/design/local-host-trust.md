# How the desktop app trusts a local Station

> **Status: proposal (2026-12-08), awaiting independent security review on
> [#6019](https://github.com/kontourai/station/issues/6019).** It is not
> approved and changes no behavior. The decision it serves is the
> [desktop host lifecycle](https://github.com/kontourai/station/blob/docs/host-lifecycle-decision/docs/decisions/desktop-host-lifecycle.md)
> record (L9 and L10), proposed in
> [#6017](https://github.com/kontourai/station/pull/6017). Until review
> approves this design, background mode and **Use the Station already running
> on this computer** cannot connect the app.
>
> **Evidence.** Every claim about current behavior below comes from reading
> source at `origin/main` a5ac952d5. None of it was exercised against a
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

Host enrollment replaces `local-grant.secret` rather than hardening it. Its
authority is fresh proof that the caller can read the owner-only Station
home. The proof is a single-use challenge that the host writes only for one
pending request, and that expires after 60 seconds. No standing secret mints
anything.

The design is honest about one limit that changes how #6019's acceptance can
be met. **An agent that Station runs without OS confinement is same-user code
execution.** It can already read the operator credential in
`<home>/security/environment.json`, and on Windows and Linux it can read the
OS credential store. No local protocol stops it on those platforms. The
design guarantees that Station never *hands* the credential or the mint to
an agent through any channel Station controls. It guarantees that confined
agents cannot reach either. For unconfined agents it promises only what the
existing [remote-access threat model](../security/remote-access-threat-model.md)
already accepts. See [Finding 3](#finding-3-unconfined-agents-are-inside-the-same-user-boundary).

## Contents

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
| Per-boot local grant | [`local-grant-file.ts`](../../src-server/security/local-grant-file.ts), routes in [`runtime-routes.ts`](../../src-server/runtime/routes/runtime-routes.ts) (`configureDevicePairingPublicRoutes`) | Writes 32 random bytes to `<home>/runtime/local-grant.secret` (0700/0600; a protected DACL on Windows, applied by an external trust command). Any direct-loopback caller presenting it can mint a durable paired-device bearer (`pairing/local-grant`, 5 per minute), mint a single-use browser sign-in token (`pairing/ui-bootstrap-mint`), test a bearer (`local-grant-eligibility`) or prove startup (`local-grant-startup-proof`). The route comment says it "deliberately adds nothing against a same-user malicious process". |
| `station open` | [`local-browser.ts`](../../packages/cli/src/commands/local-browser.ts) | Picks the one live registry entry, reads the secret with a plain `readFileSync`, POSTs it to `http://127.0.0.1:<port>`. It checks nothing about the listener first. |
| Desktop self-provisioning | `station_local_self_provision` and `read_local_grant_secret` in [`lib.rs`](../../src-desktop/src/lib.rs) | Reads the secret with owner, mode and symlink checks (`service_state::read_owner_only_file`), checks local bookkeeping (supervisor status, port, instance id), then POSTs to `pairing/local-grant` and stores the bearer in the keychain. |
| Sidecar startup proof | `prove_bundled_startup_identity` in `lib.rs` | Sends the local-grant secret, instance id and boot id to `local-grant-startup-proof` and accepts `{"ready":true}`. The secret goes first, so a listener that does not know it still receives it. |
| Station proof (CLI) | `verifyLocalOfferHost` in [`environment.ts`](../../packages/cli/src/commands/environment.ts) | The CLI challenges the listener with a nonce. The listener answers with an HMAC keyed by the operator credential in `<home>/security/environment.json`. This is attempt 4's sound construction, keyed by a file instead of the environment. |
| Spawn scrubbing | [`child-process-environment.ts`](../../src-server/utils/child-process-environment.ts), backstop in `spawnOwnedChild` | A deny-list that removes `STATION_INTERNAL_API_TOKEN`, `STATION_UI_BOOTSTRAP_TOKEN` and supervisor markers. Everything else in `process.env` is inherited. |
| Keychain | `keyring-core` with the Apple, Windows and Secret Service stores; names in [`native_secure_entry.rs`](../../src-desktop/src/native_secure_entry.rs) | Bearers live under service `io.kontourai.station`, account `profile:station-bearer:<reference>`, shared by every channel. Custody metadata and proof keys use channel-scoped accounts. There is no plaintext fallback. |
| Native broker | `lib.rs` native HTTP broker, [`authenticatedTransport.ts`](../../src-ui/src/platform/native/authenticatedTransport.ts) | The webview loads bundled `dist-ui`. Its API traffic goes through Rust (`ureq` with `rustls`), which adds `Authorization: Bearer` from the keychain. |
| OS confinement | [`confinement-provider.ts`](../../src-server/security/confinement/confinement-provider.ts), `seatbelt.ts`, `bubblewrap.ts` | Only a `workspace` start that will run with no approvals requires an OS profile. Every other start resolves to `host`, which means no OS sandbox. Seatbelt and bubblewrap apply to Claude and hide the Station root and home and the user's keychains. |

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

**Changes what #6019's acceptance can promise; needs an owner decision.**

Most agent starts run with no OS sandbox (`requiredConfinementLevel` returns
`host` unless a `workspace` start runs without approvals). An unconfined
agent runs as the user. Engine approval prompts may stop a particular
command, but they are not an OS boundary. Such an agent can:

- read `<home>/security/environment.json`, which holds the operator
  credential the CLI uses (`openLocalOperatorChannel`). That credential is
  stronger than anything this design mints;
- read `local-grant.secret` today, and any challenge file this design writes;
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

The owner can choose any of these, and the design works with each:

1. Accept the boundary as the threat model already does (this design's
   default).
2. Make OS confinement the default for agent starts, so the strong guarantee
   covers ordinary use.
3. Move the operator credential and host-identity private key out of the
   Station home into storage that agents cannot read. This needs a native
   component in the host on macOS, and has no general answer on Windows or
   Linux (see [alternative (c)](#c-os-peer-credential-checks)).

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
| **Another local OS user** | In scope | The OS separates users. Station must not undo that through loopback. | Owner-only Station home (mode checks on POSIX, DACL checks on Windows); pinned TLS; mint authority needs a home read. |
| **Agent subprocess Station starts, through Station's channels**: environment, argv, inherited handles, files Station writes into a workspace or temp directory, logs, transcripts, tool results, Station Control and MCP tools, HTTP with the agent's own token | In scope on every OS | Attempt 4 failed here. Station controls every one of these channels. | Nothing secret enters the server environment or argv; enrollment routes refuse any request carrying a Station credential or internal header; nothing is logged; canary tests at every spawn site. |
| **Agent under OS confinement** (Seatbelt, bubblewrap, Codex's sandbox) | In scope where the profile applies | The profile is an OS boundary Station sets. | The profile hides the Station home and the credential store. Each profile must be tested to deny the challenge directory, the identity key and the credential store. Codex's profile is not yet shown to hide the Station home (see NOT_VERIFIED). |
| **Unconfined agent, or any other same-user program, that deliberately attacks Station** | Out of scope, as already accepted | It can read and rewrite the Station home, replace the service definition, read the credential store on Windows and Linux, inject into same-user processes on Windows, ptrace descendants on Linux, and send input to windows on Windows and X11. Station cannot defend a same-user boundary the OS does not draw. | Defense in depth only: no standing mint secret, so the trivial path (`cat local-grant.secret`) is gone; a mint leaves a visible Devices entry; on macOS the keychain item's access control prompts other programs. |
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
             ├─ security/host-identity.pub     (public, 0600)
             └─ runtime/host-enrollment/<id>   (one challenge, 60 s, single use)

  Desktop app (Rust)                               Station host (Node)
  ──────────────────                               ───────────────────
  1 resolve home, read registry (hint only)
  2 read host-identity.pub (owner-only reader)
  3 TLS to 127.0.0.1:<tlsPort>  ───────────────►  presents leaf cert signed by
    verify chain to pinned key ◄───────────────   host identity key
  4 POST enrollment request     ───────────────►  pending request, writes
                                                  challenge file, returns id
  5 read challenge (owner-only)
  6 POST proof                  ───────────────►  verify once, delete challenge,
                                ◄───────────────  mint desktop-host credential
  7 keychain: credential + pin
```

### The host identity key

- The host generates a P-256 key pair the first time it starts with a home
  that has none. P-256 matches the existing native proof keys (`ring` in the
  app, `node:crypto` in the host). The private key goes to
  `<home>/security/host-identity.key`, created with `O_EXCL`, 0600 in a 0700
  directory. On Windows the directory gets the protected current-user DACL
  before the file exists, using the same `windows-path-trust` command and
  ordering as `writeLocalGrantSecretFile` (#2805). The public key goes to
  `host-identity.pub` beside it.
- The key belongs to the **home**, not to a process or a supervisor. App-only
  and background modes share it, so switching modes (L3) does not change the
  identity or invalidate the app's pin.
- It never appears in `process.env`, argv, logs, diagnostics bundles,
  `station service status` output or any HTTP response other than the TLS
  handshake. The host loads it into module-private state and gives nothing
  that derives from it to any child.
- The **pin** is the SHA-256 of the public key's SubjectPublicKeyInfo.

### The TLS listener

- The host adds a loopback-only TLS listener for native clients, bound to
  `127.0.0.1`, owned by the supervisor's listener custody like the existing
  listener. The registry entry records its port (`tlsPort`) beside `port`
  and `uiPort`. The registry is a hint: a wrong port fails the handshake.
- Its certificate is a short-lived leaf with an IP SAN of `127.0.0.1`,
  generated at each boot and signed by the host identity key. The app trusts
  exactly one anchor, the pinned key. It ignores system roots and names.
  Signing a leaf, rather than serving the key as a self-signed end-entity
  certificate, avoids `webpki`'s refusal to use a trust anchor as an
  end-entity certificate (NOT_VERIFIED for the pinned `rustls` version).
- The plain HTTP listener stays for browsers and the CLI. A `desktop-host`
  credential is **refused on it** and on any forwarded path (UI proxy,
  Tailscale Serve, relay). It is accepted only on a direct-loopback socket of
  the TLS listener. A copied credential therefore cannot be used from off the
  machine.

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
2. **Pin.** The app reads `host-identity.pub` with
   `service_state::read_owner_only_file`, which refuses symlinks, foreign
   owners, group or other bits on POSIX and an untrusted DACL on Windows. A
   missing key means the host is too old (see [Failure states](#failure-states)).
3. **Connect.** TLS to `127.0.0.1:<tlsPort>` with the pinned anchor. On
   failure the app stops and sends nothing.
4. **Request.** `POST /.well-known/station/v1/host-enrollment/requests` with
   `{clientInstanceId, deviceName, appIdentifier, channel, appVersion}`. The
   body holds no secret. The host:
   - refuses anything that did not arrive directly on the TLS listener's
     loopback socket, and anything carrying `Authorization`, a cookie, the
     internal API token header, a Station Control caller token or forwarding
     headers. A request made with an agent's own credentials is refused, not
     upgraded;
   - allows at most one pending request per `clientInstanceId`, three in
     total, five per minute;
   - generates a 32-byte challenge and writes it to
     `<home>/runtime/host-enrollment/<requestId>` (0700 directory, 0600
     file, `O_EXCL`, protected DACL on Windows, created before the bytes are
     written);
   - returns `{requestId, expiresAt}` only. The challenge never travels over
     the network.
5. **Prove.** The app reads the challenge file with the owner-only reader and
   computes `proof = HMAC-SHA256(challenge, "station-host-enrollment/v1" ‖
   requestId ‖ clientInstanceId ‖ environmentId ‖ pin)`. Where both TLS
   stacks expose it, the TLS exporter value is included as channel binding
   (NOT_VERIFIED for `ureq`).
6. **Mint.** `POST .../requests/<requestId>/complete` with `{proof}` on the
   same pinned connection. The host deletes the challenge file before it
   compares, so a second attempt always fails. It compares in constant time,
   then mints through `DevicePairingService` with `mintKind: 'desktop-host'`,
   `locality: 'home-possession'`, and same-client replacement keyed by
   `clientInstanceId`. It returns `{environmentId, device, credential}`.
   Expired requests and their files are removed by a sweep and at startup.
7. **Store.** The app writes the credential and, in its custody metadata, the
   pin, environment id, home path and channel, using the existing two-phase
   commit (`credential_vault_commit_pairing_internal`, then the
   `profiles.json` compare-and-swap).
8. **Record.** The host adds an activity entry, "Station app on this computer
   connected (channel, device name)". The device appears in the Devices list,
   where it can be revoked.

**User initiation.** The app starts step 4 only from a person's action:
**Use the Station already running on this computer**, **Add Station → On
this computer**, the install step of background setup, or **Reconnect**.
This keeps the mint explicit and single-use, as L10 requires. It is intent,
not a security boundary: the authority is the home read in step 5.

**Why this is not a standing secret.** A challenge exists only while a
request is pending, for at most 60 seconds, for one use. Reading the home
when no request is pending yields nothing that mints. Compare
`local-grant.secret`, which mints for the whole life of a process and stays
on disk afterwards.

### What reaches the keychain, and how

The credential is created in the host process (step 6) and travels only
inside the pinned TLS connection to the app's Rust process, which writes it
to the keychain. It never touches the Station home (the host stores only
`credentialHash`), `process.env`, argv, logs or a file. The challenge is the
only enrollment secret on disk, and it is useless after one attempt or 60
seconds. The app never sends the credential anywhere except the pinned TLS
listener.

### App-only (sidecar) mode

The app starts the host as its own child, as today. The readiness line the
child already writes on its stdout pipe (`readiness-handshake.ts`) gains
`tlsPort` and the pin. The pipe is an inherited handle that only the app
holds, so this is alternative (a) used where it fits. The app checks that
the pin matches `host-identity.pub`, then enrolls once through the same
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
- **Outcome:** rejected now. Recorded as future macOS hardening if the owner
  moves the operator credential out of the home (Finding 3, option 3). The
  recommendation avoids named pipes entirely, so it does not depend on
  verifying a named pipe's server.

### (d) Harden or replace `local-grant.secret`

Hardening would keep the per-boot file but add a listener check before it is
sent, delete it at shutdown, and rate-limit every route.

- **Against hardening:** it remains a standing secret that mints for a whole
  process lifetime. L10 forbids that. The listener check still needs a host
  key, which is most of the recommendation anyway.
- **Outcome:** replace. Host enrollment takes over its uses, and the file and
  its four routes are retired in the
  [migration](#migration-local-grantsecret-station-open-and-the-sidecar).

### Others considered

- **Proof-of-possession on every request instead of TLS.** Reusing the native
  device-proof JWS machinery would make a captured request useless
  elsewhere, but it does not hide request bodies, does not authenticate
  responses, and a non-exportable key is still usable in place by same-user
  code. It can be added later as a second factor on `desktop-host`
  credentials.
- **The symmetric station proof (`environment.json` HMAC).** Sound, but the
  app would hold the operator credential, the strongest secret on the
  machine. The asymmetric pin gives the app nothing that could impersonate
  the host or act as the operator.

## The credential and its lifecycle

| Property | Value |
| --- | --- |
| Kind | An existing paired-device record in `DevicePairingService`, bearer verified by `credentialHash`. Nothing new in the authorization model. |
| Mint kind | New `desktop-host`. Today's native consent broker requires `local-grant` (`runtime-request-security.ts`). It must accept `desktop-host` instead, because both prove home possession from a native process that no browser JavaScript can reach. |
| Scope | `DEFAULT_GRANT_PAIRING_SCOPE`, as `local-grant` gives today. The app is the person's own operator UI. |
| Where accepted | Only a direct-loopback socket on the TLS listener. Refused on the plain listener, the UI proxy, Tailscale Serve and the relay. |
| Binding | `clientInstanceId` (persisted in `profiles.json`), app identifier, channel, the pin. A new enrollment for the same `clientInstanceId` revokes the old record (`same-client-replacement`). |
| Expiry | No absolute expiry, like other device bearers. Proposed: a `desktop-host` record unused for 90 days expires (owner question). |
| Rotation | Proposed new route `POST /api/pairing/devices/self/rotate`, authenticated by the current credential over TLS. The app writes the new value as pending in the keychain, the host accepts the old value until the first use of the new one or for 5 minutes, then the app commits. The app rotates every 30 days and after any pin change. Rotation is not a mint, so it needs no person. |
| Revocation | From the Devices list (`DELETE /api/pairing/devices/:id`), or **Forget this Station** in the app, which revokes its own record over TLS and then deletes the keychain entries. |

### Lifecycle events

- **Keychain reset or a new user keychain.** The credential and pin are
  gone. `profiles.json` survives with the `clientInstanceId`. The app shows
  **Reconnect** and enrolls again, which replaces the old record.
- **App reinstalled.** If the app's data directory survived, as above. If
  not, a new `clientInstanceId` mints a new record. The old record stays in
  Devices with its last-used date until revoked or until idle expiry.
- **Switch to app-only and back (L3).** Same home, same identity key, same
  record. Nothing is re-minted. Only the supervisor changes.
- **Host identity reset, home restored from a backup, or home moved.** The
  pin differs from the keychain's. The app refuses and says the Station's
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
  long ago): no `host-identity.pub` or `tlsPort`. The app refuses and offers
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
| `home-unsafe` | Identity or challenge path is a symlink, foreign-owned, has group or other bits, or has an untrusted DACL | "Station's files are not private to you." | Shows the path and the fix (`chmod 700`, or the Windows repair command). |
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
- **Agents.** Seatbelt hides the Station home and `~/Library/Keychains`, so a
  confined Claude cannot read the challenge, the identity key or the
  credential. Other engines are unconfined by default (Finding 3).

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
  key and challenge files reuse that exact path and ordering. The app
  already checks DACLs when it reads (`windows_path_trust::verify` inside
  `read_owner_only_file`). So the files are protected and checked without
  Node setting an ACL directly.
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
- **Agents.** bubblewrap hides the Station home. Whether the profile also
  hides the session bus, which would block Secret Service reads, is
  NOT_VERIFIED and must be tested.
- **Distribution.** No Linux desktop artifact has been published (#1243), so
  every Linux claim is unexercised.

## Migration: `local-grant.secret`, `station open` and the sidecar

The outcome for each current use:

| Use | Outcome |
| --- | --- |
| Desktop self-provisioning (`station_local_self_provision`) | Replaced by host enrollment. |
| Eligibility probe | Removed. A 401 on the TLS listener tells the app the credential is dead. |
| Sidecar startup proof | Replaced by the pinned TLS handshake and the pin on the readiness pipe. |
| `station open` and `station open --print` | Keep the single-use browser sign-in link. The CLI checks the listener by pinning `host-identity.pub` over TLS (Node's `checkServerIdentity`), then gets the link through an enrollment-style challenge: request, read the challenge from the home, prove. The link stays single-use. |
| CLI self-heal credential resolver (`local-self-auth.ts`) | Same as `station open`, minting a CLI paired-device credential. |
| `local-grant.secret` and its four routes | Removed once the app and CLI no longer call them. A host keeps accepting the old routes for one release so older apps keep working, behind the interim fixes in Finding 1. |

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
| **S2. Host enrollment routes** | Agent cannot obtain or trigger the mint (Station channels) | Challenge single use, 60-second expiry, rate limit, deletion before compare. Requests carrying an agent's Station Control token, the internal token, a cookie or forwarding headers are refused. A request through the UI proxy or the plain listener is refused. A `desktop-host` credential is refused on the plain listener. |
| **S3. Spawn-environment absence** | Credential absent from every agent and adapter child | One test per spawn site in the [inventory](#mechanisms-this-design-replaces-or-reuses): Claude, Codex, Muse, ACP engines and sign-in, OpenCode's serve pool, terminals in-process and supervisor-hosted, the vended bash tool, git, MCP through `MCPManager` and the Strands loader, plugin draft builds and workers. Each spawns the real child, which dumps its environment and argv. The server's environment and home hold canaries in place of the identity key, challenge and credential. Assert no canary appears. A spawn site with no test fails a coverage check over `spawn`, `execFile` and `spawnChildWorkload` callers. |
| **S4. Confined agents** | Agent cannot obtain or trigger the mint (confined) | Run Claude under Seatbelt on macOS and bubblewrap on Linux with the default profile. Inside, attempt to read the challenge directory, the identity key, `environment.json` and the keychain or Secret Service, and to complete an enrollment. All fail. Repeat with Codex's sandbox. Unconfined engines are listed as the accepted boundary, not tested as protected. |
| **S5. Desktop client** | Impostor-listener refusal | Bind a real TLS listener with a different key, then a plain HTTP listener, on the recorded port. The app shows `identity-mismatch` or `unreachable`. The impostor records every byte received; assert it received no `Authorization` header, no request body and no proof. Inject: disable pinning; the test must fail. |
| **S6. L10 and Add Station** | Pre-installed service | A CLI-installed service on a home the app never saw: enrollment succeeds after the click, the Devices list shows the record, revoking it produces `credential-revoked`. Enrollment never starts without the action. |
| **S7. Keychain custody on signed builds** | Real custody per OS | macOS signed and notarized build: the item exists, `security find-generic-password` from Terminal prompts or is refused, an app update keeps access. Windows: requires a signed build, which does not exist yet; record NOT_VERIFIED until it does. Linux: a real GNOME or KDE session; the item exists in the collection and a locked collection gives `credential-store-unavailable`. |
| **S8. Retire `local-grant`** | `station open` outcome | `station open --print` works against the new host with pinning. An impostor test like S5 for the CLI. The old routes are gone after the compatibility release. |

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
5. Codex's sandbox read scope: its profile denies `.codex` and `.claude` but
   nothing found denies the Station home.
6. That the bubblewrap profile hides the D-Bus session bus.
7. That `rustls` at the pinned version accepts a leaf signed by a pinned
   anchor with an IP SAN, and that `ureq` 3 exposes a custom root store and
   the TLS exporter.
8. Which certificate-generation library the host can use, and its
   dependency approval.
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

1. **Finding 3.** Accept that the agent guarantee covers confined agents and
   Station's own channels only, or make confinement the default, or fund
   moving the operator credential out of the home.
2. **Findings 1 and 2.** Prioritise the fixes tracked in the private
   security advisories.
3. **Idle expiry** of 90 days for `desktop-host` records.
4. **Certificate dependency** in the host for the TLS listener.
5. **Compatibility release** length for the old `local-grant` routes.
