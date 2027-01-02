# Offline outbound queue scope

> **Reading status: queue policy with implementation notes.** Reconnect replay
> below is not permission to retry a possibly-started turn. Current
> [OutboundDispatchModule](../architecture/module-map.md#outbounddispatchmodule)
> distinguishes pending work from non-replayable invocation/effect evidence;
> [the queue](../../src-ui/src/lib/outboundQueue.ts) and its
> [send caller](../../src-ui/src/hooks/useActiveChatSessionMessaging.ts) own that decision.
> Log-level edits use a separate [revisioned service](../../src-server/services/config/log-level-edit-service.ts)
> and [route](../../src-server/routes/system/config.ts). The exclusion policy
> below does not certify every current configuration route's concurrency behavior.

Station's durable outbound queue stores user chat turns only. Each stored turn
keeps its client-generated turn id, and reconnect replays that same id so the
server can deduplicate a request that landed immediately before disconnect.
The queue survives restart and is projected back into the chat dock before a
reconnect flush begins.

Enter takes the text out of the composer at once
([`composer-outgoing.ts`](../../src-ui/src/hooks/composer-outgoing.ts)), so what
is typed next is a message of its own. Nothing later clears or replaces it.
Messages sent quickly go one at a time: the next waits for Station's answer to
the one before, because a chat starts one turn at a time. Until a message is
stored elsewhere, the saved draft holds it, followed by what was typed since. A
refused message comes back in front of the later ones, which are held back with
it. A slash command keeps its line until it has run.

The same queue keeps a text send from the composer durable while it is in
flight. The send is written as `invoking` before its request goes out (a write
bounded to three seconds; past it the send goes without the row and the
composer keeps its saved draft), and the composer's saved draft is let go only
once that row is written, so closing the app mid-send loses nothing and leaves
no second copy to send under a new key. A saved draft is put back only into an
empty composer (on opening a chat or switching to it): text the composer already
holds is newer. Station's own answer settles the row:
a refusal removes it and hands the text back to the composer, before anything
typed since; Station's
"may have started" answer keeps it as unconfirmed (never resent, and it no
longer holds back later messages in the chat); anything else, including a
proxy's or tunnel's 502/503/504, an answer that could not be read, or no answer
at all, releases the row for
Station's [delivery lookup](../reference/session-api.md#find-out-what-became-of-a-send)
and leaves the composer empty: the bubble and its row are the only copy. A send
this device refuses before making its request (for example a follow-up to a busy
chat that still carries an unapplied approval pick) reached nothing: its row is
removed and the text goes back to the composer with the reason, unless the
failure is a transport one or the browser reports no network, when it waits in
the outbox like any unanswered send. On a paired Station's connection (any
route other than the host's), a send that fails without that Station's own
answer, a refusal on this device included, keeps its row as unconfirmed instead:
never resent, and the composer stays empty. The text is never both back in the
composer and left in the outbox for an automatic resend.
A foreground send that
already has an exact-key `started` answer, or an explicitly keyed turn-start event
matching its authored bubble, remains delivered if the original response later
fails. An unkeyed legacy match is not proof for retiring the send, and a weaker
lookup already in flight cannot erase a witnessed start. Acceptance retires the
key and removes its overlapping attempts together. Durable flush dispatches
(`options.dispatch`) retain their separate provider-turn settlement rules. A
chat's first send keeps what it was shown, the engine its snapshot showed the
Agent on and the account the person signed in to, in its row, and a replay states
both again exactly as recorded (never what the chat or catalog shows by then), so
Station can refuse a replay whose engine or account has moved on; such a row is
never merged under another. A replay belongs to its outbox row, not to the composer: it neither clears nor
sends the text, attachments or staged files the composer holds by then, and a
failed replay puts nothing back in the composer.
Station's `chat-part-somebody-elses` response is a refusal. A live steer
returns to the composer ahead of newer text. A queued send stops retrying.
The Station owner must start a new chat to send the message.
If a send had no live row (attachments or a failed pre-request storage write),
an unanswered request creates an `invoking` row released for that same lookup,
with its original delivery key, conversation and Station identity. It never
creates a fresh pending draft. This includes network changes, fetch/proxy
failures, native resets and response timeouts; Edit and ordinary Discard are
refused until delivery is settled.
While it waits, the message reads "No answer yet · sends once Station confirms
it never arrived" on its bubble and in the outbox list, and offers no Check: it
is looked up by itself. Discard…, in either one's menu, withdraws it only after
the shared confirmation, which says that a message which already arrived cannot
be taken back. Once the lookup has answered that Station never received the
message, Discard removes the row as the ordinary unsent message it now is (not
gone yet, or Not sent), still retiring its key. Every open window
re-reads the queue's finished keys on the cross-window change channel and when it
comes back into view, so a discard in one window removes the bubble in all.
That channel refreshes what a window shows. It starts a send there only when a
message the window could not send before, because an earlier message of its chat
went first, now can (for example, the other window's send that held it back has
settled, even if that window then closed). A message that could not be sent for
another reason, such as a turn still running, is not retried on every notice. That
send only sends: it asks Station about nothing and never re-holds the window's
queued follow-ups (which would take back a follow-up a duplicated tab also holds,
and that tab would do the same in turn). An offline outbox message can be handed to the durable inbox while its known
conversation is busy. A queued receipt retires its browser row; Station delivers
it after the running turn. A busy chat without a conversation identity waits
without spending an attempt. Other temporary deferrals wait a moment and a half
before retry, whatever asks. A send another window has claimed reads "Sending", with no Check,
only while that window is proven running (it holds its renderer lock); a claim
left by a window that closed or crashed reads "No answer yet" like its bubble,
with Discard… in its menu, and the discard checks again that the window is gone.
A window's own claim reads "Sending" only while its own send is in progress.
While any send reads "Sending" this way, or a copy is held by another window
that may still be open, the list looks again every few seconds, since a window
that closes says nothing.
If that lookup fails while released rows remain unresolved, each mounted flush
hook checks again after 2 seconds, then 4 seconds. After three consecutive
failed lookups, automatic checks pause and the message remains saved as delivery
unconfirmed, with Check available for an explicit lookup. A valid answer resets that failure
count. Each renderer keeps its own local retry schedule. Hiding the document,
losing connection health or receiving `pagehide` cancels the retry and resets
its backoff. A browser offline event triggers a check. A Station that still
answers can keep processing messages. A lookup that was out when the retry
was cancelled is not one of the three
failures, whatever became of its request: an answer that arrives after it is
not used, so nothing about the message was learned. Unmount or an authority change also cancels the old schedule. Returning
to visible, online and connected starts a check immediately with fresh backoff.
After `pagehide`, the page waits for `pageshow` and resumes only when it is also
visible, online and connected; a hidden `pageshow` waits for visibility to return.
Successful settlement stops the schedule, and a late lookup cannot rearm a
paused schedule.
The timer only checks delivery: a resend still requires Station's answer that
it never received the message.
A flush pass asks about released rows once, as it begins. A send released while
the pass is still sending another message (its own request got no answer) is
asked about when that pass ends, by one further pass, instead of waiting for an
unrelated change; a send-only pass starts no such check.
When the outbox cannot be read, or a settlement cannot be recorded, the chats
that hold an outbox message say that their delivery status is unavailable. A
chat with nothing in the outbox, one on another Station, and one with a turn
running keep their own status, and the notice clears at the next successful
read of the queue.
A first send with a private memory choice of `read-only` or `temporary`
always needs an explicit action after confirmed non-delivery. **Send now**
keeps the original key. **Send again**, when offered after a refusal, uses a
new key. Both keep the original memory choice and use the restricted chat
route again. Neither falls back to a Normal chat.

For ordinary sends the lookup examines released rows, and rows whose app was closed, at the next
launch or reconnect: never received → sent again with the same key; started →
done; received → asked again later; queued in Station’s inbox → retained for
inspection (the outbox does not yet settle that answer); possibly started, or the conversation runs
on another Station → kept as unconfirmed, with Check if it arrived, which asks Station once, reports the result,
and never resends. A not-received answer enables an explicit Send now. More delivery actions → Copy message
keeps the text available for recovery. The same menu offers Discard… that removes it only after the user confirms
"I checked, discard it" with the risk stated (its key is retired, so it is never
sent again).
A replayed message Station accepted keeps its row, with nothing to do on it,
until the turn it started ends, so the chat's later outbox messages follow it
in order. That turn's own terminal event removes the row. A window that was
reloaded or closed while the turn ran, or cut off for longer than its
reconnect can replay, never receives that event, so
the snapshot a connection is given settles it too: Station's record
of the conversation names its open turn, and a record naming another turn, or
none, for a row accepted before the snapshot arrived removes the row. A row
whose turn is still the open one, or whose conversation the snapshot carries no
record for (an older Station), waits as before.

"Queued" has two meanings, and they differ on purpose:

- **The chat's own queued status** (the composer and the chat view read it):
  the chat lists an outbox row Station has not accepted, whether waiting to be
  sent, not sent, or unconfirmed. A chat whose listed rows were all accepted
  keeps the status its turn gives it.
- **Queued to send in the inbox** (Home and the chat dock read it, #5398):
  only a message waiting to be sent or not sent. A chat whose only such
  messages are unconfirmed keeps the status and group its conversation gives
  it, and its row carries the flag "Last message may not have arrived" with
  the same Check. The flag is read from this device's outbox, beside the
  conversation's synced status, and never settles or reopens the
  conversation.
Rows written with Station identity are sent to or settled by that Station;
for another they wait, listed. A verified environment ID takes precedence over
the address; rows that never learned an ID use the normalized address. Older
rows without a Station identity stay with the host connection. Bound rows also require the matching authority partition.

Station can also hold a follow-up itself, in the conversation's durable inbox
([#3568](https://github.com/kontourai/station/issues/3568), `whenBusy: 'queue'`
in the [Session API](../reference/session-api.md#let-station-hold-a-follow-up)).
A busy composer requests inbox admission for a Queue submission. Station holds
it only if it meets the Session API eligibility and authority checks; otherwise
the request takes the live path, which can start or refuse it. A queued receipt
settles the browser’s in-flight row; a started receipt follows ordinary turn
settlement. A lost answer leaves the original key for inspection. Apply a pending
approval change before queuing. Existing browser-local follow-ups and offline
outbox entries remain subject to the rules below.

New busy sends use Station's server inbox rather than a per-tab automatic
queue. IndexedDB remains the durable transport outbox until the same Station
and authority confirm acceptance. A queued receipt retires that outbox row;
all clients then read the same server queue. Plain automatic replay retains
its fixed background route and resource-admission class through placement.
A definitive refusal that was not queued restores the draft without making
a new local queue entry. Closed-window copies keep their original key and are
released through the outbox, including while a conversation is busy.
Refused because somebody else is signed in, a kept message goes back to waiting
for its writer. Nothing is sent while it is open who is there.

Legacy sessionStorage input has no originating Station or authority. Hydration
retains its text and marks it for destination review. It is excluded from
automatic drain, interrupt/send-now, steering and assignment into the current
authority's outbox. Review and resend moves it only into an empty composer;
the user's next Send creates a new explicit intent. Existing drafts are never
overwritten. Uncertain delivery remains disclosed.

Steers retain text, key and the original observed head before network handoff.
An unanswered submission reconciles the exact sender, key, text and head in
the original authority. An already observed head can support offline capture;
without one the draft stays put. A server claim that may already have reached
an engine stays unconfirmed and is never automatically replayed.

Sends carrying attachments or a visual skill keep their existing request and
staging rules. Station-authored Continue messages retain their derived key and
never borrow the composer's files or become a new-key steer while a turn runs.
A definitive settled-key refusal requires a new deliberate user request.

When Station refuses a queued message because the agent changed, its start
was cancelled or the model was unavailable, **Send again** replaces the row
in place with a fresh delivery key. It keeps the text, files, destination and
execution choices. **Edit** also replaces the refused key, but saving the edit
leaves the draft waiting for **Send now**. Both actions retire the old key in
the same write. An ambiguous provider requires provider recovery instead.

Configuration edits are excluded from the outbound chat queue by default. Station has no single
configuration-mutation protocol: agent, connection, plugin, and system edits
have different authority and concurrency rules, and the current write routes
do not accept an idempotency key or a revision precondition. Treating those
writes as "safe" client-side would allow a stale offline edit to overwrite a
newer server value. The separate offline reader is read-only for configuration.
Workspace mutations retain their behavior on main; cached reads do not add a
reachability veto to their dispatch. The non-secret app log-level setting has
its own bounded offline queue. Every log-level save, online or offline, first
writes a dedicated
envelope and then uses `GET/PUT /api/config/app/log-level`; it never passes
through the broad app-config mutation. The endpoint exposes a field revision and
requires both `If-Match` and `Idempotency-Key`; the server serializes edits and
durably records applied or conflict receipts. Its separate IndexedDB envelope
survives restart, remains visible as pending/conflicted in System settings, and
offers awaited retry/discard controls. Each envelope binds the authoritative
connection id, environment id, and normalized origin; a different active
Station leaves it visibly blocked and receives no request. Success is accepted
only when the receipt repeats the operation id and requested value with a valid
resulting revision. Ambiguous response loss preserves the same operation for
replay. Conflict retry is an explicit rebase
with a new operation id. It does not reuse the chat-turn queue.

Offline reading adds no reachability veto to mutation dispatch and no foreground
send deadline. Browser mutations retain their existing transport and authority.
The app's query clients ([defaults](../../src-ui/src/lib/queryDefaults.ts)) attempt
a write made while the browser reports offline at once, so it fails visibly
instead of pausing in memory and firing on a later `online` event; an approval
or configuration edit is therefore never replayed late. Account preferences,
which show that they are waiting for the connection, opt into pausing. A browser
reconnect does not re-read a verified authority observation, so the workspace and
its mounted views survive a network handoff. After a transient failure, the
browser retries on reconnect and when connection health returns to connected.
That covers a route-only outage that fires no `online` event. A 401 waits for
credential recovery before the browser can verify authority again.
The native broker credential owner retains its existing
non-safe-method guard for the bounded read transport. Successful authenticated
reads and health probes can still retire stale connection failure evidence.
Additional queued mutation families must independently add an idempotency key and
revision/conflict receipt.

The broad `PUT /api/config/app` refuses any payload containing `logLevel`
before mutating any sibling field. The web settings surface and live CLI both
use the dedicated endpoint. After terminal acceptance, the renderer atomically
replaces the pending envelope with a target-scoped revision marker, so a second
online edit uses the accepted revision without waiting for another GET. Queue
read failures and reconciliation-write failures remain globally visible on
Home; a successful read does not erase a write failure, which clears only after
a successful durable write or explicit acknowledgement.

Revision metadata is compacted to one newest marker per Station target and is
never counted against, or allowed to evict, actionable envelopes. At twenty
pending, blocked, conflicted, or failed edits, enqueue refuses visibly and asks
the operator to retry or discard existing work before adding another change.

The server retains the newest 256 terminal log-level receipts. A retained key
replays its original receipt; reusing it with a different payload is a conflict.
After eviction, replay is safe only because this subresource is an idempotent
field assignment: the service recognizes an already-current requested value as
applied without issuing another config write.

Approvals are also excluded. They are live server decisions with expiring
authority. Station queues the user turn that led to an approval, never the
approval response itself.

A first send with an Autopilot duration chosen on Home waits for its
conversation grant on the selected Station. If Station refuses the grant,
the message stays available for retry. The pending activation does not enter
the browser outbox.

Personal approval defaults are captured for a first interactive send before it
becomes durable. The pending choice retains the account namespace that selected
it. Unknown authority holds the choice for verification; a different verified
account retires it. Replay under the same account retains the original choice.
Explicit chat picks remain independent of inherited personal defaults.

## Offline reading and the browser shell

The [user guide](../user/getting-started.md#read-recent-conversations-offline)
owns consent, limits and local-device disclosure. The implementation is separate
from outbound intent: [offlineReading](../../src-ui/src/lib/offlineReading.ts)
stores a closed user/assistant text projection from successful history windows.
It retains one explicitly enabled authority shelf, binds it to the connection,
origin, credential authority generation and credential state, fences delayed
writes with an atomic revision,
and clears it on authority changes and sign-out. The local reader is outside the
live access gate; it does not hydrate a QueryClient, verify a person, expose live
approvals, or reuse saved text as current online data. Other tabs hear committed
changes through BroadcastChannel. The reader hides old text while refreshing
after a change or expiry. Only the latest read can replace it. Settings and
the reader withhold copies when IndexedDB fails. Retry reads local storage
again without reconnecting or clearing the shelf. A failed best-effort history
capture cannot fail the live read.

Separately, and never persisted, the page keeps recently read transcript windows
in memory ([transcriptWindowCache](../../src-ui/src/hooks/orchestration/transcriptWindowCache.ts)):
at most 12 windows and about 4 MB, least recently used first, keyed by the
verified app authority, the target Station's authority, the API base, request
scope and conversation. Switching back to a conversation paints its last window
while the ordinary read revalidates it; the paint grants no write, which the
conversation-open read still decides. It never names the current child Session,
offers no approval answer until the re-read lands, and a failed re-read drops
the painted rows (so the failure shows) and forgets the copy. A connection switch, authority change or
sign-out clears it, and a read that began before a clear cannot repopulate it.
Inbox rows warm it after a short hover or keyboard-focus dwell, one read at a
time.
A fresh transcript head read can propose a materialized Session for rebinding
while the chat still holds the Session it had when that read started. The open
read then verifies the new binding. Settled history pages keep their transcript
through later Session changes.

Raw `orchestration-sessions` remain excluded from query persistence: they inherit
`resumeCursor`, model routing, runtime diagnostics and prompt-derived titles.
Until 2026-12-26 a list of their identifiers was stored apart; only Settings
showed it, as raw numbers, and both are gone.

The web build emits `offline-shell.json` before any listener injection. Its HTML
contains external scripts only. The [worker](../../src-ui/public/sw.js) fetches
that shell and its startup assets without credentials, constructs the fallback
with a CSP admitting no inline scripts, and never stores a navigation response
or its per-request nonce. A cached live index would replay its nonce and possibly
its runtime bootstrap; the generated shell avoids both. Navigations use the
network first, falling back on network failure or a 502/503/504 response. Auth refusals are
passed through. The fallback marker opens the local reader even when the browser
link stays online; **Reconnect** loads current server HTML. APIs, SSE, auth routes,
query-bearing URLs, mutations and authorization-bearing requests are not cached.
Hashed assets use cache-first storage after anonymous fetches. When storage takes
longer than a second, the network is asked as well and the first whole file
answers. Only a complete answer is stored. Which assets are
hashed, and the fallback's policy, come from
[ui-document-policy](../../packages/shared/src/ui-document-policy.ts): the
listener applies the same pattern and policy, with its per-request script nonce,
and the [build](../../scripts/vite-offline-shell.ts) injects both into the
worker. The required install set is the entry, `main`, voice and
[saved-copy reader](../../src-ui/src/components/OfflineSavedCopies.tsx) chunk
graphs, each with its own stylesheets. The worker caches the reader during
installation so the first offline visit works without loading its code on Home. Once the browser confirms a session, it asks
the worker to fetch missing Chat dock, transcript and composer chunks in
batches of four. This best-effort download skips Save-Data connections.
Other lazy chunks are cached when first opened online. New build workers
activate immediately and remove older shell caches; registration bypasses the
HTTP worker cache and checks for updates at launch and on returning to the tab.
When the controller changes, the open page compares its own files with the ones
the server's page names. If they differ, it offers **Reload to update** in a row
above the workspace. A page that already loaded the new build shows nothing. You
choose when to reload. Workspace controls and an open phone Chat dock start
below that row. On a short phone screen, the dock can cover it while the
keyboard is open to keep the composer visible.

Losing the connection adds no row. The Station button says **Offline**, and its
menu gives the reason and offers **Read saved copies** when this browser keeps
some. "Offline" needs a Station that doesn't answer: one on the same computer
stays connected without the internet, and its lists keep loading.

A page loaded from the anonymous fallback reloads on reconnect to obtain the
current runtime bootstrap. Once somebody has used it, it says **Online
again** instead, with **Reload** beside it. Ordinary navigations always request fresh HTML.

The web build also links a web app manifest, so a phone can install Station.
Native shells and the dev server load the same document under a policy without
`manifest-src`, so they do not link it. Enabling offline reading, or a message
left waiting in the outbox, asks the browser to keep this origin's storage
(`navigator.storage.persist`); an ordinary live send never asks, because some
browsers prompt. A refusal leaves both stores best-effort.

Executed tests cover a real Chromium offline reload and IndexedDB bounds, a
credential-free warm install, a hashed binary served offline, Chromium's
installability check, a mounted history-reader capture, the safe query projection and survival of a real
ConnectionStore reachability failure. They do not establish native offline reading, revoked access
while disconnected, or a guarantee that local plaintext is safe on a shared
browser profile.
