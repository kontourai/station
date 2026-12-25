# Station process supervisor

Status: Proposal — phases 3–6 unscheduled. Phase 1 shipped in #3811, #3900 and #3971 and is adopted by `station start` and `station service run`. Phase 2's terminal workloads are implemented under #3994 (2026-10-31).

> **Reading status: proposal (2026-10-17), phase 1 implemented and adopted
> outside Desktop (2026-10-24); phase 2 terminal workloads implemented
> (2026-10-31), see Workloads and Verification.** The supervisor package
> ([`packages/supervisor`](../../packages/supervisor/src/generation-manager.ts))
> implements the control channel, listener handoff, sequential generation
> handoff with rollback, and crash restart, verified against a fixture core
> server. The core server runs as a supervised generation
> ([`supervisor-link.ts`](../../src-server/runtime/bootstrap/supervisor-link.ts)),
> verified by running the built supervisor and core bundles together.
> `station start` launches the supervisor
> ([`supervisor-launch.ts`](../../packages/cli/src/commands/supervisor-launch.ts)),
> and so does [`station service run`](../../packages/cli/src/commands/service-run.ts),
> which starts through it: the installed service, the container image, and
> the [archive launcher](../../packaging/portable-server/bin/station-launcher.mjs)'s
> service child. `service run`'s health loop and the archive launcher's update
> transaction still run above the supervisor. `station restart`,
> `station supervisor status`, and the in-app git-pull update use the control
> channel or a core handoff. `STATION_DIRECT_LAUNCH=1` keeps the direct
> start. Desktop still owns its sidecar
> (`run_sidecar_supervisor` in [`src-desktop/src/lib.rs`](../../src-desktop/src/lib.rs)),
> and [owned-child tracking](../../src-server/services/infra/process-utils.ts)
> is unchanged. The [process supervisor decision](../decisions/process-supervisor.md)
> records the ownership change. Claims about Desktop and owned children are
> from source inspection on 2026-10-17; the adoption claims are from the
> journeys named under Verification.

## Why

