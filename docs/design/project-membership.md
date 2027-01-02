# Project membership and device enrollment

> **Status: mixed specification and implementation record; current-owner check
> 2026-09-26.** The dated initial proposal and its statements about missing APIs
> are retained below. Current gated implementations include the
> [membership service](../../src-server/services/projects/project-membership-service.ts),
> [HTTP routes](../../src-server/routes/projects/project-membership-routes.ts),
> and [runtime composition](../../src-server/runtime/bootstrap/station-runtime.ts).
> Account-aware principal resolution and device bindings have also advanced
> beyond the initial "Current seams" description. Use
> [Deployment authentication](../guides/deployment-authentication.md) for current
> enablement and limits. Source presence does not prove complete shared-resource
> admission, production enablement, or the real two-human/device journey.

## Retained specification and updates

> Implementation update: local username/password enrollment and manually shared,
> single-use invitation links are the first account path. No mail service is
> required. The membership store/service, operator/admin controls and standalone
> account entry implement these boundaries. The personal Task room also admits
> members to individually shared Task incarnations as described below; complete
> shared-resource admission and real two-human/device acceptance remain incomplete. See the
> [deployment authentication guide](../guides/deployment-authentication.md).
> An optional email restriction still requires provider-verified contact evidence.
> Possession of a general link is an explicit invitation capability, never a
> claim to own an email address or a grant of device/compute authority.

