# Computer relationships: pairing vs. remote work

Station's Computers page (`/connections/computers`, hidden for the first release; devices are on
the Station page at `/station`) has one **Add computer** entry point. It routes to
device invitations, a Station connection, remote work over SSH, or native
saved broker-route preparation based on what the user wants to do. The flows differ in **direction**
(who reaches whom), **trust model**, and **what becomes possible afterward**.
This guide explains those relationships; [Connections](connections.md) owns the
current setup steps.

For the pairing protocol itself (offers, credentials, revocation), see
[docs/reference/connect.md](../reference/connect.md). This guide is about the
relationship model, not the wire protocol.

For the topology vocabulary that keeps a physical machine, Station instance,
Device, Project binding, room authority, and execution offer separate, see
[Station topology](../design/station-topology.md).

## Who can open, connect and run work

If you open **Laptop** and **Studio** on your phone, each Station decides
what you can see there. If you ask **Laptop** to send work to **Studio**,
Studio receives requests from Laptop even after you close the phone app.
Approval runs in one direction. A return connection needs its own approval.

| Action | Who grants it | Where Station checks it and how to end it |
| --- | --- | --- |
| Open another Station | That Station approves the Device and its permissions. | The destination checks the credential, current scopes and any person or account restrictions. Forgetting the saved address affects this Device. Revoke the Device at the destination to end its access. |
| Decide pending requests | The operator can promote an existing Device with `access:approve`. Host sessions and qualifying owner Devices have their own pairing rules. | The pairing service checks each action and any restrictions on the requested grant. Approval rights alone cannot invite another Device or manage existing Devices. Remove the permission to stop future decisions. |
| Manage Devices | The operator grants or removes `access:devices`. The host browser and owner Devices can manage ordinary Devices within their limits. | The Station checks the type of credential, the permitted operation and the person's current group. Managing Devices does not grant the right to promote another administrator. |
| Connect for tasks | The sending operator starts enrollment or approves the exact destination from a local sign-in with **Local task connections** enabled. The receiver approves separately. | The sender keeps the outbound credential. The receiver enforces its grant. Removing the saved destination stops the sender using that entry. Revoke the delegation on the receiver to end access there. Neither action confirms cancellation of running work. |
| Use shared Project resources | The Project owner or an authorized administrator grants a role. The receiving owner separately offers resources for portable execution. | The Project home checks current membership. The runner checks the Project identity, local binding, offer and Agent on the portable path. Remove membership to end participation or withdraw the offer to stop new use of that capacity. |
| Approve a tool | The receiving Station applies the Agent's tool rules and local policy. | Each Station reviews its own tool installation. The same Agent can run on both after local review. Replacing a reviewed tool requires review again. Choosing **Allow once** applies to that request. |
| Read conversation history | The Station holding the history checks the caller and the conversation's ownership or sharing rules. | A personal home has its own sharing rules. A second address does not prove two people are the same. See the [cross-route decision](../design/principals.md#cross-route-conversation-access-546-owner-decision) for the optional revocable link. |
| Use a shared model | The provider contributes a model and grants `inference:invoke`. | The provider checks the inference grant. Withdraw the contribution or revoke the grant to stop new requests. The requesting Station keeps control of files and tools. |

**Why can I see a Station but not connect it for tasks?** Viewing
connections through `access:manage`, administering a Project and approving
requests on the receiver are separate permissions. For setup, use the
sending operator credential or open the desktop app or launcher on that
computer with **Local task connections** enabled. Verify the destination
before approving. A saved browser address alone grants no task access.

When investigating a refusal, check the selected Station and signed-in person
first. Then check the requested action in **Devices with access**, any group
limit under **People**, and the Project role and receiving Station's offer.
A reachable address, spare disk space and an idle Agent say nothing about
permission. When a transfer has an unknown outcome, check the original
attempt before starting another copy.

## Device access and remote work