Current Linux user-service [workload budgets](../guides/development.md#linux-service-workload-budgets)
separate owned child scopes from the control server's resource failure domain.
They share a hard memory ceiling and retain
generation-owned cleanup so a replacement server reaps dead owners. Session
memory recycling uses Orchestration's existing idle park.
They do not implement the workload hosts, journals or reattachment proposed
below, and do not make running turns survive a core restart.

Every way Station restarts interrupts running work.

- The server owns its listeners, agent engines, and terminals, so stopping it
  stops all three. Upgrade paths stop it abruptly:
  - The in-app git-pull update calls `process.exit(0)` without graceful
    shutdown.
  - Desktop allows its sidecar about one second before killing it.
  - `station upgrade` allows five seconds and refuses to run under a service.
  - The archive launcher stops the old version before starting the new one.
- Boot kills engines left by the previous server
  (`sweepOrphanedOwnedProcesses`) and marks their turns interrupted. Managed
  Linux service scopes additionally own Claude Code and its descendants and
  reclaim scopes from dead server generations. Other launch modes retain their
  existing cleanup paths. This ownership does not make turns survive a restart.
- No engine can be reattached mid-turn. Claude Code, Codex, ACP agents, and
  Muse all speak over the stdio of the process that spawned them, so only a
  new turn can resume their session.
- Three supervisors exist with three behaviors: a Rust thread in Desktop, a
  Node loop in `service run`, and the archive launcher's update transaction.
  None of them keeps work alive.
- One instance binds three ports (API, voice `+2`, consent `+3`), and
  `station start` adds a separate UI server process.

## Goals

1. Restart or upgrade the core server without interrupting running turns,
   terminals, or client connections.
2. One supervisor implementation for every launch mode and operating system.
3. No added hop on HTTP, SSE, or WebSocket traffic; bounded memory everywhere.
4. A supervisor protocol that does not assume a shared machine, so execution
   can later move to another machine.
5. Crash isolation and resource limits per kind of work.

Not goals: surviving a machine reboot (covered by session resume and layout
restore), and upgrading the supervisor itself without disruption.

## Process model

```text
launcher: launchd | systemd | Task Scheduler | station start | tini
  └─ station supervisor        stable, small; owns listeners, workloads, journals
       ├─ core server  gen N    replaceable; all product logic
       ├─ core server  gen N+1  only during a handoff
       └─ workloads             engines, terminals, browser host, device hub

clients: Desktop window and tray, CLI, browsers, paired devices
```

A Station instance becomes the supervisor and its core server generations.
The instance registry records the supervisor's pid. The topology vocabulary
in [station-topology.md](station-topology.md) is updated when this lands.

For a supervised `station start`, the launcher verifies the supervisor's
active serving generation and reads the expected HTTP identity on a fresh
connection while that generation remains active. An API listener belonging
to a generation ordered to drain can already answer the same boot identity.
The launcher waits for an admitted replacement within the existing startup
budget before it prints the server URL.

### Supervisor responsibilities

The supervisor is deliberately thin. It makes no authorization, routing, or
product decisions.

- **Listeners.** The supervisor holds every listening socket open but never
  accepts on it. The first core generation binds its ports normally and sends
  each raw listening handle (`server._handle`) to the supervisor over the
  Node IPC channel. Later generations receive the held handle and call
  `server.listen(handle)`. Because the socket stays in the listening state
  while no generation accepts, connections made during a swap or a crash
  restart wait in the kernel backlog instead of being refused. Connections
  go straight to the core server, so there is no proxy hop.
  - A `net.Server` listening in the supervisor would accept connections
    itself, so the supervisor holds only the raw handle. A core must send
    `server._handle`, not the server: Node turns a sent `net.Server` into a
    listening server in the receiver. The supervisor refuses anything but a
    raw TCP or Pipe handle, closes it, and fails that generation.
  - Node's `cluster` module was prototyped and rejected: sibling
    generations' ephemeral `listen(0)` calls collided.
  - `_handle` is a Node internal. A guard test
    ([`handle-guard.test.ts`](../../packages/supervisor/src/__tests__/handle-guard.test.ts))
    fails if a Node upgrade breaks sending, holding, or adopting it.
- **Generations.** Phase 1 swaps generations one at a time
  (hold-and-swap), because two generations cannot share a Station home yet:
  boot consumes interrupted-turn boundaries, runs the schema gate, and opens
  single-writer stores. A handoff from generation N to N+1:
  1. Start N+1, which loads its code and reports `parked` before touching
     the home. If it fails to park within 30 seconds, N was never disturbed
     and keeps serving.
  2. Send `drain` to N. N closes its copies of the listeners, finishes
     in-flight requests, and exits. A drain deadline then escalates to
     SIGTERM and SIGKILL. An active voice call extends the deadline up to a
     cap, so a live call finishes on N instead of dropping. Voice therefore
     stays in the core server rather than becoming a workload.
  3. When N has exited, `promote` N+1 and send it each held handle with
     `listener.adopt`. N+1 boots and reports `ready` with its boot id.
  4. Commit, once N+1 has stayed up for a short grace after `ready`. If N+1
     exits before then or misses its readiness timeout, the supervisor ends
     it, starts N's entry again as a new generation, and reports
     `rolled-back`. A promoted N+1 may already be serving the held
     listeners, so it is drained like N (without the voice extension) and
     signalled only after the drain deadline; a trial that never left
     `parked` is signalled at once.

  Clients wait during the swap but are not refused. Draining sets
  `Connection: close` on every response, so busy keep-alive connections
  close after their response and reconnect into the backlog, and ends
  server-sent event streams cleanly so their clients reconnect too. After a
  short grace, connections with no request in progress are closed with
  `closeIdleConnections()`, repeatedly as more go idle; a connection whose
  next request has started arriving, even partially, is left to finish.
  Closing idle connections immediately, which `http.Server.close()` does on
  Node 19 and later, resets keep-alive clients whose next request is
  already in flight: the fixture saw every connection reset on every
  handoff until the grace was added. The generation shuts down once every
  HTTP connection has closed, or when the drain deadline less a margin
  passes; a request still running then is cut off when it exits. Terminal
  clients reconnect and resume.

  On the core server's side, a generation started with
  `STATION_SUPERVISOR_IPC=1` parks before its temp and orphan sweeps, the
  home schema gate, and its log sink, which touch the home or the live
  generation's processes. Telemetry registers at import as usual, but its
  home writes (schema gate, installation identity) wait for promotion. Its API,
  voice and consent listeners, and a same-port loopback API socket when the
  public bind does not cover IPv4 loopback, bind through one link: adopted handles when the
  supervisor holds them, otherwise a normal bind reported with
  `listener.bound`. A later generation takes its base port from the held API
  socket, so `PORT=0` keeps one block across generations. `ready` carries a
  boot id generated per generation; `STATION_BOOT_ID` is inherited unchanged
  by every generation. Draining reports live voice calls, waits for HTTP
  connections as above and for voice calls to end, then runs the ordinary
  graceful shutdown. A supervised generation given SIGTERM drains the same
  way within the supervisor's default kill grace (5 seconds), without
  waiting for voice calls; a second signal shuts it down at once. A
  supervisor started with another `--kill-grace-ms` does not tell its
  generations; a shorter one kills mid-drain. If such a generation drains
  and exits cleanly outside a handoff after serving stably (60 seconds by
  default), the supervisor restarts it at once without counting a failure.
  A clean exit sooner than that, or any other exit, counts as a crash, so
  repeated signals reach the failure budget instead of looping. It does not arm the older parent
  watchdog: the closed IPC channel is how it learns its supervisor is gone. Terminal and engine
  processes it starts do not inherit the supervisor's generation variables.

  Overlapping generations, where N+1 boots while N still serves, need a
  home-writer lease that hands the home from one generation to the next. That
  is a later phase; the `parked` and `promote` steps exist so the protocol
  does not have to change for it.

  A core that refuses startup because its machine policy cannot be enforced
  or its home requires reset exits with the reserved code `78`. During boot
  or rollback the supervisor logs that terminal refusal, retains the core's
  stderr diagnostic, and gives up after one attempt. A terminal rollback
  returns a refusal result before the control channel closes; a non-reading
  requester is bounded by the existing one-second reply-close deadline.
  It does not interpret marker text as authority. The CLI checks policy before requesting a restart,
  so an already-invalid policy does not drain the serving generation.

  A crash of the active generation, outside a drain, restarts it with
  exponential backoff: 1s doubling to a 30s cap, reset after 60s of stable
  serving. A crash during a handoff counts toward the same failure budget.
  A generation started while none serves (first boot, crash restart, or a
  rollback's relaunch) has 120 seconds to park rather than a handoff's 30: it
  loads its code cold, often on a busy host, and there is no serving
  generation to fall back on. A generation that misses its park or readiness
  deadline is logged by name (`did not park within …ms (park deadline)`)
  before it is ended, and counts as a failure. While a start reports
  progress its readiness deadline begins again (see
  [Progress of a start](#progress-of-a-start-protocol-15)). After five failures within
  five minutes, or five in a row with no generation serving between them, the
  supervisor gives up and exits nonzero, so its launcher's restart policy
  takes over. The second rule keeps a core that never parks from retrying
  forever once long boot deadlines spread its failures past the window. Stopping the
  supervisor (SIGTERM, SIGINT, SIGHUP, or the `stop` request) drains the
  active generation and exits zero. That drain, voice calls included, is capped at 30 seconds
  by default, below service managers' stop timeouts; the long voice cap
  applies only to handoffs. A supervisor started with `--exit-with-parent`
  (as `station service run` starts it, with an IPC channel) also drains and
  exits when that channel closes, which the OS does when the launcher exits
  however it exits; nothing polls the launcher's pid.

  One supervisor runs per home and instance, enforced by lock epochs and
  process identity. The argument is written out in
  [`instance-lock.ts`](../../packages/supervisor/src/instance-lock.ts).
  - Lock files are `<run>/instance-<instance>.lock.<n>`, with n written
    without leading zeros, created only with `wx`, so each epoch n has
    exactly one winner. The highest n is the current lock. Its content is
    the holder's pid, a random nonce, its process start fingerprint, its
    creation time, and its control endpoint.
  - The holder is live while its pid exists with the start fingerprint it
    recorded. It is dead only when its epoch is marked released, its pid is
    gone, or the pid now belongs to a process with a different fingerprint.
    A fingerprint that cannot be read counts as live. An empty or
    half-written lock counts as live for 30 seconds. Reaching the holder is
    never part of the decision, so a holder that is stopped, has a full
    accept backlog, or has lost its socket file is still live. A stopped
    holder therefore keeps the instance until it is continued or killed.
  - A starter refuses while the holder is live. If it is dead, the starter
    creates the next epoch; if another starter created it first, it starts
    over and finds that one live.
  - The winner binds its control socket. An existing socket file is
    replaced only by the holder of the top epoch, and only if connecting to
    it is refused or finds nothing; a successful connect or any other error
    refuses. The winner then confirms the top epoch is still its own,
    collects older epochs, publishes the token, reaps, and serves.
  - Node unlinks a Unix socket's bound path when the server closes, whoever
    owns that path by then. So the socket is bound at a private name in the
    same directory and published at the real path with `link()`, which
    refuses an existing path. Closing the server removes only the private
    name; the real path is removed only after it is moved aside and found
    to be the inode this process bound.
    Filesystems that refuse `link()` (some FUSE, SMB, or 9p mounts) make
    the bind fail closed, and a control path whose directory leaves no room
    for the private name within the socket path limit is refused at start.
    A third process that binds the path in the instant it is moved aside
    loses it when this process puts it back; its self-check then sees the
    conflict and it exits with status 1 (an accepted gap). While holding the
    lock, the supervisor removes leftover private names of exactly its own
    pattern that are sockets older than a minute, so names from a killed
    process do not accumulate.
  - Every 5 seconds the holder confirms the top epoch is still its own,
    draining and exiting with status 1 if not. If its socket file was
    deleted or replaced (on Windows, if the pipe server stopped listening)
    it re-binds, but only when nothing else listens on the path; if another
    process does, it refuses to take the path back, logs the conflicting
    path, drains, and exits with status 1.
  - A clean exit never deletes the top epoch. It marks its own epoch
    released, by rewriting it through a temporary file, and only while the
    file still holds its nonce and pid. Epoch numbers therefore never go
    backwards.
  - Earlier designs decided liveness by reaching the holder, or by comparing
    `ps` output that follows the time zone and locale. Each let a second
    supervisor take over a live one.

  A core must exit when its IPC channel disconnects, which is how it learns
  the supervisor has died. What backs that up differs by platform:
  - **POSIX.** Each generation leads its own process group. The supervisor
    records each generation's pid and process start time in its run
    directory (on Linux the start time includes the boot id). The next
    supervisor, holding the lock, sends SIGTERM to a recorded generation's
    group that is still the same process, waits briefly, then sends SIGKILL,
    and reports it reaped only once the group is gone. If it survives, the
    supervisor refuses to start rather than fail on a held port. A pid whose
    start time differs has been reused and is left alone; one whose start
    time cannot be read is left alone and kept on record. `ps` runs with
    `TZ=UTC` and `LC_ALL=C`, so the recorded value does not depend on the
    environment. This covers the generation and processes in its group; a
    process that left the group is not covered. If a generation's leader is
    gone but its group still has members, the group cannot be verified (the
    id may since belong to an unrelated group), so it is logged and left
    alone: an accepted gap.
  - **Windows.** Node starts non-detached children inside a job object that
    is killed when the parent exits (libuv's `src/win/process.c`), so a core
    dies with its supervisor even if it ignores disconnect. That is verified
    on a Windows host with `taskkill /F` on the supervisor. The job does not
    include the core's own children, and when the supervisor already runs
    inside a job that forbids breakaway the assignment silently fails; both
    are gaps. A recorded generation that escaped anyway, for example from
    an older build, is reaped with `taskkill /T /F`. Reading a process start
    time there takes one PowerShell call, about 145 ms. PowerShell exits 1
    on any failed statement, so the call prints a sentinel instead: `GONE`
    only when `Get-Process` reports no such process; the start time from
    `Get-Process` or, if that is denied, from CIM's `Win32_Process`
    CreationDate, truncated to microseconds so both agree; anything else is
    unknown, which counts as live. On a Windows host both sources returned
    the same instant for a live process at the same integrity level; under
    a restricted token CIM was denied while `Get-Process` succeeded. A
    non-elevated query of an elevated process is not verified.

  This absorbs the archive launcher's pending, trial,
  commit, rollback transaction and the Desktop and `service run` restart
  loops.
- **Workloads.** A workload is a process whose lifetime the supervisor owns,
  so it outlives core server generations. The rule for what becomes one:
  anything that holds live external state across a turn. Request-scoped work
  (indexing, search workers) stays in the core server. A workload has one of
  two attachment styles:
  - **Stream:** agent engines and terminals. The supervisor owns their stdio
    or PTY and journals output with sequence numbers into a bounded memory
    tail and append-only disk segments. A core server attaches from a
    sequence number, writes, signals, and lists.
  - **Endpoint:** the browser-pane host and the device hub. The workload
    serves its own local socket (the Chrome DevTools Protocol for the
    browser host), and the supervisor reports the endpoint to the core
    server, which connects to it directly with no extra hop. A new core
    generation reconnects to the same endpoint, so live pages and device
    streams survive. The device hub's own restart loop is removed.

  Resource limits use systemd scopes on Linux, job objects on Windows, and
  process groups everywhere. The browser host gets a memory limit of its own.

  **Implemented (phase 2, terminals; protocol 1.3).** A core that parks
  announcing the `workloads` generation capability is granted it in
  `promote` when the supervisor has a workload host, and only then runs its
  terminals there. The core's `workload.request` messages (`spawn`,
  `write`, `resize`, `signal`, `terminate`, `list`, `attach`, `read`,
  `flush`) travel on the generation IPC channel, not the control socket, so
  a workload needs no token or connection of its own. The supervisor relays
  them to the workload host and sends `workload.event` (`output` with the
  last journaled sequence, `exit`) to the granted generation that is
  promoted or serving. A 1.2 core announces nothing and keeps terminals in
  process; a 1.2 supervisor grants nothing.
  The core treats a Node IPC `send()` return of `false` as possible
  backpressure: the queued request still waits for its workload response.
  A send-callback error, synchronous send failure or disconnected channel
  refuses that request as unavailable. Handoff requests also keep waiting
  for their outcome under backpressure, and a queued `drained` waits for its send
  callback before the core exits.
  - The workload host is a child process, `station-pty-host.js`, started
    from the build root on the first `spawn`. node-pty is a native addon the
    supervisor bundle cannot carry, and a crash in it should not take the
    supervisor down. The supervisor runs the host beside its initial entry,
    or the one `--workload-host` names inside the build root. The host
    outlives every generation and ends its workloads and exits on
    `host.stop` or when its IPC channel closes. On Windows it is also in
    the supervisor's kill-on-close job.
  - The host journals output with the core's own journal, with the same
    sanitizer, segments and limits, so a generation that attaches after a
    handoff reads every record from any sequence. On exit the host flushes
    and closes the journal before it reports the exit, and the core then
    reads it from disk.
  - `interactive` workloads run in a PTY. `command` workloads run on pipes,
    with stdout and stderr journaled together up to an output cap (16 MiB by
    default), after which they are ended and their exit reports
    `outputCapped`. The cap, signal reporting and group termination live in
    [`command-process.ts`](../../src-server/services/terminal/command-process.ts),
    shared with the in-process host. An ACP engine's terminals are command
    sessions ([terminal design](terminal.md#session-kinds)). An exited
    workload's id may be spawned again; that is how an explicit restart keeps
    a session's id. Reattaching the engine that started a command is not
    implemented: the command survives a handoff, but its ACP connection does
    not.
  - `terminate` ends the whole tree. On POSIX that is the PTY adapter's
    process-group census for a shell, or the command's own process group,
    SIGTERM then SIGKILL after 3 s. On Windows it is `taskkill /T /F` before
    the PTY closes. Job objects per workload are not implemented.
  - Draining, a core detaches from its workloads rather than ending them.
    The next generation's `TerminalSessions` reattaches every session it
    recorded as running and the host still runs, and marks the rest exited.
    Stopping the supervisor ends the host and its workloads after the
    generations drain. If the host dies, the supervisor reports every
    workload it ran as exited with incomplete output, and starts a new host
    on the next `spawn`.
  - A reply and the events after it keep their order end to end. Node can
    deliver several IPC messages in one turn, so the supervisor relays a
    reply in the turn it arrives, and the core delivers events a macrotask
    later, after the requester has seen its reply.
- **Registry.** It holds the home's single-owner claim and the
  `instances.json` record. Because it owns every engine, the boot sweep only
  matters after a supervisor crash.
- **Control channel.** A versioned protocol on a local socket beside the
  Station home (mode 0600 on Unix), or a named pipe on Windows. The core server, the CLI, and
  the tray are its clients.
  - The supervisor's run directory, `<run>` above, is
    `<parent>/.<home name>.station-supervisor`, a sibling of the home and
    never inside it. A home schema migration copies the home aside and
    replaces it, which would move a live lock and socket out from under the
    supervisor (a copy skips the socket). The home's parent is already
    writable wherever Station runs, because the schema gate keeps its
    mutation lock there. A fresh home therefore stays empty until the first
    generation's schema gate creates it. The default home
    `~/.station/instances/<channel>` puts it at
    `~/.station/instances/.<channel>.station-supervisor`; a home set to
    `~/.station` itself puts it at `~/..station.station-supervisor`. A home
    at a filesystem root is refused.
  - The socket is `<run>/supervisor-<instance>.sock`. When that path
    exceeds the platform's socket path limit (104 bytes on macOS), a hashed
    path in a private temporary directory is used instead. Clients derive the
    same path.
  - On Windows the pipe is `\\.\pipe\station-supervisor-<hash>`, named from
    a hash of the home and instance.
  - Every connection starts with `hello`, carrying the protocol version and
    the token from `<run>/supervisor-<instance>.token` (mode 0600 on
    Unix; Windows relies on the parent directory's ACL). A different major
    version or a wrong token is refused, and the supervisor disconnects a
    refused client promptly so it cannot hold a connection slot.
  - The supervisor creates its run directories at 0700 and refuses an
    existing one that is a symlink, belongs to another user, or is open to
    group or others; it never changes the mode of a directory it did not
    create. On Unix the client checks the same of the socket's directory
    before sending the token.
  - Requests are `status`, `handoff` (streams progress, then a result of
    `committed`, `rolled-back`, or `refused`), `stop`, and, with the
    `events` capability, `subscribe`.
  - The CLI reaches the channel by running the supervisor bundle as a
    client: `station-supervisor.js --request <status|stop|handoff> --home
    <home> --instance <id>` prints the replies as NDJSON and exits 3 when no
    supervisor runs there. `station stop`, `station restart`, and
    `station supervisor status` use it.
  - A handoff entry must be a `.js` or `.mjs` file whose real path is inside
    the supervisor's build root; otherwise it is refused as
    `entry-outside-build-root` without starting a process. This bounds where
    the entry file lives, not what code runs: a process that can write into
    the build root can still change what the supervisor starts. Same-user
    write access to the build root is out of scope here and tracked for
    phase 4.
  - The types and constants are exported from
    [`@kontourai/station-supervisor/protocol`](../../packages/supervisor/src/protocol.ts).

### Recovery

The lock fails closed: when the supervisor cannot prove the holder is gone,
it refuses to start. Its refusal names the lock file, the holder's pid, and
the remedy. A holder that is running as this instance's supervisor is
stopped with SIGTERM or the control channel's `stop` request. Anything else
goes through the guarded command:

```sh
station-supervisor --break-lock --home <home> --instance <id> [--force] [--reason <text>]
```

It re-checks the holder itself. Its output shows only the holder's
executable name and first argument, without control characters, since later
arguments can carry secrets. A holder that is live by its recorded
process fingerprint is refused. A holder whose identity cannot be verified,
or a lock still being written, needs `--force`; the refusal shows the
holder's pid and command line so an operator can decide. Otherwise it marks
the top epoch released, recording `releasedBy: break-lock` and the reason.
It never deletes an epoch, so the next starter takes the next one.

- **A zombie holder.** A zombie's pid still exists and keeps its start time,
  so it reads as live until its parent reaps it. Reap or kill the parent;
  `--break-lock --force` is the fallback once the operator has confirmed it
  is not running.
- **A holder that recorded no fingerprint and then crashed.** Its lock reads
  as live while any process holds its pid. Once the pid is gone it is dead;
  if the pid was reused, use `--break-lock --force` after checking the
  command line.
- **Windows with PowerShell blocked or slow.** Fingerprints are unknown, so
  every holder whose pid exists reads as live. Use `--break-lock --force`
  after checking the pid.
- **PID namespaces, or a home shared across hosts or containers.** Process
  ids and start times mean something only on one host in one pid namespace.
  Sharing a Station home across hosts or containers is not supported: the
  lock may refuse a start, or, if pids collide with a different
  fingerprint, allow one.

### Implementation

The supervisor is a separate Node package with minimal dependencies, released
with Station but versioned on its own protocol. Node runs in every launch
mode, including containers. Desktop already requires Node 24. A Rust
supervisor would cover only Desktop.

Its protocol has two parts:

- A small, stable core (attach, write, signal, list, generation handoff) that
  minor versions never break.
- Optional capabilities negotiated at handshake.

Compatibility is tested by running old and new versions against each other as
real processes.

The supervisor is replaced only when its protocol major version changes. If
work is running, the user chooses between waiting for it and stopping it.

### Performance

- **HTTP, SSE, and WebSocket:** handle passing means zero added hops.
- **Workload I/O:** one local socket hop between supervisor and core server,
  with binary framing. Engine JSON-RPC lines and terminal bytes pass through
  as bytes, never re-encoded.
- **Journaling:** a ring buffer plus appends. Nothing rewrites a whole file.
- **Core memory:** each core generation is forked with the supervisor's own
  Node flags dropped and `--max-semi-space-size=16` added. That flag bounds a young
  generation V8 would otherwise size from host memory and keep at rest
  ([measurement](../reference/station-weight.md#server-memory-at-rest)).
- **Budget:** the added hop must stay under 1 ms at p99 on a local machine,
  measured before and after the engine phase. If it does not, the transport is
  fixed before engines move.
- **Backpressure** follows the workload's nature:
  - Engines block on a full pipe, which pauses them rather than losing
    output.
  - Terminals keep reading. Their memory tail drops the oldest bytes once the
    disk journal holds them.

### Engine reattach

Core server adapters talk to a workload stream instead of a child's stdio.
For Claude Code this is the custom spawner the Agent SDK already accepts. For
Codex, ACP, and Muse it is the stdio transport behind `spawnOwnedChild`.

On startup, before interrupted turns are consumed, the core server:

1. Lists the supervisor's live engine workloads.
2. Attaches each one to its session from the last sequence that was applied
   to the event store. That sequence is persisted atomically with the events
   it produced.
3. Replays the engine log since then to rebuild adapter state: open
   approvals, child work, and stream position.

Only turns whose engine is gone take the interrupted path.

As a safety net for every engine, an interrupted turn would be resumed
automatically from its `resumeCursor`, with a bounded retry. This "bounded
auto-resume" slice is not built:
[`interrupted-turn-recovery.ts`](../../src-server/services/orchestration/interrupted-turn-recovery.ts)
only names it as a future reader of the facts it records. In-process engines
(Ollama, Bedrock, station-agent) would rely on it, since they live in the
core server.

Implemented today: no interrupted turn is resumed on any engine. At boot,
interrupted-turn recovery closes each dead turn, expires the requests it was
waiting on and writes the interruption notice (`TURN_INTERRUPTED_MESSAGE`),
which the transcript shows as the marker **Interrupted when Station
restarted**. A turn it could not
settle is retried within the boot (four attempts over about 1.75 seconds),
then once a minute until it settles or Station stops; until it settles, its
boundary row stays for the next boot. The conversation goes on only through a new
turn: the person's **Continue**, their
next message, or the unattended continuation below.

Since an engine can only be resumed by a new turn, unattended work
gets one such turn behind the `continue-unattended-after-restart` preview
(#4512). After boot, [`RestartContinuation`](../../src-server/services/orchestration/restart-continuation.ts)
takes the turns interrupted-turn recovery settled this boot
(`OrchestrationService.whenInterruptedTurnsRecovered`). For each one whose
recorded origin (`turn.started.dispatchOrigin`) is `task-dispatch` or
`delegation`, it queues the restart note on the conversation inbox, oldest Task
first, as the Session's recorded owner, as `automaticBackground` work
(engine-start admission). The inbox key is the chat's Continue key for that
interruption, so the person's Continue and this path start one turn between
them. It skips interactive, Automation and unknown-origin turns, a turn that
was itself such a continuation (so a second restart adds none), a Session that
moved on, and a Task that is done, canceled or blocked. Recovery drains only
this Station's own turn boundaries, so Sessions mirrored from another Station
never qualify. The continuation's own turn shows as **Continued after
restart**. A crash between a boundary's resolution and the queued entry loses
that continuation (the banner and the person's Continue remain): the path is at
most once. A turn recovery settles only on its later once-a-minute retry is not
among the turns settled this boot, so it gets the banner and the person's
Continue but no automatic continuation.

### Launch modes and the tray

| Mode | Launcher | Change |
| --- | --- | --- |
| Desktop | Per-user login service | Desktop no longer owns a server. On first launch it asks to install the per-user service, then is a client of it. The Rust sidecar supervisor and restart loop are removed. |
| Installed service | launchd `KeepAlive`, systemd `Restart=always`, Windows Task Scheduler | Runs the supervisor instead of `service run`. The same service Desktop uses. Today `service run` starts the supervisor through `station start` and keeps its own health loop above it. |
| Archive install | Fixed launcher | Starts the supervisor, which owns the update transaction. Today the launcher's service child starts it, with `--build-root <install root>/versions` so a later handoff may name another version; the launcher still owns the update transaction. |
| `station start` | CLI, detached | Starts the supervisor (implemented). The separate UI server becomes a core server route. |
| Container | `tini` | Runs the supervisor (today through `service run`, as above). |
| Mobile | None | No change; mobile never runs a server. |

Station runs in the background by default, through the service, and the tray
controls it. This removes the split between a Desktop-owned sidecar and an
installed service, and supersedes the sidecar ownership decided in
[ADR 0015](../adr/0015-restore-desktop-owned-command-station-sidecar.md).

- The service starts the tray at login in tray-only mode, so the tray is
  present without the window.
- The tray is a control-channel client. It shows instance status, running
  turns, terminals, and pending updates, and offers start, stop, restart,
  and update.
- Closing or quitting the Desktop window never stops work. Stopping Station
  is an explicit tray or CLI action, and asks for confirmation if turns or
  terminals are running.
- First launch explains the background service before installing it. If the
  user declines, or the machine does not allow a per-user service (for
  example, some managed Windows machines), Desktop runs the supervisor as its
  own child for that session only, and quitting Desktop stops it. Desktop
  shows that Station stops on quit in this mode.
- The [desktop host lifecycle decision](../decisions/desktop-host-lifecycle.md)
  makes this choice a reversible setting rather than a one-time install
  choice. Both modes run the same host and home, so switching never
  reinstalls or migrates data. On macOS 13 and later the app registers the
  login service with `SMAppService`.
- macOS shows its standard notice when the login item is added. On Linux,
  tray indicators cannot open their menu programmatically, so the window
  also exposes the same controls.

### Upgrade paths

Every path becomes a generation handoff:

- the Desktop updater;
- the archive launcher;
- the in-app git-pull update and `install.sh --relaunch`. Under supervision
  the in-app update builds the instance it runs and sends `handoff.request`
  over its IPC channel instead of exiting
  ([`requestSupervisorHandoff`](../../src-server/runtime/bootstrap/supervisor-link.ts)),
  so the update is not disabled when supervised. The supervisor answers
  `handoff.refused` when it cannot run one, for example while a handoff is
  already in progress. With protocol 1.2 a core that parks announcing the
  `handoff-events` capability hears `handoff.progress` (`requestId`, phase,
  generation) for its own request while it runs, and the generation the
  handoff leaves serving hears `handoff.outcome` (`committed` or
  `rolled-back`, with the request id, or null for a control-channel
  handoff); that generation resolves the update's durable restart record, as
  the detached watchdog does for an unsupervised restart. A 1.0 or 1.1 core
  announces nothing and is sent neither. `install.sh --relaunch` and the
  archive and Desktop updaters do not hand off yet;
- `station upgrade`, which no longer needs the service stopped. A rollback
  relaunches the previous generation's entry, so that entry must still exist
  unchanged after the new build. This needs build directories pinned per
  generation (phase 4) instead of rebuilding `dist-server/` in place.

### Per operating system

- **macOS:**
  - The supervisor runs under a per-user launchd agent.
  - Node is an external binary, so hardened-runtime entitlements are
    unaffected.
- **Linux:**
  - Under systemd the supervisor is the unit's main process, so stopping the
    unit stops everything.
  - Workloads run in memory-limited scopes when systemd is available.
  - node-pty builds from source until Linux prebuilds ship.
- **Windows:**
  - A ConPTY cannot change parents, so the supervisor creates every PTY.
  - Job objects make kill-tree reliable.
  - Task Scheduler does not relaunch a process that exits. The supervisor
    therefore restarts core servers itself, and the logon task's wrapper
    restarts the supervisor.
  - Handoffs catch connections (protocol 1.1). libuv on Windows keeps
    accepts (`AcceptEx`) posted on a listening socket: 32 on a listener Node
    binds, one on a listener received over IPC. Windows completes a new
    connection into one as soon as its handshake ends, and closing the
    listener closes its accepts, resetting any connection completed into
    one; POSIX keeps such connections in the shared backlog. Windows hands a
    new connection to the most recently posted accept, so:
    1. Before draining a generation that listens (the serving one, or a
       promoted trial that failed), the supervisor asks it for eight spare
       copies of each listener it listens on (`listener.spares`), listens on
       them, and holds what it accepts, unread.
    2. The draining generation closes its listeners only once no connection
       has reached them for 50 ms, and at most 1 s after the drain began.
       The initial quiet interval starts with the drain; earlier idle time
       does not satisfy it.
    3. The first generation to report a listener listening
       (`listener.listening`) gets what was held for it, with
       `connection.adopt`, as the backlog would have handed it to the first
       generation to accept: the trial, or the generation a rollback starts.
       Anything still held when a generation reports ready goes to it then.
       The core serves it on the named listener. `net.Server` does not count
       such a connection, so the drain waits on the core's own connection
       set.
    4. The supervisor closes the spares once none has accepted for 50 ms,
       and at most 1 s later: the new generation's accepts are newer, but
       one still booting can be slow to post its next. The initial quiet
       interval starts when release begins, even if no spare has accepted.
       If that generation
       exits or is being ended as a failed trial by then, the supervisor
       keeps holding for the generation that follows.

    Holding is bounded. Once a listener's spares hold 511 connections
    (Node's default listen backlog, the queue they would otherwise wait in)
    they stop listening and new connections wait in the kernel backlog;
    that resets at most a connection completing into a spare at that
    instant, where turning arrivals away would reset every one. While the
    handoff runs, a trial or the rollback is on its way, so connections are
    held however long a live call extends the drain. Once the handoff has
    ended with no generation taking them (it fell back to crash restarts),
    those held 60 seconds or more are closed and the count logged. A
    connection held for a listener the adopting generation never binds is
    closed by that generation. One the supervisor cannot send, or sent to a
    generation that exits or closes its channel before taking it, is closed
    by the supervisor: Node drops handles queued behind an unacknowledged
    one without calling back.

    A core says it speaks this when it parks (`adoptsConnections`). The
    supervisor catches only when both the draining generation and the one
    that will adopt say so, so a 1.0 core on either side gets the earlier
    handoff with no added wait, and a 1.0 supervisor never asks.

    Measured with a standalone reproduction on a Windows host, 100 handoffs
    per run under 16 concurrent fresh-connection clients: without catching,
    85 of 100 handoffs reset a connection; with one spare per listener, 33;
    with eight spares and the draining generation closing at once, 3 in 700;
    with the quiet close as well, none in 700. Closing any Windows listener
    can still reset a connection completed into it in that instant, so the
    quiet windows shrink that window rather than remove it: the journey
    below saw one such reset in 39 runs.
  - `process.kill(pid, 'SIGTERM')` ends a process outright on Windows, so a
    core signalled that way does not run its SIGTERM drain.

### Failure modes

| Failure | Outcome |
| --- | --- |
| Core server crash | Supervisor restarts it. Terminals that run as supervisor workloads keep running and the new generation reattaches them. Agent engines are not workloads yet (phase 3): they end with the core, boot ends any left running, and their turns are marked interrupted. |
| Trial generation fails to park | The old generation was never drained and keeps serving; the handoff is reported as rolled back. |
| Trial generation fails readiness | The old generation has already exited in phase 1, so its entry is started again as a new generation. Connections wait in the backlog; the handoff is reported as rolled back. |
| Supervisor crash | Workloads end, because their stdio and PTYs die with it. Boot behaves as today: running turns are marked interrupted (auto-resume is not built). Keeping the supervisor small keeps this rare. |
| Disk journal full | Oldest closed segments are trimmed; a running workload's tail is never dropped silently. The trim is reported. |

### Later: remote workloads

The workload protocol avoids local-only assumptions: no descriptor passing,
and paths relative to the workload's binding. A supervisor on another machine
can therefore offer workloads over an authenticated connection, under an
explicit execution offer (see [station-topology.md](station-topology.md)).
Not built here.

## Delivery

Each phase is its own lane and pull request, with independent review,
verification, and fault injection.

1. **Supervisor core:** package, control protocol, listener handle passing,
   sequential generation handoff with rollback, crash restart. The package is
   implemented, and so is the core server's supervised mode; adoption by
   `station start`, `service run`, and containers is implemented: they start
   the supervisor, `station restart` and `station supervisor status` use its
   control channel, `station stop` drains through it, and the in-app git-pull
   update hands off through `handoff.request`. Instance records, the home
   registry, and the active-local-station record name the supervisor's pid.
   Handle passing was verified on a Windows host (see Windows above); the
   adopted launch modes have not been run there.
2. **Workloads and terminals:** workload host and journals, then the terminal
   redesign on top of it (see [terminal.md](terminal.md)). The workload host,
   journals and terminal reattachment are implemented (protocol 1.3; see
   Workloads), and so are supervised dogfood and e2e starts. Endpoint
   workloads, per-workload resource limits and the remaining terminal
   redesign are not.
3. **Engines:** workload-stream transport per adapter, reattach before
   interrupted-turn consumption, bounded auto-resume.
4. **Launch modes and upgrades:** Desktop as a service client with first-run
   service setup, tray as control client, archive launcher, every upgrade
   path as a handoff.
5. **Endpoint workloads:** browser-pane host and device hub move to the
   supervisor; the device hub restart loop is removed.
6. **Consolidation:** voice and consent onto the main origin; old supervisors,
   restart loops, and the UI server process removed.

## Verification

- **Handoff journey:** a real live terminal, a scripted engine turn, and an
  open browser-pane page, handed from generation N to N+1. Same PIDs, no
  sequence gap, the turn recorded exactly once, and the page still loaded.
- **Rollback journey:** generation N+1 fails readiness; the previous entry
  serves again and clients see no refused connection.
- **Compatibility:** old and new supervisors and core servers in every
  pairing, run as child processes.
- **Per OS:** journeys run on real macOS, Windows, and Linux hosts.
- **Latency:** the hop budget measured against its own baseline.
- **Fault injection:** removing reattach makes the handoff journey fail with
  an interrupted turn; removing handle passing makes a client see a refused
  connection.
- **Phase 1 evidence:** the package's real-process tests run a fixture core
  server that speaks the IPC protocol. Under keep-alive HTTP load and an SSE
  client, repeated handoffs, rollbacks, and crash restarts produce no refused
  connection, and the tested handoffs and rollbacks reset no connection, on
  one port throughout. A journey of the built supervisor and core server
  bundles
  ([`supervised-core.real.test.ts`](../../src-server/runtime/bootstrap/__tests__/supervised-core.real.test.ts))
  hands generation 1 to 2 under keep-alive, fresh-connection, and
  slow-header HTTP load (requests whose headers are still arriving when
  generation 1 drains) with no refused or reset connection, on the same three
  ports, and checks the voice and consent listeners on the new generation. It also checks that a parked generation leaves the home, the
  temp root, and the engine registry untouched, and that the supervisor
  keeps its socket, token, and lock through a home schema migration. These
  are the cases tested, not a guarantee for every request: one still running
  at the drain bound is cut off. They also cover an operator's SIGTERM to the
  serving core. None covers a drain held open by a live voice call or an
  event stream on the real core server (its streams need credentials;
  ending them is tested against a plain server). On a Windows host the
  supervisor package's tests passed, and the journey's zero-reset check
  passed in 38 of 39 runs with connection catching (see Windows above); the
  other reset a single connection. With catching turned off, 3 of 3 runs
  reset one or two connections. The Windows pull-request check does not run
  the journey, so the residual reset cannot fail it. The
  journey's SIGTERM check runs on POSIX only. The package's real-process
  tests also run catching on any host, through a handoff and two rollbacks,
  and pair a catching supervisor with a 1.0 fixture core (in both
  directions) and a supervisor that does not catch with a 1.1 one. A failed trial drains for
  at most the kill grace, then gets SIGTERM and, 250 ms later, SIGKILL, so
  a frozen trial delays the rollback by about one kill grace and its process
  group still gets a chance to clean up. SIGKILL goes to the group only if
  the leader is still running then; a group member that ignores SIGTERM can
  outlive a trial whose leader exited, as it can after any SIGTERM stop.
- **Adoption evidence:** a journey
  ([`supervised-lifecycle.real.test.ts`](../../packages/cli/src/__tests__/supervised-lifecycle.real.test.ts))
  runs this checkout's CLI against the built server and supervisor bundles,
  an isolated home, and loopback ports. `station start` records the
  supervisor, whose child serves the API and which `lsof` lists on the API
  port; `station restart` hands generation 1 to 2 under keep-alive and
  fresh-connection HTTP load with no refused or reset connection; a second
  restart into a bundle with another baked sha boots that build, records it,
  and keeps the UI listener's readiness at 200 (the listener checks the
  instance and boot id, not the sha, for a supervised start); `station stop`
  drains through the control channel and every process exits. A frozen
  supervisor (SIGSTOP) is stopped by `station stop` in under 60 seconds, and
  by a SIGTERMed `station service run` before its 60-second force exit; its
  core exits through its closed IPC channel. Killing `station service run`
  outright frees every port: the supervisor, its core and the UI listener
  exit, and so do a direct start's server and UI listener. A start with
  `STATION_DIRECT_LAUNCH=1` writes the record shape an earlier CLI wrote,
  which `restart` refuses and `stop` still stops. A package test kills the
  launcher of a supervisor started with `--exit-with-parent` and sees the
  supervisor and its core exit. The
  in-app update's handoff is tested through its route with a real core link
  over a fake IPC channel, not through a real pull and build. The journey
  runs on Windows too, except the SIGSTOP cases; no Linux host ran it.
- **Dogfood and e2e (#4135).** Both start Station with `--lifecycle-journal`,
  which runs supervised like any other start. A supervised generation
  stamps its lifecycle events with `supervisor: { pid, generation }` and
  records its own `started` event. The events then belong to the instance
  whose recorded pid is the supervisor's, and its own pid and build may
  change at a handoff. Events without the stamp, from a direct start or an
  older journal, still match by their own pid and sha.
  `classifyLifecycleExit`
  ([`lifecycle-events.ts`](../../packages/shared/src/lifecycle-events.ts))
  and the dogfood reconciler's prior-exit classification
  ([`station-dogfood-reconcile.mjs`](../../scripts/station-dogfood-reconcile.mjs))
  read only the newest generation's exit as the instance's. An earlier
  generation's drain is a handoff, never a clean stop or a crash. Dogfood
  health
  ([`station-dogfood-health.mjs`](../../scripts/station-dogfood-health.mjs))
  accepts a supervised record's server ports held by the recorded
  supervisor together with one co-owner whose parent is that supervisor.
  Any other co-owner, or one whose parent cannot be read, still fails. The
  e2e runner ([`run-e2e-suite.mjs`](../../scripts/run-e2e-suite.mjs)) checks
  the supervisor's identity through `station supervisor status` and records
  the serving generation's process identity in its run lease. Teardown
  stops through the control channel (`station stop`), and the lease is
  released only once the supervisor, the UI listener and that generation
  are all gone. The helper tests cover classification, health, and cleanup.
  The isolated E2E browser suite also exercised a supervised launch and
  teardown. A separate dogfood run used the real reconciler to install, build,
  and promote a CI-qualified detached release through fixture-local HTTPS.
  After `station restart`, the same supervisor served a new core generation.
  The next reconcile reported `current` with zero recoveries. The same
  terminal Session kept its shell PID and state and accepted another command.
  The existing Agent transcript remained readable, and a follow-up turn
  continued its conversation in a successor Session. Operator tailnet routing
  and live deployment need their own evidence.
- **Phase 2 evidence (terminal workloads).** The package's real-process
  tests
  ([`workloads.test.ts`](../../packages/supervisor/src/__tests__/workloads.test.ts))
  run a fixture core and a fixture workload host. A workload keeps its pid
  and journal across a handoff. A 1.2 core, or a supervisor with no host,
  is not granted workloads. Stopping the supervisor ends the host and its
  workloads. A host killed outright reports every workload exited with
  incomplete output, and the next `spawn` starts a new host. The production
  host is tested with real PTYs
  ([`supervisor-shell-host.process.test.ts`](../../src-server/services/terminal/__tests__/supervisor-shell-host.process.test.ts)).
  There, a core restart (a second `TerminalSessions` on the same home)
  reattaches the same shell, every record appears once and in order, and
  output from while no core was attached is kept. A shell that ended while
  detached reads as exited with its output. A command that ignores SIGTERM
  is ended with a child of its own. A command past its output cap is
  ended, with no more than the cap journaled. A journey
  ([`supervisor-terminal.real.test.ts`](../../src-server/services/terminal/__tests__/supervisor-terminal.real.test.ts))
  builds the supervisor and workload host bundles and a core from the
  production terminal modules. It hands generation 1 to 2 while a shell
  prints, then checks that the shell keeps its pid and that every printed
  marker appears exactly once. Stopping the supervisor ends the shell. The
  journey does not boot the whole core server or its authenticated
  terminal routes.

## Progress of a start (protocol 1.5)

A start with much to restore can take longer than the readiness deadline and
be healthy, and one that hangs should be ended soon. So the core names what it
does with `boot.progress` (`step`, and `done` and `total` where it counts), and
the readiness deadline begins again on a new step or a higher count, never on a
repeated message or a timer. A step that can't count, such as a large database
update, names its own limit (`limitMs`, at most 30 minutes). A core that reports
nothing keeps the single deadline.

A start that fails is written to `start-<instance>.json` beside the start lock:
how it ended, its step and count, the number of failed starts in a row and the
times. It holds no paths and none of the core's messages. A start that comes to
serve removes it, so the reason outlives the supervisor and its container. The
same sentence stands in the log, on the page (from the third failure),
in `station doctor`, in `station service status` and in the commands that wait
for a start.

From the third failure in a row a service or container pauses before its
next try: 15 seconds, then twice as long each time, up to 15 minutes. It never
stops trying. The wait for a start is judged only here: `station start` waits
for as long as the supervisor lets a start go on, and stops after three
failures of its own; under `station service run` it does not stop.

## Bounded setup commands (protocol 1.4)

A reviewed engine installer is a server-owned terminal workload with a finite
`maxRuntimeMs`. `SupervisorShellHost` asks the workload host's `capabilities`
operation before starting it; an older supervisor or host refuses before the
installer command is invoked. The process-owning host enforces the deadline
while a core is absent, so a core restart does not reset the installation's
lifetime. Existing interactive terminals without that field retain their prior
behavior. `TerminalSessions` persists the attempt's operation id and lifetime;
response-loss retries attach to that record instead of starting a duplicate.

The real-PTY supervisor-shell-host regression detaches the core and requires
the bounded workload to end with no core attached, then reopens its saved
outcome. A separate negative control requires an unsupported host to receive
only capability negotiation, never spawn. This is one-host process evidence,
not a vendor-installer or native-device qualification.
