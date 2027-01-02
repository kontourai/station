# Enroll an operator passkey

An operator passkey lets you sign in as this Station's operator from a paired
browser without pasting the operator credential. Enrollment requires confirmation
on the host. A session reads paired devices and the operator's own passkey and
current-session metadata, and requests step-up for writes. A device-access change
requires a fresh passkey confirmation on the separate consent origin for that exact action
([#3257 S4](https://github.com/kontourai/station/issues/3257)). There is no
step-up window. Turning on sharing for a Project uses the same per-action
confirmation. The host and separately granted device-administration channels
remain independent.

Operator passkeys are separate from the passkeys invited members can use with
Station accounts ([member passkeys](deployment-authentication.md#member-passkeys-feature-preview)).
The two use different stores, and a member passkey never grants operator
authority.

## Before you start

- Station must be reachable at an **HTTPS name**, not an IP address. WebAuthn
  scopes a passkey to a domain, so a Station reachable only by IP has no remote
  operator sign-in.
- Provide a trusted HTTPS origin that reaches the consent listener, as described in
  [Reaching the consent origin over HTTPS](deployment.md#reaching-the-consent-origin-over-https).
  With the default-off **Dynamic HTTPS routes** preview enabled, Station can
  discover an existing, separate Tailscale Serve approval mapping, or the local
  operator can save **Approval HTTPS origin** in Routes settings without restarting.
  Otherwise, set `STATION_TRUSTED_CONSENT_ORIGIN` before starting Station.
  The passkey's relying-party ID is that origin's host, so enroll from the
  same name you will use later. Without a trusted HTTPS approval origin enrollment is
  unavailable and the page and the CLI both say so.
- The browser must already be **paired** with this Station and open on the
  same host name as the consent origin. A passkey is not a way to pair.
- You need a shell on the Station host: confirmation is a host-side step.

## Enroll

1. In the paired browser, sign out of any Station account first; setup is
   refused while one is signed in. Open
   `<consent origin>/operator/passkeys/enroll` and
   choose **Start**. The page shows a six-digit code, for example `482 913`.
2. On the Station host, confirm the code you see in the browser:

   ```bash
   station environment operator passkeys approve 482913
   ```

   Any paired device can open a request, and a device chooses its own name, so
   the name proves nothing. The host listing (`station environment operator
   passkeys`) therefore shows, for each request, the device id (first eight
   characters), when it was paired and its scopes, and it **never shows the
   code**. On a terminal, `approve` prints those details and asks you to
   confirm before it commits. Without a terminal, pass the id of the device you
   expect, which must match the requesting device or nothing is confirmed:

   ```bash
   station environment operator passkeys approve 482913 --device aaaa1111
   ```

   A device that names itself like the operator's own browser is shown as a
   paired device that calls itself that, never as the operator. You type the
   code from the browser, so confirming means comparing the two screens, not
   copying one. The code works once and expires after five minutes. Five wrong
   codes in five minutes lock confirmation (including the right code) until
   the window passes. `deny <code>` rejects a request, and also withdraws one
   you approved by mistake until the passkey has been created.
3. The page advances to **Create passkey**. Name it, choose **Create passkey**,
   and complete the browser or operating-system prompt. Station requires user
   verification (biometric or PIN), asks for no attestation, and accepts any
   authenticator, including a synced passkey. Only the public key is stored.
4. Enroll a **second** passkey, such as a security key or another device, so
   losing one does not lock you out. Choose **Add another passkey**: within
   five minutes of the host's confirmation, one confirmation covers this
   second passkey too. A third passkey, or one made after the five minutes,
   needs a new request and a new host confirmation.

## Sign in from a paired browser

1. On the computer Station runs on, open the Station’s name at the top,
   then **Manage Station**, then **Devices with access**.
   A browser without inventory access offers **Sign in
   as operator** when an HTTPS consent origin is available. If the Device
   credential is no longer live, the panel asks you to **Reconnect it** first;
   operator sign-in requires a paired Device.
2. Sign out of any Station account in that browser. While an account is
   signed in, Station won't offer the operator passkey prompt. Open the
   link or go directly to `<consent origin>/operator/sign-in`.
   Choose **Sign in with passkey** and complete user verification (biometric
   or PIN). A passkey prompt on the app origin is never part of this flow.
3. Return to **Manage Station › Devices with access**. Its next refresh loads the inventory and shows
   the session's absolute expiry. Choose **Change access**, **Remove** or
   **Remove record** to request a fresh passkey confirmation. The panel has no
   operator-credential paste field.
4. Choose **Sign out**, then confirm on the consent-origin page to end the
   session. Closing the browser window alone does not sign out.

In **Manage Station › Devices with access**, open **Tailscale sign-ins**
to review or change an answer from **Needs you**, even if there’s no device
card left for that sign-in. If Station hasn’t read this computer’s sign-in
yet, make sure Tailscale is running and signed in on that computer. Choose
**Check again**. Station waits at least ten seconds between checks.

Choose **It’s me** only for your own sign-in.
Everything under it acts as you and can run commands on this computer.
A browser signed in with a passkey asks you to confirm each answer on the
Station’s confirmation page.

If you choose **Somebody else’s** for this computer’s sign-in, phones using
it wait until you change the answer here on the computer. Changing an answer
leaves earlier actions in place. Check your automations and devices, including
any devices Station lists as approved or given more access through this
sign-in. The list may be incomplete. **Remove** revokes one device at a time.

If you remove **This device** in the browser connected directly to Station,
confirmation closes the workspace and opens **Connect to your Station**.
Use a new sign-in link or code to reconnect. Removing another device keeps
your browser connected. When a saved Station refuses access in that other
browser, choose **Review Station** → **Manage Stations** and request access
again from the Station’s row.

To approve an ordinary pending Device pairing, open its review in **Needs
attention** or the pairing panel. If asked, sign in as operator and return to
the request. Choose **Continue** and open the passkey review. On the consent
page, type the six digits shown on the requesting device. Pressing Enter
with all six digits moves focus to **Approve**. Choose **Approve** and
confirm with your passkey. A different number turns down that request.
**Cancel** on the passkey page ends this review and leaves the pairing
request waiting in Station. Choose **Deny** in Station to turn it down.
An expired or already decided request, an ended session or a revoked passkey
stops approval. Account binding also takes the number on the consent page.
Delegation uses its host approval path.

The session uses `__Host-station-operator`, a Secure, HttpOnly,
SameSite=Strict cookie with Path=/ and no Domain. Cookies are scoped by hostname,
not port: the same-host app origin receives it too. While signed in, app-origin
plugin code can read the device inventory, pending pairing requests, and the operator's passkey/session
metadata. It cannot run a passkey ceremony or mutate with operator-session
authority directly: a write only requests a transaction and cannot approve it. Do not treat HttpOnly as isolation from same-origin code using the
session to make allowed requests.

The server enforces **15 minutes without operator activity** and
**12 hours from sign-in**. Initial load, explicit refresh and user navigation
extend idle time. Automatic inventory polling validates expiry without extending
it. Expiry requires a new passkey assertion. Signing in to or out of a
Station account on the device ends the operator session and any pending
passkey review.
A different paired-device cookie cannot use the session. Revoking the bound
device or the signing passkey, resetting the environment, or rotating the
operator credential makes the session unusable, including after a restart.
Rotation keeps the enrolled passkeys. Remote revoke-all is not implemented
(follow-up); both `DELETE /api/operator/session` and
`DELETE /api/operator/sessions` remain refused. Use the consent-origin sign-out
for this browser, or the host to revoke bound Devices or rotate the credential.

Hosted tenant registries disable operator passkey routes. Stations with no
configured HTTPS consent origin, or reachable only by IP, have no remote sign-in;
the host channel remains available with no identity provider or passkey setup.

## Change device access from the browser

To approve an invited person's browser, open **Review** in **Devices**.
Check the account name and expand **Account details** to verify the provider
and account ID. Choose the account's Project access, then **Continue**.
The separate consent page names the browser, account and read-only grant.
Enter the six digits the guest sees and confirm with a fresh owner passkey.
If asked, enroll and sign in first, then return to the request.

Passkey review needs a trusted HTTPS consent origin. Without one, follow
the [host approval instructions](deployment-authentication.md#invite-and-manage-people-from-a-project)
and use the dialog's `--bind-account` command on the Station host. Approval
starts the browser read-only. [Allowing replies](deployment-authentication.md#browser-invitation-entry)
is a separate access change.

A local launcher sign-in or a Device with administration rights can manage
ordinary Devices within its grant. For operator changes without an HTTPS
consent origin, use `station environment access …` on the host.

For a change made through the operator passkey session, follow these steps.

1. Sign in as operator. Choose **Change access** and select permissions.
   Choose **Save** in Devices or **Apply** in the connection panel.
   Revoking a device or removing its revoked record uses the same flow.
2. In Devices, choose **Confirm with passkey** to open the review. **Close**
   dismisses the dialog and checks the result once more. The review can still
   be approved until it expires. To cancel it, choose **Cancel** on the
   passkey page. The connection panel opens the review automatically. If the
   browser blocks the new window, choose **Review access change**. Review the Device
   name and ID and the before/after access. Granting full access shows a warning.
3. Choose **Confirm with passkey** and complete biometric or PIN verification.
   One assertion applies one action. It cannot approve another transaction.
4. Return to the panel. It polls without extending the session and shows the
   updated Device and any full-access reset result. A review expires after five
   minutes. Choose **Cancel** on the review to deny the transaction immediately;
   the panel shows **Cancelled** and a later approval is refused. Cancelling only
   the operating-system passkey prompt or closing the review applies nothing;
   that pending request expires. A target that changed when a verified assertion
   is committed closes the transaction as `target_changed`, including changes
   detected while acquiring the mutation lock. Nothing is applied. The panel says
   **This changed since you asked. Nothing was applied; open a new request.**
   A verified refusal during commit records `session_ended`. If the panel loses
   permission to read the review, it asks you to sign in again and check device
   access before starting another request.
   Restoring the old state does not reopen a refused transaction: open a new
   request against the current state. An expired session, revoked bound Device or
   revoked signing passkey cannot confirm; sign in again as needed. Do not blindly
   repeat an indeterminate write.

![Cancelled review with outcome text and no action buttons](../learn/media/operator-s4-step-up-cancelled.png)

## Turn on Project sharing from a paired browser

Turning on sharing for a Project needs Station operator authority. The host
and your own paired devices with [owner-device standing](../security/remote-access-threat-model.md#owner-device-standing-2026-11-02)
can do it directly. For another paired browser allowed to request sharing,
use an operator session with one passkey confirmation per Project
([#4306](https://github.com/kontourai/station/issues/4306)).

1. The browser must be paired with permission to operate (`orchestration:operate`)
   and admitted to the enable route. Account-bound Devices cannot use this route,
   even with an operator session. Sign in as operator as above.
2. Open the Project's **Settings → People and access**. If you are not signed
   in, the section offers **Sign in as operator**. Once you are, it offers
   **Enable sharing**.
3. Choose **Enable sharing**. A separate consent-origin review opens.
   It names the Project and the **Owner**: the identity this browser acts as.
   Check the name before confirming. If you paired the browser as your own
   device, you own the Project. Revoking that browser leaves you as owner.
4. Choose **Confirm with passkey**. The section shows the Project's members
   once the confirmation is committed. **Cancel**, an expired review, a
   revoked passkey or Device, or an ended session applies nothing.

If the Project is removed or replaced, the review closes as `target_changed`.
It cannot turn on sharing for a new Project that happens to use the same slug;
open a new request for that Project.

After that, the owner manages invitations and members through ordinary Project
roles. Those actions need no operator session. A Project admin or owner never
gains operator authority from that role.

Group changes and operator-managed personal-token API actions also require per-action
step-up. The group review names Devices whose stored grants would gain full
access. If that list changes before confirmation, open a fresh review. The passkey session cannot read `GET /api/pairing/people`, so **People** on the
Station page (open it from **Settings → Pairing**) and its token controls are unavailable to that session today.

To answer a question about a Tailscale sign-in, the owner can use **Needs you**
in the Station app, in the browser opened by `station open` on Station’s
computer, or on their own phone with full access. On a Station without the app,
a terminal on that computer works too: `station environment people sign-ins`
lists each sign-in and what is under it, and
`station environment people mine <sign-in>` or `not-mine <sign-in>` answers
after you type the sign-in’s name. There is no `--force`, and without a
terminal it names the browser way instead. Typing the name is a hurdle against
accident and habit, not a wall: an agent with a full shell under the same user
can imitate a terminal.

**Needs you** also asks about a phone connected with a code that waits for
**This is my device**. It has the same buttons, confirmation and passkey step
as **Devices with access**, and appears only where that page would let you
answer. A removed device isn't asked about there: it can't act any more, and
it stays on **Devices with access**. Where Station takes the answer from there,
such as the Station app on its computer, waiting access tokens are kept one at
a time, each with its name, the device that made it if Station knows it, and
what it may do. Nothing keeps several with one answer.

To keep or revoke a token waiting for the owner, open **People** in the Station
app on the computer Station runs on. The app needs its original access.
The browser opened by `station open` and a paired phone cannot read that list.
Without the app, use a terminal on that computer: `station environment people`
lists who can connect and every access token, with why a token waits.
`station environment people keep <token-id>` keeps one token at a time, and
`station environment people revoke <token-id>` revokes one.
As with sign-ins, asking at the terminal is a hurdle against accident and
habit, not a wall: an agent with a full shell under the same user can imitate
a terminal.
Keeping always asks at the terminal; revoking asks too, or takes
`--force` for a script. Station’s own agent tools can’t keep or revoke a waiting token.
If you can’t use that computer, use your own paired phone or tablet with no account
signed in. In **Settings → Pairing → Your access tokens**, make a new token
and update your script. The old token stays waiting.

Changing a person’s group requires the host CLI’s operator credential or an
operator passkey session with step-up. The `station group` commands manage
session groups. To mint tokens for others or revoke their active tokens,
use the People API with the operator credential or an operator passkey session
with step-up. The app's own grant receives `403 operator_credential_required` for
those writes and keeps its connection. Signing in does not elevate that grant.
A person's **Your access tokens** uses separate device-bound
self-service routes and does not request operator step-up. A newly minted token's secret appears **once**, in the consent-origin
commit response and review page. The transaction's later status reads contain
only token metadata. Copy the secret then; a lost response requires revoking
that token and minting another. Another operator session cannot read the action
or retrieve its secret. See the [target contracts](../design/operator-device-access.md#31-components).

## Manage passkeys on the host

```bash
station environment operator passkeys                 # list passkeys and pending requests
station environment operator passkeys approve <code> [--device <id-prefix>]  # confirm the code the browser shows
station environment operator passkeys deny <code>     # reject a request, or withdraw an approval
station environment operator passkeys revoke <id>     # revoke a passkey by the id in the list
```

These commands run only against a Station on this machine, the same as
`station environment access approve`. Revoking from the host needs no passkey.
The remote passkey-revocation API requires a fresh step-up from a **different**
active passkey. Using the passkey being revoked returns `commit_refused` with
**Use a different passkey to revoke this one**. This refusal keeps the transaction
pending: reopen the same review and use another active passkey before it expires.
Other `commit_refused` failures also stay pending; inspect the outcome before
retrying. Invalid assertions or nonce/authority refusals do not finalize the
transaction. Approved, cancelled, expired and `target_changed` requests cannot be
confirmed again. The review hides its action buttons after a submitted attempt;
a pending refusal requires reopening it for a fresh nonce. The host command
remains the recovery path when no other passkey is available.

Passkeys are kept in `authentication/operator-passkeys.sqlite` under the
Station home. The file is created when the first enrollment begins; a Station
without a trusted HTTPS approval origin cannot begin enrollment. It is a private file (mode 0600 in a 0700 directory) that
holds each passkey's credential id, public key, signature counter, transports and label.
Operator sessions share this private store for reads and per-action step-up. Their
random cookie secrets are stored only as hashes, alongside device/passkey bindings
and expiry times.

## What can go wrong

| Message | Meaning |
| --- | --- |
| Enrollment is unavailable | No trusted HTTPS approval origin is available. Check Routes settings or the legacy `STATION_TRUSTED_CONSENT_ORIGIN` setting. |
| The request with that code was not opened by the device you named | `--device` does not match the requesting device. Nothing was confirmed; list the requests and check who asked. |
| The device that opened this request is no longer paired | It was revoked or unpaired after asking. Nothing was confirmed. |
| No pending enrollment request has that code | The code is wrong, was already used, or expired. |
| Too many wrong codes | Wait for the five-minute window, then retry. |
| The passkey could not be verified for this Station | The browser's origin or the authenticator's relying-party ID did not match the configured origin, or user verification was skipped. Nothing was saved; start again. |
| Open this page from a browser paired with this Station | The browser has no paired-device cookie for this host name. |

## Outside-client approvals remain disabled

The [outside-agent MCP design](../design/outside-agent-mcp.md) adds per-action
passkey targets for client approval/denial, grant change/revocation and exact
redirect/CORS origin edits. These remain inert behind a compiled release refusal
until R6; an operator session cannot enable them. The [R2b evidence](../design/outside-agent-mcp-r2b-evidence.md)
records isolated target tests and rendered reviews. [R3 protocol endpoints](../reference/outside-agent-oauth.md)
wait for that decision and activate only at code exchange; they remain inert. These receipts do not establish an available Connections
flow or qualified OAuth login. Existing device and passkey administration above
keeps its own authority and behavior.
