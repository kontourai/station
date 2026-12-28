# Design: Principals — what "people" means in Station, and when it changes

> **Status: mixed historical decision record; current-owner check 2026-09-26.**
> Preserve the dated decisions below as rationale, not a current claim that
> account authentication or membership APIs are absent. The runtime now
> composes optional [account authentication](../guides/deployment-authentication.md)
> and [Project membership storage](../../src-server/services/projects/project-membership-runtime.ts);
> [request principal resolution](../../src-server/runtime/bootstrap/orchestration-request-principal.ts)
> includes that account authority. These gated implementations do not establish
> that shared access is enabled, every resource is member-authorized, or the
> two-human acceptance journey has passed. The original rollout gates and
> blanket OAuth/SSO restrictions below must be read in their historical scope;
> a Kontour-hosted account adapter is distinct from operator-configured OIDC.

## Principals and Project roles (authority model v2, 2026-12-20)

Owner decisions RD-1, RD-2, RD-4, RD-7 and RD-10. Authority comes from the
principal and the policies attached to it, never from how a request
connected. Account sign-in, a Tailscale identity, a device credential and a
passkey are only proofs; each names one principal.

| Principal | Id | Resolves from |
| --- | --- | --- |
| Operator | `human:local:operator` | The operator credential, home possession (the desktop app's local grant, the launcher browser), an operator passkey session, or a device bound to the operator |
| Person | `human:<provider>:<subject>` | An account session or account-bound device, a device bound to that person, or a Tailscale identity with no other proof |
| Remote Station | `station:<deviceId>` | A delegation credential, whatever else the request carries |
| Service | `service:<slug>` | Station's own background work |

[Request principal resolution](../../src-server/runtime/bootstrap/orchestration-request-principal.ts)
applies these rules. The helpers in
[`principal-kinds.ts`](../../src-server/services/identity/principal-kinds.ts)
(`principalKind`, `isOperatorPrincipal`, `principalIsHuman`,
`isRemoteStationPrincipal`) are the one way to ask what kind a principal is.

- **Every device belongs to a principal.** A delegation credential belongs to
  its remote Station. A device with a person binding belongs to that person.
  Choosing "This is my device" binds a pairing to the operator. Only the
  operator can choose that answer or open a preapproved or delegation offer.
  A device marked `unconfirmed` acts as itself until the operator identifies
  it ([`deviceBoundPrincipal`](../../src-server/services/access/device-binding-principal.ts)).
- **A device's pairing scope narrows its principal, never widens it.** A
  Read-only display bound to the operator is the operator, reading. A paired
  device needs both `orchestration:operate` and `terminal:operate` to act as
  the owner in person.
- **One phone, one principal.** A signed-in Station account takes precedence
  over an operator pairing and rules out owner-device standing in that browser.
  Otherwise the device binding applies. Tailscale WhoIs alone cannot change
  it. A person-bound device whose WhoIs names someone else is refused.
- **The operator passes every Project check**, by the operator policy.
  [Every other principal is held to Project roles](../../src-server/runtime/bootstrap/account-member-caller.ts),
  account or not, and sees no Project until added to it. A remote Station is
  never a member: it runs only the work this Station offered it, through the
  delegation path, and gets no Project, file, Task or conversation rules.
  Station's own background work keeps view and execute
  ([`createProjectPrincipalPermission`](../../src-server/services/projects/project-principal-permission.ts)).
- **The operator's personal conversations** are shared with the operator's
  own devices. A person, including one bound to a device, reads their own
  conversations. Project membership alone opens no private chat.
  [Stored conversation actions](../../src-server/services/identity/principal-kinds.ts)
  require the conversation owner or the operator outside an agent. Session
  commands check separately. If someone else started all or part of a chat,
  the operator can end it but cannot send or approve work there.
- **The Task board is the operator's.** A person's Tasks are listed in the
  Projects they were added to; the board's list answers them with nothing to
  show, and its other leaves refuse.
- **An answer kept for the operator also needs the matching scope.** The
  operator's plugin proposals and plugin source statuses lead to an install,
  so a device bound to the operator sees them only with the install's scope.
  Relay management is gated by `relay:manage` alone, with no host shell.
- **A request whose principal cannot be resolved acts for no one** and is
  refused with 403, as is another Station asking for the Project catalogue.
- **Older Stations.** A remote Station that does not declare the `station`
  principal kind (`X-Station-Principal-Kinds: station`) reads its own
  principal in the older `human:device:<id>` form it parses
  ([`peer-principal-compat.ts`](../../src-server/security/peer-principal-compat.ts)).
  Only the answer's spelling changes; every decision used `station:`.
- **Single-user mode stays quiet.** With one principal every device is the
  operator's and no policy screen appears; pairing asks only about a Tailscale
  login other than this computer's own.

**What came under a login, and devices paired before this rule.** The device
registry does not change. The decision
([`runDeviceOwnerMigration`](../../src-server/runtime/bootstrap/device-owner-migration.ts))
uses stored facts and this host's own Tailscale login, never a request, and
keeps its state and audit beside the registry
([`DeviceOwnerReviewStore`](../../src-server/services/ssh/device-owner-review.ts)):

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
- A membership store that cannot be read counts as another person, and a
  review that fails anywhere before or during its decision decides as if
  another person exists. A decision whose write fails still applies to that
  boot and is written again on the next start.

Every local account counts as another person, whatever its name: an open
invitation lets anyone sign up under any email, and in production
`emailVerified` is only an OIDC provider's claim. So an operator who keeps
their own local account (under any name, the host login included) is asked
"Whose device is this?" for newly paired devices, and answers "This is my
device". Whether Project sharing is on makes no difference: with it off, Station
reads the stored members and guest accounts from this home, and a file it can't
read counts as another person.

History recorded under the retired per-device principal of a device bound to
the operator stays the operator's; an unconfirmed device's history stays its
own until it is confirmed.

## Cross-route conversation access (#546, owner decision)

The **Linked conversation history** preview is an opt-in, read-only view on a
personal Station. A current paired device with orchestration read and operate
access submits one confirmation over verified Tailscale ingress. The Station
derives the device and account from the credential and attested WhoIs result.
An existing person binding, conflicting pairing identity, hosted tenant,
local grant, personal token or delegation is ineligible. Names and email
addresses never prove an identity. A separate pairing on the same physical
phone is a separate device.

The [route](../../src-server/routes/system/linked-conversation-history.ts)
revalidates the credential, effective scopes, Station, link revision and eligible
conversation lineage before delivery. A direct request reads the verified
account's personal history. An eligible operator device acts as the operator
on both routes and can recover older account chats on either. The
[link store](../../src-server/services/identity/linked-conversation-history.ts)
records approval and removal without credentials. Existing owners, independent
grants and the principal resolver stay unchanged.

The viewer exposes text only, with no live stream, command, Task, Project,
attachment or tool access. Unlinking, device revocation, a changed binding or
a missing required scope blocks further reads and queued responses. The viewer
drops hidden content and checks the link every three seconds while open.
Without a fresh check it hides the view within eight seconds. Turning off the
preview suspends access and leaves the link saved.

## Retained decision record

> Status: **decision record**. Principal attribution is now landed; independent
> human membership remains target work. Written 2026-08-03 to reconcile five
> epics that had accumulated overlapping answers to "how do people work here"
> (#580, #94, archive#1707, #593, #162) and to record the small number of
> decisions that are expensive to reverse.
>
> This document is the contract for the *principal* axis. The identity **seam**
> is a separate, already-landed contract — see
> [identity.md](identity.md), which owns how a request is attributed to a
> verified identity. This document owns what a principal *is* and when Station
> gains more than one.
>
> Complementary topology decision: [station-topology.md](station-topology.md)
> distinguishes principals from machines, Station instances, environments,
> tenants, Project bindings, room homes, and execution offers.

## 0. Why this exists

### Personal conversation access (2026-09-12, #1958)

The personal Station's operator and the devices bound to the operator share
conversations automatically (v2 above: a person-bound device is that person,
outside this family). Station keeps the device ID for attribution. Sharing
does not rewrite stored owners, merge credentials or expand scopes.
`DevicePairingService` derives the personal family from its trusted device
registry. `SessionAuthorization` applies it to session reads, commands, SSE,
and transcript/search owner constraints. Hosted tenant authorization never
consults this personal policy.

An active paired device needs its existing orchestration read scope to join
this family. Revoking a device denies further requests and stream deliveries;
its previously authored conversations remain available to the owner and other
authorized devices. This is one person's device access, not an implicit
multi-user sharing policy. The historical rationale below predates this
implementation.

The question that prompted it: *"do we need to start working on the auth
integrations, because I do think people will also be a thing here?"*

The original answer was **no, not yet**. That historical scheduling answer is
superseded by the authorized program in section 5. The useful distinction is
that "people" names three different problems, and the five epics addressing them had been
filed months apart with four conflicting assumptions. Building
any one of them first, without this reconciliation, would make the others more
expensive.

The cost of *not* writing this down was already being paid: five epics, three of
which independently assume an identity primitive, one of which would build a
parallel one, and one whose done-state silently rewrites the security contract.

## 1. Landed attribution; single-operator membership remains implicit

The production request resolver now attributes each request/session as one of:

- a verified identity, with the stable `human:<provider>:<subject>`
  `PrincipalRef` id, a device awaiting confirmation acting as itself, or
  a delegation credential acting as its remote Station (`station:<id>`)
- the contract-defined `human:local:operator`, but only after verifying a
  personal-mode authority fact: home-possession, the operator credential,
  owner-device standing (one of the owner's own paired devices that already
  has a host shell; owner decision 2026-11-02, see the
  [threat model](../security/remote-access-threat-model.md#owner-device-standing-2026-11-02)),
  or any other device bound to the operator, narrowed by its scope.
  An owner device is one more position of the one principal (§2(a)); its acts
  keep the device's id in their client origin, so R1 attribution holds; or
- a bound hosted tenant principal when no human identity is present.

Task-room request authority consumes that resolved `PrincipalRef.id` and fails
closed if resolution was unavailable. This is attribution, not membership or a
capability grant: it does not deliver independent-human roles, invitations, or
shared authorization.

The local product's membership model remains one implicit operator, not a row
in a member table — the following facts still describe that local authority:

- `verifyOperatorCredential` — `src-server/services/ssh/environment-security-service.ts:444-456`
- the local-grant secret: possession of an owner-only file in the Station home
  *is* the authority (`runtime-routes.ts`, the `local-grant` route)
- `TenantExecutionContext.source: 'request' | 'session' | 'operator'` —
  `packages/contracts/src/tenancy.ts:29-33`

`/api/users` and `/api/auth` are **cosmetic**: `routes/system/auth.ts:22-28`
falls back to `os.userInfo().username`. They are display, not principals. Do not
mistake them for an identity system that needs replacing — replacing them early
manufactures a user model with exactly one user in it.

Device-pairing grants remain scoped to a **device**
(`PairedDevice`, `packages/contracts/src/environment-security.ts:395-418`);
they are not a person-membership registry.

## 2. "People" is three problems, not one

| | Problem | What it needs | Issues |
| --- | --- | --- | --- |
| **(a)** | **One principal, many positions** — devices, browsers, the phone, and whole machines in a fleet | Capability tokens + attribution metadata. **Zero auth.** | #593, archive#1878, #133, #78, `access:approve` |
| **(b)** | **Many principals, one surface** — a shared workspace with members | Person identity, membership, per-person audit | #580 |
| **(c)** | **Many customers, hosted, billed** | (b)'s identity at the login/billing edge only | #94, archive#1707 |

Two classifications that are easy to get wrong, and were:

- **#593 (personal fleet) is (a), not (b).** Every slice is one human whose
  positions happen to be entire machines. It needs no person model.
- **archive#1707 (hosted foundation) involves no humans at all.** Tenant isolation
  works off URL authority; it is boundary-between-customers plumbing and is
  correctly proceeding today without any identity model. The service account
  and storage administrator that can write its home are trusted infrastructure
  actors, not human principals or a membership model.

**Station remains a problem-(a) product for membership** until a trigger in §5
fires. The landed attribution seam gives those device, presence, delegation,
and Task-room actions stable principal references; it does not itself create
the shared-membership model in (b).

### Station groups (#3557)

A person dimension on authorization, kept out of the scope string as R2
requires: `<home>/security/station-groups.json` maps a person's principal id
to a Station group (**Admin** or **Member**; unassigned means Member), and
the group's ceiling (`@kontourai/station-contracts/station-groups`) caps the
governed permissions of every device tied to that person. The person comes
from the device's `principalBinding`, through the same
`principalForDeviceBinding` request resolution uses, so the person a request
acts as and the person whose group caps it cannot disagree. Groups never
grant Project membership; Project roles stay per Project. See the
[threat model](../security/remote-access-threat-model.md#scope-model).

A personal access token (#3557) carries a copy of the minting person's
binding, so it resolves to the same principal as their devices and sits
under the same group. It is a credential of that person, not a principal of
its own. A token tied to a Station local account (#3586) resolves to that
account's deployment principal (`human:deployment:…`) without an account
session, the same principal its owner's account session resolves to; the
pairing service accepts it only while the account's standing is current
(see the [threat model](../security/remote-access-threat-model.md#scope-model)).

## 3. The four contradictions this resolves

Recorded because each will otherwise be rediscovered by whoever picks up an
epic.

**C1 — two authorities, no composition rule.** #580 authorizes by *membership*
("is it in the room?"). The shipped model authorizes by *credential scope
subset* — one route→scope table (`src-server/security/pairing-route-scopes.ts`),
subset rule at `environment-security.ts:220-235`. Nobody owns the rule for how
they compose. **Resolution: #162 owns the capability axis** and must be shaped
before #580 builds anything, or every extension point ends up answering to two
authorities.

**C2 — "tenant" means two things.** The landed `TenantId` is a DNS-authority
deployment boundary with *zero people in it*, and its parsers reject extra keys
(`tenancy.ts:39,197-206`), so there is deliberately nowhere to put a person.
#580's tenant is a community of members. **Resolution: three orthogonal axes,
never merged** — see §4.

**C3 — historical concern, resolved by archive#2051.** This document once
treated the credential-less loopback floor as load-bearing for peer delegation
and the SSH installed base. Protected routes now require a bearer or
device-session credential regardless of direct loopback or SSH transport; only
the exact Station-internal token attestation is a separate process credential.
Any role-based access/OIDC work must build on that current boundary rather than
reintroducing implicit transport trust.

**C4 — three epics assume an identity primitive; the seam already exists.**
`identity.md` is **landed**: `VerifiedIdentity { provider, subject,
federatedVia }` with an ordered source list. #580 and #94 cite it; **#593
does not, and would plausibly build a parallel owner-id.** **Resolution: #593
slice 1's "stable user/account id" binds to `VerifiedIdentity.subject`. No new
primitive.**

## 4. The one-way doors — three rules

Everything else in this space is additive behind seams that already exist. These
three are not.

### R1 — Attribution not captured at a boundary is gone forever

This is the only item in the entire people space with **expiry cost**. archive#1878:
`source` and `requester` are in hand at pairing approval and discarded before
persistence, so every device paired before that is fixed is permanently
unattributable — `PairedDevice` carries only `id, name, scope, kind, createdAt,
lastUsedAt, revokedAt`, and `name` is client-self-declared.

**Rule:** an authority-bearing persisted act (approval, grant, revocation) is
stamped with the acting credential/device id and the provenance available at
that boundary, *at the time it happens*. A later person model can only be
layered over history that recorded which position acted.

### R2 — The scope string is a wire format, and must never carry identity

`parsePairingScope` returns `null` for the **whole string** on one unknown token
(`environment-security.ts:196-209`), so old peers refuse rather than degrade.
`DEFAULT_GRANT_PAIRING_SCOPE` is a frozen curated constant precisely because
vocabulary growth once silently re-widened live grants.

**Rule:** scopes are a *capability* vocabulary. A principal or role dimension,
when it arrives, is a **separate additive field** on the grant record — exactly
how `kind` was added (`environment-security.ts:406-414`). Adding a token is
inert *provided* it stays out of `DEFAULT_GRANT_PAIRING_SCOPE`. Enforced by
`PAIRING_SCOPE_GRANT_PATHS` (archive#1883): a token cannot compile without declaring
how a human obtains it.

### R3 — Tenant ≠ account ≠ member: three axes, three owners

| Axis | Means | Owner |
| --- | --- | --- |
| **Tenant** | deployment/customer boundary, keyed off request authority | `packages/contracts/src/tenancy.ts` |
| **Account** | a verified human identity | `docs/design/identity.md` |
| **Member** | a principal's authorized participation in one Project or room, further constrained by applicable organization policy | [#488](https://github.com/kontourai/station/issues/488) and [#162](https://github.com/kontourai/station/issues/162) |

**Rule:** `TenantId` must never be overloaded into a person id. Adding a
principal dimension later is a deliberate, versioned contract change — fine —
but only if nobody meanwhile treats these as the same axis.

### R4 — archive#1707 trusts the storage writer; it does not manufacture a principal

Hosted archive#1707's private-home boundary limits who can write the persisted store:
the Station service UID and the storage administrator that controls it are
trusted. If either makes a syntactically valid rewrite from configured tenant
alpha to configured tenant bravo, it changes the stored authority; that is
outside the request-isolation promise. A MAC over only a tenant column is not a
claimed safeguard, because the same writer can rewrite the corresponding
session/event/cursor state. Whole-store authenticated integrity with external
key authority is later storage work, not identity, membership, or a reason to
treat `TenantId` as a person ID.

## 5. Build authorization and enablement gates

### Historical trigger reasoning, superseded for sequencing

This record originally made a second human's shared member access the trigger
for #162 capability shaping before #580 membership. That sequencing is now
superseded: it is circular because safe member access depends on the authority
work it deferred.

### Current delivery boundary

- **Build authorization:** the owner-authorized shared-Project program permits
  prerequisite identity, grant, and membership-authority design,
  implementation, and proof before any second human receives shared access.
- **Enablement gate:** grant a second human shared member access only after
  those prerequisite gates are satisfied and an explicit access approval is
  made. This document does not claim that a second human already has access.
- A resolved `PrincipalRef` is attribution, not a membership grant or evidence
  that the enablement gate has been crossed.

The hosted identity trigger remains separate:

- **(c)'s identity work fires when BOTH:** the external Kontour token contract
  exists, **and** a hosted tenant not operated by us is real. Until then only
  archive#1707 continues, because it is isolation work that needs no principals.
  `identity.md:41-43` already forbids implementing `KontourAccountIdentitySource`
  ahead of that contract.

Until the enablement gate is crossed, the correct scope is the prerequisite
authority work above and **zero enabled shared membership**; attribution work
remains required by R1.

## 6. Remaining restrictions

These restrictions bound the authorized prerequisite work in §5:

- `KontourAccountIdentitySource` / OAuth / SSO — seam landed, upstream contract
  absent, `identity.md` forbids it
- Membership, roles, and invites — their prerequisite design and implementation
  are authorized by §5; enabling shared access still waits for the named gates
  and explicit access approval
- Replacing the cosmetic `os.userInfo()` alias — display-only; replacing it
  early manufactures a user model with one user
- Passkeys for device pairing — `identity.md` ("Where passkeys fit") rejects
  them on RP-ID grounds. That restriction is about pairing a device only. An
  operator passkey, rooted in host confirmation, is a separate identity
  ([operator-device-access.md](operator-device-access.md)) and is not
  excluded here
- User tables, DPoP, an OAuth server — archive#1098's recorded non-goals
- Anything added to `DEFAULT_GRANT_PAIRING_SCOPE` (R2)
- Treating Station's internal token as the operator for Station plugin
  lifecycle or a person's apps. Those routes ask for "the operator in person or
  their own device, never an agent" (`plugin-operator-authority.ts`) and refuse
  agents on every `/api/me/layouts` write; the token resolves as the operator
  for attribution only

Scoped membership data required by the authorized work is not a prohibited
generic identity platform. It must remain bounded by its Project/room authority
and must not silently widen a default grant.

## 7. Where the work lives

Rule: **if closing it requires merging code into Station, it lives in Station's
tracker; if closing it requires a portfolio or cross-repository decision, it
lives in the suite-level planning tracker.**

- **Station:** [authorization #162](https://github.com/kontourai/station/issues/162),
  [identity #437](https://github.com/kontourai/station/issues/437),
  [Projects #106](https://github.com/kontourai/station/issues/106),
  [fleet #593](https://github.com/kontourai/station/issues/593), and
  [membership #488](https://github.com/kontourai/station/issues/488) own the
  engineering contracts and their specific acceptance gates.
- **Suite-level planning:** commercial and provider decisions and the
  ordered delivery through the owning Station epics.
  Prerequisite identity and membership implementation may proceed before a
  second human is enabled; the old blanket trigger prohibition is superseded.