**Connect another Station** identifies one destination, then lets you request
Device access, Station peer access, or both. The grants have different holders
and independent approval. Saving Device access preserves an existing selected
Station; peer enrollment stores its credential only on the controlling server.
The sending operator can set up the connection directly. With **Local task
connections** enabled, the operator can also review a destination in the
desktop app or a browser opened by the local launcher. The receiver still
approves independently. An ordinary paired device keeps its existing access.

**Connect a device** — device reaches Station. Another device (a phone, a
browser, a CLI) is granted a scoped credential and drives **this** Station.
You go work *on* this Station from that device: full interactivity, limited
to the access you grant. Station never stores the other device's private
key material. Revocation prevents future credential use; it does not undo
already-completed effects or prove an active remote job was cancelled.

With **Station Fleet** enabled in **Settings → Advanced → Feature previews**,
choose **Manage fleet** in the Station menu or the **Runs on** list.
Under **Add Station**, follow the arrow from the device or Station you want to use.

- **Open another Station** lets you switch from this device to a saved Station.
- **Connect for tasks** lets the current Station send work. If your sign-in
  can request access, confirm the destination and ask its operator to
  approve. Device access starts unchecked. A desktop or launcher sign-in
  on a personal Station needs **Local task connections** enabled on the sender.

You can also request task access from **Manage Station → Other Stations →
Connect for tasks** without the Fleet preview.

On the sender, **Task access saved** means the Station has a credential.
On the receiver, **Task access granted** means that incoming grant is active.
Station checks reachability separately. A reachable Station can still be read-only, and the destination
checks the Project folder and Agent when you delegate. In Fleet, expand
**Connection details** on a paired Station to see its saved address and what
to check if it is offline or a different Station answers. For a direct
connection, choose **Check connection** after you bring the destination back
online. The sending Station checks the saved address without sending a
credential. If the identity changed, verify the destination with its owner
before sending work. The check leaves task permissions as they were.

