# Delegation attempt claims

Opt-in durable duplicate suppression for portable delegation creates. The
receiver records the request claim and serves its lookup. The sender can report
an unconfirmed outcome with the original attempt ID and, with the setting
enabled, track eligible requests. Fencing, cancellation and retention are
tracked in [#485](https://github.com/kontourai/station/issues/485).

All delegation creates require `clientTurnId`. The separate
[CreateRequestClaims owner](../../src-server/services/orchestration/create-request-claims.ts)
binds authenticated user/tenant/principal and verified calling Session to the
request kind, key and input. Each intended request needs a unique key. Completed
receipts replay for seven days of elapsed host uptime, then expire. Wall-clock
jumps do not change that duration; uptime resets conservatively preserve the
remaining window. Dead unmarked requests reclaim immediately, including changed
input and resumed Sessions; live, unknown or marked owners still refuse changed input. A starting mark without confirmed
acceptance is indeterminate within its seven-day window. At expiry, the same key
can reclaim only when no durable Session start record exists. Otherwise a compact
tombstone keeps refusing it with its original Session reference.

Tombstones are pruned oldest first only under admission capacity pressure; they
count toward the 1,024-record and 4 MiB bounds. If pruning cannot make room, a typed
HTTP 429 starts nothing. A pruned key loses protection, so neither absence nor
expiry authorizes automatic retry. Inspect the original Session before any
deliberate separate new request, which may duplicate existing work. The
[API reference](../reference/api.md) owns the precise starting/refusal rules,
3 KiB pending receipt reservation and clock limits. It preserves the peer
identity, lookup authority and opt-in `attemptId` protocol below. The SDK uses an
existing `attemptId` as its default key; retain it with the original input.

## Opt-in field

`POST /api/orchestration/delegations` accepts an optional `attemptId`
(closed charset, max 128 chars) on portable intents only. The recovery
setting can also supply the ID for eligible calls. With an attempt ID:

- The attempt is forwarded to a peer receiver only if the receiver
  advertises the `delegationAttemptClaims` capability; otherwise the create
  is refused before anything is sent (`delegation_attempt_unsupported`).
- The executing receiver durably claims `(verified caller grant, attemptId)`
  BEFORE resolution, admission, or any provider effect, keyed by the
  unambiguous tuple of the middleware-verified delegation device id and the
  attempt id — never a body-supplied sender label.

## Unconfirmed reply on the sender

When a peer advertises attempt claims and the sender cannot confirm the result
of a forwarded portable create, the sender returns HTTP 409 with code
`delegation_attempt_indeterminate` and `outcome: indeterminate`. The error's
`details` carries the original `attemptId` and selected `environmentId`.
The peer may have started the Task. Check the original attempt through its
executing receiver. The sender does not resend the request.

## Recover a paired delegation after restart

The default-off **Remote delegation recovery** setting
(`peerDelegationRecovery`, **Settings → General → Agent runs**) applies to portable
creates from a verified Station Control caller to a paired Station when the
caller leaves the attempt ID to Station. This includes prepared creates that
request a specific Git commit. Manually keyed creates use the explicit attempt
protocol. The sender records the request key, parent conversation, intent
digest, selected Environment,
and a fingerprint of the peer connection before forwarding. It mints an
attempt ID for this record. A repeat of the same request key uses the
original record without sending a second create. The caller must still be
authorized. With the original saved connection and identical request,
the sender can identify that attempt even while the receiver is offline.
Changing the connection grant, destination or intent prevents this lookup. A storage refusal starts no remote work.

For a new task at a specific revision, a Station Control session bound to the
personal Station operator can call `delegate_task` with the paired
`environmentId`, `agent`, `prompt`, a unique `clientTurnId` and
`preparedProject: { portableProjectId, resourceId, commit }`. Supply a full
lowercase Git commit ID. The receiver must already offer that resource and
have the matching checkout. Omit local workspace, session, navigation and
appearance options. Station chooses the attempt ID. A guest account or an
unbound caller cannot request this placement.

After an uncertain response, check **Overview → Remote delegations** on the
calling Task while the setting is on. If the tool loses its local reply,
the result includes the original `clientTurnId` and `environmentId`. The
remote Task may already exist. Keep that key with the original request and
avoid starting it again under a new key. The
[CLI's prepared request](../reference/cli.md#require-a-source-version-before-execution)
requires its own attempt ID and uses the explicit lookup protocol.

A confirmed reply can arm result delivery to the recorded parent. After a lost
reply or restart, the sender looks up the original attempt using the same peer
credential and address. Only an accepted claim with its initial turn can restore
that watch. A prepared attempt retains workspace evidence when the reply or
lookup confirms the requested resource and commit. Recovery waits for the
recorded calling Task to have a current Session that can receive the result.
A missing, preparing, unreachable, or unresolved claim remains subject to
read-only recovery for up to seven days.
The sender retains request keys beyond that window to prevent replay. The sender
and receiver each hold up to 1,024 records and refuse new tracked work at
capacity. Turning the setting off stops new tracking. Existing records still
reconcile within their original scope.

The sender requires both `delegationAttemptClaims` and
`delegationAttemptSettlement` in the runner's handshake before sending a
setting-managed request. Personal Stations advertise turn-specific results.
An ordinary Task read can show a later turn. A
recovered result watch stays open until it has the original accepted turn.

Station checks up to four runners concurrently for missing replies and up
to four for child results. Each group allows one outstanding read per runner.
A slow runner can delay its own backlog while the other runners make progress.
Due local start deadlines take the next free result slot. Neither check sends
the Task again or moves it to a different runner. See the
[recovery tests](../../src-server/services/orchestration/__tests__/peer-delegation-recovery.test.ts)
and [delivery tests](../../src-server/routes/orchestration/__tests__/delegation-result-delivery.integration.test.ts).

### See remote work on the Task

With Remote delegation recovery on, open the calling Task's **Overview**
and expand a runner under **Remote delegations**. A confirmed start can show
the result prepared for delivery from that turn. An unconfirmed start can
still have effects. Expand **Run IDs** for the Station and attempt IDs and,
after a confirmed start, the runner's Task and turn IDs.

**Matched** means the runner verified the resource and Git commit at the time
shown. The checkout can change after that check. **Unverified** means Station
has no complete matching evidence for the attempt.

This read-only view shows up to 20 recent attempts tracked by the coordinator
for the Task's lead. It requires a Station operator with access to both the
Task and its calling conversation.

## Lookup

`GET /api/orchestration/delegations/attempts/:attemptId`, served by the
actual executing receiver only, requires the CURRENT verified delegation
peer grant the claim is keyed by (same grant, live id match). Everyone else
is refused with no data. The grant is re-resolved AFTER the store read, so
a revocation landing mid-lookup is still refused; a store fault answers a
fixed 503 with no exception text. The projection is closed — state, the
reserved Task reference, and, for an accepted start, the initial turn ID.
An accepted prepared claim can also include the resource ID, Git commit, and
check time. The projection omits prompts, checkout paths, private request
digests, transcripts, and provider output. SDK:
`lookupDelegationAttempt`.

## State meanings

- `none` — no claim observed NOW. NOT permission to resend: a delayed
  original may still arrive.
- `preparing` — claimed; the requested initial turn is not yet durably
  evidenced. A started session alone is NOT acceptance.
- `accepted` — the one real execution: `taskId` plus the exact initial
  `turnId`. A lost acknowledgement resolves here without re-POSTing.
- `unresolved` — the invocation may have happened; completion unproven.
  Never a resend authorization. Reconcile via the reserved task reference
  against session/turn evidence.
- `refused` — the initial turn was refused. This key cannot run again.
  The receiver can open a Session and then lose the last slot. A persisted
  capacity rejection for that Session leaves the idle Session visible and
  closes the attempt. An uncertain rejection stays unresolved.
  When the refusal had a closed code, the projection carries it as
  `refusalCode` (for example `execution_preparation_version_mismatch`).

A `project-portable-prepared` create (version-matched execution, see
[remote execution preparation](../design/remote-execution-preparation.md))
must reach the receiver with an `attemptId`. Its version check is a phase of
the attempt. The receiver binds the matched facts to the claim. A preparation
refusal after claiming replaces the receipt with the tombstone's `refusalCode`.

A duplicate with the same attempt ID and validated intent joins the existing
claim and receives `pending` or `exists` (HTTP 409). The receiver includes the
required tool restrictions from the verified delegation context in that intent.
Changing the restrictions under the same attempt ID conflicts before dispatch.
A policy-bound retry also conflicts with a retained claim that did not record
the policy. When claim capacity is unknown, the receiver refuses.

## Capacity and no-replay limits

Every accepted key — including terminal tombstones — is retained up to a
finite bound (1024 records); the next NEW claim at capacity is refused,
never evicted. Nothing replays, resends, or expires a claim:
`none`/`preparing`/`unresolved` never authorize a second POST, and a
production retention/expiry protocol with sender-visible semantics is still
required before capacity pressure becomes routine.

The public caller chain is the
[`delegation route`](../../src-server/routes/orchestration/orchestration.ts),
[`station-control delegation`](../../src-server/tools/station-control-delegation.ts),
and [`claim store`](../../src-server/services/orchestration/delegation-attempt-claim-store.ts).
The [SDK lookup](../../packages/sdk/src/client/delegations.ts) reads the receiver's
closed projection. These bounds are not an exactly-once provider-effect guarantee
or evidence that a real peer journey ran in this documentation review.
