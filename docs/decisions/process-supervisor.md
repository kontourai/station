---
status: current
subject: Station process ownership and the process supervisor
decided: 2026-10-17
evidence:
  - kind: adr
    ref: docs/adr/0015-restore-desktop-owned-command-station-sidecar.md
  - kind: doc
    ref: docs/design/process-supervisor.md
  - kind: doc
    ref: packages/supervisor/src/generation-manager.ts
  - kind: doc
    ref: packages/supervisor/src/entry-boundary.ts
---

# Station process ownership and the process supervisor

## Decision

Station's process ownership moves to a supervisor. Station will run as a
per-user background service that the tray controls. The service runs the
Station process supervisor, which owns the instance's listening sockets and
its core server generations. Desktop, the tray, and the CLI become clients of
the supervisor's control channel.

Desktop will run the supervisor as its own child only when the user declines
the background service, or the machine cannot install a per-user service (for
example, some managed Windows machines). In that mode Station stops when
Desktop quits, and Desktop says so.

Once a launch mode adopts the supervisor, this supersedes the Desktop-owned
sidecar ownership decided in
[ADR 0015](../adr/0015-restore-desktop-owned-command-station-sidecar.md) for
that mode. ADR 0015 stays frozen as history.

## What ships today

The decision is made; its implementation is not finished.

- Shipped: the supervisor package
  ([`packages/supervisor`](../../packages/supervisor/src/generation-manager.ts),
  #3811). It implements the control channel, listener custody, sequential
  generation handoff with rollback, and crash restart, verified against a
  fixture core server.
- Shipped: the core server's supervised mode (#3900, #3971), and adoption
  by `station start` and `station service run`, through which the installed
  service, the container, and the archive launcher's service child start.
  Those records name the supervisor as the instance's owner.
  `STATION_DIRECT_LAUNCH=1` keeps the direct start.
- Desktop still owns the local sidecar in app-only mode. The
  [host download preview](../guides/desktop-build.md#app-only-host-download-preview)
  changes where the host comes from. The [desktop lifecycle decision](desktop-host-lifecycle.md#delivery)
  tracks service integration and the choice of lifetime. `station service run`
  keeps its health loop above the supervisor, and the archive launcher keeps
  its update transaction.

## Rationale

The original restart paths interrupted running work. Three supervisors (the
Desktop sidecar loop, `station service run`, and the archive launcher) behaved
differently. One supervisor that holds the listeners lets the core server be
restarted or upgraded while connections wait in the kernel backlog instead of
being refused, and gives every launch mode the same rollback and crash
restart behavior. The [design](../design/process-supervisor.md) has the full
reasoning, phases, and verification plan.

## Boundary

- Phase 1 hands off one generation at a time. Overlapping generations wait
  for a home-writer lease.
- One supervisor per home and instance, whatever control socket it is
  given. Lock epochs are files created with `wx`, so each has one winner,
  and are never deleted while current (a clean exit marks them released).
  A holder counts as alive while its pid exists with the process start
  fingerprint it recorded; whether it can be reached is never considered.
  The holder re-confirms its epoch after binding and every few seconds
  while serving.
- The lock fails closed. The way out is `station-supervisor --break-lock`,
  which refuses a holder that is verifiably running, needs `--force` for one
  it cannot verify, and marks the top epoch released rather than deleting
  it. A Station home shared across hosts or pid namespaces is unsupported.
- The supervisor makes no authorization, routing, or product decisions.
- A handoff runs only a `.js` or `.mjs` entry whose real path is strictly
  inside the supervisor's build root (`--build-root`, by default the
  directory of the initial entry). Anything else is refused before a process
  starts, and a rollback relaunches only the previously committed entry.
  This bounds where the entry file lives, not what code it runs: a
  same-user process that can write into the build root can still change
  what starts. That is out of scope here and tracked for phase 4.
- Still open for delivery phase 4: ADR 0015's finding applies when Desktop
  becomes a client. Desktop must not trust a listener because it answers on
  loopback, and a capability readable by agent-controlled processes is not
  proof of the backend's identity. The control token lives in the Station
  home, which agents running as the same user can read. How Desktop verifies
  its backend must be settled before Desktop adopts the service. The
  [local host trust design](../design/local-host-trust.md) answers it: the
  desktop app reaches a local Station only through a TLS listener whose
  certificate chains to an identity key in the owner-only Station home. That
  is built behind the `pinnedLocalHost` setting (formerly the
  `pinned-local-host` preview) for a service that was
  already running (#6683, #6689). Desktop running its own Station as a
  background service (#6021, #6022) is still open.
- Accepted gaps on Windows, tracked for phase 4: Node cannot verify which
  process serves a named pipe, so a client cannot confirm the pipe belongs
  to the supervisor before sending its token. Node also cannot set an ACL
  on the token file, so the token's protection there is only the Station
  home directory's own ACL. The 0600 token and private-directory checks
  apply on Unix only; nothing here claims an equivalent on Windows.