A saved permission can outlive its grant. The public reachability check
cannot tell you whether the receiver has revoked access. To stop new use,
[revoke the incoming grant on the receiver](connections.md#saved-station-addresses).
The sender's operator can then remove its saved connection. Neither step
deletes conversation history or cancels running work.

**Machine load** shows how each computer is coping. It leads with one of
three levels, then the CPU, memory and disk space behind it:

- **Running well**: nothing is waiting, even if the CPU is busy.
- **Under strain**: some work is waiting, or space is running low.
- **Overloaded**: work is stalling, or the disk is almost full.

Memory counts what the computer can still hand out. Disk space is for the
drive that stores the Station’s settings and history. Project folders can
live on different drives. Only the owner sees disk space on the Station you
have open. A reading that is missing or out of date is left out. The levels
never change where tasks run.

A paired computer shows its load only when its owner shares it. Task
permissions alone do not. When you approve a Station that asks to send work,
**Share machine load** starts ticked. It lets that Station see your CPU,
memory and disk space. Untick it to keep them private. Connections you
approved earlier share no load until you turn on **Share machine load** under
**Devices with access**. You can turn it off there at any time. Load is read
only while Fleet is on screen. A computer you reach only through an SSH
tunnel shows no load.

This choice covers live readings only. A connected Station that can read
your chats can always see fixed details that help choose where work can run:
the operating system, processor type, total memory and number of processors.

**Fleet** opens with the graph visible. Use **Graph** to hide or show it.
Lines from **This device** show how you open each Station. A solid
green line marks the route in use. Dashed
lines are saved routes. Arrows between Stations show which way a task
connection or SSH tunnel goes. Select a host to focus its card without
switching Stations or changing your draft.

- Select a device route to manage **Stations you can open**. Saving an
  address alone gives the open Station no permission to send tasks.
  **Last connected** tells you when this device last reached the Station.
- To send work, select **+** on the open Station and choose a saved
  destination or enter another address. You can also start from **+**
  on an eligible destination. Review the direction before requesting
  access. The receiving Station must approve the request.
- Select a task access label to **Check connection** or **Review task
  access**. Look here for the last check and the online Station’s version
  when available. The check tests the saved address. The receiving Station
  still decides whether to accept work.
- Select **SSH tunnel** to manage the computer connection.

**Incoming connections** lists grants on the receiving Station. Use
**Review incoming access** to inspect or revoke them. An incoming grant
doesn’t create a return route.

### Choose a Station for a Project task

Enable **Station Fleet** on the sender and on each receiver you want to
compare. Choose **Find an available Station** in the delegation dialog.
Select up to four paired Stations. **Check availability** sends the portable
Project and folder identifiers to just those Stations. A folder identifier
can include a private repository name. The prompt stays on the sender.

The comparison checks the offered folder and selected worker. It recommends
the Station with the fewest active incoming Project turns, breaking ties by
known free slots and then list order. Review **Use** and the destination in
the task summary. **Delegate** checks that destination again. No slot is
reserved during comparison. If another task takes the last slot, keep the
draft and check again. A lost response is a reason to look up the original
attempt before retrying.

After a peer accepts the task, choose **Open task** on the sending Station.
You can also find it again in **Chats** by its task description. With
**Paired Station chats** off, the task shows the receiving Station, status
and read-only text replies. Long replies can show a partial answer.
With the preview on, open the task in **Chats** to reply on the receiving
Station. Open **Details** (or **This chat** in the classic dock) and look
under **Task** for the original status, session ID and evidence.
The receiver must be reachable and allow this connection to read
and continue the conversation. Read access alone leaves the transcript
locked. Replies keep the original task result intact. To send a new task
back, set up and approve a connection in the other direction.

Sign in on the receiving host or use an owner Device to attach a Project
or manage its incoming Tasks. An operator token alone cannot do either.
Fleet reports model sharing only to a Device with `inference:invoke`.

On the receiving Station, open **Fleet** and choose
**Manage capacity**. Enter a whole number in **Simultaneous tasks** or
clear the field for no limit. To pause new work, turn off **Accept new tasks
and replies from connected Stations**. Choose **Save capacity** to apply
the change. Existing turns can
finish. An uncertain turn keeps its slot until
Station knows how it ended. The setting survives restart and stays in force
when the preview is off. Re-enable the preview to change it. This limit
covers all offered Project folders on that Station. It does not limit local
work or set a spending budget.

### Assign a ready Flow issue

Enable **Station Fleet** on both Stations. Sign in as the sending owner and
open a Project with a local workspace. On its **Tasks** page, open
**Assign to another Station**. Choose a
ready GitHub issue, the destination Station, a folder if needed, and a worker.
**Assign issue** sends the issue reference with instructions to the worker.
The sender checks the Project again and claims the issue through Flow before
sending. The receiving Station needs access to the repository and issue.

The same GitHub issue may appear on several Project boards. This Station
allows one open assignment for that issue across those boards. A local Task
for the same verified issue also waits while the assignment is open. Cancel
a waiting assignment before starting it locally. Other Stations with their
own local Flow folders do not share this lock.

When a Station is busy, paused or unreachable, the request can wait on the
sender. Choose **Try sending** or **Cancel** while it is waiting. After the
request leaves, use **Check status**. Closing the app, removing a connection
or losing a reply does not release the claim. Station checks the original
attempt and releases the claim after confirmed refusal or completion of the
matching turn. If the grant changed, check the original receiver before
starting another assignment. The assignment does not change the GitHub issue.

### How execution works

A task connection lets this Station reach another Station and
**delegate execution** there. People set it up under **Station → Other
Stations** with **Connect for tasks**. Enrolled peers use a scoped outbound credential;
an SSH tunnel is another transport for those authenticated requests.
Delegating a task posts the canonical Environment + Agent target to the remote
Station's delegation API over the selected authenticated route — the work runs on that machine, with *that machine's*
own agents, credentials, and workspace, and it persists in *that machine's*
own event store. The remote Agent can use tools and change its workspace
within that Station's grants, confinement, and approval policy.

The remote sessions that show up in the home work list are a **read-only
visibility layer** over the second relationship — not a third kind of
access. The list does not control the work. The remote Station owns execution
and applies its own policy to the delegated request.

That list includes the external Claude, Codex, OpenCode and Grok sessions the
remote Station found on its own computer. Each Station finds sessions only on
the computer it runs on, while it is running. There is no separate
per-computer daemon, and this Station never reads another computer's provider
files itself. Opening a remote row shows its history read-only, labeled with
the computer it lives on, and pages older turns on request. The composer stays
disabled with the reason: to continue the session, open Station on that
computer. A host without the `remoteSessionHistory` handshake flag says it
cannot show remote sessions rather than opening an empty transcript.

The connection's credential belongs to the whole Station. To see remote
sessions, sign in on the host or use one of the
[owner’s own devices](../security/remote-access-threat-model.md#owner-device-standing-2026-11-02)
with permission to operate Tasks. An operator token alone does not prove
ownership. Home checks access and shows the next step if the Station
refuses the read. The chat dock and Fleet skip background session reads
for operator tokens and devices without that permission. A hosted Station
offers neither the list nor the reader.

In **Add computer → Run work on another computer over SSH**, enter the host
and choose **Test connection**. Station uses the server computer's OpenSSH
configuration for the user, SSH port and key. Editing the host requires a
fresh test. Enter the remote project folder. Expand **Name and Station port**
to set a display name or a custom Station port (1–65535). Choose **Save
computer** after a successful test. The test checks SSH access only.
Saving a computer grants no Task access.

**Connect** checks the Station and project folder. If the Station requires
application authentication, use an enrolled Station connection. The SSH
worker cannot enroll itself.

**Stop** closes this Station's tunnel and keeps the saved computer. It
leaves the remote Station and running Tasks alone. Starting work on the
verified computer tries to reconnect automatically. You can also choose
**Resume**. Both paths check the saved host, Station identity and project
folder again. If any changed, check the SSH alias and
folder before retrying. Add a different computer separately. A failed
[SSH connection](../../src-server/services/ssh/ssh-environment-service.ts)
doesn't switch the Task to a direct peer connection.

A Task selects a Station by its identity. If several SSH entries lead to
the same Station, Station cannot tell which folder you intended. Open
**Computers**, compare the folders and choose **Manage computer → Remove this computer**
on each extra entry. This leaves the remote files alone. If Station refuses
removal, the confirmation says so. You can cancel and check your access
or retry there after a connection failure. The
[Task launcher](../../src-ui/src/components/chat-dock/DelegationLauncher.tsx)
checks the saved entry again before sending. If it has disappeared or
changed, your draft stays open so you can review the destination.

**Save an encrypted broker route** — in a native shell, **Add computer** can
save a Station address, broker address, and exact Station enrollment. A separate
invitation and out-of-band comparison can approve the Station signing key.
Neither action connects the route, signs in, pairs a Device, or grants Project
or compute access. After the separate Device setup, **Use this Station** selects
a configured route for account sign-in and bounded health and member Project
reads. Operator Workspace resources and contribution writes remain unsupported;
the CLI still excludes native broker routes from defaults and explicit targets.
See [Connections](connections.md) for the setup steps and the separate fresh,
public application, physical-device and release qualification limits.

### Starting a chat on a paired Station

With the personal-host **Paired Station chats** Feature Preview enabled,
New Chat can use a paired Station’s ordinary foreground chat API. Choose its
Agent & model and explicitly choose a Project from its own list, or No project.
The source keeps a dock tab; the receiver owns the conversation, providers and
credits. Replies, Stop and request answers go to that receiver. The bridge uses
its saved credential server-side and refuses agent-originated onward hops.

The dock uses the ordinary conversation body and live receiver events. Its header
shows a monitor icon and the Station name. New chats prefer a separately paired direct route.
**Continue elsewhere** uses the connection between Stations to list Projects,
import history and send replies, even if this device also has a direct
sign-in. Existing relay chats keep their identity and pending delivery keys.
Attachments use receiver staging and a separate upload grant. That grant
covers only uploads.
Full access, folder selection and local integrations are unavailable over relay.
Turning the preview off retains readable text and drafts while stopping remote
operations. Legacy chats require confirmed **Reconnect chat** before adoption.
This does not grant portable Project execution or change Task placement consent.
See [Station connections](../design/station-connection.md) and [starting work](../user/getting-started.md#start-your-first-chat)
and the [bridge design](../design/chat-composer.md#paired-station-foreground-chats).

### What a paired device may do, and full access

On a personal Station, first check whose device it is. Your own device
acts as you within the access you gave it. A device tied to somebody else
opens only that person's own records and the shared work their roles allow.
A device still waiting for you to confirm it is yours cannot use your access.
Check **Needs you** for a sign-in that needs your answer.

A paired device holds scopes: `orchestration:read`, `orchestration:operate`,
`terminal:operate`, and the elevated ones the operator adds to an
already-paired device, or keeps when approving a request that asked for
`coding:exec` or `approval:full-access`, as the Station app does (they stay off
unless the operator ticks them under **Change**; `station environment access
scopes` lists them all with their meanings). The operator can change them per device on the Station's
own host, or explicitly grant `access:devices` to an already-paired administrator.
One of the owner's own devices that already has a host shell can also change
ordinary devices' access, with the host browser's limits
([owner-device standing](../security/remote-access-threat-model.md#owner-device-standing-2026-11-02)).
That device can use the same commands remotely with `--station=<name>` and its
own credential. Without a global install, prefix these with
`npx @kontourai/station-cli@<tag>` (`nightly` for a nightly Station, otherwise
`latest`); a full-access refusal's command already includes the prefix. A
device may already hold `access:manage` from the historical default grant.
The CLI drops it on a scope change and shows the result. Check the before
and after values because you cannot add that grant back.

```bash
station environment access devices
station environment access scope <device> --add approval:full-access
station environment access scope <device> --remove approval:full-access
```

Open the Station menu, choose **Manage Station → Devices with access** and
choose **Change access** for the device. Changing the base level keeps extra
permissions. **Participate in shared Projects** replaces them with read and
operate only. The panel uses its authenticated credential. A client admitted to device management with
**Manage device access** (`access:devices`) can administer devices remotely.
Only the Station owner can approve a device as their own. An approver
acting for somebody else cannot change an owner's device or give another
device more access than the approver holds.
Only the operator can grant or remove **Manage device access**.
**Skip approval prompts**
(`approval:full-access`) alone cannot change device grants. Operator passkey
sign-in adds inventory access and per-action passkey confirmation for supported
changes. For Device pairing approval, the approver enters the requesting
device’s six digits on the consent origin before confirming. See
[Operator passkeys](operator-passkeys.md) (#3257).

A device tied to a person (a verified Tailscale identity or an account) is
also capped by that person's **Station group** (#3557). In **Member**, the
default, its effective scope is at most Standard (`orchestration:read
orchestration:operate terminal:operate`). In **Admin** its effective scope
can also include `coding:exec`, `approval:full-access`, `access:approve`,
`access:devices` and
`consent:decide`. The stored grant is never rewritten, so moving the person
back to Admin restores it. Moving a person to Member re-authenticates their
devices' live terminal and voice connections and takes back any full access
they had given, as removing the scope does. The operator changes a group
under **People** on the Station page (open it from **Settings → Pairing**) or with
`PUT /api/pairing/people/:principalId/group`; there is no CLI command for it
yet. When a Member's device asks for full access, the refusal says the group
is what stops it and points the operator at People, adding the device's own
`--add approval:full-access` command only if its grant lacks it too.

These are ceilings on the credential. On a personal Station, even an
Admin cannot use a member sign-in for the owner's terminal, Station
settings or device administration. Account-bound guests also have a
separate list of permitted routes. Use an operator-approved personal Device or the host
operator channel. The CLI reports this policy refusal distinctly.

**Full access** (`approval:full-access`) is the scope that lets a device put a
chat, an Agent's default, or a Project's new-chat approval mode at approval mode
`never`: the agent runs with no
sandbox and no approval prompts, as the operator. A device without it that
asks for full access is refused (`approval-full-access-not-granted`). On a
machine whose [managed policy](managed-policy.md#approval-mode-ceiling) caps
approval below full access, no device or operator has it, and the refusal is
the policy's (`managed-policy-approval-ceiling`). The
refusal names the device (its short id, and its name shown as plain text),
the Station that refused, and the exact command above, and it separates what
the caller asked for from what only the operator can grant. In a chat the
message is not sent and the chat is not marked failed: the draft returns to
the composer, with an explicit choice to send it at the chat's current mode. An Agent never gets full access through any
grant; a person has to choose it. Nothing is retried at another approval mode.

Removing the scope, whether with `--remove`, `--set` or in the desktop app,
takes back the full access that device had already given (owner decision,
#1796). Revoking the whole device does the same. For every conversation the
device had put at full access (its own full-access decision, its Auto
decision on a session it had unconfined, or a session it started at full
access), Station records a new decision of **Ask**, attributed to the
operator's revocation. Nothing is deleted from the conversation's history.

The sessions its grant had unconfined also run confined again (inside the
workspace), from their next turn, without restarting the engine. Station
checks the grant each time it hands the engine a posture: at every turn while
a decision stands, at the session's next start, and on the first turns after
the grant was taken back even when no decision stands (for example a session
at full access only because of its Agent's or the Station's default). A turn
already running finishes, but it cannot be given new instructions by steering:
Station refuses the steer and keeps the message for the next turn, which is
confined.

The command lists each session whose engine is still running unconfined as
"still unconfined" until its next turn, and a conversation whose sessions are
stopped or have already taken a confined turn as re-confined. The desktop app's notice offers **Stop now** on each running
session, which stops its engine at once; its next start is confined.

Some conversations stay at full access, and the command lists them without
changing them:

- a full-access decision the operator or another device made;
- another person's session whose full access comes only from its Agent's or
  the Station's default;
- a decision recorded before Station kept track of who made it;
- a live session started at full access before Station recorded who granted
  it ("unattributed host start"). At most 50 of these are listed, with the
  total.

The scope command prints both lists, and the desktop app shows the same after
the change.

A chat's full access does not carry over to every sender. A turn sent
from a device that cannot use it runs with normal approvals. A message
queued or edited on a device with limited access keeps that limit. Steering
from that device also limits what Station tools can do for the rest of the
turn. Sending again from a device with more access does not widen the turn
already running.

### People, groups and access tokens

A device approved with a person's verified identity or account is tied to that
person (#3557). **People** on the Station page (open it from **Settings → Pairing**), shown only to the operator,
lists everyone with a tied device, a group or a token, what each tied device
may use, and their personal access tokens.

A person's **group** caps every device tied to them. **Member**, the default,
caps the grant at Read, Operate and Terminal. **Admin** raises the ceiling
to include `coding:exec`, full access, pairing approvals and consent decisions.
Neither group opens routes reserved for the Station owner. A device keeps
what it was granted; when its person's group removes part of it, People shows
the device as **Limited by Member group**. Changing a group needs the operator
credential: the desktop app's local grant can view People but its changes are
refused.

When a refusal names the Member group, the operator can review the group
on People and the device's own grant separately. Raising the group ceiling
does not add `approval:full-access` to the grant or make the device the
Station owner's.

A **personal access token** (`stp_…`) lets a script or integration act as a
person, with Read or Read & operate, expiring after 30 days, 90 days, a year, or
never. It never exceeds what the person's group allows. The operator
manages people's tokens on **People**. The owner can make their own token
on their phone, tablet or other paired computer under **Settings → Pairing
→ Your access tokens**. A member whose Settings only shows Appearance and
Keyboard shortcuts can use the [token API](../reference/api.md#personal-access-tokens)
from a device tied to them. On People
the owner's tokens are one entry, **You**, without a group. The secret is shown once, when the
token is made. A token made from a paired device ends when that device is
removed or given another owner. Reducing the device's access narrows the
token too. Restoring access on the device does not widen the token.
A person tied by a Station local account can hold tokens too
(#3586): the token acts as the account without a browser session, sees only
the Projects the account is a member of, and stops working when the account
is disabled, signed out everywhere or deleted; re-enabling the account does
not bring back tokens made before it was disabled. No token opens a terminal
or voice session. With any other sign-in provider,
account-tied people cannot hold tokens. See the [API reference](../reference/api.md#people-and-station-groups).

## Relationship table

| | Direction | Trust model | What it unlocks | Persistence |
|---|---|---|---|---|
| **Paired device** | Device → this Station (the other device drives this Station) | A scoped, revocable device credential. Station never stores the device's private key. | That device can control this Station, within its actual granted scopes. | State lives on this Station. The paired device reaches it; it is not a copy of it. |
| **Remote computer (SSH)** | This Station → remote Station (delegated execution) | OpenSSH uses the configured agent or key file to authenticate the tunnel; protected Station APIs still require a separately enrolled scoped credential. | This Station can run delegated tasks on that machine, using that machine's own agents, credentials, and workspace. | Execution and its event-store record live on the **remote** machine — persistence follows execution, not the Station that requested it. |
| **Remote session (home work list)** | Read-only view of sessions on a connected remote Station, including work started there independently and external sessions that Station found on its own computer | The same authenticated peer credential over the connected SSH tunnel; forwarding alone grants no read authority. | Visibility into remote work; this list does not start or control it. | The session's authoritative record stays on the remote machine; the home list reflects it. |

## A third thing that is not delegation: fleet inference

Fleet inference, introduced in archive#1398, shares a contributed model
connection. That connection can use a local or hosted provider. Another
Station holding an
`inference:invoke` credential can ask this machine to generate tokens on that
model.

The distinction is exactly the one the table above draws, inverted:

| | Where the agent loop runs | Where the tools run | Where the record lives |
|---|---|---|---|
| **Delegated task** (enrolled remote Station) | On the remote machine | The remote machine's tools, credentials, workspace | The remote machine's event store |
| **Fleet inference** | On the *asking* machine | The asking machine's tools, files, workspace | The asking machine — the serving machine keeps only its own serve-side record of what it generated |

Only text generation moves. The serving path does not create an Agent Session
or run tools, and it does not receive filesystem access to the caller's
workspace. It does receive the submitted message text, which can contain code
or other workspace content; the configured provider processes that text. The
serving Station also writes a bounded serve receipt. A local GPU is one use
case, but a contributed hosted connection can incur provider charges.

The separate `inference:invoke` scope authorizes this completion API.
`orchestration:operate` alone does not, and an inference grant does not grant
Agent execution. A credential holding `inference:invoke` is refused permission
to change `fleetContribution` through the application configuration route.

Both sides are opt-in, separately. Nothing is contributed until the serving
machine's operator turns contribution on *and* names the connections; no
credential can invoke until someone mints a grant with the `inference`
preset. Neither happens by upgrading. See
[docs/design/inference-fleet.md](../design/inference-fleet.md) for the design
and [docs/reference/api.md](../reference/api.md#fleet-inference) for the
route contract.

## Why "delegated work is read-only" is a common but wrong conclusion

The home work list's remote-session cards show remote state. Delegation is a
separate request that can start an Agent and modify files on the target,
subject to its policy. Read-only presentation does not reduce that execution
authority, and the existence of a remote card does not grant it.

## Project sharing is a separate relationship

Project membership controls a person's participation, separately from the route
their Device uses. The account invitation and approved account-bound Device
flow already provides restricted Project catalogue/detail views and bounded,
read-only access to explicitly published shared Task lists, history, and
documents. Current membership and publication are rechecked through response
delivery. A collaborator does not need to contribute a computer, checkout, or
provider credentials to read that shared work. A Commenter can also reply when
their browser has the **Participate in shared Projects** grant.

The optional [Shared Task presence preview](deployment-authentication.md#let-a-guest-show-who-is-here)
lets a signed-in guest see who chose to appear in one publication. Showing
their own label requires a participating browser. A Viewer can do this
without gaining permission to post a message. One person on two approved
browsers appears once while either visit is visible. Each visit starts with
**Show when I’m typing** off. Only guests who can reply can turn it on.
Hiding one tab leaves the other tab’s visibility and typing choice intact.

The guest entry also mounts Project access controls. Administration requires
the appropriate current membership plus a separately approved Device
`orchestration:operate` or `relay:manage` scope; the UI does not confer either.
Base Project views remain metadata-only
and omit local paths, provider/model configuration, knowledge settings, and
layouts. See [deployment authentication](deployment-authentication.md#browser-invitation-entry)
and its linked source owners for the current guest boundaries.

Project Rooms support shared discussion, presence, revision-checked notes and
explicit Agent requests. Each action requires current Project membership and
independent transport permission. Only the Station's owner runs Agents there, with
current host execution permission and a verified Project execution root. Room participation
does not grant general Project mutation, repository setup, fleet access or
access to private work. Broader execution offers and independent-human
qualification remain separate work.

Explicit Room Agent requests capture only Task summaries already shared to the
Project, even for an operator. The immutable snapshot includes Task/share
identities, title, status and observation time, with shared-subset coverage;
it includes no private Task counts, descriptions or inferred goals. At most
16 summaries and 4 KiB of Task evidence fit within the existing context budget.
Unavailable or omitted evidence is labeled rather than treated as an empty
Project. Exact share and Task incarnations are checked before dispatch and
publication. Short owner fences coordinate TaskGraph, sharing and Room writes;
no such lock spans provider execution. Unsharing can withhold a pending answer,
but does not retroactively redact text already published in the Room.

A Device connects to a Station and authenticates as a principal. Several
Devices may represent one person through an explicitly approved binding; a
network address or device display name never establishes that relationship.
See [membership #488](https://github.com/kontourai/station/issues/488) and the
[two-human acceptance journey #497](https://github.com/kontourai/station/issues/497).
The implemented read and administration surfaces do not establish the full
independent-human journey. Physical two-person and browser/native qualification
remain separate acceptance work.

## See also

- [Add computer](../../src-ui/src/views/connections-hub/AddMachineModal.tsx)
  and [SSH creator](../../src-ui/src/views/connections-hub/SshComputerCreatorDialog.tsx)
  — the actual UI dispatch and server-owned probe/create calls.
- [Remote session reader](../../src-server/services/ssh/remote-session-reader.ts)
  — authenticated reads, two-second per-peer deadline, bounded fan-out, and
  separate unavailable/authentication-required results.
- [Delegation caller](../../src-server/tools/station-control-delegation.ts)
  — remote target admission and authenticated request forwarding. A
  station-control tool names the saved Environment to this Station's own route;
  the route forwards through the
  [remote forwarder](../../src-server/services/remote-stations/remote-station-forwarder.ts),
  which attaches the peer bearer in-process and bounds each request to the
  other Station.
- [Fleet completion service](../../src-server/services/inference/fleet-inference-service.ts),
  [routes and receipt policy](../../src-server/routes/inference/fleet-inference.ts),
  and [runtime composition](../../src-server/runtime/routes/runtime-routes.ts)
  — generation without tools and the separately stored serve receipt.
- [docs/reference/connect.md](../reference/connect.md) — device pairing protocol, offers, credentials, revocation.
- Computers → **Add computer** — the single entry point that asks which
  relationship you want, then opens the matching flow.