> Status: initial verified-tailnet identity and explicit device binding approved
> by the owner on 2026-09-12 for [#1513](https://github.com/kontourai/station/issues/1513).
> When approved, this document specified the contract and claimed no
> implemented API. The membership service, routes and runtime composition
> named in the banner above have since shipped under
> [#488](https://github.com/kontourai/station/issues/488) (closed);
> [#497](https://github.com/kontourai/station/issues/497) still owns the
> two-human acceptance journey.

## Outcome and vocabulary

An owner shares one Project with a collaborator. The collaborator can see
Project-shared work, contribute where permitted, and start independently
attributed work on separately approved compute. Joining does not offer the
collaborator's files, credentials or computer. A viewing device needs neither
an agent engine nor a checkout.

Project roles are not Station groups. A Station group (Admin or Member, #3557)
caps what any device tied to a person may do across the Station; a Project role
says what that person may do in one Project. Neither grants the other.

Use **Device** for what connects and **Station** for what it connects to, as
[the glossary](../glossary.md#station-device-client) requires. In this document,
"client software" means the UI/SDK on that device, not the glossary's **Client**
(agent app). A principal is the actor identified by authentication; it is not
a connection destination. A Project is the scope of participation. A computer
is a possible execution location, not a person or a membership record.

| Relationship | Cardinality and authority |
| --- | --- |
| Person and devices | One person may bind several independently revocable device grants |
| Computer and Stations | One computer may operate several isolated Station instances |
| Person and Projects | One person may have different membership in each Project |
| Project and computers | A Project may use multiple explicitly offered execution locations |
| Organization and tenants | An organization need not equal one tenant, Station or computer |
| Package and installation | The same package may have independently owned installations and data |

A local Station may manage work and execute it in one process. A peer receiving
an ordinary delegation owns that execution Session; inference-only sharing
leaves the caller's agent loop and Session in place. Neither path establishes
membership. See [peer pairing](station-peer-pairing.md) and
[portable Project identity](portable-project-identity.md).

## Current seams and limits

[PrincipalRef](../../packages/contracts/src/principal.ts) separates human,
agent, service, tenant and remote Station (`station:<id>`) attribution. Under
[authority model v2](principals.md#principals-and-project-roles-authority-model-v2-2026-12-20)
the [request resolver](../../src-server/runtime/bootstrap/orchestration-request-principal.ts)
without an account session names the principal a device is bound to: its
person, the remote Station of a delegation credential, or the operator. The
operator credential, home possession and a device bound to the operator are
the operator, and a WhoIs identity never re-identifies them. A Tailscale
identity with no other proof is that person. The same device resolves to the
same principal on every route.

**Who is held to Project roles.** The operator passes every Project check, by
the operator policy. Every other person is held to their Project role, however
they connect: an account, a device bound to them, or a Tailscale identity.
A person sees no Project until added to it. A remote Station is never a
member and holds no Project role. The one rule is
[`accountMemberCaller`](../../src-server/runtime/bootstrap/account-member-caller.ts),
and background work reads the same rule through
[`createProjectPrincipalPermission`](../../src-server/services/projects/project-principal-permission.ts).

**The Project itself.** A member with `edit` writes the Project brief
(`goal`, `instructions`) and its description. The Project owner or Station
operator can rename the Project. On a personal Station only the Station
owner acting in person with full standing can delete it. Other Project
settings stay with the operator.
Agents never write the Project brief or settings, or delete a Project: they
propose, and a member with the role applies.

For the exact account, pairing and membership surfaces listed in the
[deployment authentication guide](../guides/deployment-authentication.md), a
current local-account cookie session names the person. In a paired browser
it takes precedence over an operator pairing. An account-bound Device needs
its matching account. Serve WhoIs records where the request came from and
grants no membership or operator authority. Two devices bound to the same
identity are one person; linking different identities of one person is later
work (RD-3). [Identity sources](identity.md) remain provider-qualified.

[SessionAuthorization](../../src-server/services/orchestration/session-authorization.ts)
checks persisted tenant and owner bindings. It does not by itself authorize a
second member to read the owner's Session. A Project-sharing implementation
must add an explicit shared-resource authorization path; weakening the owner
check globally would expose private work.

The [pairing service](../../src-server/services/ssh/device-pairing-service.ts)
stores device grants, verified requester provenance and the person binding an
approval chose. Provenance alone never binds a device to a person. A device
marked `unconfirmed` acts as itself until the operator answers. The
[tenant middleware](../../src-server/runtime/bootstrap/runtime-tenant-context.ts)
authenticates deployment routing; a tenant-only principal cannot satisfy a
human-specific membership action.

## Recommended first identity contract

Use the existing verified Tailscale Serve identity source for the bounded
self-operated two-human pilot. Require distinct verified subjects for the two
people. Keep single-operator local use available with no external identity
provider. Hosted Kontour accounts remain a separate adapter under
[#489](https://github.com/kontourai/station/issues/489), after its external token
contract is approved. Cloud IAM authority never substitutes for Station access.

Add a durable, server-owned **device-to-principal binding**, separate from the
wire scope string and Project membership. Its semantic fields are:

- exact Station identity and device-grant identity;
- the existing provider-qualified human PrincipalRef;
- a unique approval identity, with active/revoked state derived from the device grant;
- issuer/source evidence, the approving actor and operation identity;
- approval time and revocation through the associated device grant.

The initial binding lasts until that grant is revoked or replaced; pairing
offers expire after their existing bounded window. This is not a promise to
observe identity-provider account revocation while the device connects directly.
A finite binding/reauthentication policy is a later explicit contract change.

This is a proposed persisted contract, not a new public PrincipalRef grammar.
Clients cannot supply a trusted binding object. Establish the binding only
when the pairing request captured verified ingress identity, the device proves
the one-time offer exchange, and an authorized Station operator explicitly
approves the link. The operator approves the captured verified subject, not a
subject supplied in the confirmation request. Use a one-time, short-lived challenge tied to that Station, device,
subject and action. Verification, replay consumption and publication must have
one durable completion boundary; an uncertain result is inspected, not replayed
as a second grant.

On later direct/SSH connections, a valid device grant plus its active binding
resolves to the same human. If a current verified ingress identity disagrees
with the binding, refuse and require explicit relinking; never choose whichever
identity has more access. A device with no binding retains existing personal
behavior, but cannot masquerade as a verified shared-Project member. Sharing an
operator credential is not the enrollment path.

A second device repeats this proof for the same human. A person removing a
device revokes that device binding/grant without deleting Project membership.
Removing membership prevents that person's access from every device. Account
linking between identity providers requires a separate explicit ceremony;
matching email, display name, machine name or local path is insufficient.

Legacy events keep their original author. A new binding changes future acting
identity, not the authorship or access class of old work. Historical Session
access or account migration requires an explicit resource policy; no global
alias makes every device-owned Session shared.

## Membership, invitations and shared resources

The authoritative Station stores membership against exact Project identity,
with a revision, current status, principal and allowed actions. A slug alone
is not portable Project identity. Begin with an exact Station/Project binding;
consume portable identity only where its existing contract is available.

An invitation names one Project, an intended verified recipient, a bounded
permission offer, expiry and the authorized inviting principal. Possession of
an invite is permission to attempt acceptance, not membership. Acceptance
requires authenticated recipient identity, current inviter authority, an active
Project and unconsumed invitation. Consume and record membership atomically.
Do not auto-join from a link preview, email match or broker account listing.

Joining also records its time and the number of the last message in each
channel, in the
[membership store](../../src-server/services/projects/project-member-joins.ts)
on the Station. No route returns it and it changes nobody's access: members
read a channel from its beginning. Leaving stores the same. A change of role
leaves it alone; somebody who leaves and joins again gets a second record. Members from before this
existed are recorded as unknown.

The initial action model distinguishes viewing shared work, discussion,
document editing, starting work, approving work, managing members, managing
extensions, managing layouts and managing compute contributions. The
`manage-layouts` action is held by owners and admins; contributors and viewers
cannot mutate shared layouts or promote a personal Board. Personal Project
layouts retain principal ownership and require current Project `view` plus
[Project policy](../reference/contracts.md#personal-project-layouts-2996); they
never grant access to another Project. Friendly role presets select
these actions. Commenter grants only `view` and `discuss`. Device approval
independently limits which actions a browser can submit.
Only an authorized owner/admin may grant actions within their grant authority.
Reject removal of the last active owner unless ownership transfer commits first.

Turning sharing on for a Project (`POST .../access/enable`) needs Station
operator authority, separate from any membership. Until then, the
administration read `GET .../access` is refused with `403
project_access_forbidden`, as it is for a non-manager. That refusal carries
`ProjectAccessRefusalDetails` (#4302). The service reads the sharing state only
after the caller has human authority and current operator credentials,
home-possession or owner-device standing, or a
Device-bound operator passkey session, and passes HTTP admission for
`POST .../access/enable`, including pairing scope and the account-bound Device gate. That caller learns `off` (and that it can enable)
or `on`. Everyone else gets `undisclosed`, the same for a shared, unshared or
missing Project.

Turning sharing on also writes a missing Project identity. Where that would have
to be guessed, it answers `409 project_setup_unfinished` with what is in the way
in `details.obstacle` and shares nothing
([obstacles](../reference/api.md#durable-project-creation)).

For a personal Station Task room, the
[member admission](../../src-server/runtime/routes/task-member-admission.ts)
composes the current account-bound Device and Project membership with the exact
Task incarnation, share and portable Project identity. `view` admits discovery,
history, document and presence reads; `discuss` admits messages; `edit` admits
edit planning. The account-bound route inventory does not admit batch settlement,
attachments, Task memory, personal Task review or personal Agent requests.
The [Shared Task agents preview](task-room-agent-requests.md#shared-work-negotiation)
has separate, publication-bound routes requiring `execute` and a participating
browser. With **Task review** also enabled, eligible members can
[comment on a published answer](../reference/api.md#shared-answer-comments)
and inspect decisions. A Contributor can preview and send selected feedback
from other members to the original Agent. Accepting the latest answer also
requires `approve`. The server captures the requesting member's revision
and rechecks it through delivery. The service notifies
in-process subscribers synchronously after a committed membership change, with
the Project, principal and committed revision. Listener errors are isolated;
notifications are not durable across a process failure. A stream whose captured
admission is no longer current closes, with a 15-second idle recheck as a
fallback. Missing and unpublished Tasks give the same response. Membership
grants no host execution or private Session access. The local account and
route tests exercise two principals. Independent human use remains unverified.

**Guest visibility.** The [presence preview](../reference/api.md#shared-task-presence)
uses the same Project `view` action for observing and volunteering a label.
Publishing also requires an approved participating browser and explicit
confirmation for this visit. A Viewer can show a label. Sharing typing
also requires Project `discuss` and a live visible visit. The guest makes
that choice separately each visit. A read-only observer can see both signals
without publishing either. The signed account, Device grant, membership
revision and publication must stay current. The roster excludes the reader
and anyone who merely holds a role. Hiding a visit leaves the person's
membership, messages and access to published work unchanged.

**Shared Task Agent configuration.** The private
[configuration check](../../src-server/services/projects/task-room-shared-agent.ts)
requires `execute`, the Agent's audience and an explicit model-only policy.
It compares the current publication, member revision and account before and
after loading the Agent. It accepts only a named, enabled Ollama connection
with default local settings and an exact model on the allowlist. The EventStore
tracks Agent and provider generations across Station writes. Restoring
identical settings through Station still invalidates the original grant.
Offline file replacements outside Station are outside that guarantee. A local URL alone cannot establish where a model runs.

For direct browser sign-in, the
[authentication owner](../../src-server/services/identity/deployment-authentication-service.ts)
can capture a private reference to the original provider session. After
restart it compares the issuer, principal, session ID and timestamps with
the live provider. A new login by the same person cannot replace the original.
Browser and native application continuations have another revocable grant
that this reference cannot verify. Both remain unsupported for shared work.

The private [standing check](../../src-server/services/identity/shared-task-standing.ts)
pairs that session with the approved Device on the same request. Both
must name the same local account. The [pairing service](../../src-server/services/ssh/device-pairing-service.ts)
checks account status and effective Device access again on recovery.

| What changed | Can earlier work continue past this check? |
| --- | --- |
| Restart with the original session and Device | Yes, while both remain current |
| New sign-in or replacement Device | No |
| Removed and restored `orchestration:read` or `orchestration:operate` | No. Removing either retires the original grant ID |
| Personal token, relay alias or missing account directory | No |

The first capture stores a random grant ID in the private
[Device record](../../src-server/services/ssh/paired-device-record.ts).
Ordinary pairing writes no such ID. The reference contains no bearer
credential and grants no Project or model access.

The [local provider tests](../../src-server/services/identity/__tests__/local-account-provider.test.ts)
reopen both stores and check the original approval. The
[configuration tests](../../src-server/services/projects/__tests__/task-room-shared-agent.test.ts)
exercise a session revoked during the Agent read. The
[shared requester](../../src-server/services/projects/task-room-shared-service.ts)
retains the reference in its private journal. The inbox checks the original
grant again before model dispatch and answer publication.

Private Sessions remain private by default. New Project work must explicitly
record whether it is Project-shared. Sharing existing work requires a review
of the selected conversations, artifacts and resource references; selecting a
Project does not publish every file in its working directory. Store a trusted
resource-to-Project/visibility binding rather than accepting public metadata as
ownership. Keep author identity separate from read access policy.

## Shared access must not inherit personal-device breadth

Existing personal device presets can reach host-wide API surfaces; they are
not safe guest credentials merely because the request now has a person id.
Before enabling the first collaborator, either provide a bounded Project-only
access surface and credential breadth, or finish member-aware authorization for
every reachable surface. Keep Project actions separate from wire scope tokens
and do not widen an existing default preset.

The first member journey must refuse unrelated Project/configuration/plugin
listings before their data is read, not hide them only in the UI. A reduced
shared-Project interface may expose only the operations already qualified;
ordinary Station UI bootstrap must not be made to work by handing the member
an operator or broad personal credential. #488 owns that admission and #490
owns the wider store inventory.

## One composed authorization decision

An action is allowed only when all applicable conditions hold:

1. The request resolves to the current authenticated principal and tenant.
2. The device grant permits the operation and is not expired or revoked.
3. Current Project membership allows the requested action.
4. The exact resource belongs to the selected authorized scope and visibility.
5. An extension action has the current installation/contribution grant.
6. Execution uses a receiver-approved contribution, workspace and budget.

A member is never the operator for Station plugins: installing, updating,
removing, configuring, granting and turning off a plugin are the operator's, and
a member asks instead ("Ask to add", a plugin proposal by git URL). Project
plugins, managed by `manage-extensions`, are later work.

An agent records its own identity and the person/standing grant authorizing
its action. It never acquires the owner's broader permissions by executing on
the owner's computer. A member may start work without receiving terminal
access. Permission to use an agent is not permission to read its credential.

Implement the decision at the owning service/store seam and reuse it across
HTTP, CLI, MCP, live streams and background delivery. A route's tenant header,
a client-supplied role, or a plugin-supplied permission name is not authority.
Missing, stale and unavailable authorization fail closed with distinguishable
outcomes. Recheck after asynchronous preparation and immediately before the
commit or external effect; record the actual membership/grant revision used.

The service's `withProjectAction` leases the exact Project incarnation,
checks the expected actor and requested action, and supplies a synchronous
currentness check to the domain mutation. `currentActionAdmission` repeats
that admission for delayed responses and stream delivery. It answers yes or
no, and throws when access could not be checked, which allows nothing and is
not a refusal either. These helpers do not grant device, source, or compute access. Their caller must compose those
independent checks; the Room access adapter does so through its runtime ports.
The focused access test exercises contributor writes, viewer reads with writes
refused, stale-actor refusal, revoked transport, and storage that cannot
answer. It does not establish a production two-person browser journey.

## Project agent authoring and tool acquisition

The scoped `/api/tool-library` surface permits current Admins and Owners to
create/edit constrained agents bound to the exact local Project ID. Owners can
narrow the default all-shared-sources policy. Operators install sources;
Project admins request missing permitted sources through a durable Inbox item.
Operator installation approval does not widen a selected Project policy.
Personal OAuth remains owned by the requesting principal and Project. **Give to
agents** checks current Project authority and tool-source policy. The attachment
references the installed instance and starts with Ask for that source.

A Project Agent can also have a named
[maintainer](../guides/agent-configuration.md#name-a-maintainer) (#6397). The
[stewardship service](../../src-server/services/agents/agent-stewardship-service.ts)
requires current Project `execute` to hold or accept that role, and the role
adds no membership action. It can only stop work: a suspension, or a
maintainer who loses `execute`, refuses the Agent's turns until someone with
current authority resumes or accepts it. A restored membership does not.

**My access** projects Station authority and current Project roles without
promoting an account merely because its browser also presents an operator
credential. These authoring leaves are separately admitted for account-bound
Devices; the legacy Agent mutation and direct Agent/orchestration HTTP turn
gates remain unchanged. Any viewing member may list the Project's active viewing members with
current names (`GET …/members`, #4799): the people a room message may mention.
A structured mention grants nothing; mentioning a non-member is refused.
On a personal Station only the Station owner can ask an Agent in a Project
Room or channel. Shared Task requests have their own rules. Project Room
requests also need Project `execute` and `view`, transport and host execution
permission, and a verified Project execution root. Their captured
Task evidence includes only summaries already shared to that exact Project;
authoring or Room participation grants no operator authority. See
[Shared Projects](../guides/agent-configuration.md#shared-projects),
[route authority](../../src-server/runtime/routes/tool-library-runtime.ts) and
[Project transaction owner](../../src-server/services/projects/project-membership-service.ts).

## Agent audience

> Status: the declaration and the list/read/turn refusal are implemented for
> [#3276](https://github.com/kontourai/station/issues/3276). Member turns, and
> the intersection authority they must run with, are
> [#3277](https://github.com/kontourai/station/issues/3277).

An Agent declares who besides the operator may use it in its versioned
`audience` ([contract](../../packages/contracts/src/agent.ts),
[reference](../reference/config.md#audience)). The audience is not a principal
list. It names a Project action or role set, and it is composed with the
current membership of the request's resolved `PrincipalRef.id` in the Agent's
owning Project. Absent means operator only, so every existing Agent stays hidden
from members.

**Who is a member caller.** A member caller is a request that acts for a
person other than the operator: an authenticated account session, a personal
access token tied to an account whose standing is current (#3586), a
station-control tool call whose session a person owns (#2377 slice B), or any
other person however they arrived, such as a Tailscale identity or a device
bound to them (`via: 'person'`, authority model v2). One rule,
[`accountMemberCaller`](../../src-server/runtime/bootstrap/account-member-caller.ts),
decides this for the Project routes, the Project catalogue, `/events` Project
frames and the Agent audience gate. An account credential that does not
authenticate, a token that no longer resolves, and a station-control call that
resolves to no principal are no caller at all: they read no Project and are
admitted to no Agent. Only the operator keeps the operator's rules; every
other person is held to their Project role, and a remote Station is no caller.
Device and Station identities are not Project members. Account-bound
Devices also pass through the account gate before audience is consulted.

**What a member caller gets.** The
[Agent audience gate](../../src-server/runtime/bootstrap/agent-audience-gate.ts)
decides what a member sees on the Agent routes open to them.

- the Agent lists (`GET /agents`, `GET /api/agents`) and `/api/boot`'s
  `agents` section contain only admitted Agents, each as
  `station.member-agent/v1` (slug, name, description, Project); prompt, tools
  and engine configuration are excluded. Boot uses the same caller decision
  and projection as the lists;
- an Agent that is unknown or not admitted returns the same uniform
  `404 Agent not found` on admitted `/agents/:slug/...` and `/api/agents/:slug/...`
  routes, and when named as the `target.agent` of
  `POST /api/orchestration/chat`, `/chat/delegated`, `/chat/background` or
  `/delegations`;
- a turn on an admitted Agent is refused with `403
  member_agent_turns_unavailable`: `/agents/:slug/invoke` and `/invoke/stream`,
  `/api/agents/:slug/chat`, `POST /agents/:slug/tools/:toolName`,
  `POST /agents/:slug/mcp-prompts/run`, the four
  orchestration routes above, and `.../chat/:id/continue` and
  `.../delegations/:id/continue`. Read-only leaves of an admitted Agent
  (health, tools, workflows, binding, MCP prompts) get the same refusal;
- on a personal Station, the person gate reserves Agent catalogue changes,
  tool and workflow edits and standing grants for the Station owner. It refuses
  these requests by address (`403 station_owner_only`) before looking up a slug.
- members cannot use `respondToRequest` on `POST /api/orchestration/commands`
  or inspect a chat's input or approval requests while member turns are
  unavailable. The direct `POST /tool-approval/:id` route checks separately.
  On a personal Station the [approval registry](../../src-server/services/approvals/approval-registry.ts)
  requires a reader who owns the chat or holds the Project's `approve` action.
  If Station cannot identify the chat, only the Station owner can answer.
  Other callers get the same response as for a missing approval. If someone
  other than the Station owner started all or part of the chat, an eligible
  caller can deny the request but nobody can approve it.
- members use their own `/api/me/notifications` inbox. The Station-wide
  `/notifications` routes are for the owner.

Members can read their own history under `/agents/:slug/conversations`. Running a model to regenerate a title or
generate a summary is reserved for the Station owner.

**Addresses outside Projects.** Outside Projects a member reaches only
the one list of addresses a person may use
([`personRouteAllowed`](../../src-server/runtime/bootstrap/account-bound-device-gate.ts)),
however they arrived: an account session, an account-bound Device, a
phone tied to a Tailscale login or a person's token. The list holds the
person's own records, the live streams that filter by reader, member
search, the apps a person may see, and the Agent routes listed above.
Other private addresses answer `403 station_owner_only`
("This is for this Station's owner."), decided by the address alone. An
address joins the list only once it is shown to filter by person. Among
those not on it: other `POST /api/orchestration/commands` commands, the
global `POST /invoke`, `PUT /config/app`, `GET /integrations`, scheduler
jobs, `/api/skills`, `/api/attention` and `/api/live-activity`. Agent tool
calls made for a person are held by the Station Control policy instead.

**Authority rule for member turns (R2).** When #3277 admits a member's turn on
a member-facing Agent, that turn's effective authority is the intersection of:

1. the Agent's declared tool and data scope (its tools, integrations and
   knowledge roots), and
2. the member's own current access: membership actions in the owning Project,
   Station Control and knowledge reads as that member (slice B), and only
   credentials bound to the Agent or the member (#3279).

A turn never runs with the operator's ambient authority: operator tool tokens,
host shell or file tools, other Projects, or other members' conversations. Each
tool call rechecks both sides at its own boundary, so revoking membership or
narrowing the audience takes effect before the next effect. The tool view must
be resolved from the intersection before the engine starts. Leaving a tool out
of the prompt does not remove it. An engine that cannot enforce the
intersection per tool must not run member turns.

The direct Agent and orchestration HTTP surfaces listed above continue to
refuse member turns pending that intersection-authority path. This restriction
includes an account member's station-control dispatch into a Project where it
holds `execute` (#2377 slice C2a). It does not describe the separately admitted
Project Room Agent request path documented above.

## Revocation and concurrent work

Use revisions to prevent a stale invite or grant update from restoring revoked
authority. Reads, replay pages, search results and subscriptions reauthorize
before delivery. Pending mutations reauthorize at commit. Device/account
switches must discard reusable authorization state and cannot redirect queued
work to a same-named Project on another Station.

Membership revocation stops new admission and future delivery. Request
cancellation of active execution and report its actual result. A provider that
already accepted work may continue producing effects; a cancellation request
must not be reported as proof it stopped. Interposable tool effects reauthorize
at their own boundary. An engine without enforceable per-effect revocation
cannot advertise immediate revocation of already-running work. Record that
capability limitation before offering it to shared Projects.

Retain immutable authorship and execution receipts. Already downloaded
plaintext cannot be recalled. A disconnected client does not authorize a new
Project home, duplicate execution or migration to another computer.

## Delivery and proof

1. Implement binding/invitation/membership storage and the composed service
   boundary with real persistence, replay and revision-race tests.
2. Integrate request principal resolution and shared-resource admission without
   broadening existing owner-only Session reads. Add read/discuss first.
3. Integrate edits and separately authorized execution, then plugin actions and
   scoped computer contributions. Keep unavailable operations explicit.
4. Run the real two-person journey from #497: viewer refusal, contribution,
   separate concurrent work, two devices for one person, private-resource
   refusal, wrong-tenant/Project ids, revoked membership, expired/replayed
   invitation, conflicting identity, runner loss and duplicate submission.

The tests must exercise route/service/store/background callers, not just role
helpers. Device and provider evidence remain distinct from fixture checks.
The pilot requires an actual second human identity; two tabs sharing one
credential do not meet acceptance.

## Initial implementation boundary

Today, when Station asks **Whose device is this?**, only the operator can
choose **This is my device**. For a verified Tailscale login the answer
applies to everything under that sign-in. Review it in **Manage Station →
Devices with access → Tailscale sign-ins**.

The following describes the original pairing flow. The pairing approval
route accepts an optional `bindVerifiedIdentity: true`.
An operator credential, a freshly verified local-grant operator, or an
`access:approve` device bound to a person may select it for a device request
carrying verified tailnet provenance. The server derives the subject and
approving principal; neither is accepted from JSON. The ordinary bodyless
approval binds the device to the operator ("This is my device"), which only the
operator may do; an approver acting for a person must bind the requester. The request id, proof and existing offer
expiry bind the one-time exchange; binding and device credential are persisted
atomically in the paired-device registry.

Host pairing UI exposes a default-off checkbox for verified tailnet requests.
Bound credentials resolve the same person over direct connections; conflicting
ingress identity is refused. Revoke the device or explicitly re-pair to change
its binding. Legacy grants and historical attribution remain unchanged. Hosted
binding is refused until tenant-safe device custody is implemented. Project
membership, invitations and shared-resource permissions above remain separate
work under #488; this initial slice does not enable shared Projects.

The optional stored field is additive for current unbound registries. Older
strict registry readers reject bound records; do not downgrade an active home
containing bindings to a server that does not understand them.

## Owner decision

The owner approved the initial verified-tailnet identity plus explicitly
approved device binding for the self-operated pilot on 2026-09-12. This chooses an identity
and approval contract; it does not authorize new hosted identity providers,
cloud purchases or production deployment. Until implemented and verified,
existing pairing remains the supported path and shared-human membership stays
unavailable. [#1513](https://github.com/kontourai/station/issues/1513) records
the decision; this document owns its implementable semantics.
