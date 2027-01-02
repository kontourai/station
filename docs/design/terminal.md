# Integrated terminal

Status: In progress under #3994. Implemented: the scoped session service, supervisor workloads (introduced in protocol 1.3) with the in-process fallback, command sessions for agent terminals, retention settings and restore after a restart, the same-origin gateway with operator-device ticket admission, the SDK session store, the Ghostty `TerminalView` (with a screen reader mode setting, its keys listed in the shortcut list, and replay on reattach), the Coding cutover onto it, and the plugin terminal target. The legacy `port + 1` stack is removed. Also implemented: the script runner, agent terminal tools with per-run approval, and Add to chat as a composer chip (see [Agent integration](#agent-integration)). Proposed and not implemented: splits and groups, terminal layout shortcuts, a standalone terminal route, and the browser broker (DataChannel) route, which is intentionally unsupported. See [Verification](#verification) for what is not verified.

Guided engine installers use server-owned terminal launches with a persisted
operation id and finite lifetime. They run under the reserved `.engine-install`
scope. Anyone may be allowed to watch one, but `TerminalSessions` denies
`operate` for that scope at the service seam, so no client can type into an
installer, and only the Station operator in person is admitted to attach. Stop is the installer route's own close: it checks its caller again inside the service's queue, after the record is selected and before the process is stopped, and the launch must still be the attempt the caller named. Since nobody can type into one, Station itself closes an installer whose last line is a question and that prints nothing more for 20 seconds (`installer-attempts.ts`). A launch whose output could not be written is marked failed, but it stays active until its process tree is confirmed gone (the shell exiting is not that, and a cleanup that ended in an error is not either), and the installer route counts it as running until then. A pane that is only being read shows no shell-ended strip when its page already says how it ended (`quietEnd`), and no phone key bar.
Every installer starts with a replacement environment
(`ShellLaunch.environment: 'replace'`) built from a per-system allow-list, at
both the in-process and the supervised shell host. Protocol 1.4 adds
workload-host capability negotiation and deadline enforcement while the core is
absent; unsupported hosts refuse before launch. The final spawn boundary
rechecks authorization. Unbounded interactive terminals keep their existing
behavior. See
[bounded setup commands](process-supervisor.md#bounded-setup-commands-protocol-14)
and the [ACP setup journey](../guides/acp.md#set-up-an-engine-from-chat).

> **Reading status: proposal (2026-10-17).** Replaces the current terminal
> stack end to end. The bounded implementation below precedes that replacement; the current Coding UI behavior is
> owned by [`TerminalSessions`](../../src-server/services/terminal/terminal-sessions.ts),
> the [terminal gateway](../../src-server/services/terminal/terminal-gateway.ts),
> and [`TerminalPanel`](../../src-ui/src/components/coding-layout/TerminalPanel.tsx).
> Station's implementation is written independently; no code is ported from
> other products.

## First implementation boundary (#3994, part a)

The new [TerminalSessions service](../../src-server/services/terminal/terminal-sessions.ts) owns server-generated UUIDs, immutable
Project/binding scope, realpath-confined launch directories, durable session
metadata, and sanitized sequence journals. `ShellHost` returns a process handle
whose write, resize, signal and exit operations can later proxy a supervisor
workload. [InProcessShellHost](../../src-server/services/terminal/shell-host.ts) uses the existing node-pty adapter. The [journal](../../src-server/services/terminal/terminal-journal.ts), [stream filter](../../src-server/services/terminal/terminal-output-sanitizer.ts), and [real PTY tests](../../src-server/services/terminal/__tests__/terminal-sessions.process.test.ts) own the storage/filter evidence. Under a supervisor that grants
`workloads` (protocol 1.3), the supervisor's workload host owns the PTY and its
journal, and the core reads it through the workload protocol (see Shell host
below); otherwise the service owns both.

The adapter admits a Windows launch only after node-pty publishes a positive
PID on its pinned output-pipe readiness signal. This works without application
output. Early exit, pipe failure, or the five-second startup bound rejects the
launch before PID tracking; cancellation closes its owned native allocation and
pipes. The dependency's worker callback fences late readiness after cancellation.

A personal-operator HTTP control seam at
`/api/projects/:slug/terminal-sessions` exercises the production service without
shipping another emulator. It supports project bindings and `thread:<id>`
bindings resolved through the existing authorized session/worktree resolver.
Standalone worktree keys are refused until a server-owned binding resolver
exists. The API reference describes its requests and limits.

This seam admits only a current operator acting in person on a personal host.
Account, hosted, paired-device, agent and plugin access is refused. Its service
checks observe versus operate authority separately. HTTP list/journal reads
explicitly require `terminal:observe`; creation, input, resize and deletion
require `terminal:operate`. Operate also permits observing. The observe token
is explicit operator promotion only; no preset, default or existing grant is
changed. The in-person operator restriction still applies after ingress. Observer tests exercise that service
boundary with an injected authority; they do not prove pairing or remote grants.
At this boundary the old socket, Coding UI, process projections, and project
close endpoint still used the legacy service; Delivery 6 removed it.

Session metadata and journal output survive disposal and a new service instance.
In-process shells do not survive server exit, and restored sessions are ended
and never execute their old input again. Supervisor workloads do survive (see
Shell host). Disposal waits for in-process stops already in progress before
flushing journals and persisting; a failed or timed-out stop is reported.
Opening with a legacy terminal id imports
a provenance-bound history filename once and retains the mapping in the durable
record. The legacy writer emits a receipt only for a fresh file or a previously
verified receipt; it records the Project id captured when the shell opened,
original session id and
a digest of the bytes. A pre-existing raw file is never retroactively assigned
an owner on rewrite. Unowned files, a wrong first claimant, colliding old
filenames, changed receipt bytes and interrupted imports are refused. Existing
unowned history stays on disk for explicit ownership recovery, which remains
follow-up work. Stored browser tabs
are not migrated by this tranche.

The journal retains known cursor, editing, scrolling, SGR, mode, charset, title
and hyperlink controls. Other control functions, including DCS graphics,
clipboard/palette extensions and terminal queries/replies, are omitted. ESC and
C1 introducers restart pending parsing consistently, including across callbacks.
This conservative rendering subset is not full VT/emulator fidelity; extending
it requires a rendering contract and security review.

Journal limits are constructor configuration: disk defaults to 16 MiB and 5,000
lines; memory to 2 MiB and 5,000 lines. The size is a ceiling and the lines are
a floor. Up to 5,000 lines always stay unless they pass the size limit, and the
oldest piece goes once 5,000 newer lines exist. So the line limit applies first
until lines average about 3,300 characters on disk, or 400 in memory. A disk
segment ends at 64 KiB or 313 lines, so trimming one drops a small share.
Trimming deletes the oldest segment first and never the newest. A segment that
cannot be deleted is kept and tried again on the next append. Whole records
and oldest segments are evicted, so retained history can be smaller than a limit.
`persist: false` keeps only the memory tail. Output records never split Unicode
code points. A resume older than retained output reports `reset`; the caller
must replace its replay. Reads serialize with appends and compaction. Ordinary PTY
bursts pause read delivery at half of the bounded writer capacity and resume
at or below a quarter. Queued callbacks coalesce into segment appends; reads seal
the pending batch and remain ordered between surrounding appends. A storage failure marks the session failed and its journal unavailable.
An exit observed while read delivery is paused does the same: node-pty may tear down
the socket before its public exit callback, so complete final output cannot
be established. While paused, the POSIX adapter polls the owned child's status
starting at 50 ms with exponential backoff capped at one second. Only a positive
Z/E exit status or a normal, empty, diagnostic-free `ps` exit 1 releases paused delivery
and retains output uncertainty on the exit event. Observation failures stay
paused and retry; storage drain still resumes delivery normally. Such an exit
is never reported as clean.
Incomplete/corrupt disk segments make that journal unavailable. A 1 MiB writer
queue bounds pending output. NodePtyProcess forwards node-pty pause/resume;
a backend that ignores backpressure or an explicitly undersized queue can
still exceed that hard bound. Such overload is latched and uses the same owned
termination path as close. This is distinct from an ordinary burst under
default limits. The real PTY suite sends 8 MiB through disk and memory modes,
checks continued shell life and retained bounds (memory mode need not pause), then recreates the disk-backed
service and reads its journal after clean disposal. This provides
filesystem persistence across service recreation, not power-loss qualification.

The retention settings, clear-history actions and doctor reporting have since
shipped (see [Journal](#journal) and [Migration](#migration)). Restart and
command sessions have their server side (see Session kinds and Sessions below);
the UI offers Restart shell for an exited shell and runs package scripts as
command sessions with their own tabs; ACP command sessions have no UI.
`terminal:observe` is
governed by the Admin ceiling; no preset gains it. Its description names future
remote-watch admission. The complete scope vocabulary uses 253 of the parser's
256 characters, leaving three characters. Part b1 adds the personal-operator socket
below; part b2 adds device admission, the SDK runtime and the Coding cutover;
phase 3 adds the Ghostty view.

## Transport implementation boundary (#3994, part b1)

[TerminalGateway](../../src-server/services/terminal/terminal-gateway.ts) mounts
`/api/terminal/socket` on the main API listener through the
[Station API server](../../src-server/runtime/bootstrap/station-http-server.ts),
and on the opt-in [Wi-Fi listener](../guides/connections.md#accept-connections-from-this-wi-fi)
only once it listens; `mount` returns its unmount, which that listener calls
when it closes, so the gateway keeps nothing for a closed or never-bound one.
Every connection, including loopback, must pass the existing first-frame auth
protocol. The runtime sends its credential through the normal HTTP admission
pipeline and retains that authenticated Request for per-operation checks.
Part b1 admitted only the operator in person through a first-frame credential;
part b2 (below) replaces that with ticket admission before the upgrade and
admits the operator's own paired devices. Account, hosted, member, agent and
plugin admission stays refused. No request-supplied principal, cwd or
executable is accepted.

[TerminalChannelConnection](../../src-server/services/terminal/terminal-channel-connection.ts)
serializes open, attach, list, input, resize, restart, close and detach. Only
adjacent resizes on the same channel coalesce; input and lifecycle commands are
barriers. Restart answers `done` with `restartedAfterSeq` (see Sessions below).
The [wire contract](../../packages/contracts/src/terminal-transport.ts) carries
input/output as UTF-8 binary frames with a 13-byte header (one-byte kind,
four-byte channel, eight-byte sequence, big-endian). JSON controls and the
bounded credit protocol are described in the [API reference](../reference/api.md#terminal-socket-operator-transport).

The journal remains the single output source. Invalidation subscribes before
attach reads, and reads serialize with appends/compaction. Gateway reads are
paged to 64 KiB; live and replay output both use the journal's sanitizer.
Each channel also admits at most 128 unacknowledged output frames, including
sanitized empty frames. ACKs release slots so a replay can span bounded pages.
The attachment advertises this limit to new clients; older clients can ignore it.
A retained resume sends only records after `fromSeq`. Lost retention sends an
explicit reset after outstanding output drains. Clients must acknowledge
replay before input is accepted. Input sequences start at one on each new
channel; duplicate or skipped input is refused. Input is never retried by the
server, and channel ids cannot be reused on a socket. A reconnect replays only
output; callers must not resend input with an uncertain outcome.

`terminal:observe`, added by the part (a) ingress hardening, uses explicit operator
promotion only. No default grant, preset or stored credential gains it. The
shared scope predicate permits observe to read and operate to read/write;
the production personal-operator gate remains an additional restriction.
The [real-socket suite](../../src-server/services/terminal/__tests__/terminal-gateway.process.test.ts)
uses injected identities and current grants with real PTYs. Its observer and
revocation evidence qualifies that gateway/service boundary, not live pairing.
The listener integration suite proves the registered gateway mounts and stops
on the API listener. Remote and native routes remain unqualified; the suite
also runs on ConPTY (see [Verification](#verification)).

The gateway evidence stops at b1. The public SDK's output-only
[`TerminalOutputSession`](../../packages/sdk/src/client/terminal-output-session.ts)
adds authenticated attachment, applied-output credit and bounded reconnect for
an existing terminal. Its real-gateway consumer tests cover loopback
authentication, bounded PTY replay and first-frame refusal; its transport controls cover reset ordering,
revocation and disposal. It does not open or operate a shell or replace the
Coding view. See the [SDK contract](../reference/sdk.md#terminal-output-sessions).

Part b2 below delivers device admission, the session store and the Coding
cutover.

## Operator devices and Coding cutover (#3994, part b2)

Owner decision (2026-10-31): every one of the operator's own paired devices is
the operator for terminals: a browser through a same-origin proxy, a tailnet
name or the relay's HTTP route, and the Desktop, iOS and Android shells. A
device tied to no person counts as the operator's own unless it awaits
ownership confirmation. The [device check](../../src-server/security/coding-authority.ts)
excludes delegation grants, personal tokens and members. The [threat model](../security/remote-access-threat-model.md#terminal-socket-on-operator-devices-3994)
records the admission and its residual risks.

- **Through the UI server.** The CLI's [UI server](../../packages/cli/src/commands/lifecycle.ts)
  forwards only the `/api/terminal/socket` upgrade to the API listener and
  strips every `x-station-*`, `tailscale-*` and forwarding header, so a phone
  that reached Station through the UI port or a tailnet name opens the same
  socket. Other upgrades are dropped.
- **Ticket admission before upgrade.** `POST /api/terminal/tickets` mints a
  [single-use 30-second ticket](../../src-server/services/terminal/terminal-tickets.ts)
  through ordinary HTTP admission; the socket offers it as a subprotocol and
  the [gateway](../../src-server/services/terminal/terminal-gateway.ts)
  redeems it before allocating anything. A change of user or loss of access
  invalidates the ticket. The gateway also checks open sockets on heartbeat
  and closes them with `1008 terminal_access_ended` when access ends. The
  terminal process keeps running. The first-frame path and its pending
  budget are gone, closing the slot-holding gap the previous section described.
  Native shells mint through their host transport. When the
  `pinnedLocalHost` setting is on and the Station is reached over the pinned
  local listener, the desktop opens the socket itself
  ([`pinned_socket.rs`](../../src-desktop/src/pinned_socket.rs)) and relays
  frames, because the webview cannot trust that listener's key. A ticket
  minted there opens a socket only on that same opening of the listener: not
  on a plain listener and not after a restart. A plain listener's ticket is
  refused on the pinned one
  ([local host trust](local-host-trust.md#what-is-built)).
- **Fairness and liveness (#4077).** 64 sockets, eight per identity, eight
  reserved for the operator in person; nothing keyed by address, so a shared
  relay or proxy address cannot lock others out. Protocol ping/pong terminates
  half-open peers, a socket lives at most an hour, and every capacity or
  lifetime close falls back to terminate after one second.
- **Server-resolved programs.** Socket `open` takes a launch profile name
  (`shell`, or an `agent` connection and live mode) that the server resolves
  from saved configuration, a `legacyTerminalId` for the one-time history
  import, and nothing else. A missing PTY backend, or a host without any
  shell Station looks for, reports `pty-unavailable`
  with the server's reason, so Coding falls back to `POST /api/coding/exec`.
  A `cwd` operation (operate authority) feeds Send to chat.
- **Legacy consumers re-pointed.** Engine sign-in starts a server-owned
  launch in `TerminalSessions` under a scope no Project can take and the panel
  attaches by id. `DELETE /api/projects/:slug/terminals/:id` and the
  `/api/orchestration/processes/terminals*` projections accept socket session
  ids under the caller's own terminal authority, keeping their shapes.
- **SDK store.** [`TerminalSessionStore`](../../packages/sdk/src/client/terminal-session-store.ts)
  multiplexes every session on one socket per Station, coalesces input per
  frame, keeps resize latest-wins, buffers bounded output for late
  subscribers, resumes each channel from its applied sequence with backoff and
  wakes on `online` or visibility. Its `TerminalSession` interface is what a
  renderer consumes; the later Ghostty view uses the same interface.
- **Coding cutover.** [TerminalPanel](../../src-ui/src/components/coding-layout/TerminalPanel.tsx)
  keeps the session lifecycle and selection hand-off on the store and renders
  through the public `TerminalView` ([emulator boundary](#emulator-implementation-boundary-3994-phase-3)),
  which owns the theme, input and the mobile key row. Tabs derive from the
  server's session list for the Project
  binding, read through one shared query, so every view of it (the lower
  panel, a dock region, another device) shows the same tabs; only a tab whose
  session is not open yet is a view's own. An empty panel opens a shell only
  after that list says the binding has none, so a new browser tab or device
  adopts the running shells. That first shell is opened through
  `POST /api/projects/:slug/terminal-sessions` with `adopt`, which answers
  with the binding's running shell when it has one; opens are serialized, so
  two clients opening an empty binding at once get one shell. If the response
  fails, **Check again** reads the session list before the user decides whether
  to start a shell. Only the SDK's older-host response opens through the socket.
  Pending tabs and local labels follow their Station, Project ID and binding.
  The first matching view imports earlier slug-based browser records once.
  A shell's default name is the `ordinal` the server stored when it opened
  ("Shell N",
  never reused while any record of the binding remains), so views agree on it
  and neither closing one nor evicting the oldest ended ones renames another. The Coding layout's lower panel yields to a
  dock region showing `coding:terminal`, and opening it there moves the
  Terminal back: one view of the shells at a time. Saved
  `coding-terminal-tabs` are migrated once into the first Project that opens:
  labels kept, the old id named for history import, any stored program
  dropped; unowned history falls back to a fresh shell. No group or split
  record is added.

The real-socket evidence is in the
[admission suite](../../src-server/services/terminal/__tests__/terminal-gateway-admission.test.ts)
(platform-independent, real sockets and the SDK store, scripted PTY) and the
[real-PTY suite](../../src-server/services/terminal/__tests__/terminal-gateway.process.test.ts),
which runs on POSIX PTYs and on ConPTY (see [Verification](#verification)).
Physical iOS, Android and Desktop devices and a browser broker
(DataChannel) route are not qualified: the broker route has no socket path and
stays refused at the client. The legacy listener, port discovery and
`TerminalService` are removed (Delivery 6).

### Whole-store retention and process custody

The service reserves each retained record's per-terminal history limit and
raw in-memory tail limit against whole-store budgets (defaults: 1 GiB disk,
64 MiB of raw tail payload and 32 records). The smallest budget-derived slot
count governs admission; a single journal that cannot fit is refused. The
disk limits are the [retention settings](#journal); the record and tail
budgets remain core constructor controls, not a measured process-RSS bound.
With the default settings, at most 32 journal instances/tails and 512 MiB of
journal files can be retained.

Agent command sessions (`kind: 'command'`, #4453) are retained in their own
pool of 16 records, with output capped per command, apart from every other
session. A pool only expires its own ended records, so a busy agent can never
expire a person's shell history, and commands get no shell number and are
never restored.

Stopping a command, or its output cap, ends what it started, not only the
command: [termination](../../src-server/services/terminal/command-process.ts)
resolves once none of it remains, and fails otherwise. On POSIX the command
leads its own process group, signaled SIGTERM then SIGKILL; after the leader
exits, the group is checked continuously while termination runs and signaled
only right after a check shows members, and once seen empty it is never
signaled again, so a reused group id is not. On Windows the command runs in a
kill-on-close Job Object with no breakaway limit (#4624), created by the
Station Job guard
([`windows-command-guard.ts`](../../src-server/services/terminal/windows-command-guard.ts),
the guard's `--session` mode) while the command is still suspended, so every
process it starts is in the Job, including one whose parent has already
exited. The guard hands the command its own stdin, stdout and stderr pipes,
so a command tab still takes typing. Stop and the output cap end the whole
Job, and the guard reports success only once the Job holds no live process;
otherwise Stop fails. The command is found and quoted as Node would start it
directly. The guard retains custody after a natural leader exit until the
parent's bounded output accounting finishes. It releases the Job only when
output is uncapped and complete and no termination was requested; background
children then keep running, as on POSIX. Incomplete output ends the Job even
after a natural leader exit. The guard keeps no copy of the command's pipes, so
their end shows that the output is complete, and the exit is reported at once.
Only when a child still holds the output, or the journal is catching up, does
the exit wait, for one second at most. A guard that stands still is ended
after 60 seconds at the start of a command, 10 seconds after its end or 30
seconds after Stop, and its Job with it. The start then fails; a command whose
end wasn't reported counts as failed and says so in its output. If the server
process dies, the guard ends the Job. The guard is the archive's staged, digest-checked
`station-windows-owned-guard.exe`, or one compiled with the .NET Framework
compiler from the source tree the server runs from. Without either (an
install that has neither), the command runs outside a Job as before: it is
ended at once, then each process proven to descend from it (parent pid plus
birth order, the owned-process sweep's rule) by pid until the process table
shows none, and a descendant whose parent had already exited is not reached.
A process the command asks another, already running program to start (a
document opened through the shell, a scheduled task) is not in the Job.

When a slot is needed, the oldest ended or failed record in the same pool,
eligible for the caller's operate authority, expires: its journal and cache entry are discarded
and its metadata is removed. Live/stopping sessions are pinned. Closed/failed
records therefore do not consume admission forever. A caller cannot evict
another Project/binding it cannot operate. Startup applies the same fixed
retention policy as trusted store maintenance, including to older homes with
more records or larger previous per-journal settings. Expired UUIDs are refused;
retention does not implicitly launch a replacement. Legacy raw history retains
its separate migration ownership and limits.

The [node-pty backend](../../src-server/adapters/node-pty-adapter.ts) now exposes
an owned termination operation. On POSIX it uses a bounded process census,
matches both descendants and the owned controlling tty (including reparented
jobs), freezes each discovered process group, then kills
the quiescent groups with children before parents. Job-control groups, nohup
and HUP-ignoring jobs no longer rely on the shell's HUP handler. Cleanup
failures are reported; missing census support cannot become successful close.
The census accepts only concrete `ttysN` or `pts/N` device names. Missing,
unknown or changed tty identity refuses all census signals; the adapter kills
its owned shell handle and reports the cleanup failure instead of guessing
at descendant custody. Adapters without this operation retain the owned handle's HUP/KILL fallback.
Before any census signal, a new POSIX child may still be attaching its
controlling tty. The adapter retains the native fork's device name and waits
within the existing census/deadline bounds for that exact binding. A different
concrete device, an unknown binding after admission, or an ownership change
still refuses signals; a missing binding never becomes successful cleanup.
The backend is pinned to node-pty `1.2.0-beta.18`, whose Windows native handle
registry is synchronized across spawn and exit threads. This pin is a published
prerelease. Managed Linux installs retain the approved source-build path;
upstream Linux prebuilds are not selected by directory presence. On Windows the operation ends the shell's process tree with `taskkill /T /F`
before the ConPTY closes, as the supervisor's workload host does: closing a
ConPTY ends only processes attached to its console, so before this a
descendant started detached from every console outlived close and a core
stop (#3994). After a successful `taskkill` both hosts wait for the exit.
A session whose cleanup misses its six second deadline reports the tree kill
and its result, the exit event, the last output and whether output was paused.
The adapter invokes the System32 `taskkill.exe` through the shared Windows
utility resolver, not PATH lookup. Its diagnostic receipt distinguishes helper
spawn, exit and stdio-close observations from the PTY exit, identifies the
utility and helper PID, and retains the last 2,048 characters of each helper
output stream. A rejected tree kill also reports its error code, signal and
whether Node issued a kill. These bounded diagnostics do not extend the five
second helper timeout or six second session deadline, and do not establish the
cause or resolution of the intermittent Windows settlement failure (#5627).
After an admitted shell exits, the adapter releases it at most once and closes
its owned pipes, including for a silent or paused process. Its console process
listing is answered empty: after exit the listing helper cannot attach, and its
delayed fallback could signal a reused shell PID (#3994). A PID-zero startup
failure already released by the producer does not receive a second native kill;
positive-PID failure cleanup retains one release owner. Before exit, public
`kill()` remains only the reported fallback for a tree `taskkill` that could not
end the shell.
`taskkill` follows
parent links, so a descendant whose parent already exited is not found
(from its documented behavior; not exercised here).
Station pins published `node-pty@1.2.0-beta.18` because its native Windows prebuilds include the [PTY-handle locking repair](https://github.com/microsoft/node-pty/pull/922). The 1.1.0 backend concurrently erased and read its global handle vector without synchronization; patching only JavaScript cannot repair that native race. This does not identify a hosted worker crash without its native dump.

The [managed Windows lifecycle patch](../../patches/node-pty-1.2.0-beta.18.patch) observes socket close independently of pipe readiness and cancels pending startup or releases the native console without waiting for first output. Since the new backend starts asynchronously, the adapter waits for a positive PID before workload tracking, pauses reads until its first data subscriber, and retains an observed exit for a late subscriber. Startup failures reject and release the owned worker. The [adapter tests](../../src-server/adapters/__tests__/node-pty-adapter.test.ts) exercise initial output/exit, invalid-directory refusal, and real first-output notification held across termination. The process-group cleanup deadline remains unchanged.

The real PTY tests qualify macOS cleanup of the tested descendants and, on
ConPTY, of an attached, a `windowsHide` and a detached descendant. Other POSIX
hosts and already-daemonized workloads are not newly qualified;
supervisor workload custody remains the route to stronger survival/cleanup.
A fully detached `setsid` job that has lost both ancestry and its controlling
tty is outside this census. A real-PTY negative control observes that survivor
and cleans it up independently; close does not qualify daemon custody.

### Replay controls before Ghostty

The socket and HTTP read route apply a second streaming filter to stored and
live output. HTTP replay refuses more than 64 KiB of journal payload with 413;
it never returns a silently truncated page.
OSC 8 hyperlinks admit only absolute `http:` and `https:` URLs; `file:`,
`javascript:`, malformed URLs and URI control bytes are omitted while link text
remains visible. Filtering preserves journal sequence identities. Credit is
charged for transmitted bytes, and parser state advances only after a record
fits. The minimum window is 16 KiB so a buffered allowed rendering control can
complete inside one credit window.

OSC 0/1/2 titles and bidi characters in otherwise valid https URIs deliberately
remain terminal content. Scheme validation prevents active local/script links;
visual spoofing remains the renderer's responsibility, so these values grant
no Station or navigation authority.

Part b1 let any reachable peer hold one of 32 pending first-frame slots, which
could lock the operator out. Part b2 removed that path: admission is
ticket-bound before upgrade, with per-identity fairness, reserved operator
slots and no address-keyed state (see
[part b2](#operator-devices-and-coding-cutover-3994-part-b2)). Socket data pauses above 2 MiB of queued wire bytes and retries
on the heartbeat; cursor/filter state advances only after sending. Control
replies have a separate 256 KiB reserve before close code 4429. Frame overhead
therefore cannot close a client merely for using its channel credit.

A current observer's complete mouse/focus reports are acknowledged as discarded,
including while replaying. They never reach the shell. Ordinary observer input
and all observer lifecycle mutations remain refused. Fragmented or unsupported
reports are refused rather than forwarded. Permission checks still use the
stored session's Project/binding and the current authority.

Ghostty must treat OSC 0/1/2 titles as untrusted terminal state, never as HTML,
a Station identity, browser navigation or native-window authority; replay must
not overwrite application chrome. ESC c reset, CSI repeat counts and mouse,
focus and paste modes remain part of the conservative rendering subset. The
Ghostty adapter needs bounded parsing/rendering work, an explicit reset/title
contract and detached reply/report writers during replay. This tranche does
not qualify those emulator behaviors or establish full VT fidelity.

## Emulator implementation boundary (#3994, phase 3)

[`TerminalView`](../reference/sdk.md#terminal-view) is Station's surface over
Ghostty's `libghostty-vt`, compiled to WebAssembly from the Ghostty v1.4.0 tag
(`83fb956`) with Zig 0.17.0 by
[`scripts/ghostty-vt/build-wasm.mjs`](../../scripts/ghostty-vt/build-wasm.mjs).
The vendored module omits Kitty graphics and state snapshots. Station's adapter
is written from Ghostty's public headers; its struct offsets and enum values
are checked against the module's own `ghostty_type_json()` manifest.

The emulator runs in a Web Worker. Only rows the render state marks dirty
cross to the UI thread, named by stable row ids; one frame is in flight at a
time and hidden terminals produce none. A view copies the output it posts to
its worker, so views sharing one store session (a put-away dock region and
the lower panel) each keep theirs, and a view with no box never resizes the
shared PTY. Replayed journal output updates the
screen with the reply writer and bell detached, so a reattach cannot type
query answers at the prompt. Program titles stay untrusted text. Links admit
only `http:`/`https:` URLs and `path:line[:col]`; OSC 8 targets are read
through `ghostty_grid_ref_hyperlink_uri` and pass the same scheme check.

Accessibility follows [Accessibility](#accessibility): the mirror is Ghostty's
plain-text formatting of scrollback and screen (emulator rows, not bytes) and
is kept only in screen reader mode; announcements are coalesced to one per
second with a length cap; Escape then Tab leaves the terminal. Browsers expose
no screen-reader signal, so the mode follows the host's setting or an explicit
`detectScreenReader` callback. Station's setting is the device preference
Settings › Appearance › Terminal screen reader mode (`terminalScreenReader`),
off by default and restored by Restore device defaults. Shell-integration
marks, images and ligatures remain deferred.

The engine keeps scrollback in memory pages and frees a whole page at a time.
Station sets its limit to 8,000 rows and 64 MiB, so at least 5,000 rows remain
at any width from 20 columns, as many lines as the journal keeps. Wrapped lines
count once per row. After 20,000 plain lines an engine holds about 4 MiB at 45
columns and 14 MiB at 200; dense colour and wide characters roughly double
that. Each mounted view has its own engine, which ends with the view.

Output reaches the worker under the socket's credit: the SDK store
acknowledges output only after each view's worker reports it parsed, so a
flooding program waits for the emulator instead of queueing in front of it.
A view holds at most 4 MiB it has not seen parsed, and the worker at most
4 MiB before it starts; past either bound the view resets and replays the
session's retained output instead of rendering a stream with a gap.

A view handed a different session while mounted (Reconnect terminal, a
read-only change) resets its emulator to a fresh terminal (RIS plus
scrollback) before the new attachment replays, since a fresh attachment
replays from the oldest retained output; a retention `reset` does the same.
The [controller suite](../../packages/sdk/src/__tests__/terminal-view/controller.test.ts)
fails when the reset is removed.

The view keeps Copy, Paste, Find and Select all (⌘ on a Mac, Ctrl+Shift
elsewhere), Shift+F10 and the Escape-then-Tab exit. Other ⌘ chords on a Mac and
other Ctrl+Shift letter chords elsewhere are left to the page, so Station's
command palette, Settings and shortcut list work from a focused terminal; the
rest go to the program. The shortcuts sheet (`?` or ⌘/) lists the view's keys
under "In a terminal" from the SDK's `terminalViewShortcuts`.

Phone keyboards (#3994). Gboard on Android Chrome, recorded on an emulator,
sends each letter as a keydown with keyCode 229 and then a
`beforeinput insertText`, and its Send (Enter) and Backspace keys as keydowns
whose `key` is set and whose `code` is empty. The view derives a missing code
from the key, since the encoder knows keys only by code: Send had typed
nothing, so a command never ran. The keyboard's own insertions and deletions
are left in the hidden input, which is emptied when a line is sent, so the
keyboard's view of the field stays true: cancelling them had left Gboard
deleting from a field it believed held text, which fires no event, and
Backspace was lost.

Selection gestures carry only the options Ghostty accepts for their type: a
press takes a time and a repeat window (500 ms and a cell's width), and a drag
takes the grid geometry. Sending both to both made every pointer selection
fail, which on a phone's long press stopped the terminal ("could not start").
A double click selects a word, and so does the double press a long touch
sends; the long press also opens the terminal menu on that selection.

A hidden view (another tab, a put-away region, the page in the background)
gives its WebGL context back. Shown again, it restores it through the
`WEBGL_lose_context` handle taken while the context was live (a lost context
answers `getExtension` with null, so the view had stayed blank) and uploads
the whole glyph atlas into the new texture (otherwise only the cursor was
drawn). A context the browser does not give back within 1.5 s, or one it takes
from a shown view, is replaced by the Canvas 2D renderer. The
[renderer suite](../../packages/sdk/src/__tests__/terminal-view/webgl2-renderer.test.ts),
the [engine suite](../../packages/sdk/src/__tests__/terminal-view/terminal-engine.test.ts)
and the Android keyboard cases in the
[controller suite](../../packages/sdk/src/__tests__/terminal-view/controller.test.ts)
fail when any of these is removed.

A view refits on every change to its box through one `ResizeObserver`:
renderer and emulator at once, the PTY with the latest size at most every
100 ms. A real browser on an isolated Station (#3994) confirmed `tput cols`
and `tput lines` match the drawn grid after splitter drags, collapse and
expand, a reload (the lower panel's height persists), 1440/1024/390 widths, a
shorter viewport standing in for the phone keyboard, rotation, a
devicePixelRatio change and moving between the bottom panel and the right
dock, and that `vi` redraws to fill after a drag. The scrollbar sits in the
inset; as a flex item it had taken two columns when scrollback first
appeared. The [controller suite](../../packages/sdk/src/__tests__/terminal-view/controller.test.ts)
and the [key-row geometry suite](../../src-ui/src/components/coding-layout/__tests__/TerminalKeyRow.geometry.test.tsx)
fail when the observer, the PTY resize or the inset scrollbar is removed.

## Why

The terminal is a core surface, not a Coding-layout accessory. The legacy
Coding stack motivates the replacement:

- #3781 confines output and commands to sessions opened on the connection;
  opening a session still lacks a Project-principal authorization seam.
- A second listener on `port + 1` breaks same-origin proxies and the relay.
- Shells die 60 seconds after their last viewer leaves; the client never
  reconnects on its own.
- History is a raw string split on `\n`, rewritten whole on every chunk, and
  replayed with terminal queries intact, so a reattach can type junk at the
  prompt.
- The working directory is whatever the client sends.
- The Coding terminal ran xterm.js with only the fit addon and a hard-coded
  palette; TerminalView replaces it.
- Terminals belong to no thread, chat, or worktree, and the agent cannot use
  them.

## Goals

1. A terminal is a first-class pane in any layout, with a fuller drawer in the
   Coding layout.
2. Shells survive page reloads, network drops, and Station server restarts.
3. Reattach is gapless and costs only what the client missed.
4. The server, not the client, decides where a shell runs.
5. The agent can read a terminal the user shares and run commands in a
   terminal the user can see, under the normal approval posture.
6. One emulator everywhere Station renders a terminal: desktop, browser, and
   the mobile webview.

## Design principles

- Server-owned sessions behind a PTY adapter, with ordered per-session event
  queues and kill escalation that subscribes to exit before signalling.
- Subscribe-then-snapshot attach: buffer live events, send the snapshot,
  flush the buffer dropping anything already covered. No lost or doubled
  output.
- Separate operate and observe scopes; observers get a read-only surface.
- History bounded by both lines and bytes, never splitting a code point, with
  terminal query/reply sequences (DA, DSR, DECRQM, XTVERSION, kitty keyboard,
  OSC 10/11/12) stripped before storage, and the reply writer detached while
  replaying.
- One shared process-table poll for subprocess activity instead of a
  per-terminal `execSync`.
- Shell resolution with fallback only on not-found errors; zsh
  `-o nopromptsp`; `COLORTERM=truecolor`; scrubbed server-private variables.
- Ghostty's official `libghostty-vt` emulator compiled to WebAssembly, with
  a Station-owned browser surface (input, IME, selection, links, rendering).
- Splits and groups kept in a per-binding server record reconciled against
  the live session list, keep-mounted recent drawers.
- "Add to chat" as a composer chip with line ranges; URL and `path:line:col`
  links routed to the preview pane and the editor.
- Script runs whose completion is detected by a per-run random end marker
  that output cannot forge.

## Performance and capability targets

| Concern | Station design |
| --- | --- |
| Reattach cost | Resume from the client's last sequence number; a full snapshot only when the journal no longer covers it |
| History writes | Append-only journal segments with background compaction; never a whole-file rewrite |
| Input and output encoding | Coalesced input and binary frames on one multiplexed socket; no JSON-escaped terminal data |
| Server restarts | Shells are supervisor workloads that outlive core server restarts and upgrades |
| Changing a session's cwd or environment | An explicit restart that keeps earlier history as a prior segment |
| Finding text | Search over the emulator's scrollback |
| Agent use | Shared-terminal read and visible run tools behind approval |

## Architecture

```text
 Ghostty surface (WASM)  ──┐
 Ghostty surface (WASM)  ──┼─ client terminal runtime (SDK) ── one WebSocket ──┐
 mobile webview surface  ──┘                                                   │
                                                  Station server (same origin) │
                                     TerminalGateway ◄─────────────────────────┘
                                            │ authorize, route by channel
                                     TerminalSessions (identity, binding, cwd authority)
                                            │ ShellHost interface
                          ┌─────────────────┴─────────────────┐
                 InProcessShellHost                  SupervisorShellHost
                                                           │ workload protocol
                                                  Station supervisor
                                                  (PTYs, journals)
```

### Shell host

Terminals are workloads of the
[Station process supervisor](process-supervisor.md). The supervisor creates
every PTY, owns it for its whole life, and journals its output, so a shell
survives a core server restart or upgrade. On Windows this is required as
well as useful: a ConPTY cannot be handed to a new parent.

`ShellHost` is the core server's interface to those workloads: spawn, write,
resize, signal, list, and journal reads. Two implementations:

- **Supervisor** talks to the supervisor's workload protocol. This is the
  default once the supervisor ships.
- **In-process** runs node-pty inside the core server. Tests use it, and it
  is the fallback when no supervisor is present.

**Implemented (#3994, protocol 1.3).**
[`SupervisorShellHost`](../../src-server/services/terminal/supervisor-shell-host.ts)
is the host whenever the supervisor grants this core `workloads`. Otherwise
`InProcessShellHost` is, unchanged; that covers a direct start, `--watch`,
a 1.2 supervisor, and a build without a workload host. The shell, its PTY
(ConPTY on Windows) and its journal live in the supervisor's workload host
([`pty-workload-host.ts`](../../src-server/services/terminal/pty-workload-host.ts)),
which uses this journal and sanitizer unchanged. `TerminalSessions` reads
that journal through the host while the shell runs, and from disk once it
has exited. Draining for a handoff, it detaches from its shells instead of
ending them. On the next generation's start it reattaches every session it
recorded as running and the host still runs; the rest are marked exited. A
session whose start was never recorded is ended. Clients reconnect and
resume from their last sequence, so output from while no core was attached
is replayed, not lost. `ShellHost.attach` and `HostedShellProcess` are the
only additions to the host interface. Write, resize, signal and terminate
stay on the process handle, and reads on its journal. The
[supervisor design](process-supervisor.md) covers the protocol, kill-tree
escalation and the evidence. A command session runs in a Windows Job Object
of its own ([custody](#whole-store-retention-and-process-custody)); an
interactive shell does not. Settings controls for the host and the UI for
ACP command sessions are not implemented.

The supervisor survives a core server restart or upgrade, not a machine
reboot. After a reboot, Station restores instead.

**Implemented (#3994).** On start, `TerminalSessions` reopens a shell that
ended only because its host went away: a record still `running` whose host
no longer knows it (the supervisor restarted, or the machine rebooted), or a
shell the in-process host stopped with its core (`hostStopped`). It keeps the
same `terminalId`, appends a "restored after restart" divider to the same
journal, and starts a fresh shell in the recorded directory, so the earlier
output stays above the divider and nothing is re-run. A shell the supervisor
still runs is reattached, never restored over (#4412); one that ended by
itself while its host kept running (`attach` answers `'ended'`) stays ended.
Only shells restore: agent and server-owned launches are programs, so they
stay ended. A shell restores only inside its binding as it resolves at that
start (#492): the Project's directory, or a chat's directory read as the
chat's recorded owner, since no request exists then. Its recorded directory
must still exist, resolve to the same path and lie inside that root, so a
Project or chat that moved from one directory to another never reopens a
shell where it used to be. A shell that is not reopened stays ended with the
reason recorded on it (`restoreRefused`) and written below its earlier
output ("not restored after restart: its directory is no longer inside its
Project or chat", or "its Project no longer exists"), and it is not tried
again. There is no group or split record (owner decision, 2026-10-31); tabs
come back because the binding's session list does.

#### Session kinds

The supervisor runs two kinds of terminal session, both journaled and
visible in the UI:

- **Interactive** is a PTY: user shells and interactive agent CLI tabs. Both
  survive server restarts.
- **Command** runs without a PTY by default (no colors, pagers, or isatty
  prompts unless the caller asks), with an output cap. Agent-requested
  commands (ACP terminal create, output, wait, kill) use this kind, so the
  user can watch them and take over. Their journals are kept for the
  owning turn. They outlive a core server restart together with the engine
  that started them (see engine reattach in the supervisor design).

Policy, authorization, and binding live in the core server; the supervisor
only spawns, relays bytes, and writes journals.

**Implemented (#3994, server side).** A command session is a
`TerminalSessions` record with `kind: 'command'`, opened only by the server
(`openInternal`) with a server-resolved program. Both hosts run it through
[`command-process.ts`](../../src-server/services/terminal/command-process.ts):
pipes, stdout and stderr together, its own process group on POSIX, a 16 MiB
default output cap (a cap outside 1 KiB to 1 GiB is refused, not clamped).
Output past the cap is not journaled; the command is ended, and its record
reports `outputCapped`. The exit also records the signal number that ended it.

An ACP engine's `terminal/create`, `terminal/output`, `terminal/wait_for_exit`,
`terminal/kill` and `terminal/release` run on these sessions
([`acp-session-terminals.ts`](../../src-server/services/acp/acp-session-terminals.ts))
wherever the host has terminal sessions (a personal host). They are recorded
under the agent session's Project (or `.agent-terminals` when it has none) and
its `thread:<id>` binding, with the same journal and sanitizer as a user's
shell, so the operator can list, read and type into them. The requested `cwd`
must be inside the agent session's directory; anything else is refused with
`-32602`. The ACP answers keep their protocol meaning: an exit is an exit code
or a signal name, never both; a command that cannot start is exit 127 (not
found) or 126 with the reason as its output; `outputByteLimit` truncates from
the beginning on a character boundary. `truncated` is also true when retention
or the cap dropped output, which the plain child-process path could not lose.
Kill ends the command and keeps its output; release also forgets the id.
Under the supervisor the command survives a core handoff and is reattached as
a session; reattaching the engine that started it is not implemented, so its
ACP connection does not survive. Hosted hosts have no terminal sessions and
keep plain child processes for agent terminals.

**Implemented (#2497, agent command authority).** The engine chooses an ACP
command's program, so it runs only under its session's execution authority,
never as a server-owned launch. That authority is the session's
server-derived confinement (#2493): the start's, then the one each turn
carries, so a revoked full-access grant also covers the session's next
command. Station has no confinement provider for agent terminal commands (an
ACP engine has no process sandbox), so a command runs on this computer only
in a `host` session, one started by a caller who may grant full access (the
operator in person, or a device holding `approval:full-access`). A
`workspace` session's `terminal/create` is answered with `-32600` and the
reason, and nothing is recorded or started. Where Station's terminal tools
are offered, the agent can ask through `terminal_run` instead, which the
operator approves per run. On a personal host
[`TerminalSessions.openAgentCommand`](../../src-server/services/terminal/terminal-sessions.ts)
enforces this: the session must be host-confined, the scope must be its own
`thread:<id>` binding, and the host's agent-command check (its Project still
exists) must allow it, before the record is written and again at the spawn.
A host without terminal sessions applies the same confinement rule before it
starts a plain child process. Owner-run sessions keep working as before.

### Sessions

Every session has a server-generated `terminalId` that is unique across the
instance; today's ids are unique only within a project and are replaced. The
session also records `(projectId, bindingKey)`, its authorization scope, where
`bindingKey` is a thread, a conversation, a worktree, or the project itself.
The server resolves the working directory from the binding: thread worktree, the
folder a conversation's current Session works in, else the configured project
working directory. A Terminal beside a chat with a separate copy uses that
chat's conversation binding, and offers the Project's running shells beside it. A client may request a subdirectory,
which is accepted only if it resolves inside that root. Every operation
authorizes the caller's principal against the session's project, so a socket
can never act on a session it was not granted.

Restart and cwd changes are explicit operations. They end the shell and open
a new journal segment; earlier segments stay readable.

Deleting a Project ends its running sessions in every binding (#3994), then
deletes their records and history. A session that will not end keeps its own
until a later attempt. In a dock region, a related terminal pane renders only under the
dock's own Project, so the region already holds a deleted Project's pane
back; the pane also resolves its Project by id and shows "That Project is
gone" rather than attaching. The
[session suite](../../src-server/services/terminal/__tests__/terminal-sessions.process.test.ts),
the [Project route suite](../../src-server/routes/projects/__tests__/projects.routes.test.ts)
and the [pane suite](../../src-ui/src/workspace-panes/__tests__/TerminalSessionPane.test.tsx)
cover it.

**Implemented (#3994, server side).** `TerminalSessions.restart`, the socket's
`restart` command and `POST …/terminal-sessions/:id/restart` require operate
authority. The session keeps its id; its program is resolved again (an agent
tab's launch profile is re-resolved, never stored); an optional relative
`subdirectory` is confined to the binding's root like `open`'s, and without
one the current directory must still be inside that root. The old run ends,
the journal is sealed so the next run starts a new segment (a journal reopened
by a supervisor workload starts one too), and the record carries
`restart: {count, afterSeq, at}`. The new run drops the previous run's end
time and `hostStopped` marker, so its own exit dates age expiry and decides
whether it is restored after a host restart. A package script is resolved
again by name; other command sessions and server-owned launches are refused:
no program is stored for them. The Coding terminal
offers Restart shell when its shell has exited, and Restart for an ended script
(`TerminalSession.restart()`); Reconnect stays for a lost connection, and a
watch-only view offers neither.

### Journal

Each session writes an append-only journal of numbered output records.
Sanitizing (query stripping) happens before a record is numbered, so every
reader sees the same stream. The supervisor keeps a bounded in-memory tail (lines
and bytes) and appends segments to disk; compaction trims segments past the
retention limit. Attach asks for `fromSeq`: served from the tail when
covered, from disk when not, and a fresh snapshot otherwise.

A shell's journal also records its size (#4625): a resize record (empty
`data`, `resize: {cols, rows}`) when it starts and whenever its PTY is
resized, appended in the same turn as the resize so the output the PTY
writes for the new size follows it, and again at the start of each segment,
since compaction drops whole segments. A size equal to the last one adds
nothing; a command session records none. ConPTY repaints its whole screen
for a new size, and replayed at another size that repaint lands on lines that
had scrolled; the view therefore parses replayed output at its recorded size
and then returns to its own. Journals written before resize records replay as
before, at the view's size. An older Station cannot read a journal with
resize records. Resize metadata counts against the pending-write, memory and
read budgets. With history off, the tail drops its oldest records one at a
time, within the same 5,000-line floor and 2 MiB ceiling. The size in effect
takes the place of the last record dropped, so replay keeps its recorded grid
even after the original resize has been evicted. A reader that had not reached
that record is reset, and the view says "Some earlier output is no longer
kept." An incremental
reconnect resumes after the last applied sequence, which may omit the size
record effective there. The view retains that size across the disconnect and
applies it before replay output, including when the program exited or failed
while offline; replay completion restores the viewer's size. A reset, session
replacement or full rebuild from retained history discards the cached size
and reconstructs it in history order. An unsized prefix uses the viewer's
size until a recorded size arrives.

Settings › Host options has one switch, **Keep terminal history**. The [configuration reference](../reference/config.md) lists the directory, age and size limits. Station continues to apply saved limits.

| Setting (`AppConfig` key) | Default | Range | Notes |
| --- | --- | --- | --- |
| Keep terminal history (`terminalHistoryEnabled`) | On | | Off: terminals opened afterwards keep only the in-memory tail and write nothing to disk |
| Terminal history location (`terminalHistoryDirectory`) | `<home>/terminal-journals` | absolute path | Ended terminals' journals move there; a running one moves after it ends |
| Terminal history maximum age (`terminalHistoryMaxAgeDays`) | 30 days | 1–3650 | An ended terminal's journal is deleted this long after it ended |
| Maximum history per terminal (`terminalHistoryMaxTerminalMiB`) | 16 MiB | 1 MiB–1 GiB | Oldest segments are compacted away first, also once 5,000 newer lines exist |
| Maximum total history (`terminalHistoryMaxTotalMiB`) | 1024 MiB | 16 MiB–1 TiB, at least the per-terminal maximum | The oldest ended terminals are expired first; running ones are pinned |

The service reads them before each open and each usage read, and on start,
so a change applies without a restart. Settings shows usage per Project
(`GET /api/terminal/history`, observe) and clears ended terminals' history
for one Project or everything (`DELETE /api/terminal/history[?projectId=]`,
operate); running terminals keep theirs and are counted. Each value outside
its range, a relative location and a total below the per-terminal size are
refused with the setting's name, not clamped; an agent cannot move the
location. Defaults are starting points to tune once real usage is measured.

Journals are private to the user Station runs as. On POSIX their directories
are 0700 and files 0600. On Windows those modes set no ACL, and a journal
would inherit its location's (on a non-system drive or a shared folder this
commonly admits Authenticated Users or Users), so before anything is written
the [journal privacy](../../src-server/services/terminal/terminal-journal-privacy.ts)
establishes the protected current-user DACL Station uses for its other
private files. A location Station owns (the default, or one it created) is
protected once and its journals inherit that; an existing folder the person
chose keeps its own ACL and each journal directory in it is protected
instead, and so is a journal moved there. A location where this cannot be
established (a drive without Windows permissions) is refused when it is
chosen in Settings, and a terminal is refused rather than journaled there.
The [privacy suite](../../src-server/services/terminal/__tests__/terminal-journal-privacy.process.test.ts)
reads the real DACLs on Windows.

### Transport

One authenticated WebSocket per client at `/api/terminal/socket` on the main
origin, multiplexing every terminal the client has open as channels. Browsers
count WebSockets apart from the per-origin HTTP/1.1 connections that event
streams use (see
[ADR 0018](../adr/0018-sse-is-the-realtime-transport-because-resume-rides-last-event-id.md)).
This retires `port + 1` and `GET /api/system/terminal-port`. Auth is a
single-use ticket minted over HTTP and redeemed before the upgrade (part b2;
the first-frame gate is gone), with `terminal:operate` joined by a new
`terminal:observe`.

- Control messages are small JSON frames (attach, detach, resize, restart,
  close, list, error).
- Output and input are binary frames: a fixed header (kind, channel, sequence)
  followed by raw bytes. No JSON-escaping of terminal data.
- A journal's resize record reaches a client offering `station.terminal.v2`
  as a resize frame with its own sequence (#4625), acknowledged like output
  and free of output credit; a version 1 client gets that sequence as empty
  output.
- Input is coalesced per animation frame on the client.
- Flow control is a per-channel credit window acknowledged by the client, so
  a flooding shell cannot starve other channels or grow server memory.
- Reconnect is automatic with backoff, and every channel resumes from its
  last acknowledged sequence.

[A decision record](../decisions/terminal-same-origin-only.md) supersedes the
terminal exception in ADR 0018.

#### Remote devices

Terminals work over the same-origin routes Station serves (a UI or API
port, a same-origin proxy, a tailnet name, the relay's HTTP route and the
native shells), governed only by permissions. The browser broker
(DataChannel) route is intentionally unsupported: it has no socket path, and
the SDK refuses it with `raw-egress-unavailable` before dialing. The rest of
this section is the original proposal. A paired device or principal gets
what its scopes grant: `terminal:observe` to watch, `terminal:operate` to
type, resize, restart, and close, each checked per project. The relay and
broker carry the terminal socket like any other authenticated stream; their
current refusal of raw terminal egress is replaced by this scope check. The
remote-access threat model is updated with the new egress before the relay
route ships.

### Client runtime

`@kontourai/station-sdk` exports the whole client terminal:

- A terminal session store that owns sockets, channels, sequence tracking,
  the bounded client buffer, and command serialization (lifecycle commands in
  order, resize latest-wins). UI components subscribe to it; React state
  never enters the render loop.
- The terminal view component: the emulator adapter below, its input, and
  its accessibility mirror.

The Coding layout uses only this public surface and the `terminal` pane
target described under Plugins, the same surface a plugin gets. A boundary test fails if anything
under `src-ui/src/components/coding-layout/` imports terminal internals. A
sample plugin opens and renders a terminal pane, which proves the parity.

### Emulator

Station writes its own browser adapter for Ghostty's official
`libghostty-vt` C ABI, independently and from Ghostty's public headers and
documentation. The WebAssembly is built from a pinned Ghostty revision by a
reproducible Zig script, committed as a vendored asset with Ghostty's MIT
license, and its revision is checked by a test. The engine loads only that
vendored file, and only when its bytes match the SHA-256 recorded beside it;
no SDK option names a different module. The digest uses WebCrypto where the
page has it and the adapter's own SHA-256 where it does not: a page served
over plain HTTP from a network address is not a secure context and has no
`crypto.subtle`, and before 2026-12-18 every terminal there failed to start
with "Cannot read properties of undefined (reading 'digest')". The adapter owns:

- A per-terminal handle over the C ABI and a render snapshot of rows and
  styles.
- A renderer that batches backgrounds and style runs per frame, with React
  state kept out of the render loop.
- Browser input: keyboard encoding, IME and composition, paste, mouse
  reporting, selection with multi-click, wheel and scrollbar, and focus.
- Terminal replies (device attributes, status reports) written back to the
  PTY, detached while replaying a journal.
- A symbols-only Nerd Font loaded lazily so prompt glyphs render without a
  local install.

Station additions on top:

- Themes from `--k-*` tokens, following light and dark changes.
- Find in terminal.
- Station link routing: URLs to the browser pane, paths to the editor pane.
- Context menu: Copy, Paste, Select all, Add to chat, Jump to latest, Clear.
- Mobile webview: the existing key toolbar, with Ctrl as a sticky modifier.

Native mobile terminal views are out of scope; Station's mobile app renders
the web surface.

#### Accessibility

A canvas-rendered terminal is invisible to assistive technology unless the
adapter exposes its text separately. xterm.js's screen reader mode covered
this, so the Ghostty surface had to ship with an equivalent:

- **Accessible output buffer.** A visually hidden, focusable text mirror of
  the screen and scrollback, built from the emulator's rows (not from raw
  bytes), so cursor movement and redraws produce the text a sighted user
  sees. Screen reader users navigate it line by line and character by
  character.
- **Announcements.** New output is announced through a polite live region,
  coalesced and rate-limited so a flooding command does not drown the
  reader. Bell, shell exit, and a finished script run are announced.
- **Screen reader mode** in Settings. Implemented as a device preference,
  off by default: browsers report no screen reader, so it cannot default on
  when one is active. When off, the mirror is not kept, so sighted users pay
  nothing for it.
- **Keyboard parity.** Everything in the context menu, find, links, splits,
  and the drawer is reachable from the keyboard, with visible focus and
  shortcuts listed in the shortcut registry. Focus can always leave the
  terminal with a documented key, since the terminal otherwise captures Tab.
  Implemented for the view's own keys (listed in the shortcuts sheet); splits
  and drawer shortcuts do not exist yet.
- **Contrast and motion.** Theme colors meet the design system's contrast
  rules in light and dark; cursor blink follows reduced-motion settings.
- **Mobile.** The mirror works with VoiceOver and TalkBack in the mobile
  webview.

### Layout

- A `terminal` pane descriptor usable in any layout region, plus a standalone
  terminal route.
- The Coding layout keeps a resizable lower drawer with tabs, groups, and up
  to four splits per group.
- State has two owners, and no field is written by both:
  - **Presentation** belongs to the pane workspace contract (#3875): whether
    the terminal pane or drawer is shown, where, its toggles, and its size or
    height. Coding's panel writer and the region arrangement keep these.
  - **Content** belongs to the terminal server record, stored per binding and
    reconciled with the live session list: which terminals and groups exist,
    the split arrangement and sizes inside the terminal pane, and the active
    terminal. This replaces the unscoped `coding-terminal-tabs`
    sessionStorage key.
- Terminal identity is the server's `terminalId`. Presentation state is keyed
  by Station and `terminalId`, never by a pane key. The pane keys
  `workspace-coding-terminal` and `pane:builtin:coding:terminal` become
  presentation aliases that resolve to the binding's terminal group; nothing
  infers a process from equal pane keys.
- Default shortcuts: toggle drawer, new terminal, split, split vertical,
  close, find. Registered in the shortcut registry so they appear in the
  shortcut list. Not implemented: only the view's own keys are listed (see
  the [emulator boundary](#emulator-implementation-boundary-3994-phase-3)),
  and there are no splits or groups (owner decision, 2026-10-31).

### Plugins

A plugin opens a terminal through the pane workspace's open, reveal, and
close capability ([related panes](../reference/sdk.md#opening-a-terminal)),
specified by the pane relationships contract (#3875). The terminal is a
closed built-in target rather than a plugin-supplied key:

- The target shape is plain data declared in the pane host contract,
  `{ kind: 'terminal'; binding; terminalId?; new?: { profile? } }`, where
  `binding` is a session's `bindingKey`. The terminal contracts module
  re-exports it. It carries no working directory: the server decides the cwd
  from the binding.
- The pane host stamps the opener, the exact Station, and the occurrence's
  captured context. The binding, and the session of any `terminalId`, must
  fall inside that captured Project on that Station. Otherwise the open is
  reported as the contract's context mismatch, so a plugin cannot name a
  thread in another project even where it holds a grant.
- Station's terminal host binding then checks the terminal grants for
  that project. The server keeps refusing plugin principals, so a plugin
  holds none: the pane is Station's own UI and its socket authenticates as
  the person viewing, whose grant decides. Creating a terminal (`new`) needs
  `terminal:operate` and starts only the server-resolved `shell` profile.
  Opening an existing `terminalId` needs `terminal:observe` and is read-only
  unless the viewer also holds `terminal:operate`. Holding a pane or plugin
  grant never implies terminal access.
- The pane host reports the outcome (opened, focused, replaced, unavailable,
  or context mismatch) in the same form it uses for its other targets.

Implementation: [`relatedPanesHost`](../../src-ui/src/workspace-panes/relatedPanesHost.ts)
decodes the target for both the direct and the frame transport, then admits
it against the caller and the viewer's grant
([`relatedTerminalSessions`](../../src-ui/src/workspace-panes/relatedTerminalSessions.ts)).
For a thread binding it checks that the thread's session records the
caller's Project. For a `terminalId` it checks that the session runs in that
Project and binding. A `new` shell is started before the pane is placed and
is ended if the placement is refused. The session shows in its own
`terminal-pane:` dock pane
([`TerminalSessionPane`](../../src-ui/src/workspace-panes/TerminalSessionPane.tsx),
descriptor `pane:builtin:workspace-terminal`), with the Tools by default and
keyed to that one session and binding. Its stored record, Station fence and
relation follow every other related occurrence; no group or split record is
added. The Coding lower panel keeps serving the `project` binding through its
server-derived tab list. [Related Terminal](../../examples/related-terminal/README.md)
is the sample plugin.

### Agent integration

- **Add to chat** attaches a selection with its line range and cwd, through
  the existing credential scan. Implemented, without the line range.
- **Script runner** runs project scripts and chat code blocks in a visible
  terminal, opening a new one if the active terminal is busy, and reports
  exit codes through the end marker.
- **Agent tools:**
  - Read a terminal: only a terminal the user has shared with the thread;
    returns sanitized journal ranges.
  - Run in a terminal: types into a visible terminal and waits for the
    marker, subject to the thread's approval posture.

  Both are recorded in the thread's activity.

**Implemented (#3994).**

- **Script runner.** The Coding terminal's New terminal list offers the
  binding directory's `package.json` scripts. Choosing one runs it by name as a
  command session (`launch: {kind: 'script', name}`, no PTY), through the
  package manager its `packageManager` field or lockfile names. The script's
  tab shows Running, Exit N (positive for 0) or Failed. Restart resolves the script again
  by name under the same id, so the earlier run stays above the new one. An
  ended run keeps its tab until it is closed or the script runs again. The
  view starts a new line at each bare line feed, since a program without a
  PTY writes no carriage returns; the journal keeps its bytes. Script runs are
  retained with shells, not in the agent command pool. Running scripts from
  chat code blocks and the end-marker busy check remain open.
- **Agent tools.** `terminal_run` records a request and returns at once; the
  person sees a card above the composer with the exact command and the
  absolute directory, and approves (Run) or declines that one run; for a
  minute after an approved run ends, a note says how it ended. Owner
  decision: ask each time, with no remembered approval. An approved run starts
  as a command session in the agent's `thread:<id>` binding as the approving
  person, under their terminal authority, and is refused if its directory no
  longer resolves to the one shown. `terminal_read` follows a run's state and
  pages its output by sequence. An unanswered request expires after ten
  minutes, at most three wait per chat and 64 across all chats (expired ones
  are swept before another is admitted), at most 512 are retained, and
  requests live in memory. Reading a
  terminal the person shares with the thread is not implemented; an agent
  reads only its own runs.
- **Add to chat.** The terminal menu's Add to chat puts the selection in the
  chat's composer as a terminal chip, after the credential scan. It names the
  shell's directory when the host can read it; a supervisor workload's cannot
  be read, so that chip names none. The chip is sent with the next message as
  a literal fenced block. Line ranges are not recorded.

## Migration

| Current surface | Outcome |
| --- | --- |
| `port + 1` WebSocket, `GET /api/system/terminal-port`, SDK `fetchTerminalPort` | Removed ([decision](../decisions/terminal-same-origin-only.md)) |
| `DELETE /api/projects/:slug/terminals/:terminalId` | Kept, backed by the new session store; the server rejects an id whose session is not in `:slug` |
| Project-scoped terminal ids | Mapped once to new instance-unique ids when their history and stored tabs are imported |
| `/api/orchestration/processes/terminals*` and `TerminalProcessSummary`/`Detail` | Re-pointed at the journal; contract shapes kept, except `cwd` is null for a caller who may only observe |
| `POST /api/coding/exec` fallback | Kept for hosts without node-pty |
| `PAIRING_SCOPE_TERMINAL_OPERATE` | Kept; `terminal:observe` added |
| `terminalShell` setting, `TerminalCapability`, system-status `terminal` | Kept |
| `coding-terminal-*` sessionStorage keys | Content (tabs, active terminal) migrated once into the server record; presentation (open, height) imported once by Coding's panel writer; then ignored |
| `terminal-history/<id>.txt` | Imported as a first journal segment on first attach |
| `pane:builtin:coding:terminal` | Kept as an alias of the new terminal pane |
| `station.terminal.operations` metric, `station doctor` PTY probe | Kept; doctor also reports each running instance's shell host (the supervisor's `workloads` grant, from its status) and the `station-pty-host.js` bundle (#3994) |
| ACP agent interactive tabs | Interactive supervisor workloads |
| ACP agent terminal commands | Command sessions; supervisor workloads under a supervisor (server side done) |

## Delivery

Each phase is its own lane and pull request, with independent review and
verification.

1. **Shell host and sessions:** `ShellHost` with both implementations,
   both session kinds, cwd authority, journal, retention settings, layout
   restore after reboot, and doctor support. Depends on the supervisor's
   workload phase; the in-process host lets this phase start in parallel.
2. **Transport and client runtime:** multiplexed socket, resume, flow
   control, observe scope, relay and broker routes, SDK store.
3. **Emulator:** Station's Ghostty adapter, theming, find, links, context menu, and the
   accessibility requirements above.
4. **Layout:** terminal pane, standalone route, Coding drawer with groups and
   splits on the pane workspace's presentation seams, server-side content
   state, shortcuts, the SDK view export with its boundary test, the terminal
   pane target, and the sample plugin. The pane target and the sample plugin
   ride the related-pane capability (#3875) and are implemented
   ([Plugins](#plugins)).
5. **Agent integration:** add to chat, script runner, agent tools.
6. **Removal:** done for the `port + 1` listener, its endpoint and SDK
   function, `TerminalService`, the supervisor's `terminal` listener and the
   dead `.coding-terminal-fallback` end-to-end check, with
   [the decision record](../decisions/terminal-same-origin-only.md), and for
   the xterm.js client components, which `TerminalView` replaced.

## Verification

- Server: attach without gaps under concurrent output; resume from a sequence;
  journal sanitizing; cross-session and cross-project isolation; kill
  escalation; core server handoff with a live shell, run as child
  processes.
- Client: adapter suites (C ABI layout against the pinned revision, input
  encoding, selection, rendering, reply handling), plus resume and flow-control tests
  against a real server.
- Accessibility: automated checks that the mirror matches rendered rows after
  cursor-addressed redraws, that announcements are coalesced under load, and
  that focus can leave the terminal; a manual pass with VoiceOver on macOS
  and iOS, NVDA on Windows, and TalkBack on Android before the emulator phase
  merges.
- End to end: open, reload, restart the server, and confirm the same shell
  (same PID) and no lost output; repeat on the mobile webview and Windows.
  On Windows this runs as
  [`tests/live/terminal-restart-journey.mjs`](../../tests/live/terminal-restart-journey.mjs)
  (`npm run test:live:terminal-restart -- --out <dir>`):
  real Chromium against an isolated `station start` (own temp home and
  ports), switching on terminal screen reader mode in Settings and reading
  the rendered text from its mirror. See the Windows/ConPTY item for the run.
- Retention and restore (#3994): the
  [retention suite](../../src-server/services/terminal/__tests__/terminal-retention.process.test.ts)
  runs real PTYs for restore after a host restart (new PID, same
  directory, divider, no re-run), no restore over a reattached or
  self-ended shell, age expiry, location migration, history off, the total
  budget, usage and clearing, stable ordinals, and a two-client race on a
  real loopback server that yields one shell.
- Windows/ConPTY (#3994): the session, real-socket and retention suites type
  into cmd.exe on ConPTY through a
  [shared shell fixture](../../src-server/services/terminal/__tests__/fixtures/real-shell.ts),
  beside the supervisor-host, command-session and
  [real-supervisor handoff](../../src-server/services/terminal/__tests__/supervisor-terminal.real.test.ts)
  suites that already did, and the command-process suite; the required
  Windows PR check runs all seven
  (`npm run test:windows:portable`), with the script-runner and agent-run
  suite (below). Cases built on POSIX job control (fork, `setsid`, HUP, `ps`)
  stay POSIX-only. ConPTY is a renderer, not a byte pipe, and the suites assert the
  differences: the journal records ConPTY's rendering (cursor moves at
  wrapped rows, a title reset after each program, a whole-screen repaint
  after a resize), so a newline-free 8 MiB stream becomes about 105,000 rows
  and the 5000-line retention keeps the newest of them; and cmd's `type`
  never hands ConPTY a file's 8-bit C1 controls. ConPTY may also write a title update or a
  cursor show between two characters of one printed word, so on Windows a
  check of printed text reads the characters with their ECMA-48 control
  functions removed, while checks of the link filters read the bytes.

  Run on Windows 11 Pro 26200 (Ryzen 5 7600X, Node 24.18.0, node-pty 1.1.0,
  cmd.exe, Chromium 156): the vitest command of `test:windows:portable` (its 13
  files, `--maxWorkers=1 --no-file-parallelism`) passed 157 tests (31
  POSIX-only skipped) at revision `76af54e`, on a saturated host. Fault injection,
  each reverted with `git checkout` and rerun green: removing the Windows
  tree kill, making ConPTY resize a no-op, skipping restore, starting a
  resumed channel one record late, disabling the open-or-adopt reservation
  and writing the old restore divider each failed the case that names the
  behavior.
  `node tests/live/terminal-restart-journey.mjs` passed at `8d1c4f9` (the
  same code; only this document uncommitted): a reload and
  `station restart` (a supervisor handoff) kept the shell's PID, a program
  printing 40 numbered lines across both lost none and the journal's
  sequence stayed contiguous; a full stop and start restored the same
  terminal under a new PID in the same directory, with the earlier output
  and the divider above it in the rendered terminal.

  Fixed on the way (#3994): the in-process host's close and core stop left a
  shell's descendants without a console running (see
  [whole-store retention](#whole-store-retention-and-process-custody)); and a
  restored shell's divider and earlier output were erased from the rendered
  terminal by the new ConPTY's first frame, which clears the screen and
  paints from its top-left. On Windows the divider is now followed by a
  screenful of line feeds, so both move into scrollback first. And on a
  loaded host, close followed `taskkill` with node-pty's `kill()` when the
  exit event was late, which signalled the dead shell's pid five seconds on,
  and a first fix that skipped `kill()` left every closed shell's ConPTY open
  (see the same section). The adapter suite closes real ConPTY shells by
  `taskkill` and by `exit`, and fails on a leaked output-reader thread or a
  later signal to the old pid; the supervisor-host suite holds the exit back
  past the old grace and fails if the host calls `kill()`.
- Execution authority (#2497, #492): the
  [authority suite](../../src-server/services/terminal/__tests__/terminal-execution-authority.test.ts)
  runs on every platform with a fake shell host. It covers a shell kept ended,
  with its recorded and journaled reason, when its binding moved, moved
  beneath a subdirectory, or no longer resolves, and one reopened when the
  binding still resolves where it was. It also covers an agent command
  refused for a `workspace` or unstamped session, for another binding, for a
  session re-confined before the spawn, and without the host's check. The
  [adapter suite](../../src-server/providers/__tests__/acp-adapter-terminal-authority.test.ts)
  drives `terminal/create` through the callbacks `AcpAdapter` builds for a
  live session, with and without terminal sessions: a `host` session runs,
  a `workspace` one gets `-32600`, and a turn that re-confines the session
  refuses its next command.
- Phone (#3994, 2026-11-04, revision `031fed73e8`): real Android Chrome
  124.0.6367.219 with Gboard on the Android 35 x86_64 emulator (Medium Phone,
  1080×2400), typed through taps on Gboard's keys and `adb shell input`,
  against an isolated Station on Windows 11 (cmd.exe). Verified: tapping the
  terminal raises the keyboard; typing, Backspace and Send run the command;
  the key bar's ^C (interrupting `ping -t`), Esc, Tab completion, ↑ history
  and sticky Ctrl with a Gboard letter; the cursor row and key bar stay inside
  the visual viewport with the keyboard open or closed and in landscape; a
  reload keeps the same shell; `exit` then Restart shell; a second shell's tab
  and closing it; Home and back redraws the screen; a long press selects a
  word, Add to chat puts it in the open chat's composer, and the sent message
  reaches the model with the output as a fenced block. Before the fixes above,
  Send and Backspace typed nothing, the screen stayed blank after Home and
  back, and a long press stopped the terminal. The
  [phone keyboard journey](../../tests/terminal-mobile-keyboard.spec.ts) (Pixel 7
  emulation, a real shell on an isolated Station, `smoke-live` and the PR
  smoke contract) passed on macOS and failed with all the fixes, the renderer
  fix or the selection fix reverted.
- Desktop (#3994, same revision): Chromium at 1440×900 on the same Station
  typed and ran a command, selected by drag and double click without stopping
  the terminal, and opened the menu with Copy and Add to chat enabled.
- Windows host (#3994, 2026-11-04, Windows 11 26200): the Desktop app's
  WebDriver debug build (`--features webdriver`, which compiles on Windows only
  with `tauri-plugin-wdio-webdriver` 1.5.1) started its bundled Station, opened
  the Coding terminal, and a command typed through WebView2's DevTools input
  ran; the plugin's own keystrokes are synthetic DOM events, which produce no
  `beforeinput`, so they cannot type into a terminal. On the isolated Station,
  PowerShell 7.6, Windows PowerShell 5.1 and Git Bash each ran a command,
  stopped a long one with Ctrl+C, reported the width the view sized them to
  after a resize, and restarted after `exit`. The
  [script-runner and agent-run suite](../../src-server/services/terminal/__tests__/terminal-runs.process.test.ts)
  runs on Windows (and in `test:windows:portable`): package managers' batch
  shims run through cmd.exe, an approved command reaches cmd with its quotes
  as shown, and both fail when their fix is reverted.
- Windows command custody and resize replay (#4624, #4625; Windows 11 26200,
  Node 24.18, revision `cd72116f20`): the
  [command-process suite](../../src-server/services/terminal/__tests__/command-process.process.test.ts),
  now in `test:windows:portable`, starts real commands through the Job guard.
  Stop and the output cap end a detached grandchild whose parent had already
  exited; typed input reaches a command in its Job; arguments arrive as Node
  passes them; a command that exits by itself leaves its detached child
  running; and a guard that does not confirm the Job ended makes Stop fail.
  (Node ends a non-detached child together with its parent through libuv's own
  kill-on-close job, so only a detached descendant can be orphaned this way.)
  The [retention suite](../../src-server/services/terminal/__tests__/terminal-retention.process.test.ts)
  resizes a real ConPTY cmd.exe from 80x24 to 80x10 after 40 rows, checks the
  journal's resize records and their order, and replays the records through
  the SDK's Ghostty fixture in a 100x30 view: every row survives. The
  [controller suite](../../packages/sdk/src/__tests__/terminal-view/controller.test.ts)
  replays a ConPTY-style repaint through the real engine; without the recorded
  sizes the lines that had scrolled are overwritten. Fault injection, each
  restored to its original bytes: starting commands without the guard failed
  both orphan cases, a guard that keeps its Job after a natural exit failed the
  background-child case, a journal without resize records failed the resize
  case, and the view or store ignoring sizes failed their cases; the restored
  suites passed.

- Fault injection for each isolation check and for the query stripping.
- Listener isolation (#3994): each store session notifies only its own
  subscribers and output never enters React state; the
  [store suite](../../packages/sdk/src/__tests__/terminal-session-store.test.ts)
  and the [panel suite](../../src-ui/src/components/coding-layout/__tests__/TerminalPanel.test.tsx)
  fail when a channel's events reach another session or output re-renders a
  panel.

**NOT_VERIFIED.** No journey has run on a physical phone, the iOS shell, or
the Desktop app on macOS or Linux. The Android shell was not exercised: the CI debug APK of
`470f8b49` installed on the emulator but stopped at "Station couldn't finish
starting: saved mobile Station metadata is missing after initialization;
refusing to recreate it", also after its data was cleared. An agent's
`terminal_run` was not approved from a phone: a Station-native agent's call
was refused as unattended in a chat started from the composer, and a Claude
Code chat in a Project was not offered the tool. Desktop copy to the system
clipboard was not read back. On Windows, a Station with no Job guard (the
Desktop app's bundled server stages none yet) still runs commands without a
Job, so there Stop does not reach a descendant whose parent already exited.
Replay at recorded sizes was checked with cmd.exe on ConPTY and a synthetic
repaint, not with full-screen programs or other shells. Earlier Windows floors
lost a forked worker without an assertion or diagnostic. Issue #4626 now records
the captured access violation (`0xc0000005`) and a controlled reproduction in
node-pty 1.1's unsynchronized native handle-table removal. The exact
1.2.0-beta.18 dependency includes the upstream locking and cancellation fixes;
the Windows adapter suite checks positive-PID admission, an isolated concurrent
exit/resize child, paused silent exit cleanup, and late vendor readiness after
cancellation. Qualification of a specific run remains tied to its recorded
source and installed binary.

The floor ([`scripts/windows-portable-floor.mjs`](../../scripts/windows-portable-floor.mjs))
continues to run every isolated terminal suite, fails any crash, and never
retries it. Coordinator PID/code/signal records remain in the Windows artifact.
A failed invocation also retains how each worker ended and whether Vitest had
asked it to stop (its normal SIGTERM teardown), any Node fatal-error report,
and the Application log's crash entries. Vitest itself reports only "Worker
exited unexpectedly".

Separately, "Terminal process-group cleanup did not settle" (a shell's cleanup
missing its six second deadline) failed the retention suite on two other
branches and the socket suite's credit-backpressure case on this one. The
error now names the step still pending: the tree kill and its result,
node-pty's exit event, the last output and whether output was paused. The cause
of those cleanup-deadline failures remains unestablished; the native race
evidence does not attribute them. The screen reader mode has not been used with real
assistive technology (VoiceOver, NVDA, TalkBack; the Windows machine above
has no NVDA), and the manual screen reader pass listed above has not
happened. The browser broker (DataChannel) route is unsupported by design,
not untested.

Still open after the execution-authority work: a `workspace` session's
agent command is refused, not run confined. A confined terminal for Project
members and shared agents, with its receipt, remains #2497's. Hosted terminal,
file and artifact authority across tenants, revocation and restart races
remains #492's; restore is bound to the current binding, but terminal records
still carry no tenant or principal ownership. Restore against a moved binding
is proved with a fake host; real PTYs, on POSIX and on ConPTY, cover only a
removed Project.

## Open questions

1. Retention defaults, once usage is measured.
