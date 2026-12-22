# Deployment authentication adapters

An operator can supply Station's account authentication through the public
`@kontourai/station-contracts/deployment-authentication` contract. The adapter
is trusted server code selected at process startup. Project plugins and HTTP
requests cannot register an authentication authority. The built-in local
account provider can also be turned on from Settings; see
[Turn it on from Settings](#turn-it-on-from-settings) for why that does not
weaken this rule.

This interface supplies account login operations and a verified person. Device
grants, Project membership, private Session access and execution offers remain
independent. An account cookie alone cannot load the personal Project catalog.
Built-in username/password accounts and manually shared invitation links work
without a mail service. The implemented administration and membership boundaries
are described below and in [Project rooms #488](https://github.com/kontourai/station/issues/488).
Independent-person acceptance is tracked separately in [#497](https://github.com/kontourai/station/issues/497).
Optional configured OIDC choices use the same local account/session owner (see below); the official hosted identity service is tracked in [#489](https://github.com/kontourai/station/issues/489).
Optional provider integration does not make hosted identity a core prerequisite.

The server provider may implement `isVerifiedSessionCurrent(session)`, a synchronous
live witness for a previously verified session. It must re-read session existence, exact
subject and timestamps, expiry and account policy, and reject pending enrollment. It
does not authenticate a caller-supplied session ID and is not part of the public
descriptor. The local-account provider implements it; adapters without it fail closed at
synchronous authority seams. `captureCurrentSession` pins the verified identity and
transport. For a proof-admitted application or native continuation, the application-session
owner also re-reads the exact stored grant, Device and alias or trusted native target.
The provider witness receives the original provider session, before the continuation
clips its projected expiry. Revoking either grant or provider session invalidates the
witness; missing provider currentness or trusted native facts fail closed. Capturing or
checking a witness does not consume another request proof.

Task relationship routes compose current transport authority with a live local-account
session or supported account-bound Device standing witness. Account members may read
only individually shared Task incarnations in a currently readable Project; a shared
parent does not reveal private children or their count. Work chats additionally require
current canonical Conversation lineage and reader access. Ordinary account membership
does not authorize relationship mutations. Linking neither publishes a Task or private
conversation nor grants execution.

Personal Task-room access is a separate, bounded account-bound Device surface.
Current membership and the exact Task share admit room reads, presence and,
with `discuss`, messages. `edit` admits planning, but the account-bound gate
does not admit document batch settlement or personal agent requests.
The [Shared Task agents preview](../reference/api.md#shared-task-agent-requests)
separately requires a direct local sign-in, permission to participate on that
browser and current execute access on the published Task. With **Task review**
enabled too, eligible Contributors can [review an answer and send selected
comments](agent-configuration.md#comment-on-a-shared-answer) to its original
Agent. Posting a note alone keeps it in the discussion. Accepting an answer
also requires Project approve permission. A membership
change invalidates the captured room admission and wakes the stream to recheck;
the idle recheck remains as a fallback. See the
[Task room API](../reference/api.md#account-bound-task-room-access) for the
exact leaves and independent Device-scope requirements. The browser invitation
entry uses room discovery to determine whether to show a reply box.

### Let a guest show who is here

On a personal Station, enable **Settings → Advanced → Feature previews →
Shared Task presence**. Guests already reading a Task can reopen it to check
availability. The [presence endpoint](../reference/api.md#shared-task-presence)
requires direct sign-in and a matching approved browser. The account provider
must support current session checks and session references. A personal token
or an application continuation cannot substitute for that sign-in.

| To | What you need | What to do |
| --- | --- | --- |
| See other guests | Project **View** and an approved browser, even read-only | Open **Here now** when someone is visible. You can stay hidden. |
| Show your label | Also **Participate in shared Projects** on this browser | Open **Show me here** or **Here now**. Check the label next to **You** and confirm **Show me here**. |
| Show when you type | Also permission to reply (Commenter or higher) | Check **Show when I’m typing** before confirming, or open **Visible here** or **Here now** to change it later. |

Typing starts off each visit. Others can see **Participant 123 is typing…**
while you edit a reply. They never see the draft. Uncheck the box to keep
your label visible without sharing typing.

**Hide me** ends this visit. Hiding the tab or going offline stops renewals.
A disconnected visit can remain visible for up to 30 seconds. Reopening
starts hidden. Turning the preview off clears visits and leaves the Task shared.

This preview is separate from the Task workspace's **Task collaboration**
display setting. Neither choice changes Project roles or Device grants.

## Enable local accounts without email

Choose this built-in configuration instead of an authentication module:

```sh
export STATION_PROJECT_SHARING=1
export STATION_LOCAL_ACCOUNTS=1
export STATION_AUTHENTICATION_ORIGIN=https://station.example.com
export ALLOWED_ORIGINS=https://station.example.com
```

Leave `STATION_AUTHENTICATION_MODULE` unset. HTTP loopback origins are supported
for local development. This configuration does not provision public reachability
or TLS. Solo local operation still requires neither accounts nor a provider when
these opt-ins are absent.

### Turn it on from Settings

Without these variables, the Station operator can turn the same configuration
on in **Settings → Advanced → System → Project sharing with local accounts**
([#4305](https://github.com/kontourai/station/issues/4305)). The control is a
Feature Preview. When accounts are off, select **Show setup** under
**Accounts and sign-in**. This enables **Project sharing setting**
(`project-sharing-setting`), also available in **Settings → Advanced →
Feature previews**. Select a sign-in address and choose **Review change**,
then **Open review** to confirm the restart separately. While the preview is off
the route refuses with `feature_preview_disabled`, but a saved choice stays in
force, so turning the preview off never signs invited people out.

- **Who and confirmation.** The operator can request a change with an operator
  credential or a home-possession Device. A paired Device with `access:manage`
  alone or a Project administrator cannot request one. App-origin scripts
  with the host browser session can request a review but cannot decide it. Open the
  separate confirmation page and approve the displayed choice. On the same
  machine, the browser's transaction-bound consent session permits that review;
  the page's one-use nonce and origin keep app-origin scripts from deciding it.
  The listener and browser must be able to use the consent session on its host.
  This is not a passkey or proof that a person is present: a local script with
  the operator credential can automate the review and decision. A device-bound
  operator passkey session is not accepted by this setting yet.
- **Sign-in address.** You choose the public origin from addresses this Station
  knows serves the UI: its UI listener, Tailscale Serve mappings to that
  listener, and allowed origins witnessed at the UI proxy. The API listener is
  not offered. The sharing picker requires HTTPS and excludes loopback and
  wildcard listener addresses. The API must admit the browser origin, either a configured
  origin, or this Station's own Tailscale Serve origin (its MagicDNS name,
  every handler proxying to Station, Funnel off), which needs no
  `ALLOWED_ORIGINS` entry. For any other proxy address, add it to
  `ALLOWED_ORIGINS` and open Settings through that UI ingress. This is
  configuration and ingress evidence, not proof another device can reach it.
  An existing local-only configuration can still be turned off or changed.
- **Applying.** Confirmation stages the change in
  `<STATION_HOME>/config/account-sharing.json` and asks the
  [process supervisor](../design/process-supervisor.md) to hand off to a new
  generation. A staged choice is not eligible for boot until the handoff
  starts draining. Open requests drain and clients reconnect. A Station started
  without the supervisor (`STATION_DIRECT_LAUNCH=1`, `--watch`, the desktop
  sidecar) refuses the change instead of applying half of it.
- **Rollback.** The new generation marks the change as attempted before it uses
  it, and commits it only after it starts. If the change fails to load (for
  example, an account store whose authority secret is missing), Station starts
  with sharing off and records why. If the generation dies before committing,
  the next start discards the change and uses the previous one. A refused or
  unanswered restart attempts to withdraw the unarmed change. If withdrawal
  cannot be confirmed, the pending state remains visible; an unarmed choice is
  never adopted. A published arm whose directory sync fails has an uncertain
  durability outcome, so check the setting after restart.
- **File custody.** On POSIX, the `config` directory and the setting file must
  be owned by the current user and private; symlinks, hard-linked files and
  special files are refused. Existing nonprivate directories need operator
  permission repair. Windows does not enforce POSIX ownership or mode bits,
  and skips directory fsync; the same symlink and regular-file checks apply.
- **Precedence.** If any of `STATION_PROJECT_SHARING`, `STATION_LOCAL_ACCOUNTS`,
  `STATION_AUTHENTICATION_MODULE`, `STATION_AUTHENTICATION_ORIGIN`,
  `STATION_AUTHENTICATION_BROWSER_ORIGINS`, `STATION_LOCAL_ACCOUNT_OIDC_FILE` or
  `STATION_HOSTED_TENANT_REGISTRY_FILE` is set, even to `0`, the deployment
  decides. Startup ignores the stored setting, and Settings shows it as **Set
  by the deployment** with no control. Optional OIDC choices remain
  environment-only.
- **Turning it off.** Station restarts without Project membership or the
  account provider. The account store, its authority secret and Project
  membership records stay in the Station home. While it is off nobody can sign
  in, account sessions are not recognized, and account-tied personal access
  tokens are refused. Project sharing controls and invitations are
  unavailable. Turning it on again with the same Station home restores accounts,
  memberships and unexpired sessions, as an ordinary restart does. To end
  sessions for good, use **Sign out all sessions** for each account before
  turning it off.

Why the built-in provider may be chosen from Settings when a module may not:
the rule that HTTP requests cannot register an authentication authority is
about code. A module is arbitrary JavaScript that Station imports and trusts
with the account store, so only process configuration chosen by whoever runs
the process may name one. The built-in provider is code that already ships in
Station. The setting chooses only whether it runs and which already-admitted
origin it uses. It can name no module, path or secret, and the stored shape has
no field for one. Only the operator, who already controls the Station home
and its credentials, can change it.

The operator enables sharing in a Project's **People and access** section,
on the host, from one of their own devices with owner-device standing, or from
an eligible paired browser signed in with an operator passkey,
which confirms each enable with the passkey
([Turn on Project sharing from a paired browser](operator-passkeys.md#turn-on-project-sharing-from-a-paired-browser)).
Before sharing is on, an eligible caller sees **Sharing is off** and **Enable sharing**.
Other callers see an explanation without disclosure of the sharing state. The owner
chooses a role and creates a single-use invitation link. Share the link manually;
no email is sent. The default link may be accepted by any authenticated person
who possesses it, once, before its expiry. Cancel a pending link from that same
section.

| Invitation | How to join |
| --- | --- |
| Single-use link | Sign in or choose **Create an account**. A local username and password work without email. |
| **Require a verified email address** | Use an account whose provider verified the displayed address. On a username-based Station, available external sign-in choices appear first. Use **Other sign-in methods** for an existing password or passkey. A new local username or passkey cannot verify an email address, so this link skips local registration. |
| Signed in with a different address | Select **Sign out** and sign in with the invited account. The invitation stays open. |

Choose **Accept invitation** to join. The server checks the invitation and
verified contacts again. Signing in alone grants no membership. Browser
approval remains a separate step.

Local accounts use Better Auth's maintained
username/password and session implementation. Passwords never enter Project
records or SDK responses. Account subjects are opaque persisted IDs, qualified by
this Station's issuer. Better Auth's required internal email column uses a
reserved `.invalid` address; it is never emitted as contact or identity evidence.

**Settings → Advanced → System → Accounts and sign-in** lets an operator
disable sign-in, revoke account sessions or create a password-recovery link.
Confirm the person's identity before sharing that recovery link privately. The
link expires after 20 minutes and can reset the password once; reset revokes old
account sessions. These controls do not delete Project membership or device
grants. Disabling an account, or revoking its sessions, also stops every
personal access token made for it before then (#3586). A Project administrator does not inherit Station operator authority.

The authentication secret and account store live in private SQLite files beneath
this Station home's `authentication` directory. Restart preserves existing
account identity and unexpired cookies. Another Station identity or a missing
authority secret for an existing account store is refused. Preserve that whole
private directory under the Station home backup/recovery procedure.

### Member passkeys (Feature Preview)

Invited people can use passkeys instead of, or as well as, a password
([#4303](https://github.com/kontourai/station/issues/4303)). This is the
**Member passkeys** Station-wide Feature Preview, off by default: turn it on in
Settings → Feature previews. With it on:

- **Join with an unrestricted link.** Choose **Create an account**, enter a username and select
  **Passkey**. Station checks the invitation when the passkey request starts
  and again before it creates the account.
- **Sign in.** Choose **Passkey**. You can leave the username blank.
- **Manage.** Under **Passkeys**, choose **Add** or **Remove**. Adding
  one needs a sign-in from the last 15 minutes, so someone holding an old
  session cannot quietly add a credential. The same session must still be
  current when the credential is saved: signing out or revoking that session
  during the ceremony prevents the addition. Sign in again before retrying.
  Station refuses to remove a passkey-only account's last passkey.
- **Recover.** Open the operator's recovery link and choose **Passkey**
  beside **Update password**. The link is the same single-use, 20-minute token,
  so whichever path completes first uses it. Like a password reset, it ends the
  account's other sessions. Existing passkeys stay; the member can remove the
  lost one after signing in.

Every passkey must verify the person (PIN or biometric). Station uses Better
Auth's maintained passkey plugin for the WebAuthn ceremony and stores public
keys in the same private account store. The plugin's own routes are not
exposed; Station decides which account each ceremony may register to, and each
of the six passkey operations accepts exactly one kind of authority.

Passkeys follow the same account policy as passwords. A disabled account cannot
sign in with a passkey. Disabling an account, or signing it out everywhere, ends
sessions that started with a passkey, including the live-session checks Station
makes before committing a change. It also stops personal access tokens made
before then (#3586). Removing a passkey stops it from signing in but does not
sign out existing sessions; use **Revoke sessions** for that.

If an authentication transaction is active, account disable/enable and session
revocation return `503 account_operation_unavailable` without applying or queuing
the action. Retry after authentication finishes. Passkey removal and pending
Device enrollment promotion or cleanup likewise refuse or defer independent
writes while that transaction owns the account database. A successful retry
commits independently, so a failed registration cannot roll it back.

Member passkeys are not operator passkeys. They live in the account store, while
[operator passkeys](operator-passkeys.md) live in a separate registry. A member
passkey only ever creates an ordinary account session, which carries no operator
authority.

Turning the preview off withdraws the passkey options from the sign-in page and
refuses every passkey request with `feature_preview_disabled`. Stored passkeys
and sessions stay; a passkey-only member then needs a recovery link to set a
password. Native-app sign-in (relay enrollment) still uses username and
password.

#### The origin decides which passkeys work

WebAuthn binds every passkey to a relying-party ID. Station uses the hostname
of its configured sign-in origin as that ID and accepts passkey responses only
from that exact origin. For sharing enabled in Settings, this is the saved
public origin. Deployment-owned local accounts use
`STATION_AUTHENTICATION_ORIGIN` with `STATION_LOCAL_ACCOUNTS=1`; deployment
configuration takes precedence over the saved Settings choice.

- **Use the sign-in address.** Passkeys work only on pages served from
  the configured sign-in origin. Another address in `ALLOWED_ORIGINS` can use
  passwords but is refused with `passkey_origin_unsupported`. Browsers also
  refuse a bare IP address as a passkey origin; use a DNS name or `localhost`.
- **A new hostname orphans every member passkey.** Browsers and authenticators
  will not offer the old passkeys, and Station would refuse them. Before
  changing the hostname, make sure each passkey-only member can recover: issue
  recovery links after the change so they can enrol new passkeys, or ask them to
  set a password first. Account identities do not change, because the issuer
  does not depend on the URL.
- **A new scheme or port keeps the same relying-party ID.** Existing passkeys
  keep working at the new origin.
- **Stations that share a hostname share a relying-party ID.** A browser may
  offer one Station's passkeys on another. Station refuses any passkey it did
  not register, so this is only confusing, not a way in.

Private-file checks enforce ownership and modes on POSIX systems. The Windows
path checks file/directory shape and symlinks, but does not validate a private
Windows ACL. The operator must protect that directory and its backups with
appropriate OS access controls; Windows custody has not been qualified by
this audit. These files are not a generally encrypted database.

## Configure a deployment

Use Node.js 24 and an operator-owned JavaScript module with a named async
`createStationAuthenticationProvider(host)` export. Install its authentication
library and dependencies through the deployment's package owner. Keep secrets
in the operator's credential store or protected environment; never put them in
Project manifests, returned descriptors, source control or logs.

Set both process variables before starting this Station:

```sh
export STATION_AUTHENTICATION_MODULE=/srv/station-auth/provider.mjs
export STATION_AUTHENTICATION_ORIGIN=https://station.example.com
export ALLOWED_ORIGINS=https://station.example.com
```

The module path must be absolute and name a regular file. The public origin
must use HTTPS; HTTP is accepted only for loopback development. Preserve any
other origins the deployment already needs when configuring `ALLOWED_ORIGINS`.
These settings do not provision a tunnel, DNS, TLS or email delivery.

Omit both authentication variables for existing account-free local operation.
An incomplete or invalid configured adapter fails startup rather than silently
disabling authentication. Changes to the module or its configuration require a
controlled process restart.

The factory receives the exact Station identity, public origin, fixed
`/api/account-auth` base path and a private `authentication` directory within
this Station home. That directory rejects symlinks and, on POSIX systems,
requires operator ownership and private permissions. The adapter owns its
database migrations, secret rotation, backup compatibility and account/session
storage within that custody boundary. It must clean up a failed initialization
and implement idempotent resource closure.

## Public contract

`DeploymentAuthenticationProvider` extends a closed descriptive contract:

- `version` is `station.authentication/v1`.
- `issuer` is a stable, exact authority URI. Public URL changes must not
  silently change existing identities.
- `displayName` is presentation only.
- `sessionCookies` names one to four account cookies. Use names unique to this
  Station authority, including when several Stations share a hostname. Existing
  The `station-device` and `__Host-station-device` names and their hyphenated
  namespaces are reserved. Multiple presented account cookies
  are a conflict; no credential is selected by precedence.
- `endpoints` lists exact relative paths, GET/POST methods and their login,
  callback, registration, contact-verification, recovery, refresh or revocation
  purpose. An explicit POST logout operation is required. The core `/session`,
  `/invitation-preview`, and `/accept-invitation` paths are reserved. The
  optional `passkey-sign-in`, `passkey-register`, `passkey-add`,
  `passkey-recover`, `passkey-list` and `passkey-remove` operations declare
  passkey endpoints. Each ceremony is one POST endpoint called twice: with
  `{ "step": "options" }` and then with `{ "step": "verify", "response": … }`.
  Browsers show passkey choices only for declared operations.
- Optional `login` selects the standard browser entry: `email-password` or
  `username-password` names
  declared POST `signInPath` and optional `signUpPath` operations; `redirect`
  names a declared GET `startPath`. Station validates their operation purposes.
  Omit this capability when the adapter owns its own entry interface.
- `authenticate(request)` receives copied headers, URL, method and an abort
  signal, with no destination request body. It checks current account/session
  state and returns `absent`, `invalid`, `unavailable` or `authenticated`.
- `handle(request)` serves only declared endpoint/method pairs. It owns the
  maintained authentication library's login, callback proof, password hashing,
  CSRF, contact verification and cookie issuance. `close()` releases resources.

Station invokes session verification only when a declared account cookie is
present. Empty or duplicate credentials are refused. A provider's `absent`
result for a presented credential becomes an invalid-credential refusal;
provider failure never falls through to operator identity. Verification and
operation waits are bounded and carry cancellation. An adapter must honor that
signal; stopping the wait does not prove an external operation was undone.

An authenticated result contains an opaque stable subject, display name,
non-secret session record ID, authentication/expiry timestamps and verified
contact claims. It contains no Station role, device grant or Project permission.
Unknown authority-bearing fields are rejected. Expired results are refused.
Issuer/subject pairs are encoded as JSON and hashed with SHA-256 into a bounded
`human:deployment:` principal. Emails and display names do not participate in
that derivation, and equal emails never link accounts across issuers.

Disable stale session-cookie caches for authorization reads. For example,
[Better Auth's session documentation](https://better-auth.com/docs/concepts/session-management)
explains that cookie caching can delay revocation visibility. Session renewal
belongs to an explicit operation that can deliver its cookie response; ordinary
verification must not consume the destination body or silently refresh cookies.
Original device/person bindings and historical authorship are preserved. On
the scoped surfaces below, a current, synchronously witnessed local-account
cookie session names the person even when Tailscale Serve supplies WhoIs. WhoIs is
ingress provenance, not a linked account. A Device credential must still be
bound to that account, and an account session cannot use operator authority.
Other providers retain their existing ingress agreement checks. Without an
account session, WhoIs attribution is unchanged.

A page on an address the operator only added to the Station's allowed addresses
never reaches this layer: its code request, its bearer exchange and its bearer
requests skip account authentication, so no account cookie is read and none can
answer them with an account-specific refusal or name an account on a pairing
request. That includes a same-origin read, which names no `Origin`: the address
it was sent to decides, and a protected request there with only a cookie is
refused. The address check (`GET .../pairing/address-status`) skips it for every
page. A configured origin keeps account pairing exactly as above.

Application and native continuations do not use this cookie-only ingress override.
They retain their independently admitted proof, stored grant, Device/alias or
native target, and current provider session, including during SDK bootstrap pairing.

The WhoIs exception applies to these exact surfaces:

- Any method on `/api/account-auth` and its descendants.
- `POST` to `/.well-known/station/v1/pairing/access-request` and `/.well-known/station/v1/pairing/exchange`.
- Any method on `/api/projects/:slug/access` and its descendants.
- `GET` or `HEAD` on `/api/projects`, `/api/projects/:slug`, the Project's `room` and `shared-work` paths and descendants, and `/api/projects/:slug/learning/published/lessons`.
- `GET` or `HEAD` on `/api/tasks/:id/children`, `/api/tasks/:id/work-chats`, and `/api/tasks/:id/work-chats/:chatId`; `PUT` on `/api/tasks/:id/parent`; `POST` on the children and work-chats paths; and `DELETE` on the work-chats path.

Other leaves retain their existing ingress-agreement behavior. This exception
changes person attribution only; each route still enforces its own admission and
resource permissions. A conflicting operator or Device caught by the scoped
local-account rule is refused with `403 account_identity_conflict`. The local
account's `POST /api/account-auth/sign-out` remains available to end that
account session; it does not revoke the Device credential. It accepts an exact
Station-allowed browser Origin as well as the authentication Origin, so an
owner using an allowed loopback UI can recover. This exception applies only to
local sign-out; other account operations keep the authentication Origin policy.
Account-tied personal tokens retain their separate conflict refusal described
below.


## HTTP behavior

`GET /api/account-auth` returns the provider descriptor, including its version.
`GET /api/account-auth/session` authenticates and returns the current person,
issuer, expiry and verified contacts. It exposes neither a session token nor
the private session record ID. With no adapter configured, these routes return
501. A missing/invalid account returns 401; provider unavailability returns 503.

`POST /api/account-auth/invitation-preview` takes `{ "token": "<invitation>" }`
and returns only the offered Project name, inviter display, role/actions, expiry
and optional verified-email restriction. A current link is required, but sign-in
is not: this lets the recipient understand the offer first. The service holds the
exact Project revision and checks the current invitation and inviter authority.
It returns no filesystem path, member inventory or private work. Keep the token
in the request body; never put it in an HTTP path or query string.

`POST /api/account-auth/accept-invitation` takes a single invitation `token`.
The browser also sends the displayed account’s principal ID as `expectedActor`.
Station compares it with the authenticated account before consuming the link.
A mismatch returns 403 and leaves the invitation pending. The page refreshes
the account and asks the recipient to review it before choosing again.
Native and relay clients may still send just the token. The authenticated
account always determines membership. Email-restricted invitations additionally
require matching verified contact evidence. When Project
sharing is configured, its membership owner checks the current Project and
inviter authority, then consumes the invitation with the membership write.
The response explicitly reports `grantsDeviceAccess: false`. Without that
membership owner the route returns 501. Account authentication and invitation
possession alone cannot approve a device or access private Project content.

Other GET/POST paths under this namespace reach only declared adapter operations.
Unknown operations return 404. Bodies are limited to 32 KiB, responses use
`Cache-Control: no-store`, and the owner reserves a bounded per-peer attempt
budget before adapter invocation. The adapter must also enforce its account-
and operation-specific abuse controls.

Each account request reserves one of 120 attempts per peer per minute.
A successful session read moves its charge to a separate allowance of
240 reads per minute for the verified person on that peer. Within that
allowance, a teammate's successful Brief and Chat checks leave attempts
available for others. Failed, excess and pending checks stay charged to
the peer. Enough of those can temporarily block everyone using the same
address. A 429 response includes `Retry-After` in seconds.

Opening a shared Task checks the account for Chat, Brief and reply access.
Checks queued together for the same Station and person share one request.
Once that request starts, later checks need a fresh response. This lets
the browser discard protected results if the account changed during a read.

Ordinary browser POST requires an exact configured allowed browser origin. The public Station
origin is included; additional origins must be explicitly configured through
`STATION_AUTHENTICATION_BROWSER_ORIGINS` as well as the existing CORS policy.
This does not make arbitrary cross-origin form-post callbacks supported. Use a GET code callback
with the provider's state, nonce, issuer, audience and PKCE verification. OAuth
authorization alone does not establish identity. A custom non-OIDC adapter must
verify identity using its provider's documented contract.

The native invitation-acceptance leaf is a separate exception: the router
requires private current native Pion provenance, current Device proof and
matching native account continuation/proof. It rejects browser Origin, cookies
and Authorization headers. Its authenticated body is already bounded to 16 KiB
by native admission, and its attempt budget is keyed to the verified Device.
Neither an originless direct HTTP request nor a native routing grant earns this
exception.

This namespace is independent of personal-device scopes. Other Station APIs
continue to require their existing credential and authorization. Current
account identity is carried through the runtime's bounded-body replacement and
used by its principal-resolution owner. Project sharing still needs the separate
member/resource authorization implementation.

A verified person can read and patch their own `/api/me/preferences` from an
account-bound Device. The exact GET/HEAD/PATCH preference admission grants no
other `/api/me` path; the person's notification feed has its own separately
admitted read and mutation leaves. Account preferences are partitioned by
person and trusted tenant on this Station, and grant no Device or execution
authority. See [account preferences](../design/settings-architecture.md#account-preferences-and-device-settings)
and [person notifications](../reference/api.md#person-notifications).

Before loading plugins, the browser reads `GET /api/plugins/safe-mode` with
the signed-in account and paired Device. This returns only `bootRequested`
and `canManage`. The [account-bound Device gate](../../src-server/runtime/bootstrap/account-bound-device-gate.ts)
does not admit personal tokens for this check, plugin inventory, or writes
to recovery settings. The Device still needs the ordinary read scope.

### Account-bound collaborator Devices

A collaborator Device uses an explicit second pairing ceremony after account
authentication. Ordinary requests retain the existing pairing shape. Guest
entry sends `requireAccountBinding: true` with a fresh client-instance
correlation; Station attaches an optional
`accountCandidate` containing the provider-verified `issuer`, opaque `subject`
and display name. A client cannot nominate or replace that candidate. The
operator reviews it in pairing management and confirms the account-bound
request with a fresh operator passkey on the consent origin. The host CLI
continues to confirm with `{ "bindAccountIdentity": true }`. This flag is mutually exclusive with the existing
`bindVerifiedIdentity` Tailnet-person approval. The CLI confirmation returns a
bounded `principalBinding` receipt. The browser's consent decision returns its
status; its transaction effect holds the approval receipt, and exchange returns
the bound Device. Station rechecks the
provider session and operator credential after reading the CLI confirmation body.
For the browser transaction, Station rechecks the pending request, candidate,
provider session and operator session at commit. A browser without an operator
session must [enroll and sign in with an owner passkey](operator-passkeys.md).
The Inbox hands account-bound requests to pairing management without
projecting the account identity into the attention item.

An account-bound access request starts with `orchestration:read`, even if the
client asks for more. Station checks that cap again at approval and exchange.
Project administration needs both an eligible membership role and an explicit
Device promotion to `orchestration:operate`; membership alone does not widen
the Device grant. Terminal access remains separately gated.

Reusing a client-instance correlation can replace an earlier Device only within
the existing ingress replacement domain. If either Device has an account
binding, the approved issuer and subject must match on both; different accounts
and unbound Devices remain separate even when they share a Serve WhoIs login.
The correlation is not account proof or Project membership.

A launcher sign-in link (`station open --print`, `#station-ui-bootstrap`)
never replaces another browser's Device. The server picks a new correlation
for each redemption, so a second browser signing in, on the same origin or
another one, leaves the first browser's session valid. Revoking one of those
Devices ends only that browser.

The exchanged Device must present a current account for that exact
issuer/subject on protected resource requests, apart from the narrowly scoped
Device-binding self-read and native neutral observations described below.
Missing, revoked or conflicting
account proof is refused before resource authorization. Cookie-only signup and
login remain available so a person can authenticate before receiving such a
Device; authentication itself grants neither the Device nor Project access.
An existing unbound personal Device is not silently converted by login. The
operator must explicitly approve and exchange the account-bound replacement,
then revoke any older broad grant retained for that client.

A personal access token tied to an account is the one credential that acts
without an account session (#3586), and only with Station's own local
accounts. The account-bound Device mints it from `/api/access/tokens` while
its session is current, or the operator mints it on People. The token is then checked against the account's
standing instead: it stops when the account is disabled, deleted or signed
out everywhere after the token was made, and re-enabling the account does
not revive it. It must be presented alone (an account
cookie, session continuation or ingress identity beside it is `401
account_identity_conflict`), and it reaches only the collaborator profile
below, without the account controls, token management, personal analytics or any
Project access route. With any other deployment provider, account-tied people cannot hold a
token (`400 account_bound_person`).

The direct request-access endpoint also accepts `requireAccountBinding: true`
after sign-in. Station attaches the verified account candidate and makes this
intent immutable: approval and exchange cannot issue a personal or Tailnet-bound
Device for that request. Existing ordinary pairing requests remain available.

The [account-bound Device gate](../../src-server/runtime/bootstrap/account-bound-device-gate.ts)
allows collaborators to manage their account and their own personal access
tokens (`GET` and `POST /api/access/tokens`, `DELETE /api/access/tokens/:tokenId`).
Project lists and details reflect current membership. The shared-work list
shows only Tasks published to that Project.

| Action | Access required |
| --- | --- |
| Read a shared Task, its history, document or publication receipt | Project `view` and the current Task publication. |
| Use [guest presence](#let-a-guest-show-who-is-here) | Project `view`, direct sign-in and an approved browser for the exact publication. Changing your visibility also requires **Participate in shared Projects**. |
| Send a human reply | Project `discuss` and browser participation, checked by the Task room message route. |
| Read reviewed lessons at `GET /api/projects/:slug/learning/published/lessons` | Current Project and source access. Personal access tokens cannot read lessons. |

The [shared Task routes](../../src-server/routes/projects/project-shared-tasks.ts)
independently require current membership and publication. A member's
publication read returns the same summary the shared-work list gives for a Task
currently shared into that Project incarnation. An unshared, stale, unknown or
other-scope Task gets the routes' uniform not-found response, so a member cannot
tell them apart. Only the operator sees the `unshared` review state, and sharing
and unsharing stay operator-only. Protected reads set
`Cache-Control: no-store` and bind response delivery to the exact local and
portable Project incarnation. Membership is rechecked before delivery and each
streamed chunk. The audited administration endpoints below and the scoped
[Project agent and tool-library routes](../reference/api.md#project-tool-library)
are additional Project mutations admitted here. Admins and Owners may author
constrained agents and request permitted tool sources; only Owners change
Project tool policy. Exact Project Room leaves separately admit discussion,
presence, typing (`discuss`), the member directory and the one live stream for
a Project's channels (`view`, #4798), note edits, channel create/rename/topic/archive (`edit`) and explicit
Agent requests under their current membership actions and transport permission;
each channel serves the same per-room leaves under `/channels/:channelId`. A Room Agent request also requires Project
`view`, host execution permission and a verified Project execution root; its Task
context contains only already-shared summaries, even for an operator. Direct
Agent/orchestration HTTP member turns remain refused. Unrelated personal configuration,
plugin, terminal, coding, secret and orchestration surfaces remain denied even
if the Device scope is broader. Existing unbound local/operator Devices retain
their prior behavior. Existing Tailnet person bindings remain a separate
personal-device mechanism; they do not become Project membership through this
account contract.

The profile also admits exact personal Layout list/create/detail/update/delete,
clone and template-open leaves, and exact shared Project Layout reads and
mutations. Shared mutations and promotion require Project `manage-layouts`
(owner/admin), while the exact `PUT /api/projects/:slug/layout-policy` leaf
requires `manage-extensions`. Personal Project records are scoped to the
request principal and withheld under revoked access or non-conforming policy;
none of these routes grants terminal, file or execution authority. See the
[personal Project layout contract](../reference/contracts.md#personal-project-layouts-2996).

Personal analytics is a separate exact-leaf exception for a person-bound Device
with its matching current account session and `orchestration:read`. It includes
enrollment, requester approval, receiving custody, private sync/query/outcomes
and saved views; each owner still checks person, tenant, consent and source
authority. Account tokens and agents cannot use this exception. Generic
analytics prefixes, companion management and general orchestration commands
remain closed; independently authorized Project Room Agent requests retain their
own execution policy. See [the personal source journey](monitoring.md#connect-a-personal-source-in-insights)
and the [exact pairing rules](../../src-server/security/pairing-route-scopes.ts).
This admission description does not qualify real two-Station execution.

#### Native relay-management admission

The account-bound Device gate admits these exact relay path families only
through current native Device proof, current account session and matching
Device/account binding. The shared pure classifier grants no authority:

| Method | Exact path |
| --- | --- |
| GET / HEAD | `/api/relay-management` |
| GET / HEAD | `/api/relay-management/capabilities` |
| POST | `/api/relay-management/approvals` |
| POST | `/api/relay-management/approvals/revoke` |
| POST | `/api/relay-management/invitations` |
| POST | `/api/relay-management/devices/:enrollmentId/approve` |
| POST | `/api/relay-management/devices/:enrollmentId/deny` |

The Device decision ID must match the existing 43-character opaque-ID rule.
Management still requires an explicit current `relay:manage` promotion; the
capabilities read can return `canManage: false` and confers no authority.
Credential-only account-bound Devices remain gated. This does not add a legacy
access grant, admit arbitrary methods or descendants, waive Project IAM, or
open Agent, terminal or Task share/unshare operations. Both native-proof
conditions on neutral Device-only observations remain intact; management is
not a Device-only observation and still requires the account.

The [gate](../../src-server/runtime/bootstrap/account-bound-device-gate.ts),
[exact classifier](../../src-server/security/pairing-route-scopes.ts) and
[management authority](../../src-server/security/relay-management-authority.ts)
own these separate checks. This is source admission, not a physical/native
operator or released Nightly journey receipt.

An account-bound Device with `orchestration:read` can read the kept worktrees
of its account's chats in an admitted Project. The list has no cleanup
commands or Discard action for that Device.

#### Invited administrators through the API

An accepted Project administrator can read `GET /api/projects/:slug/access`
with an approved account-bound Device carrying `orchestration:read`. To manage
members or invitation links, the operator must independently approve
`orchestration:operate` or the narrower `relay:manage` on that Device through
the existing `POST /api/pairing/devices/:deviceId/scope` endpoint. For the closed
access-management leaves, grant `orchestration:read` plus `relay:manage`
(**Manage remote access**); presets/defaults exclude it. The standard
personal-device preset includes terminal access and is not the
collaborator-management grant. Native management account proofs use a separate
fixed host operation. Account-bound relay management admits only the exact
native leaves described below, with current Device/account proof and separate
`relay:manage`. Neither scope replaces the person's Project role.
The person remains signed in as their own account throughout this workflow.

The audited POST leaves beneath `/api/projects/:slug/access` are
`invitations`, `invitations/:invitationId/revoke`, `members`, and `transfer`.
Read the current administration response for its exact Project scope and member
revisions before submitting a change. Current membership must independently
permit the action: an operate grant does not turn a viewer into an admin, and
ownership transfer remains owner-only. Enabling sharing needs Station operator
authority: the operator credential, a `home-possession` grant, one of the
owner's own devices with
[owner-device standing](../security/remote-access-threat-model.md#owner-device-standing-2026-11-02),
or an operator passkey session that confirms that enable with a fresh passkey on the consent
origin. A Project role never grants it. `GET .../access/enablement` reports
which of these applies to the caller.
Stale revisions and replaced Project scopes refuse rather than overwrite.

Administration views and invitation tokens recheck current account, Device,
Project incarnation, and management permission before delivery and each queued
body chunk. A committed mutation is not retried if its response becomes
unauthorized. Self-demotion or self-revocation can still return the contentless
`{ "changed": true }` acknowledgement while the same request credential/account
and Project incarnation remain valid; this acknowledgement carries no protected
member or token data. Already downloaded plaintext cannot be recalled.

The [guest entry](../../src-ui/src/views/account/GuestDeviceOnboarding.tsx)
mounts Project access controls as well as shared Task views. Showing those
controls does not confer administration: current membership and the separately
approved Device scope still govern each action. Independent-person browser and
native qualification remain separate from backend and component-test evidence.

An account session presented on a credential that is not account-bound is also
a member caller for Agents. It sees only Agents whose
[audience](../reference/config.md#audience) admits its current membership, as
member views. Every other Agent returns the uniform not-found. The Agent
routes refuse a member's create, update and delete, member turns and
approval answers are refused until
[#3277](https://github.com/kontourai/station/issues/3277), and the design
lists the Agent-related paths not yet gated.
See [Agent audience](../design/project-membership.md#agent-audience).

For authenticated members, the existing Project catalogue/detail endpoints,
and `/api/boot`'s `projects` section, return `station.member-project/v1` views: Project ID, slug, name, optional icon
and description, and currently effective actions (`view` in this profile).
Local workspace paths, provider/model configuration, knowledge settings and
layout metadata are excluded. Unaudited nested Project resources remain denied.
Personal/operator callers retain their full Project configuration.

SDK consumers use `listProjectViews` and `getProjectView` to handle the typed
member/full-view union. Legacy `listProjects` and `getProject` refuse member
projections rather than pretending they contain full configuration. Unknown
versions, extra fields and malformed member views fail validation.

Shared Task list/history/document/publication reads are implemented separately from that
restricted base Project projection. Collaborative Brief editing, general
host tool and compute-offer access, and two-person browser/native qualification remain
separate work discussed in [#483](https://github.com/kontourai/station/issues/483),
[#488](https://github.com/kontourai/station/issues/488) and
[#497](https://github.com/kontourai/station/issues/497). Tailnet member integration is discussed in
#1513 and [#488](https://github.com/kontourai/station/issues/488).

## Invite and manage people from a Project

For feedback on a brief, open **Share** on the Task. If Project sharing
is off, an authorized operator can choose **Enable sharing**.
Complete any passkey review. This makes you the Project owner and leaves
the Task private.

Check the brief and messages for sensitive text. **Share Task** publishes
the title, status, brief and past and future messages from people to everyone
who can view the Project. People who join later can read them too. Private
Sessions, tool events and attachment details stay hidden.

With the **Task collaboration** preview on, choose **Review audience** first.
Check the Task title and Project. If Station can’t match the Project name,
it shows the Project slug. Compare **Shared** and **Stays private**, then check
the current members, roles and pending invitation count. Pending invitations
grant access once accepted. You need access to the Project member list.
Choose **Share Task** to confirm. Station checks the title, acting account,
membership revisions and pending invitations again. If it cannot confirm
sharing, check the current state and reopen the review. An older host may
need an update. The review does not freeze the brief, history or future
membership.

After publishing, choose **Invite**. Expand the published Tasks
to see which one the link opens.
Expand current members to check who already belongs to the Project. Select
a role to see what it permits. **Commenter** allows discussion with a
participating browser. **Viewer** allows reading. Both roles cover all
published Tasks, Project Room messages and files shared in those rooms.

Project memory and engine transcripts stay private when you share a Task.
With [Learning lifecycle review](knowledge.md#reviewed-learning-lifecycle)
enabled, the operator can select **Publish to Project members on activation**
for a standing Task lesson. After review and approval, **Publish to Project
members** makes the edited title and instructions available to members with
view access to both this Project and the source Task. Open a shared item to
read **Project lessons**. Native relay connections can open the shared Task
but cannot read Project lessons. A job title, organization affiliation, Agent identity
or access to a different Project grants no access.

Unsharing the source Task or revoking membership withholds the lesson on the
next read and from future member briefs. Sharing it again can restore access
to a still-active lesson. To withdraw the lesson itself, the operator chooses
**retire** in Project Sources and records a reason. An open reader rechecks
on focus and every 30 seconds while visible. Earlier briefs, answers and
copies already delivered can remain. Publishing creates no search entry or
notification. **Promote** writes a separate Knowledge record with its own
access and retention rules.

**Create link** checks the Task list again. If a publication changes,
review the new list. If the destination disappears, reopen sharing from the
Task. This check is a snapshot. The link grants Project membership even if
someone withdraws that Task after the check. Withdrawing a Task does not
cancel an invitation or revoke a membership.

Choose the link based on who will open the Task.

| Recipient | Action | What the link does |
| --- | --- | --- |
| Already has access | **Shared → Copy link** | Opens this publication after sign-in and browser approval. Creates no invitation and grants no permissions. |
| Needs access | **Shared → Invite** | Offers a Project role. Review every published Task before sending. |
| You, returning to your own workspace | **Task actions → Copy personal Task link** | Copies your workspace address. It cannot enroll a guest. |

The member link uses the configured sign-in origin. It is available when
Station can verify that origin for the published Project. If clipboard
access fails, select and copy the address in the dialog. If you see **This
computer only** or **HTTPS required**, choose **Sign-in address**. Station opens **Accounts and
sign-in** in **Settings → Advanced → System**. Select **Show setup** if available. A deployment
can fix the address in server configuration. Verify that the teammate can
reach the chosen address before sending a fresh link.

For an accepted answer, **Copy decision link** uses the address open in
the participating browser. Check that your teammate can reach it. The
link selects one accepted version within a published Task. It contains
no invitation or answer text. The recipient still needs a signed-in
account, a participating browser and access to the shared answer. If
that version is unavailable, Station leaves the answer closed.

For a Project invitation, choose **Invite people** in the Project header or
open **Project settings → People and access**. The invitation steps explain
link creation, recipient acceptance and the separate browser approval.
Below the invitation, choose **Sharing setup** to open **Accounts and sign-in**
in **Settings → Advanced → System**. Opening either shortcut leaves settings unchanged.
**Show setup** enables the setup preview. Applying the change requires separate
operator confirmation.

The invitation form starts with the configured HTTPS address. LAN and VPN addresses
work when the recipient can reach them and trusts the certificate. With only
a loopback or wildcard address, Station replaces link creation and member
copying with address setup. Guest admins see a request to contact the operator.
Members can still manage existing access where their role allows it. Discussion
links are available only in a browser using a shareable HTTPS address.

The [address check](../../packages/contracts/src/station-routes.ts) uses the same
host rules as device pairing. It does not probe the network, publish Station or
change the server API for local development.

### Choose an address for one invitation

With [Station routes](../design/station-routes.md) or **Dynamic HTTPS routes**
enabled, an operator can choose **Guest sign-in address**. From a Task, open
**Link settings** first. For example, choose an office address for a teammate
on the LAN or a private VPN address for someone working remotely. **Invite
another** starts again at the default. The choice leaves the Station settings,
your connection and existing links alone.

The picker appears only when there is an eligible alternative. For built-in
accounts, serve the Station UI at a second HTTPS origin, allow that exact
origin in both `STATION_AUTHENTICATION_BROWSER_ORIGINS` and `ALLOWED_ORIGINS`,
and restart. Keep the original browser host when proxying to the Station UI.
Use a route advertised by this Station or add it under **Settings → Devices →
Routes** for the same saved Station. Adding a pairing address alone does not enable sign-in.
Use the default address for verified email, provider sign-in or passkeys.
Alternates support username and password.

Before creating the link, Station checks the chosen alternate again and reads
its public handshake, guest page and password sign-in options. If it cannot confirm the same Station, choose a different
route or retry. The guest still needs network access and a trusted certificate.

### Share the invitation

Choose the Project role and create the invitation. **Share this invitation**
shows its actual expiry and **Copy link**, with the link available behind
a disclosure for manual selection. Send it privately. In **People and access**,
**Invite another** hides that link and starts a fresh Viewer invitation.
It leaves the first invitation active. The recipient signs in
and explicitly accepts, then requests browser access.

In **People and access**, **Review** opens the one pending browser request
you can decide. If there are several, it opens the Inbox. The count
covers the entire Station. Check which guest is waiting before approving.
You can also open the Inbox through **Browser requests** when the
shortcut is absent.
Select **Use …’s Project access** for the intended account. Browser
approval requires an [owner passkey](operator-passkeys.md). Enter the number
from the guest's screen on the consent page. If the Station has no trusted
consent origin, use the command shown in the review dialog on the Station
host. For a named local Station, specify the intended Station explicitly.

```sh
station environment access approve <request-id> --bind-account --station=<name>
```

Confirm the intended browser and account before entering the number. The
browser starts read-only even for a Commenter. See [reply access](#browser-invitation-entry)
below. Account sign-in and Project membership alone do not approve a Device.

**Pending invitations** lists the links expiring soonest first. Choose
**Cancel** beside a link to revoke it. Open **Invitation history** to see
accepted, expired and revoked links. Use **Project members** to change
roles or revoke membership. Account recovery and session
revocation remain in **Settings → Advanced → System**. A guest Project admin needs
**Participate in shared Projects** on their browser to change members or
invitations. Only the Station operator can approve that browser. Account
access, Device permissions, Project roles and shared compute stay separate.

## Browser invitation entry

`/account/join#invitation=<token>` previews the current Project, inviter and
offered role before presenting account entry. A refused preview shows recovery
guidance without offering registration or acceptance. The page runs independently of the
personal Station provider tree and persisted Project query cache. It uses the
same browser origin's account service and attaches no operator bearer. Sign-in
and invitation acceptance are separate user actions. Password registration is
offered only with an invitation and a declared registration operation; the
provider still owns registration eligibility and its configured contact policy.

The page removes invitation and password-reset proof from the visible URL.
Invitation continuation stays in this tab's session storage for at most one hour
so a provider redirect can return to it. The server's invitation expiry and
single-use checks remain authoritative. Password-reset proof stays only in the
open page's memory. An invalid new invitation cannot select a prior invitation
saved in the tab. `/account/reset#token=<proof>` uses the provider's declared
recovery operation and returns to sign-in after success. When the provider
declares passkey operations and the browser supports WebAuthn, the same page
offers passkey registration, sign-in, recovery and management. A passkey
registration or recovery signs the person in directly.

A new invitation fragment received in an already open tab replaces the current
entry and clears its form state. An earlier acceptance finishing afterward clears
only its own saved continuation, never the newly received invitation.

Already joined through a single-use link? Choose **Shared Projects**
if the invitation is unavailable. Station clears that invitation from this tab
and checks your current account and browser. You can also bookmark a member
link to return directly to a shared Task.

If the invitation names an email address, sign in with an account verified
for that address. For an unrestricted link on a Station with local accounts,
choose **Existing account** or **Create an account**. To register, choose
**Create account** or **Passkey** if offered. Check the account, Project and
role before choosing **Accept invitation**. If you see the wrong name, choose
**Sign out** and use the invited account. For invitations, Station asks the
provider for a fresh sign-in without sending it the invited address. If the
provider still picks the same account, switch accounts there and reopen the
invitation. Returning through a saved member link uses normal provider sign-in.
If another tab changes the account during acceptance, check the new name
before accepting again.

If this browser needs approval, choose **Set up browser** if shown. Check
the browser name and choose **Request access**. Share the six-digit number
only with the Station owner. Opening the form sends no request. Once
approved, a Project link opens that Project. A Task link opens its Brief.
Choose **Chat** to read the discussion. Your own replies are marked **You**.
When replies are enabled, you can send one from either tab.
If the [presence preview](#let-a-guest-show-who-is-here) is available, open
**Here now** to see other guests who chose to appear. You start hidden.
Sharing your label and showing when you type are separate choices each visit.

If the last shared model is turned off, Contributors can open **Past answers**
to read published answers and existing comments. Shared Task agents must
stay enabled. Comments also need Task review. Switch to **Reply** to keep
talking with teammates.

To bring another Contributor to an [answer discussion](agent-configuration.md#comment-on-a-shared-answer),
open **Comments** on a published answer in **Ask agent** or **Past answers**.
Choose the thread’s link icon. Send the link yourself. It uses the address
of the Station you opened, so both browsers must be able to reach it.
The recipient signs in and needs access to that Task, shared answers and
comments. Station checks the exact publication and focuses the linked thread.
The link grants no access and opening it sends no message or Agent request.

Choose **Tasks** to go back to this Project, then **Projects**
to switch Projects. Select a name to open it. The Task always
opens on Brief, including when you return from the list. When a Task
becomes unavailable, Station checks access again. Choose **Browse shared
Tasks** beside the Project name to see what remains available.

Open **Account** to check the Station address, manage passkeys if available
or sign out. Open **My access** to see your role and available actions. Project admins
can manage invitations under **People and access**. When allowed, they can
also open **Agents and tools** from **My access**. After a role change,
choose **Refresh Project** to see the new controls.

Opening a member link takes precedence over an older invitation saved
in the tab. When leaving a Task with an unsent reply, choose **Cancel**
to keep writing or discard the draft to leave. Losing access closes
the view immediately, even with a draft open.

A new browser starts with read access. If the Task says **Read-only**,
check the role beside it.

| What you see | Who can help |
| --- | --- |
| Viewer | Ask a Project admin for Commenter if you need to reply. |
| Commenter or higher | Ask the Station operator to check this browser’s access. |
| No role shown | Check both the Project role and browser permission. Station couldn’t verify the role. |

Under **Devices with access**, the operator matches the approved account
and browser, chooses **Change access**, selects **Participate in shared
Projects** and chooses **Save**. This applies to every shared Project on
that browser. Each Project role still limits what the person can do.
A guest browser shows **Standard** only if it already has that grant.
Guests cannot use its terminal permission. Choose **Participate in shared
Projects** to remove that permission and any extra grants. Choose
**Cancel** to discard an edit or reopen **Change access** to check the result.

A Commenter waiting on the open Task sees **Can reply** when the room
confirms the change. Choose **Check access** to check immediately.
The role comes from **My access**. Only the current Task room can enable replies.
**Still read-only** means replies remain unavailable. After a role change,
choose **Refresh shared Tasks** to check reply permission again.

If a refresh fails, keep the Task open. Choose **Retry** for the Task list
or **Retry access** for reply permission. Your draft stays in this tab while
Station checks access. If the same Task is still shared and you can reply,
the draft returns. If you already tried to send it, **Retry reply** checks
the same reply without posting a second copy. Reloading the page or losing
access to the Task clears the draft.

Bookmarking the open Task preserves its destination. Reopening checks the
current Project and exact publication again. A saved Brief edit appears
without a page reload. When the operator revokes sharing, Station closes
the publication stream and connected guests lose the open view. Publishing
the same Task again requires choosing its new entry or following a new link.
Revoking a Task leaves other Project access intact.

Simultaneous checks for the same Station and account can share one request
only before it starts. Each later check reads the session again. Station
rechecks the exact signed-in principal around each read, removes stale query
authority when the Station or account changes, and returns to Device approval
when that grant is revoked. It never mounts the personal Station provider tree
or treats a personal Device receipt as guest access. Selecting a Project also
opens a bounded list of published Tasks, their Brief and Chat, and the
separately authorized Project access view. Shared content requires current
publication and membership, revalidated through guarded response delivery;
base Project metadata alone grants neither. Guest entry does not grant editing
rights to the published Brief or general access to host tools, files or
terminals. Optional native opening, compatible
platform downloads and installation continuation are required follow-up
acceptance discussed in [#488](https://github.com/kontourai/station/issues/488) and
[#497](https://github.com/kontourai/station/issues/497). Their completion requires real browser/native
evidence and published artifacts; the account page does not establish that an
app is installed or that a device has been approved.

## Verify an implementation

### Application sessions over virtual transports

`@kontourai/station-contracts/application-session` defines
`station.application-session/v1`. The SDK implementation is
`@kontourai/station-sdk/application-session`. Ordinary HTTPS keeps native
HttpOnly cookies. A same-origin HTTPS browser can explicitly adopt its current
`__Host-station-device-<station-id-hash>` cookie (or legacy
`__Host-station-device`) and provider account cookie into a read-only alias
for that same approved Device plus an exact alias-bound continuation. The SDK's
`ApplicationSessionClient.adoptCookies()` sends them only through the browser's
same-origin cookie handling; cookie values are never read by JavaScript or
returned in JSON. The provider must verify the current exact session reference
before and after issuance. No new Device grant is created.

A virtual transport uses a separate Station-issued continuation
and a non-extractable P-256 signing key; it does not process `Set-Cookie` or extract
provider cookies into JavaScript. The existing approved Device credential remains
independently required. Transport/Station connection proof grants neither one.

The SDK's `ApplicationSessionSigner` allows a native bridge to sign in protected
platform custody. Its browser factory creates a non-extractable WebCrypto key;
persist the CryptoKey and public JWK, then use `restoreApplicationSessionKey` to
restore the facade. Never serialize private key bytes. Non-extractability is a
custody property, not an attestation supplied by a client-controlled JSON field.

All application headers and bodies travel inside the authenticated encrypted
transport. The receiver must establish the selected Station's identity before
credentials enter it. The browser-profile continuation adds these headers to the normal Device
authorization:

| Header | Meaning |
| --- | --- |
| `Authorization: Bearer <device-credential>` | Existing independently approved Device grant |
| `X-Station-Account-Continuation` | Opaque, proof-key-bound continuation; not a provider cookie or bearer session token |
| `X-Station-Account-Proof` | Fresh ES256 compact JWS for the logical request |
| `Origin` | Actual, explicitly allowed client origin; never omitted to impersonate a native client |

The proof has type `station.application-session+jwt` and signs the protocol
version, Station id, purpose, server nonce, method, canonical target, continuation
credential hash for resource requests, random request-proof id and issuance time. Verification
requires a fresh proof (60 seconds, five-second clock tolerance), exact public key,
nonce, target including query, method and continuation. This is a Station virtual
request profile, not a claim that a DataChannel is HTTPS or implements OAuth DPoP.
The encrypted transport still owns message/body integrity. Do not prebuffer a
response outside its authorized delivery boundary or rewrite its target/query.

`GET /api/account-auth/continuations` advertises cookie exchange, cookie adoption
and virtual login separately. The operations are POST:

| Path suffix | Input and effect |
| --- | --- |
| `/challenge` | Public P-256 JWK; checks the Device and origin, returns a nonce/challenge valid for two minutes |
| `/exchange` | Challenge id and proof; requires the current HTTPS account cookie |
| `/login` | Challenge id, proof and provider credentials; uses a provider-native server login without exporting cookies |
| `/adopt-cookie/challenge` | Same-origin HTTPS only; reads the existing secure Device cookie and current provider account cookie, then binds the challenge to both identities and the key |
| `/adopt-cookie/complete` | Challenge id and proof; rechecks the same Device and exact provider session, then atomically records the continuation with its bounded Device alias |
| `/renew` | Current continuation/proof headers; rechecks the source session and Device, retains the authority key |
| `/revoke` | Current continuation/proof headers; revokes the provider session and its continuation renewal family |
| `/adopt-cookie/revoke-alias` | Current alias and exact continuation/proof; revokes only that alias, not the provider account session or parent Device |

Controls have a 16 KiB body limit. Login attempts are bounded per Device credential.
Continuations last at most 15 minutes and never outlive their provider session.
Renew before expiry; an expired continuation requires fresh login or cookie
exchange. Older renewed credentials remain bounded by their original expiry,
and source-session logout invalidates all of them. Challenges, continuations and
consumed proof ids are bounded and stored privately in SQLite. Alias issuance
uses a durable private journal: startup revokes an alias if issuance was
interrupted before the continuation's first successful request; a continuation
already used remains valid across restart. The alias is limited by the pairing
store to eight active aliases per Device and thirty days. Repeated verification
of the same admitted server Request rechecks live authority without consuming the
proof twice; a new request replay is refused, including after process restart.

The provider opts in with private `sessionReferences.verify(sessionId, signal)`
and `sessionReferences.revoke(sessionId, signal)` hooks. The id comes from a
previously verified result and is never accepted as a caller's identity claim.
An optional `sessionReferences.login(request)` enables virtual-only login. Local
username accounts implement these through the maintained auth library. A custom
or OIDC provider must retain its own verified callback and private session owner;
no missing hook falls back to caller-supplied subject/email, browser cookie
emulation or an operator credential. Unsupported providers return 501. This
interface does not claim a deployed Google/OIDC callback flow.

For an additional application origin, configure
`STATION_AUTHENTICATION_BROWSER_ORIGINS` as a comma-separated explicit list, and
include that origin in the deployment's existing `ALLOWED_ORIGINS`. The public
Station origin remains allowed. Known native-shell origins may be explicitly
listed; missing Origin is never evidence of native custody. This policy binding
is not hardware or browser attestation.

Every application request checks current account/session and Device state. A
conflicting approved Device/person binding is refused. Continuation issuance does
not create that binding or change its grant. Response delivery rechecks account
authority before headers and before releasing each body chunk, including producer-
queued chunks. It does not recall bytes already released or prove cancellation of
work already accepted by an external engine. Project/resource and compute policy
remain at their existing owners and require their own live checks.

Account-specific 401 responses carry `X-Station-Authentication-Failure: account`.
The SDK invokes `onAccountUnauthorized` instead of discarding the Device credential.
Bind that callback and the continuation's stable `authorityKey` to the client's
account/cache lifetime. Account changes must retire pending operations and private
state; renewal of the same authority must not retarget them.

The core/SDK fixture is free and uses real cryptographic keys, maintained local
sessions and the production HTTP principal path without a cookie-processing client.
It is not proof of actual WebRTC delivery, native key custody or two-human use;
the relay consumer and physical acceptance must supply those receipts.

#### Native application-session profile

`station.application-session-native/v1` is a separate opt-in profile.
`POST /api/account-auth/continuations/native/challenge` accepts its version and
public JWK; `/native/exchange` accepts its version, challenge ID, provider
credentials and proof. Both require server-owned request provenance from the
admitted native Pion/virtual-application path, the exact configured Station
audience and native surface, and an approved Device already bound to an account.
They reject a browser `Origin`; absence of that header on a direct HTTP request
does not establish native provenance. Controls retain the 16 KiB body bound.

The provider must support private session-reference login and verification.
Exchange consumes the challenge before provider login, then rechecks the exact
provider subject/session and Device binding before persisting a continuation.
The client's exchange proof binds the exact serialized credential body; resource proofs bind the
method, path/query, Station audience, native surface, Device, nonce and
continuation hash. Native resource requests carry
`X-Station-Native-Account-Continuation` and `X-Station-Native-Account-Proof`
alongside the existing Device credential. Combining native and browser
continuation headers is refused. The receiver rechecks current provider and
Device authority and rejects replay; the native continuation lasts at most
15 minutes and never beyond its provider session.

The native SDK supplies `challenge`, `exchange`, signed read `headers`, and
fixed host-prepared invitation-acceptance and revocation operations.
`POST /api/account-auth/continuations/native/revoke` accepts only an empty
object with the current native account and Device proofs. It removes that
continuation before awaiting provider-session revocation, then verifies the
provider session is absent or invalid; an uncertain provider outcome does not
restore the continuation. Device custody is independent. The profile adds no
native renewal or cookie-adoption operation. Host preparation expiry also caps
the client continuation and cannot be extended by a delayed account exchange.
The client consumes a caller-owned encrypted transport and independent account
signer. The
[connector opt-in](self-hosted-broker.md#native-routing-grant-foundation-v2)
and [SDK contract](../reference/sdk.md#native-station-account-continuation-opt-in)
do not establish ordinary Desktop activation, key-custody integration or a
physical end-to-end result.

The executable external-module fixture materializes a disposable module using
the public factory contract and loads it through the production loader. It
exercises login, self identity, invalid/revoked sessions, provider outage, origin
refusal and denial of the personal Project catalog:

```sh
npm run test:focused -- src-server/services/identity/__tests__/deployment-authentication-http.test.ts
```

The full runtime composition test uses a real approved device grant and the
actual principal resolver to prove account attribution survives body buffering,
and rejects a conflicting verified person before attachment staging:

```sh
npm run test:focused -- src-server/runtime/routes/__tests__/runtime-routes-device-session-chat-principal.test.ts
```

The fixture's synthetic credentials are test evidence only. Qualify a real
adapter with its issuer, callback, expiry, revocation and recovery failures, then
test member access against the actual Project APIs. Email receipt, two-human
acceptance, browser/native credential custody and device revocation require
their own runtime evidence. Do not infer them from these source/fixture checks.

## Operations and recovery

Keep account/session, device and Project revocation distinct. A Project admin
does not acquire Station operator authority by managing membership. The operator
must retain the existing local bootstrap/recovery path; it must not be replaced
by an email assertion or an adapter role claim. Shared-mode ownership and
last-owner transfer protection belong to the access-management implementation.

Close the adapter with the Station lifecycle before replacing its account store.
Do not clone a live authentication authority into two active homes. Home movement
and recovery must use the owning home-authority procedure. Rolling back the
adapter disables its login surface; it must not erase account history or silently
reassign persisted principals to the local operator.


## Optional OIDC choices with local accounts

Operators can offer an OpenID Connect identity provider alongside local
username/password accounts. Set `STATION_LOCAL_ACCOUNT_OIDC_FILE` to an absolute
JSON file path, while retaining `STATION_LOCAL_ACCOUNTS=1` and the public
Station authentication origin:

```json
[
  {
    "id": "example",
    "displayName": "Example identity",
    "issuer": "https://identity.example.org",
    "clientId": "station-client",
    "clientSecretEnv": "STATION_EXAMPLE_OIDC_SECRET"
  }
]
```

Provide the named secret through the operator's environment/secret manager;
never place it in an invitation, client configuration or Project manifest.
Treat the provider `id` and issuer as durable configuration. Change the display
name for presentation; changing an identifier is not an account migration.

Register the exact redirect URI
`<STATION_AUTHENTICATION_ORIGIN>/api/account-auth/callback/example` with the
issuer. This implementation supports authorization-code callbacks using GET,
not arbitrary OAuth providers or provider-specific native token exchange.
Custom identity protocols retain the deployment module contract above.

The pinned Better Auth generic OAuth implementation performs discovery, code
exchange, PKCE, ID-token signature/audience/issuer validation and nonce binding.
Station additionally pins the discovered issuer to the configured issuer,
requires an ID token on every OIDC callback (no UserInfo-only downgrade), and
refuses registration if required verification is unavailable. The pinned
library encrypts OAuth access and refresh tokens in the account store. This
setting does not encrypt every account field or the database as a whole;
other stored identity material relies on the private-file access controls.
The public descriptor exposes only the configured display choice, availability
and Station login endpoint. It exposes no client secret or provider token.

When a signed-out member follows a saved Project, Task or discussion link,
Station keeps the destination in that tab for up to ten minutes. A matching
return from the provider restores the selection, including after a canceled
sign-in so the member can retry. Station sends no Project or Task selection
to the provider. Opening a different link replaces the selection. If the tab
cannot use session storage or the return expires, open the link again after
signing in. The link grants no access. Station checks the signed-in account,
approved browser and current sharing permissions again.

The browser starts a declared POST login operation. Station chooses the callback
and return destination; request-supplied redirect URLs or OAuth parameters are
not accepted. Invitation intent travels in the library's server-controlled
OAuth state and is checked again against the real invitation owner after
verified identity returns. Account creation does not accept the invitation or
grant Project/Device permissions. The underlying external account key includes
verified issuer and immutable subject; reusing an operator's provider label for
a different issuer cannot inherit an old account. UserInfo must identify the
same subject as the verified ID token, following [OIDC Core UserInfo validation](https://openid.net/specs/openid-connect-core-1_0.html#UserInfoResponse). Equal emails never link accounts automatically.

At startup, Station checks up to four configured issuers in parallel. Each
discovery request has a five-second timeout. If a lookup times out, fails or
returns the wrong issuer, the sign-in page marks that choice unavailable.
Station refuses its sign-in and callback requests. Local passwords and the
other working providers remain available after startup. Repair the issuer or
connection and restart Station to check again.

Existing Station sessions use Station's current local
account/session revocation state; disabling an account at the external IdP does
not itself revoke an already established Station session. Operators can disable
or revoke it through Station's account administration.

The cookie-free continuation contract remains unchanged: local passwords can
use virtual login; OIDC completes a real browser ceremony, followed by the
existing approved-Device cookie exchange and proof-bound continuation. No
DataChannel cookie handling or native handoff is implied. Tests with a free
local HTTP issuer are diagnostic evidence, not production Google/Kontour,
physical-device or independent-person acceptance.

## Opt-in native Device request-proof pilot (#2893)

An approved account-bound Device can address a narrow protected surface
without any bearer or cookie by presenting a short-lived, one-use native
Device request proof over the encrypted application channel. The pilot is
source opt-in only — `STATION_NATIVE_DEVICE_PROOF_PILOT=1` with an
authentication module that supports session-reference verify AND login;
unsupported configuration refuses to boot. Ordinary product UI is not
auto-enabled.

Preconditions, all owned by existing stores: an active paired `kind: 'device'`
Device with an account principal binding, an operator-approved native proof
binding (exact surface, Device proof key distinct from the route key) in the
private binding sidecar, and a current admitted native Pion peer whose private
facts (offer nonce, Station identity, surface) carry the request. The replay
store lives at `<home>/security/native-device-proof-replay.sqlite`.

The admitted POSTs are exactly native account-continuation challenge,
exchange and revoke, plus `/api/account-auth/accept-invitation`. GET/HEAD admits
`/.well-known/station/v1`, `/api/system/status`, `/api/system/identity`,
`/api/auth/authority`, `/api/projects`, `/api/projects/:slug`,
`/api/projects/:slug/shared-work`, and that Task's `document`, `history` and
`publication` leaves at `/api/projects/:slug/shared-work/:taskId/`. Neutral
handshake/status/identity observations may use Device proof alone when no
account material is supplied; account-bearing requests and Project reads retain
current account verification. The status exception requires verified native
Device proof; an ordinary account-bound Device with an account session still
cannot read `/api/system/status`. Everything else — pairing, consent, terminal,
plugin, operator and admin surfaces — refuses proof authority even for a broadly
scoped Device. Each request re-proves: the JWS is verified against the exact
received bytes and private peer provenance, the JTI is consumed once, and the
binding, paired Device and account binding are re-read at every seam,
including before and after each provider await. Revoking the Device, its
binding, its account session or its Project membership stops protected bytes
mid-delivery. A presented proof never falls back to a bearer or cookie, and a
proof-bearing request can never read as the local operator.

Limits: this is not packaged-Tauri, physical-device or production-identity
evidence. The opt-in runtime mounts operator-only binding approval and public
readback under `/api/pairing/native-device-bindings`; native proof authority
cannot enter that operator path. Host peer/Device and separate structured account
proof commands are registered on desktop and mobile. The selected native relay
member route and account sign-in are source-composed into the UI; ordinary
resource writes, operator and compute surfaces remain unsupported. A separate
`STATION_NATIVE_ENROLLMENT_PILOT=1` enables the
[native fresh enrollment ceremony](../design/native-relay-enrollment.md) with
its pending account-provider, approved installation surface and operator Device
approval requirements. Source composition and fixtures do not establish a
fresh native application enrollment, executed application IPC, packaged or
physical acceptance receipt.

The [account operation owner](../../src-desktop/src/native_account_operations.rs)
derives audience, Station, Device, surface, hashes, JTI and time through the
current reconciled host owner. Its independent account key prepares a complete
username/password exchange body before the application transport freezes and
Device-signs that body. It does not expose `sign(bytes)` or accept principal,
cookie or Device-bearer authority from the renderer. One exchange consumes an
opaque context; untrusted expiry hints cannot reset replay or extend lifetimes,
and effective expiry/key identity are checked after signing waits. Server
native challenges still require an already account-bound approved Device and
supported provider-native login; unsupported/OIDC relay login fails closed.

A separate protected `GET/HEAD /api/auth/native-device-bindings/:bindingId/receipt`
accepts only the owning current ordinary Device bearer with `orchestration:read`.
Its exact account-bound Device bootstrap exception allows this public binding
observation before account sign-in; it creates no account principal or Project
authority. Historical revocation/replacement remains readable by the active
Device owner, while revoking its bearer removes access. The response and
`currentDeviceBinding` are observations, not permission to activate a native
client or delete a provisional key after an unknown approval outcome. Native
proofs, cookies and operator credentials cannot substitute for the Device bearer.
See [the broker design](../design/connection-broker.md#native-device-proof-on-the-application-channel-2893)
for the protocol and the production-composition test for the exercised
boundary.
