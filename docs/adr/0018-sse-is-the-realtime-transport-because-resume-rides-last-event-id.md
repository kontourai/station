# ADR 0018 — SSE is the realtime transport, because resume rides `Last-Event-ID`

**Status:** Accepted. Records a choice that was already load-bearing but
undocumented; no behaviour changes with this ADR. Filed as station#935.

**Reading status (2026-09-26 source review):** The transport choice stands;
the connection counts and Browser-frame plan below are design observations,
not a current all-surface connection census. Station uses authenticated
`fetch`, so its [SDK stream owner](../../packages/sdk/src/client/http.ts)
explicitly retains and sends `Last-Event-ID`; automatic `EventSource` reconnect
behavior is not doing that work. Durable replay described here belongs to the
orchestration event stream, not every endpoint that emits SSE. Binary
[live-surface routes](../../src-server/routes/live-surface.ts) and a
[viewer](../../src-ui/src/live-surface/useLiveSurface.ts) now exist. The viewer
opens a stream per visible viewer, admitted against a per-origin cap (the
2026-11-02 amendment below); the planned single multiplexed stream per client
is not built.
The original decision, alternatives, and connection-budget constraints remain
below; no live connection-budget or browser/native qualification was rerun here.

**Current implementation:** After boot settles for the current authority, the
browser requests general events on its shared orchestration stream only when
boot advertises `sharedRealtime: true`. Missing support or a missing stream
acknowledgement uses the legacy `/events` connection too. General frames have
no replay ID; `Last-Event-ID` tracks orchestration history. See the
[Session API](../reference/session-api.md#live-sse-feed-get-events) for the
wire contract. The connection counts below are historical.

## Context

Station streams agent and chat output to its clients over Server-Sent Events.
Nothing recorded why. The only transport decision previously written down is a
narrower one — use authenticated `fetch`-SSE rather than `EventSource`, because
`EventSource` cannot send an `Authorization` header — which is enforced as a
test (`src-ui/src/__tests__/authenticated-stream-inventory.test.ts`) but decides
a question *within* SSE, not SSE versus WebSockets.

Meanwhile a substantial amount of machinery has become bound to the SSE choice:

- A durable event log with a global monotonic sequence
  (`src-server/services/orchestration/event-store.ts`), whose own docblock describes it as
  "the resume cursor for the `/api/orchestration/events` SSE stream".
- Every live frame carries that sequence as the SSE `id:` field
  (`src-server/routes/orchestration/orchestration.ts`), and a reconnecting
  client returns it as `Last-Event-ID`.
- Bounded replay-or-snapshot resume (`resolveStreamResumePlan`), authorization-
  filtered per replayed event, behind a subscribe-then-buffer ordering fence so
  a live event cannot overtake replayed history.
- A negotiated capability (`eventStreamResume`) advertised on the public
  handshake descriptor and probed by the client, fail-closed.

An undocumented decision that this much depends on is one revisit away from
being casually reversed.

## Decision

SSE remains Station's realtime transport for orchestration, chat, monitoring,
and scheduler event streams. The deciding property is **resumability**:
`Last-Event-ID` is a primitive the browser gives SSE for free, and Station's
resume design is built directly on it.

WebSockets are not rejected for lack of plumbing. Station already runs
authenticated WebSockets in production for the terminal (`port + 1`) and voice
(`port + 2`) surfaces, sharing a first-application-frame auth protocol,
rate limiter, and capacity gate. A WebSocket chat transport would reuse that,
not invent it. What it would have to reinvent is cursor negotiation — an
application-level handshake replacing a browser-provided one — and with it the
replay/snapshot correctness properties above.

## Consequences

**Connection budget is bounded and monitored by hand, not by a mechanism.**
Station serves over HTTP/1.1 on loopback (`@hono/node-server`; no HTTP/2 or TLS
configuration exists), so clients are subject to the browser's ~6-connections-
per-origin cap. Current usage sits well inside it: two always-on streams
(`/events` and `/api/orchestration/events`), plus at most three view-scoped
streams (a thread-scoped stream in the Activity view, `/scheduler/events`, and
`/monitoring/events`) that are rare in combination. Chat output is multiplexed —
`ensureOrchestrationEventStream` dedupes by `apiBase`, so N open chats still use
one connection. The terminal and voice WebSockets live on other origins and
consume none of this budget.

This budget is a real constraint with no enforcement. Adding a sixth always-on
per-client stream to the main origin would be the point at which this decision
needs revisiting — that, and not host load or throughput, is the forcing
function to watch.

**Browser pane frame streams (added 2026-09-22, ADR 0019).** Frames from the
planned server-hosted Browser pane
([ADR 0019](0019-host-the-browser-pane-server-side-behind-a-host-adapter.md))
do not use SSE. They travel as a length-prefixed binary `fetch` stream.

- **Why not SSE.** SSE's `Last-Event-ID` resume is worthless for frames,
  because a stale frame is dropped, never replayed. On a direct connection,
  SSE's text framing would also force base64 onto binary frames. The remote
  relay base64-encodes every chunk anyway, so there that point does not
  differ between the two.
- **Scope.** This leaves the decision above unchanged, because that decision
  covers event streams where resume matters.
- **Budget.** A frame stream draws on the same per-origin connection pool, as
  a **view-scoped** stream. It is open only while a Browser pane is visible,
  and closes at zero viewers. The plan is **one frame stream per client**,
  multiplexing every visible Browser pane, so extra panes add no connections.
- **Input** (pointer, key, lease claims) is ordinary requests. Those requests
  share the same per-origin pool as every stream above. **Interrupt latency
  therefore depends on a free connection slot.** Input must never queue
  behind frames, so the frame stream stays a single connection and never
  fans out to one per pane.
- **The trigger.** The revisit trigger above counts *always-on* streams. The
  frame stream is view-scoped, so it does not trip that trigger formally. It
  does shrink the slack left for input and for the other view-scoped streams,
  so an input-latency regression is a reason to revisit too.
- **The single-stream rule is not enough on its own.** In the worst case, 2
  always-on streams, 3 view-scoped streams and 1 frame stream fill the
  ~6-connection pool. An input request would then queue anyway. When the
  pool is full, the client must fall back: either send input over a separate
  path that does not draw on the main origin's pool, or yield a view-scoped
  stream while a Browser pane has focus.

**Amendment (2026-11-02, station#2760): a measured admission cap, not yet
the multiplexed stream.** Every visible Browser or Device pane still holds its
own frame stream, but an origin admits at most **two** at once
([`liveSurfaceStreamAdmission.ts`](../../src-ui/src/live-surface/liveSurfaceStreamAdmission.ts)).
The browser's pool is per origin across tabs, so the slots are too: each is a
named Web Lock, and tabs of one browser profile share them.
With the two always-on event streams that leaves two of the six HTTP/1.1
connections: one for input and lease requests, and one for a view-scoped event
stream. A pane past the cap shows that it is waiting (`queued`) and is admitted
in arrival order when another stream ends: hidden, closed, or between reconnect
attempts. Input and lease requests are never admitted; they are what the
spare connection is for. Admission counts streams per origin and shares none,
so no stream or queued input crosses a credential, Project or origin change.

- **Measured.** A real Chromium against a plain HTTP/1.1 server, with real
  viewers of four surfaces and two held event streams
  ([fixture](../../src-ui/src/live-surface/__tests__/liveSurfaceInputHeadroom.browser.test.ts)).
  Without the cap the pool filled and a tap did not reach the server within
  2 s. With it, 20 taps arrived at p50 1 ms, p95 2 ms and max 3 ms, and a lease
  claim from a waiting pane arrived in 1 ms, while every stream stayed open.
  Two tabs of one profile (one event stream each, two viewers each) shared the
  two slots, and a tap from the waiting tab arrived in 1 ms. Hiding a pane
  admitted the waiting one with one request each and no reconnect storm.
  Revision `bb90331c21`, Apple M5 Pro, macOS 26.7.2, Chromium 156.0.8078.4,
  host load average about 9.
- **Still open.** With all three view-scoped event streams open at once, two
  frame streams fill the pool again. Admission counts frame streams only: each
  tab opens its own always-on event streams, so three tabs of one Station fill
  the pool with event streams alone, and a WebView without Web Locks caps
  frame streams per page, not per profile. The single multiplexed frame stream (one
  connection for every visible surface, each surface authorized separately)
  removes that case and the third-pane wait; it is not built. Native-broker
  and relay transports are capped the same way but were not qualified
  (station#1973). Neither the HTTP/1.1 result nor the cap says anything about
  them.

**Amendment (2026-12-23, station#6937): hidden tabs release their event
streams.** The 2026-11-02 cap counts frame streams only. Each tab still held its
own event streams, one on most pages and two on a Task, so six open Home tabs
left a request from any of them with no answer.

- **Rule.** A tab hidden for 30 seconds closes its event streams
  ([policy](../../src-ui/src/lib/hiddenTabStreams.ts),
  [stream gate](../../packages/sdk/src/client/sse-release.ts)). When it is
  shown, each stream reconnects at once with its `Last-Event-ID`, and the page
  reads as catching up until the server says it has caught up. A tab opened in
  the background follows the same rule without the wait.
- **One tab keeps its main stream.** Notification sounds play from that stream.
  A named Web Lock picks one hidden tab, and another takes over when that tab is
  shown or closed.
- **Busy tabs keep everything.** That covers a queued follow-up message (the
  page sends it when the stream says the turn ended), dictation, an upload, and
  an open Browser or Device pane. A voice call ends when its tab is hidden.
- **Presence.** A Task tab that releases its stream also stops its heartbeats.
  Its viewer lapses from the room within about 45 seconds, unless another tab
  still shows the Task, and joins again when it is shown. The server records a
  lapse in the Task history only after 12 hours, so hiding a tab adds nothing.
- **Terminals are unaffected.** Browsers count WebSockets apart from the six
  HTTP/1.1 connections.
- **Evidence.** The
  [browser fixture](../../src-ui/src/lib/__tests__/hiddenTabStreams.browser.test.ts)
  runs the real stream client and policy in Chromium against a plain HTTP/1.1
  server. It reproduces the request with no answer, and covers six Home tabs,
  four Task tabs, return and handover.
- **Measured.** An isolated Station on `http://localhost`, before and after, in
  Chromium and WebKit on macOS. With six Home tabs or four Task tabs, a request
  from the first tab and from the tab in use got no answer in 6 seconds before.
  After, every request was answered, usually within 40 ms and at most in 1.7
  seconds on a busy machine, and six Home tabs held two connections. In Chrome
  on an Android emulator, a Task page sent to the background closed its
  room stream after 30 seconds, kept its main stream, and resumed
  both on return. In Safari on an iPhone simulator with two tabs, the hidden
  Task tab released after 30 seconds while the other kept its stream. The
  person lapsed within 70 seconds and was back within one second of returning,
  and the Task's stored history did not grow. Not measured: Firefox, the native
  apps and HTTPS.
- **Still open.** Web Locks need HTTPS or `localhost`. On another plain HTTP
  address each hidden tab keeps its main stream and releases the rest. Six
  Station windows all visible at once can still fill the pool. A Task's own
  stream is not merged into the main one: it has a separate resume cursor (the
  document revision), rechecks permission every 15 seconds and can end alone.

**Host resource pressure is not a reason to revisit this.** Station's admission
controls act on starting engine processes, never on connections; no SSE route
consults them, an open stream is never torn down by them, and resume is a pure
event-store read. The same would be true under WebSockets, so nothing in that
area distinguishes the two transports.

**Proxy deployments need explicit configuration.** SSE responses must not be
buffered by an intermediary. See station#933 and the SSE guidance in
`docs/guides/deployment.md`.

## Alternatives considered

**WebSockets for the chat/orchestration stream.** Rejected: it buys
bidirectionality Station does not need on this path — the interactive send is an
ordinary `POST /api/orchestration/chat` returning a JSON ack (ADR 0014), not a
socket write — and costs the resume machinery described above.

**HTTP/2 to relax the connection cap.** Not pursued, because the cap is not
currently binding. Worth reconsidering only alongside the sixth-stream trigger
above; it would also change the loopback and proxy story, so it is a larger
decision than a transport tweak.
