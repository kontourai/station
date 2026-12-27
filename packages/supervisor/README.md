# Station process supervisor

`@kontourai/station-supervisor` is the process that is meant to own a Station
instance's listening sockets and its core server generations. It holds the
listening sockets while one core server generation hands over to the next,
rolls a failed handoff back, and restarts a crashed core. New connections wait
in the kernel backlog during a swap instead of being refused.

Existing connections are not carried across a handoff. The outgoing generation
drains them for a bounded time: busy keep-alive connections close after their
response, idle ones close after a short grace, and SSE streams are ended. A
generation still running at its drain deadline is terminated along with any
connections it still holds; only an active voice call extends that deadline,
up to a cap. Clients reconnect to the next generation. Desktop, the tray and
the CLI become clients of the supervisor's control channel.

**Status: phase 1 implemented, adopted by `station start` and `station
service run`.** The control channel, listener handoff, sequential generation
handoff with rollback, and crash restart are implemented. The core server
runs as a supervised generation (it parks until promoted, binds its
listeners through the supervisor, and drains on handoff). `station start`
starts this supervisor, and so do `station service run` (the installed
service, the container image, and the archive launcher's service child) and
everything that starts through it; `STATION_DIRECT_LAUNCH=1` opts out.
`station restart`, `station stop`, and `station supervisor status` reach it
by running the bundle as a client (`--request`). Desktop still runs its own
sidecar; see the [design](../../docs/design/process-supervisor.md).

**Phase 2: terminal workloads (protocol 1.3).** A core that announces the
`workloads` capability runs its terminals in the supervisor's workload host,
a child process (`station-pty-host.js`, beside the core entry or named with
`--workload-host`). The host owns each shell's PTY and journal, so a shell
keeps its pid and output across a core handoff or restart and ends with the
supervisor. The relay is [`workload-host.ts`](src/workload-host.ts). The
host is built from the core server's tree, because it needs node-pty, which
this bundle cannot carry.

- Design and phases: [Station process supervisor](../../docs/design/process-supervisor.md)
- Ownership decision: [process supervisor decision](../../docs/decisions/process-supervisor.md)
- Wire protocol: [`./protocol`](src/protocol.ts), exported as
  `@kontourai/station-supervisor/protocol`; the core server and the CLI import it

## Build and test

The package is private and is not published. The root `esbuild.config.mjs`
bundles [`src/main.ts`](src/main.ts) into `dist-server/station-supervisor.js`
with the options in [`build-options.mjs`](build-options.mjs). The bundle imports
only Node built-ins, so it runs with no `node_modules` beside it;
[`bundle.test.ts`](src/__tests__/bundle.test.ts) checks that.

```sh
npm run typecheck:supervisor
npm run test:focused -- packages/supervisor/src/__tests__/handoff.test.ts
```

### Progress of a start (protocol 1.5)

A core names its steps with `boot.progress`; a new step or a higher count
begins the readiness deadline again. Failed starts are kept in
[`start-<instance>.json`](src/start-record.ts), which the next good start
removes. See the [design](../../docs/design/process-supervisor.md#progress-of-a-start-protocol-15).

### Bounded setup commands (protocol 1.4)

A workload host can advertise `maxRuntimeMs` through the read-only `capabilities`
operation. A core requires that observation before starting an installer with
a lifetime. The workload host enforces the limit even while no core is attached;
a core restart does not reset it. Older supervisors/hosts refuse the negotiated
operation before the installer starts. Existing unbounded terminal sessions keep
their prior protocol behavior.
