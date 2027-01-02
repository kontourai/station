# Headless Agent application

This application submits work and reads one status/event page through
`@kontourai/station-sdk/agent`. It has no Pane, React import, plug-in manifest,
or local engine loop. It can target the same Agent that a plug-in distributes.

## Build from a source checkout

Use the repository's required Node version and run `npm run dependencies:ci`
from the root. Then:

```sh
cd examples/headless-agent
npm run build
```

The workspace supplies the SDK and esbuild. For an independent project, use a
published SDK version whose export map includes `/agent`, and a
TypeScript-aware bundler or runner. This example does not install dependencies
or start Station. The SDK package retains its existing peer dependency metadata.

## Run against your Station

Select an authenticated Station, an available Agent, and an accessible Project.
Supply an authorized bearer credential as `STATION_AGENT_TOKEN` through your
normal secret mechanism. Do not commit it or paste it into a manifest.

```sh
npm run start -- https://station.example.com review-specialist example-project 'Review the current diff.'
```

This executes provider work. It prints the accepted handle and one current
snapshot/event page; it does not wait for completion or automatically accept
requests. Keep the printed conversation, Session, Environment identity, and
cursor for the guide's observation, continuation, and interruption operations.
A timeout or read failure after create can mean work is already running: do not
rerun this command blindly. A received handle is not verified task completion.

To exercise plug-in distribution, install the existing
[Portable Author Kit](../portable-author-kit/README.md), configure its engine,
and pass `portable-author-note` as the Agent ID. The headless application calls
the Agent by its clean catalog identity; a plug-in name is not an execution grant.

## Evidence

The example is included in `npm run typecheck:examples`; `npm run build` bundles
its real public imports for Node. A live run requires your Station, Project,
engine, and credential. Build and boundary checks do not prove a provider ran or
that authorization was granted. The script deliberately propagates failures.

Read [Agent development](../../docs/guides/agent-development.md),
[the SDK reference](../../docs/reference/sdk.md#agent-development-entry), and
[ADR 0021](../../docs/adr/0021-separate-plugin-and-agent-sdk-surfaces.md).

## Invite a different Station to review one Task Plan

[The review example](src/task-review.ts) is a second headless entry point.
It uses the SDK's public `/client` and `/agent` exports and Node 24. It has no
listener or delivery service. Each operator runs their own copy and supplies
a confidential authenticated channel for the [signed packets](src/review-exchange.ts).
Do not expose the local methods as remote procedures. Only the source's
`release` takes a remote request. Signatures alone do not hide the Plan.

Both Stations must serve Task review. The example checks each Station’s
catalog before use. An older Station can still require its Task review
preview to be on. The caller
needs a local credential with access to the Task on A or permission to run
and observe the chosen Agent on B. The usual Station access checks apply.
Use a trusted Station origin and verify its Environment ID from
`/.well-known/station/v1`. Each operator provisions a dedicated Ed25519 private
key and a private, persistent SQLite database outside any Agent workspace.
Keep both across restarts. Never exchange keys other than the public keys.

1. Construct `taskReviewer({api, credential, environment, key, db})` on each
   side. Use a Node private KeyObject and a DatabaseSync. Compare and pin
   each other's `identity` (Environment ID and public key) through a trusted
   channel before exchanging packets. This identifies an operator-controlled
   signing key. It cannot verify who operates a machine or pays a provider.
2. A calls `invite(taskId, pinnedB, expires, confirm)` with an expiry in epoch
   milliseconds. Display the complete preview before returning true from each
   confirmation callback. A publishes the entire selected Plan, up to 12,000
   characters. Check it for secrets. The invitation carries its revision and
   hash, both identities, a random ID, expiry, permitted reply, audience and
   funding terms. A keeps the Task ID and creation time locally. Send B the
   returned ID and signed packet. This grants no Project membership.
3. B calls `start(packet, pinnedA, fetchPlan, {agent, cwd, funding}, confirm)`.
   Use the exported `funding` declaration only after B agrees to cover a turn
   on B's configured account. Station enforces local Agent admission. The
   example sets no spend cap. Use a dedicated empty directory and an Agent
   confined by policy to reading untrusted text. Prompt instructions alone
   cannot restrict tools. B's provider can receive the Plan.
4. For each signed request, `fetchPlan` sends just that packet to A's
   `release(id, request)` and returns its signed response. Allow 30 seconds
   per exchange and synchronize clocks. A must be reachable for preview and
   again after B confirms. A can call `revoke(id)` locally even when
   Task review is unavailable. Revocation, expiry and Plan replacement stop subsequent
   releases and imports. They cannot retract delivered data, cancel a released
   dispatch or undo a committed message. If dispatch or its acknowledgement
   is lost, inspect B's Station before issuing another invitation. Neither
   side automatically retries an uncertain execution.
5. B calls `reply(id, {lines, uncertainty}, confirm)` to read the initial
   turn. While it is pending, check again later. Only one complete answer
   that fits on one event page can be returned. Inspect the full answer,
   one-based Plan line numbers and uncertainty before signing. Keep the
   returned packet for redelivery. B attests to the Agent and turn. A cannot
   independently verify provider execution, funding or citation quality.
6. A calls `publish(id, replyPacket, confirm)`. Review the exact text as
   untrusted content. Everyone with present or future access to this Task
   can read the imported message. A posts as the importing human, with B's
   identity, Agent, turn, revision, citations, uncertainty and review digest
   in the message. Reuse the same packet on acknowledgement loss. The Task
   room deduplicates the proposal. The Plan check precedes the append, so a
   concurrent edit can still leave a message about an older revision.
   Import confers no approval, acceptance or Git permissions.
7. A calls `decide(id, replyPacket, 'accept', confirm)` or uses `'reject'`.
   Compare the Plan with the signed answer, cited lines and uncertainty.
   Review the audience and the separate decision message. Only a confirmed
   import of that exact packet is eligible. Recover a missing import receipt
   by repeating step 6 first. A confirmed choice reserves one proposal in
   A's journal. After a lost reply, reuse the same choice and packet with
   the same database, while the invitation and Plan are still current.
   A different choice is refused. The room records the human decision and
   both digests. This records a judgment on the review alone. It leaves the
   Task open and grants no execution or merge authority. As with import,
   a simultaneous Plan edit can leave the decision about an older revision.

For code review with a shared forge, [review the pull request](../../docs/user/pull-request-guides.md)
using the forge account's permissions. This example reviews Plan text only.
It transfers no repository or private transcript and grants no access to a
different Station's working directory. Neither path requires Buzz.

[The live exercise](../../tests/helpers/independent-task-review.ts) shows the
calls in order. From the checkout root, run
`npm run test:e2e:smoke-live -- --spec=tests/portable-receiver-live-proof.spec.ts`,
with `STATION_TEST_MUSE_BINARY` naming the `muse` program by its full path.
After the paired Git checks revoke the peer grant, two isolated Stations
use distinct local credentials and a direct test callback for packet delivery.
One operator controls both. Muse echo exercises transport without paid work.
Independent administration, external delivery, actual costs and review
quality still require separate qualification.
