# Developer Guide

This guide describes the checkout workflow and routes to its command owners.
Commands below are instructions, not evidence that this revision has completed
all builds or platform checks. Use [testing](testing.md) for diagnostic versus
completion evidence and [documentation maintenance](documentation.md) when a
change alters a guide, diagram, example or public contract.

## Source Prerequisites

### Provider startup diagnostics

An engine can be installed and authenticated while host prerequisites prevent
it from starting. A Codex `bwrap` user-namespace permission denial is reported as
`sandbox_unavailable`, with host-policy remediation. On Linux, inspect the
actual engine/bwrap path, AppArmor attachment, inherited process confinement and
the applicable user-namespace policy. A profile on disk does not establish that
the running process can transition into it, and an engine update can change its
attachment path. Have the host administrator repair the narrow executable
policy and verify a sandboxed launch. Do not disable the sandbox or global
AppArmor restrictions to make a readiness check pass.

Station's own confinement of Claude on Linux (#4770) uses the same
mechanism: a workspace full-access Claude session runs inside a bubblewrap
sandbox, and is refused, naming bubblewrap's reason, where `/usr/bin/bwrap`
is missing, older than 0.8.0, or cannot create its user namespace. Install
the distribution's `bubblewrap` package, 0.8.0 or later (Debian 12 ships
0.8.0). Where Ubuntu restricts unprivileged user namespaces,
give `/usr/bin/bwrap` an AppArmor profile that allows them, as for the
browser (see [the browser workspace guide](browser-workspace.md)), rather
than turning the restriction off. `station doctor` reports whether the
sandbox applies on the Station's host.

Station's generated Linux user service uses `PrivateTmp=false` and retains
`NoNewPrivileges=true`. On Ubuntu, a user service's private temporary mount
namespace can inherit AppArmor's `unprivileged_userns` confinement, preventing
Codex's bubblewrap sandbox from creating its own namespaces. Compare
`codex sandbox -- /bin/true` in the shell with a disposable user service using
the installed service's settings. A passing shell probe alone is insufficient.
For an existing affected service, set `PrivateTmp=false` in a service drop-in,
reload the user manager, and restart Station when its active turns have settled.
Reloading configuration does not change the running process's confinement.

Claude's explicit HTTP 400 unknown-provider-model response is reported as
`provider_model_unavailable`. That response alone does not establish whether
the cause is model configuration, upstream account availability or quota.
Inspect the provider's own evidence before changing credentials or model
selection. See the [provider failure reference](../reference/contracts.md#engine-neutral-failures)
for the public classifications.

On Windows, desktop automation needs an interactive user session. Test sandbox
commands and desktop control from the scheduled task's actual session: an
engine login check does not verify either capability. A headless service can
have different runner-pipe and desktop access.

Every child process the server, CLI, packages and scripts launch passes
`windowsHide: true`. Node defaults it to `false`, and on Windows each such
launch opens a console window over the user's work.
[`npm run windows-hide:ratchet`](../../scripts/windows-hide-ratchet.mjs) runs
before push and in `verification:policy:gate`; it fails a new `child_process`
call whose options visibly omit the key. It cannot see options passed through a
parameter or spread, so a wrapper still sets the key itself.

### Unbound Codex workspaces

A confined [Codex chat](../../src-server/providers/adapters/codex-adapter.ts)
with no explicit working directory uses a private folder under
`<Station home>/runtime/codex-workspaces/session/`. Its connection and session
identity select the same folder after a restart. A Project directory,
an explicit caller directory, an adopted session's directory, or an operator
(host) session keeps its chosen location. So does a chat with no Project
that already runs in its own scratch folder, `<Station home>/scratch/<conversation>`
(#4389): the adapter keeps a folder Station already made for the chat, and
both folders go through the same preparation, so the chat gets one private
folder. With **Chats without a project** set to **Home folder**, the chat is
still unbound and a confined Codex session uses the private folder here.

On Windows, newly prepared scratch and managed engine folders use
`~/.station-workspaces/<hash of Station home>/` in place of `<Station home>`.
PowerShell reads ancestor attributes to establish its location; private Station
data denies those reads, making relative commands start at `C:\` even when the
process cwd is correct. Workspace placement preserves the data home's ACL and
the engine's filesystem profile. Existing conversations keep their recorded
folders. These Windows workspace files are external to Station home archives
and resets; back them up and retire them separately, as with Project folders.

The user home is too broad a writable sandbox root: Windows sandbox setup can
recursively change ACLs throughout it, delaying commands and granting sandbox
accounts access to unrelated launchers.
[Workspace preparation](../../src-server/services/infra/managed-engine-workspace.ts)
fails the session before starting Codex if the private directory cannot be
created safely; it does not fall back to the user home or the server's install
directory. This changes the writable workspace, not the sandbox's existing read policy.

### Build prerequisites

Working from source needs Node.js 24.x, npm for the script/bootstrap interface,
the exact pnpm version in `package.json`, and Git. The managed dependency runner
resolves and checks that package-manager pin. On Linux,
`npm run dependencies:install` additionally needs a C++ toolchain (`g++`,
`make`, `python3`) when the `node-pty` terminal module must be compiled.
macOS and Windows normally use the supported prebuild paths. The Linux
[prebuild manifest](../../packaging/node-pty-prebuilds/manifest.json) is currently
empty. Managed installation removes unapproved bundled Linux prebuilds before
running the approved hook, so their presence cannot silently replace compilation.
Its future artifact channel needs the libc compatibility admission in
[#2813](https://github.com/kontourai/station/issues/2813) before it can replace
source builds on supported hosts. `npm_config_build_from_source=true` opts out
of prebuild staging. Other native dependencies retain their own platform
requirements. Rust and platform SDKs are needed for native builds/checks; a server/UI-only
loop need not run them.

Station pins node-pty `1.2.0-beta.18` for its synchronized Windows native handle
registry. The prerelease supplies ConPTY rather than the removed WinPTY backend.
Windows process publication waits for connection readiness and a valid PID;
a startup exit is an error. Keep the exact package/hook/artifact review aligned
when changing this pin; macOS checks do not qualify Windows or ARM64 behavior.

Scoped terminal process-group cleanup on POSIX also needs `ps` with PID, PPID
and process-group columns. A missing or failed census is a cleanup error, not
proof that descendants stopped. The new cleanup path has real-PTY macOS
coverage; other POSIX hosts and Windows still need their own qualification.


## Optional `just` contributor Interface

`just` forwards to Station's existing commands; it does not replace them. Use
the [generated contributor command reference](../reference/contributor-commands.md)
for the exact nine recipes and their checked Unix and Windows implementations.

Install Just 1.44.0 or later by following the
[contribution guide](../../CONTRIBUTING.md#optional-just-contributor-interface),
which owns the per-platform install commands, and check it with
`just --version`.

Run the recipes from the repository root. The forwarding recipes preserve
arguments: on macOS/Linux quote shell-sensitive values with single quotes; in
Windows Command Prompt use double quotes.

```sh
just dev --instance=docs-smoke --temp-home --clean --force --port=3242 --ui-port=5274
just test 'scripts/__tests__/product-laws.test.ts'
```

```bat
just dev --instance=docs-smoke --temp-home --clean --force --port=3242 --ui-port=5274
just test "scripts/__tests__/product-laws.test.ts"
```

`just full` delegates to `npm run full:regression`, but it is an explicit
diagnostic tool rather than the ordinary delivery loop. Hosted promotion owns
the canonical completion receipt.

## Local Runtime

For a fresh checkout, select Node.js 24.x (also recorded in `.nvmrc`), then
install the locked dependencies and repository hooks from the repository root:

```bash
npm run dependencies:ci
```

Use the managed dependency command when refreshing an existing checkout too;
it applies Station's dependency lifecycle policy.

### Package-manager migration

The org-wide pnpm direction and Station's migration work are tracked in
[issue #516](https://github.com/kontourai/station/issues/516). A sibling
repository's migration does not change this checkout's install contract.
Check the root lockfile, package metadata, and `scripts/dependency-lifecycle.mjs`
before choosing an installer. This revision uses `pnpm-lock.yaml` and the
managed pnpm lifecycle above. `npm run` remains the script interface; it does
not select npm dependency storage. The migration must update those inputs, native
hooks and patches, verification identity, packaging, CI, and this guide together.

Executable version-manager shims keep their invocation name while Station
checks and launches the canonical driver outside the dependency tree being
retired. An alias does not relax the exact pnpm pin: an unconfigured shim or
a different manager version still refuses before installation.

Each worktree keeps its own writable dependency tree; pnpm's shared package
store does not make another worktree's `node_modules` safe to delete or reuse
as a symlink. If installation fails with `ENOSPC`, check free space and treat the
partial install as unverified before diagnosing downstream build/test errors.
Do not reclaim another active worktree's dependencies to repair your own.

Prefer the `./station` CLI for starting and stopping the app. It coordinates server, UI, build artifacts, instance state, and data directories.

```bash
./station --help
./station start --instance=dev-smoke --temp-home --clean --force --port=3242 --ui-port=5274
./station stop --instance=dev-smoke
./station doctor
```

Release channels and development worktrees have reserved, generated port bands.
Agent and contributor smoke runs should use unique ports and `--temp-home`
unless the task explicitly needs the selected channel's default runtime home.
See [release channel ports](release-channel-ports.md) for the canonical map.

A concrete `--host` keeps the public API bound to that interface and adds a
separate `127.0.0.1` API listener on the same port for lifecycle readiness and
the UI proxy. Both listeners serve the same authorization middleware and share
terminal capacity. The supervisor retains both sockets across generation
handoff. A private LAN peer does not become a local operator: internal lifecycle
credentials still require a loopback socket. If either bind fails, startup
fails rather than falling back to a wildcard listener.

On a loopback-only listener, the opt-in
[Wi-Fi listener](connections.md#accept-connections-from-this-wi-fi)
(`lanListenerEnabled`) adds a listener on
the default route interface's private IPv4 address, on the same port, only on
the network it was turned on for. It serves the same middleware with the same
loopback guarantee, gets terminal capacity once it listens, follows the network
every five seconds, and a failed bind is retried rather than fatal. The
supervisor does not hold it: a drain closes it, and the next generation binds
its own.

When a launcher supplies a readiness file, the UI also requires a private
snapshot declaring the expected SHA ready before authenticating the backend's
boot identity. POSIX files must belong to the current user with no group or
other permissions. On Windows, synthetic mode bits are not ACL evidence: a
bounded [asynchronous verifier](../../packages/cli/src/commands/windows-readiness-reader.ts)
checks the [shared current-user-only DACL policy](../../packages/shared/src/windows-path-trust.ts)
on the same open handle used to read the snapshot, rejects reparse paths, and
compares the final path's file identity. It checks each new observation rather
than caching an ACL verdict by `ctime` or `mtime`. Concurrent requests share
the next pending observation, not an earlier result. The verifier is owned by
the UI listener inside the existing [parent-bound Windows Job guard](../../packages/shared/src/windows-command-guard.ts).
Stop waits for the guard's empty-Job acknowledgment and process closure before
allowing a replacement; unconfirmed cleanup fences further verification.
Parent loss closes the owned Job without a PID-based tree kill. Startup warms
the verifier before binding so a cold PowerShell launch does not consume the
HTTP identity budget. Installed Windows runtimes use their digest-verified
staged guard; source checkouts compile the existing guard when needed. The
verifier's startup deadline cancels pending compilation and owner-identity
lookup, and a cancelled lookup cannot subsequently start a worker. Failed or
timed-out file verification leaves the original file unchanged and reports unavailable;
a connected backend that misses its identity deadline remains degraded, not
ready. A private file alone never substitutes for the authenticated matching boot.

Windows lifecycle instance records use the shared native private-file owner,
not synthetic POSIX mode bits. The state directory and each record must be
current-user-only; an inherited owner-only ACL can be protected in place, but
an ACL granting unrelated access is refused before record contents are read.
Publication and removal retain file identity checks, including rollback when
publication fails. Native handles are transferred to real runtime descriptors
when Node filesystem calls or child stdio require one; the descriptor owns
the handle's lifetime.

An existing explicit log directory must be execution-safe. Station leaves its
ACL unchanged, preserves existing log bytes, and repairs a current-user-owned
log file to a protected current-user-only ACL before writing. The server gets
an append-only descriptor, so child output does not overwrite earlier logs.
An untrusted directory or a log owned by another user is refused, not repaired.

### Handing a running instance to the operator

Starting the app is not the whole handoff. The UI signs in through a
`station open --print` link whose `#station-ui-bootstrap` token is single-use:
it pairs the browser profile that opens it, and a plain `localhost` address
presents no credential afterwards, so the operator lands on the pairing
screen. Mint the link at handoff time — an earlier link may already be
consumed or name a boot that has since restarted — and open it in the
operator's browser rather than asking them to retype a URL. Pairing is stored
per browser profile in the instance home, so once paired, ordinary stop and
start on the same home needs no new link. Each link pairs its own Device, so
opening one on a phone leaves a desktop browser signed in, on either origin;
a browser that already holds a session keeps its Device. Sign one browser out
by revoking its Device. Each fresh profile that redeems a link adds a Device
toward the identityless-Device quota, so revoke ones you no longer use.

### Use a dev UI with a running local Station

Choose an unused IPv4 loopback port for the dev UI. The target Station must
already admit that exact origin through its startup options, for example
`--allowed-origin=http://127.0.0.1:40493`. Use this option only with a worktree
you trust. If the target is already running without that origin, use its
installed UI or arrange an operator-approved restart with the explicit option.

From the dev worktree, start Vite with the target's **actual UI listener** as
its proxy destination. Then select the running target's home when opening
the dev UI:

```bash
STATION_DEV_API_PORT=38000 npm run dev:ui -- --port 40493 --strictPort
./station open --home=<target-home> --dev-ui-port=40493
```

The example uses the default Nightly UI port. Custom installations can use
different ports. The open command probes both paths before minting a link and
refuses a proxy that identifies a different Station. Use the command without
`--print` to keep the one-time credential out of terminal output. Use the
operator's browser for the installed UI on the target Station's own ports.
The Browser pane blocks those ports and can open the explicitly admitted dev
origin on its separate port.

### Use a custom frontend in the desktop app

The Nightly and Dev desktop apps on macOS can load a UI build folder, such as
a worktree's `dist-ui`, in place of the bundled interface. The app keeps its
sign-ins, running Stations and agents. This is phase 1 of
[#6060](https://github.com/kontourai/station/issues/6060): pinned build folders
only, with no Vite dev server and no live reload.

1. Build the UI in the worktree: `npm run build:native-client`. Build from the
   same release as the installed app when you can, because a UI from another
   version may call native commands or server routes the app lacks.
2. In the desktop app, choose **View › Use Custom Frontend…**, then pick the
   build folder. Station shows the folder, its file count and a fingerprint.
   Choose **Use Custom Frontend** to approve it, and the windows reload with
   that build.
3. To go back, choose **View › Restore Bundled Frontend**. It works even when
   the custom interface is blank.

The custom frontend has everything the bundled interface has on this device:
native commands, saved credentials and the sign-in of every Station the app
uses. Nothing else changes. The server sees the same Device and person, and no
Station, command, Station Control tool or CLI action can choose or clear the
frontend. Only the native menu and dialogs can.

The approval pins one exact build:

- Station reads the folder into memory when you approve it and serves that
  copy. Later edits on disk, by you or by an agent, are never served.
- Links inside the folder are refused, and the folder must have a top-level
  `index.html`.
- The choice is saved for this device only, as `custom-frontend.json` in the
  app's config directory. It is outside the Station home and never synced.
- At each launch, the app starts on the bundled interface. It loads the custom
  frontend only after you confirm it again, and only if the folder is still at
  the same real path with the same fingerprint. Otherwise it forgets the choice
  and tells you why. To use a new build, choose the folder again.
- The build gets no Content Security Policy hashes from the bundled build. It
  runs under the app's configured policy plus the per-response nonce Tauri adds
  where the HTML carries its token.

The menu items are absent from Stable builds, from `npm run dev:desktop` (a
`tauri dev` build loads its UI from the Vite server, so there is nothing to
replace), from Windows and Linux (which have no app menu to restore from), and
from any machine with a [managed policy](managed-policy.md) installed.

### Running a second Station in development mode

To edit Station's own code while a browser workspace shows the change live, run
a second Station from the checkout with `--watch`. It extends `start` (and so
`just dev`), because it needs the same instance record, home registry entry,
readiness waits and `stop`; it is not a separate launcher.

```bash
just dev --watch --instance=hot --temp-home --port=3342 --ui-port=3374
./station stop --instance=hot --home=<the home start printed>
```

- **Server.** Runs from source under `tsx watch`, so a server edit restarts it.
  Nothing is built, and `--build` is refused. The reported build SHA is the
  checkout `HEAD` at launch and does not follow later edits.
- **UI.** The instance's UI port is the Vite dev server (hot module
  replacement). It proxies `/api`, `/.well-known`, and the other server mounts
  the production UI listener forwards (`/agents`, `/events`, `/config`, and so
  on, one shared list) to that instance's server port, with the same internal
  attestation, so the UI is same-origin with its API and passes the session
  gate. The server's allowed origins are not widened: the UI port is already one.
  The sign-in link printed at start works as for any instance.
- **File access.** The dev server serves only the UI's import roots
  (`src-ui`, `src-shared`, the workspace packages' `src`, and `node_modules`)
  and turns Vite's CORS off, so a page on another localhost port cannot read
  repo files such as `CLAUDE.md` through `/@fs/`. The UI is same-origin with
  this server, including in the Tauri shell.
- **Process identity.** The registered server PID is the `tsx watch` parent,
  not the node child it restarts; `stop` signals the parent's process tree. A
  legacy unmanaged record with no captured fingerprint is still trusted by PID
  alone (the residual accepted in #3253).
- **Loopback only.** `--watch` binds `127.0.0.1` and refuses another `--host`,
  as for the root Vite server below. `station open --print` links to the
  address the instance bound (`127.0.0.1` here), not `localhost`; the two are
  different origins, so a sign-in link only signs in the origin it names.
- **Cold start.** The first load after `start --watch` waits on a cold Vite
  server compiling and optimizing the UI dependency graph, which can take tens
  of seconds before Home renders. The page is blank or loading until
  then; later loads and hot updates are fast. Station does not warm the server
  up, so open the instance's `station open --print` link once and wait.
- **Distinct home.** A dev instance must use its own Station home
  (`--temp-home` or `--home`). The browser workspace refuses to load a page
  served by a listener of the *same* home as a Station listener, so a dev
  instance on the viewer's home cannot be shown in it.
- **Port band.** An instance occupies its server port, voice (+2), consent
  (+3) and its UI port. Choose a `--port`/`--ui-port` whose whole
  band is clear of every other running Station on the host, the normal one
  included (never 3141 or 3000 for a test).
- **Polling.** Some hosts (certain bind mounts, network and virtualized
  filesystems) deliver no native file events, so nothing hot-updates. Set
  `STATION_DEV_WATCH_POLL=1` to poll instead: Vite uses `usePolling`, and the
  server runs under `scripts/dev-server-watch.mts` (`tsx watch` cannot poll).
  Polling costs some CPU; leave it off where native watching works.

### Free scripted turns

Do not pay for a model just to watch a turn render.
`node scripts/dev-scripted-model.mjs --port=4417` starts a loopback-only,
Ollama-compatible server whose models are scripted scenarios:
`scripted-showcase` (Markdown with a list, table and code block),
`scripted-echo`, `scripted-long`, `scripted-truncated` (finish reason
`length`) and `scripted-error` (fails mid-stream). In the dev instance, add an
Ollama connection under Customize › Providers with base URL `http://127.0.0.1:4417` and
pick a scenario as the model. The turn then runs through the real Ollama
adapter, orchestration, persistence and live stream; only the model is
replaced. It offers no tools, so a scripted turn never asks Station to run
anything. Add the connection only to an isolated dev home, never your own.
`--delay-ms` sets the pause between streamed pieces (default 25). Use a real
provider's cheapest model when the test needs real model behavior.

### Linux service workload budgets

When the server runs inside a `station-*.service` user unit on Linux,
[`workload-resources.ts`](../../src-server/services/infra/workload-resources.ts)
places owned child workloads in systemd scopes outside the server unit. Engine
tools inherit their engine's scope; separately launched terminals, MCP servers,
ACP commands, Flow commands, plugin builds, project commands, Veritas readiness
runs, Claude model discovery, engine CLI probes and owned browser/device helpers
receive their own scopes. This separates their memory accounting and OOM failure
domain from the control server. It does not isolate filesystem or network access.

Each scope has a hard memory limit and a thread/process limit. A shared slice
bounds their combined memory, swap, CPU and thread/process usage.
Station uses the slice's hard `MemoryMax` ceiling because `MemoryHigh`
throttling can delay containment of a runaway engine.
`GET /api/system/workload` and `workload_status` report the ceiling in `slice`.

Configure these trusted server environment variables before starting the service:

| Variable | Default | Meaning |
| --- | --- | --- |
| `STATION_WORKLOAD_MEMORY_MIB` | 60% of the total budget, at least `3072`, at most the total | Per-scope memory, capped by the aggregate budget |
| `STATION_WORKLOAD_TOTAL_MEMORY_MIB` | Half physical RAM | Combined memory for this service's workload slice |
| `STATION_WORKLOAD_SWAP_MIB` | `256` | Per-scope swap; `0` disables it |
| `STATION_WORKLOAD_CPU_PERCENT` | Logical CPUs × `75` | Combined CPU quota; `100` is one core |
| `STATION_WORKLOAD_TASKS_MAX` | `512` | Per-scope processes and threads |
| `STATION_WORKLOAD_TOTAL_TASKS_MAX` | `2048` | Combined processes and threads |
| `STATION_WORKLOAD_PRESSURE_PERCENT` | `85` | Share of a scope's memory limit (50–99) at which Station reports it near the limit |
| `STATION_WORKLOAD_IDLE_RECYCLE_MIB` | `2048` | Recycle threshold for an idle engine's working set (256–65536 MiB) |

The per-scope default grows with the host: a 16 GiB host has an 8 GiB total
and about 4.8 GiB per engine, while an 8 GiB host keeps the earlier 3 GiB. One
runaway engine still leaves at least 40% of the slice to its siblings. A fixed
3 GiB was too small for an engine running a build, a repository-wide lint and a
browser at once, which is exactly what a 16 GiB host could otherwise afford.

The two memory budgets can also be saved as Station settings in
`<home>/config/workload-budgets.json`. Each value resolves in this order: the
environment variable, then the saved setting, then the default above. A
setting is never silently capped: one below 256 MiB or above the host's memory,
a per-engine value above the total it would resolve against (a saved or
environment total, or the default), and a saved total below
`STATION_WORKLOAD_MEMORY_MIB` are refused. The same check runs when the file is
read at start; a file that is unreadable, malformed or out of range is
reported (`settingsError`) and ignored, so the environment and defaults apply.

While enforcement runs, a save applies without a restart. The total sets the
slice's `MemoryMax` across all running scopes, so Station refuses a total
below what the slice uses now. A new per-engine budget reaches only
scopes launched after the save; running scopes keep the limit they started
with, and `GET /api/system/workload` lists each running scope with its own
limit. Saves are serialized; the slice is changed before the file is replaced,
and a failed change leaves the file, the reported state and the enforced limits
as they were. Where enforcement is not running, the saved values are read when
it next starts.

On a personal Station, the owner can open the
[budget editor](../user/settings.md#workload-memory-budgets) under
**Settings → Advanced → Host options** with **Developer tools** enabled.
Save empty fields to clear the values. Hiding the editor preserves them.
The host checks access separately. A paired device needs `orchestration:read`
for `GET /api/system/workload` and `orchestration:operate` for
`PUT /api/system/workload/settings`. Hosted deployments mount neither route.

The slice also caps combined swap at 1 GiB. At most 256 scopes can be active.
One engine's budget includes all of its tools, so size it for the intended
workload. Engine scopes launch with `OOMPolicy=continue`: when a scope reaches
its limit, the kernel OOM killer kills one process in it, normally the largest
command (a build, a linter, a browser), and the engine keeps running and sees
that command fail (SIGKILL, exit 137) within the same turn. Only when the
engine itself is the process killed does the engine end. Aggregate exhaustion
can kill any workload in the slice. Station raises a settled engine leader's
`oom_score_adj` by 600 points (up to the kernel maximum) and restores its
baseline when another turn starts. This biases the kernel toward idle
engine leaders over engines running turns and the server. The kernel also
considers each process's memory usage. Where the manager accepts the runtime
property, Station sets `ManagedOOMPreference=avoid` during turns and
`none` at rest. Host-level systemd-oomd policy determines whether the
preference applies.

The idle sweep checks every five minutes by default. A resumable Session with
no turn, running child work, or open request can park before its usual
30-minute idle timeout when its engine scope's working set exceeds the recycle
threshold. On a personal Station, the same sweep can also
[park older interactive Claude chats](../architecture/modules/orchestration.md#conversationsessionlineage)
after two idle minutes, keeping the four most recently active eligible
chats warm. The next turn resumes the Session in place. Invalid threshold
values use the default. On macOS the sweep can sample the resident memory of an
attributed engine process on a best-effort basis. See the
[macOS engine memory decision](../decisions/engine-workload-memory-on-macos.md).

Under host pressure caused by those workloads, the server's own unit is
favoured:

- `MemoryLow` asks for 1536 MiB, the measured working set of a busy server
  with headroom, but never more than 1/8 of the memory the kernel reports
  (`MemTotal`, a little under installed RAM): 1536 MiB at 16 GiB, 512 MiB at
  4 GiB, 256 MiB at 2 GiB. Under host-wide reclaim the kernel
  caps a cgroup's effective protection by its ancestors', and a user manager
  cannot set `user.slice` or `user@.service`. So there this protection takes
  effect only where the host protects those ancestors; by default they have
  none.
- `MemorySwapMax=0` keeps the server's anonymous memory resident on hosts
  where the whole 1536 MiB fits in 1/8 of `MemTotal` (12 GiB and up). A
  swapped page faulted back in on the event loop stalls every request. This
  limit holds whatever the unit's ancestors set, but it puts no ceiling on how
  much the server keeps resident, so smaller hosts get
  `MemorySwapMax=infinity` and can still swap the server. File-backed pages
  such as the Node.js binary stay reclaimable either way.
- `ManagedOOMPreference=avoid` makes systemd-oomd pick other candidates first.
  For a user unit, systemd-oomd honours this only when it acts on pressure at
  or below the user manager, not on swap usage or on the whole host.
- The workload slice has `CPUWeight=25`. It sits beside the `app.slice` that
  holds the server's unit, so when just those two contend for CPU, that
  subtree gets 80% of it. When the server is idle, workloads keep the whole
  quota. There is no `IOWeight`: a user manager is normally delegated only the
  cpu, memory and pids controllers.

None of this guarantees survival under host-wide exhaustion or an ancestor
policy that kills the entire user session.

Managed Linux service isolation requires systemd 253 or newer, which accepts
`OOMPolicy=` on a scope; an older `systemd-run` rejects the property (systemd
249 was observed to). Memory-kill causes no longer depend on the scope result
systemd reports, so the floor is set by the property, not by reporting. Older installations must upgrade systemd before
starting workloads. Scope launches preserve literal arguments; systemd 254 and
newer receive an explicit option disabling environment expansion.

Boot checks that version and probes the actual scope launch. Probe failures
retain up to 2 KiB of command stderr. If enforcement cannot be configured, the
server keeps management available and refuses new workloads with an actionable
error. macOS, Windows and Linux launches outside a matching user service retain
their existing process behavior and do not gain these limits. The developer
`/api/system/resource-posture` response includes workload state, budgets, active
scopes, recent results/peaks and slice memory/pressure measurements. An unavailable
measurement is reported separately from enforcement state.

Under `OOMPolicy=continue` systemd records no `oom-kill` result for a scope,
so Station reads the kernel's own count: the `oom_kill` line of the scope's
cgroup v2 `memory.events`. A 1-second poll reads every running scope and
announces a kill count to the engine's adapter only once a later poll finds the
very engine it launched (same pid and start time) still alive; kills seen at
that later poll wait for the next one, so a steady stream of command kills is
reported one poll behind (a kill can take up to about two seconds to appear).
A poll that lands between the kernel killing the engine itself and Station
noticing the exit therefore never reports the engine's own death as a command
kill. The count is read again when the scope closes. systemd collects a scope
as soon as its last process exits, cgroup and counters with it, so an engine's
own scope (a launch that names its Session) also runs a holder: the scope's
shell wrapper first runs `setsid -f` on a holder with descriptors 0-2 on
`/dev/null` and 3-9 closed, then execs the engine. Where the host has bash the
holder is a bash, run with `-p` so an inherited `BASH_ENV` or `SHELLOPTS` cannot change it, that closes every remaining descriptor from 3 up (as listed in
`/dev/fd`) and execs `sleep 2147483647`; otherwise it is that sleep directly. The holder is forked inside
the scope before the engine starts, so it is there however soon the engine
dies, and nothing is moved between cgroups (a transient scope is the user
manager's and is not delegated, so Station never migrates processes). It runs in
its own session and process group, out of reach of the group kill that tears a
Codex engine down, and holds none of the engine's pipes: Node maps a child's
stdio, IPC and extra pipes onto the lowest descriptors and opens the rest
close-on-exec. The bash sweep also drops descriptors from 10 up that Station
itself inherited without close-on-exec (a harness, a terminal, a CI step),
which dash cannot name; without bash, those stay open in the holder. When the engine dies, the holder keeps the scope and its
`memory.events` until Station reads the count and stops the scope, which kills
the holder with everything else. Until the holder is found, each poll searches
the scope's own `cgroup.procs` for a pid other than the engine whose command
line is exactly the holder's; once found, each poll confirms that pid is still
in the scope with the same start time. `GET /api/system/workload` reports an
engine scope's `holder` as `placed`, or `unplaced` with `holderReason`
`not-in-scope` after two polls in a row miss it (the search stops after five
polls without it),
`holder-gone` once a found holder has left the scope or its pid names another
process (an agent's `pkill sleep`, say), or `holder-unavailable` when the
host has no `setsid`(1) or `sleep`(1) (then engine scopes run without one).
A process in the scope running the same `sleep 2147483647` can pass for the
holder; that misreports status only. An
engine scope without a holder has its count at close unknown, like any
scope already gone: unknown, never inferred. The settled record
(`recent` in `/api/system/resource-posture` and the "Workload scope settled"
log) reports `result: oom-kill-in-scope` with `oomKills` whenever the kernel
killed a process in the scope (the engine or a command; the engine adapter
decides which), and keeps systemd's own `systemdResult` (`success` under
`continue`). Its `oomKillsSource` is `close` for the exact read before the
stop, or `last-poll` when systemd had already collected the scope (a terminal
whose shell exited on hangup, since only engine scopes have holders): then a
kill after the last poll can be missing.

The same poll logs every rise in a running scope's count at once, as "A
process in a workload scope was killed for memory", for every engine and
command scope, whether or not an engine adapter listens and whether or not
the engine survived: the kernel can kill several processes, the engine last,
between two polls. The line names the scope, its Session, the count and the
new kills, and its three largest remaining processes (`largestRemaining`,
read from `cgroup.procs` and each pid's `/proc/<pid>/status` `Name` and
`VmRSS`, at most 512 processes and 500 ms, or omitted). The killed process
is already gone, so when the scope was near its limit beforehand the line
also carries that earlier snapshot (`largestAtPressure`), which normally
names the culprit. `GET /api/system/workload` keeps the latest snapshot as
`lastOomKillProcesses`. The `station.workload.scope.oom_kills` metric counts
each kill once, `source: live` when a poll saw it and `close` when only the
close-time read did.

The monitor checks live OOM counters and leader identity in batches, with a
one-second delay after each pass. A scope qualifies for five-second pressure
sampling after 60 seconds of consecutive samples with no active pressure and
a raw memory charge more than five percentage points below the warning
threshold. A new OOM kill prompts an immediate pressure sample and restarts
the quiet window.

A scope is near its limit when its working set, `memory.current` less
`memory.stat` `inactive_file`, reaches `STATION_WORKLOAD_PRESSURE_PERCENT` of
its `memory.max`. Station then logs "A workload scope is near its memory
limit" once, with the three largest processes and the `memory.events` `max`
count, and logs at info once the working set falls 5 points below the
threshold; nothing in between. A rising `memory.events` `max` alone is not
pressure: it also counts routine page-cache reclaim at the limit, which a
scope that reads many files hits continually. While the scope is near its
limit, `GET /api/system/workload` and `/api/system/resource-posture` list its
`pressure`, and the engine's own `workload_status` read returns it with the
largest processes. The
`station.workload.scope.memory_pressure` metric counts `enter` and `exit`
transitions.

Station also tells the engine whose scope it is (#5113). Entering pressure,
leaving it, and a kill announced while the engine lives each become one short
notice, such as "This session's memory is at 91% of its 7.0 GiB limit;
largest: fallow 5.1 GiB. Stop or serialize memory-heavy commands before the
kernel kills one." It names only kernel command names (`comm`, sanitized),
sizes and counts, at most 360 characters. The transcript shows it at once as a
`runtime.warning` (`workload-memory-pressure`,
`workload-memory-pressure-cleared` or `workload-command-oom-killed`). When the
engine sees it depends on the adapter:

- **Claude**: with the result of its next tool call, as the
  `additionalContext` of Station's `PostToolUse` or `PostToolUseFailure` hook,
  which Claude Code adds as a system reminder. When no tool runs first, it
  arrives with the next prompt (`UserPromptSubmit`). A tool call in a subagent
  delivers it to that subagent.
- **Codex**: through a `turn/steer` into the running turn, which Codex reads at
  its next model request. With no turn running, or a steer refused, it arrives
  as an extra text item of the next `turn/start`.

Undelivered notices are coalesced. Entering and leaving pressure before the
engine hears of either says nothing, and kills add up into one notice. A
notice still undelivered after 10 minutes is dropped, and none is delivered
after the session ends. `station.engine.workload_notices` counts each one by
`provider_family`, `kind` and `outcome`.

Each poll also favours commands as OOM victims within an active engine's
scope. An unprivileged process can adjust `oom_score_adj` down to its inherited
floor. Station raises other processes in the engine scope, apart from the
holder, to the active engine score plus 300 (up to 1000). In a scope OOM the
kernel adds `oom_score_adj` thousandths of `memory.max` to a process's size,
so an active engine is favoured over a command of comparable size. A command
inherits its parent's score until the next poll can raise it. When the engine runs behind a launcher process (a
shim that starts the real engine as its child), the launcher is the one
protected. A refused write is logged once and that scope is not retried.
`OOMPolicy=continue` deliberately leaves `memory.oom.group` off: a group kill
would end the engine along with the command.

Codex reports both cases. A kill while Codex runs publishes a live warning
(`workload-command-oom-killed`, naming the budget) and a transcript marker
("A command was killed … for exceeding the engine's workload memory budget");
Station does not know which command it was and fabricates no tool result —
Codex reports that command's own failure. Codex's own death is a SIGKILL with
an `oom_kill` no listener was told about, or a scope systemd reports as
`oom-kill`; it produces an `engine-memory-exhausted` failure with the budget
and peak and `session.exited` reason `memory-exhausted`. A signal alone does
not prove OOM; an unknown count (a scope systemd already collected) leaves
the cause unknown, and the turn and interrupted tool/child rows still settle.
Claude Code runs in the same scopes and is told its budget. A Claude command
kill is reported only by Claude. Claude's own death is classified the same way
as Codex's: `engine-memory-exhausted` and reason `memory-exhausted` for a
memory kill, otherwise `claude-engine-exited` and reason `process-exit`. The
adapter observes the `claude` process's exit itself, because the SDK's message
stream (streaming input mode) neither ends nor throws after a SIGKILL. An exit
without a stop closes a stream still open 2 seconds later, then settles open
work as interrupted, publishes the failure on the turn its work belongs to
(the newest dispatched turn when a background subagent outlived it), and
publishes `session.exited`.

#### What engines are told

Engine adapters that launch one engine process per Session through the shared
launcher declare `workloadScope: 'engine-process'` (Codex and Claude Code).
While enforcement is `ready`, the first turn of each such Session starts with a
short Station section naming the per-engine limit, that it covers every command
the engine starts, and that memory-heavy work should run one step at a time.
Nothing is said where no scope is enforced, or for engines that have not
declared one (ACP, Muse and in-process engines today).

The statement names the limit of the Session's own scope when it already
exists (a later settings save does not change a running scope), otherwise the
limit a launch would receive now. Codex and Claude Code launches also name
their Station session to the launcher, which attributes the scope to it. The
`workload_status` station-control tool (`GET /api/system/workload/session`)
reports the calling Session's own scope: enforcement state, limits, and
`memory.current`, `memory.peak`, `memory.max`, swap, `oom_kill` and task
counters read from the scope's cgroup v2 files, with the time Station first saw
the latest kill (to its 1-second poll). A Session whose engine is not attributed reports
`unattributed` rather than another scope's numbers. Operators read the whole
Station's budgets with `station workload status` (`GET /api/system/workload`).

After the engine itself is killed for memory, Station continues the
conversation on its own: it hands one Station-authored turn ("Continue the
task from where it stopped.") to the conversation inbox, which runs it in a
successor Session. That Session's first turn is prefixed with a Station
recovery note built from the predecessor's own events: the commands whose tool
calls never reported a result (secrets redacted, set as code, and labelled as
a record of the previous engine's commands rather than an instruction from the
user), the peak and the limit, and the instruction to check their partial
results and run heavy steps one at a time. The chat shows "The engine ran out
of memory and was restarted. Continuing.", with **Stop** while it runs.

Automatic continuation is withheld when the turn was interrupted, when a
request (approval or question) was still open at the kill, when the
conversation has moved on, for a delegated child (its parent decides whether
to retry), after `AUTO_CONTINUE_CHAIN_MAX` (2) automatic continuations in a row
in the conversation's lineage (a task that always runs out of memory stops
after two restarts). A person's Continue, or a turn an operator or a device
sent, resets the chain; Station's other turns and turns of unknown origin
(project-room agent runs) neither count nor reset it. Station also does not
continue on its own once its continuation for that turn was cancelled or
refused. A rate cap also allows at most `AUTO_CONTINUE_MAX` (3) automatic
continuations within `AUTO_CONTINUE_WINDOW_MS` (5 minutes) per conversation, counted in the server
process (a restart resets that rate cap; the chain is read from the stored
turns). Then the chat offers
**Continue** instead of **Send again**, because resending the original prompt
would restart the same concurrent work. Continue posts
`/api/orchestration/conversations/:id/memory-continuation`, which sends the
same turn under a key derived from the dead Session and turn (Station's bare
key, or the `-p` person key). Whoever continues first owns the one live entry;
every later request, including the owner's click after Station continued on
its own, gets 409 `memory_continuation_already_started` and never a second
turn. Only an entry the inbox proves sent nothing (refused, or cancelled before
it was ever placed) is spent: a person's Continue then takes the next person key
(`-p2` … `-p5`), so two devices clicking still name one entry. A dismissed
unconfirmed entry may have started a turn and still counts as continued. Once
every key is spent, Continue answers 409 `memory_continuation_retries_exhausted`. The
`memory-continue-` key prefix is reserved: `/chat` refuses it and the inbox
accepts it only from Station's own origin, so nobody can pre-claim the key. An older
Station without the route answers 404 and the client sends the short
continuation as an ordinary message. Ordinary connection recovery still treats
a memory kill as manual and never replays the prompt.

Any other engine end with work still running (a stop, a Station shutdown, a
crash) gets a lighter note on the next turn, whether that turn runs in a
successor Session or in the same Session restarted in place. It lists the
calls the ended engine settled as `unresolved` (a backgrounded subagent is named
by its description) and tells the agent that they are not running, that no
completion notice will arrive, and to check what they left behind. Without it,
the resumed conversation still shows a backgrounded subagent as started, and
the agent reports it as running and waits for it.

`npm run lint:check` and `lint:fix` share one Biome slot per OS user across
worktrees and use at most two Biome worker threads. This prevents overlapping
repository-wide lint runs inside one engine's memory budget. The holder keeps
Biome's PID on POSIX; on Windows an owned process tree retains the slot until
settlement. `STATION_BIOME_SLOT_DIR` selects an explicitly shared slot directory
when mount namespaces do not share the default temporary directory. This bounds
these script entry points, not arbitrary commands or direct Biome invocations.


The pinned MCP client 2.6.0 patch adds a spawn callback at the physical process
boundary. Its protocol-negotiation sibling inherits that callback, so probe and
session processes each own a fresh scope. Retain the patch until the upstream
client supports equivalent process ownership across negotiation and session
launches; verify removal with the full-client handshake regression.

Cancellation preserves the existing graceful shutdown before scope cleanup.
Scope cleanup also reaps descendants that start new sessions. A stopped service
stops its bound scopes; on the next server generation, the startup sweep reaps
scopes whose owner PID and birth fingerprint are no longer live. This work does
not make running turns survive server restarts; the
[process supervisor proposal](../design/process-supervisor.md) owns that design.

A scope whose cleanup fails (systemctl cannot inspect, kill or stop it) stays
tracked and is retried with jittered exponential backoff from 2 seconds up to
5 minutes. After 10 failed attempts Station abandons it and stops retrying.
When systemctl cannot reach the user manager's bus at all (`Failed to connect
to user scope bus`), every attempt waits the full 5 minutes and the scope is
abandoned after 3. Each scope logs one warning on its first failure and one
when abandoned; the attempts between are debug lines. Shutdown still tries
every scope once more, abandoned ones included, and reports any that do not
settle. `GET /api/system/workload` and the resource-posture route list pending
and abandoned scopes under `cleanup` (at most 256 abandoned are kept, with a
count of any dropped). Settings › Advanced › Host options lists the abandoned
ones with a restart hint even when Developer tools is off.
Attempts are counted by
`station.workload.scope_cleanup.attempts`, and the backlog is observed by
`station.workload.scope_cleanup.backlog`.

The [process fixture](../../src-server/services/infra/__tests__/workload-resources.process.test.ts)
exercises the manager from a disposable service, including real OOMs and PTY
behavior when the native dependency is available. It is not a live provider,
packaged service or cross-platform qualification receipt. Full verification and
dependency installs refuse admission inside the unisolated Station service;
run them from an external shell, a bounded workload scope or hosted CI.

The root Vite development command is local-only by default:

```bash
npm run dev:ui
# http://127.0.0.1:5173
```

It listens on IPv4 loopback, and the Tauri development shell uses that same endpoint. Direct LAN or other non-loopback exposure of the root Vite server is unsupported. Under a [managed policy](managed-policy.md#network-exposure) without `remote` clients, Vite refuses to start with a non-loopback `--host`. When developing on a remote machine, keep Vite on loopback and forward it explicitly from your local machine:

```bash
ssh -L 5173:127.0.0.1:5173 user@remote-host
```

Then open `http://127.0.0.1:5173` locally. This boundary applies only to the root Vite/Tauri development server; built Station and Tailscale deployments, the phone UI server, Android previews, and plugin development servers have separate listener policies.

## Data Directory

Station keeps shared client metadata, channel installs, caches, and runtime
homes under one `STATION_ROOT` (`~/.station` by default):

```text
~/.station/
+-- config/
|   +-- profiles.json
+-- cache/
+-- installs/
|   +-- stable/
|   +-- nightly/
+-- instances/
    +-- stable/       # runtime home: config, projects, agents, plugins, logs...
    +-- nightly/
    +-- dev/<worktree-id>/
```

Use `STATION_HOME`, `./station start --home=<dir>` (or its original alias
`--base=<dir>`), or `./station start --temp-home` to select one runtime. These
never move `$STATION_ROOT/config/profiles.json`. Deleting the selected
channel's default runtime home requires `--allow-default-home-clean` in
addition to `--force`; the shared root is not a runtime cleanup target.

### Read-only recovery planning

`./station home recovery-plan --base=<existing-home> --json` (or `--home=`)
reports a bounded observation of schema and selected Engine/Agent identity
fields. An explicit target is required; no default home is selected and no
`--temp-home`, `--confirm`, or mutation flags are accepted. This command does
not migrate, reset, back up, repair, start Station, or authorize any apply.
Normal startup still refuses unsupported home schemas.

The report contains category counts and fixed reason codes, not raw paths,
identities, config values, transcript text, or credentials. It reads selected
JSON metadata files, including `config/app.json`; arbitrary connection config
inside those files is not interpreted or printed. Credential files, app-home
payloads, SQLite stores, history, grants and plugin code are not opened. Opaque
directories count as one observed entry, not as an inventory of their contents.
Unknown entries and uninspected fields remain explicit, not implicitly safe.

Exit 2 means partial or refused inspection; exit 0 only means the selected
fields produced no finding. Neither means recovery is safe. Filesystem checks
detect observed changes and unsafe links; they are not an atomic snapshot or
protection against every non-cooperating filesystem race. PID existence is not
exact process-birth ownership. Modern leases and legacy profiles are not
inspected, and owner exclusion is always **not proven**. A future recovery
transaction must independently validate mappings, preserve original evidence,
and obtain the existing lifecycle authorities. Preserving history must never
implicitly reactivate sessions, scheduled jobs, grants, or account selection.

### Seeding a dev home from real data

An empty home is a poor test. `node scripts/seed-dev-home.mjs --target=<dir>`
builds a dev home from a read-only snapshot of your real one
(`$STATION_ROOT/instances/default`, or `--source=<home>`), then start a dev
instance on it with `--home=<dir>`. Data flows one way: no source file is
written, and SQLite stores are copied with `VACUUM INTO` from a read-only
connection, so it is safe while your Station runs. (Like any SQLite reader, that
connection can create or update a store's `-shm` index and an empty `-wal`,
which hold no data.)

It keeps Projects, Agents, layouts, Tasks, selected settings and the
conversation history in `data/orchestration.sqlite`. It is fail-closed: only
the roots, `config/` files and orchestration tables the script names are
carried, and everything else, including roots or tables added later, is
dropped or emptied. That leaves out credentials and sign-in state
(`providers.json`, `security`, `authentication`, browser profiles, app homes),
scheduled jobs and pending work (`scheduler`, `automation`, wake-ups, recovery
intents, prepared turns, outboxes, native session bindings), links to other
machines (`devices`, `environments`, `integrations`), plugin code and grants,
and telemetry queues, so the dev instance cannot resume, schedule or report
anything as you. Symbolic links are skipped. Add connections again in the dev
instance. Projects still name their real working directories, so a turn you
start there edits that checkout. `dev-home-seed.json` in the target records
what was kept and dropped; `--force` replaces only an earlier seed with no
instance record. Expect the copy to be roughly the size of your history.

## Packages

| Package | Path | Distribution | Purpose |
| --- | --- | --- | --- |
| `@kontourai/station-contracts` | `packages/contracts/` | Published (npm, Apache-2.0) | Canonical cross-package API, runtime, provider, catalog, and orchestration types |
| `@kontourai/station-sdk` | `packages/sdk/` | Published (npm, Apache-2.0) | Plugin SDK hooks, components, query domains, and client helpers |
| `@kontourai/station-shared` | `packages/shared/` | Published (npm, Apache-2.0) | Shared runtime helpers and compatibility re-exports |
| `@kontourai/station-connect` | `packages/connect/` | Private in this checkout (`private: true`) | Standalone bidirectional pairing library |
| `@kontourai/station-telemetry-broker` | `packages/telemetry-broker/` | Private optional companion; separate Node bundle | Durable product receiver and isolated private usage storage; Core owns person/source authority, not the receiver |
| `@kontourai/monument` | `packages/monument/` | Tier 1 package (ADR 0005), `private: true` until a qualified functional release (see its README); imports nothing of Station's | Engine-neutral durability kernel: turn dedup, turn boundaries, request keys, message delivery decisions and sequencing, conformance suite. Station uses its public entry points, binds storage commands to its existing tables and supplies host admission, terminal facts, owner liveness and start/steer invocation |
| `@kontourai/agent-runtime` | `packages/agent-runtime/` | Private experimental Tier 1 boundary; source workspace exports | Model and agent-turn journals over public Monument contracts; Station adopts durable tools, approvals and recovery behind the off-by-default Crash-durable Station Agent setting. Local scripted conformance is separate from live-provider, physical-crash and package-release qualification |
| `@kontourai/station-supervisor` | `packages/supervisor/` | Private (`private: true`); self-contained `dist-server/station-supervisor.js` bundle, Node built-ins only | [Process supervisor](../design/process-supervisor.md) that holds listeners and hands them between core server generations. `station start`, and `station service run` through it, run the core server under it unless `STATION_DIRECT_LAUNCH=1`, `--watch` or `--lifecycle-journal` keeps the direct start. Its [README](../../packages/supervisor/README.md) covers status and build. The core's supervisor link imports the protocol from `@kontourai/station-supervisor/protocol` |
| `@kontourai/station-basis-pane` | `packages/basis-pane/` | Private workspace package (`private: true`); consumed from TypeScript source through Station's bundler | First-party Basis Workspace Pane, answer-basis affordance and session inventory views, built on SDK and Surface view contracts. See its [README](../../packages/basis-pane/README.md) |
| `@kontourai/station-board-pane` | `packages/board-pane/` | Private workspace package (`private: true`); consumed from TypeScript source | The Console Board as an in-process Workspace Pane over published contracts. See its [README](../../packages/board-pane/README.md) |
| `@kontourai/station-cli` | `packages/cli/` | Published (npm, Apache-2.0) | Client CLI package; checkout-only host commands remain behind `./station` |

The contracts, SDK, and shared packages ship raw TypeScript source, so their
consumers need a bundler or a TS-aware loader; each README documents that
constraint. Monument publishes compiled `dist/` (build it with
`npm run build:monument`, smoke the packed tarball with `npm run monument-pack:smoke`),
and its README says why only pnpm packs it correctly. The CLI ships a bundled executable. Connect is marked `private: true` in this checkout; that does not imply it was
never published historically. The repo-root `./station` launcher
remains the checkout entry point for host and contributor commands.

For the experimental model runtime, use `npm run build:agent-runtime` and
`npm run typecheck:agent-runtime`. Its workspace exports currently resolve
TypeScript source. Those scoped checks do not qualify a packed plain-Node
consumer, a registry release or Station runtime adoption. See its
[README](../../packages/agent-runtime/README.md) for supported modes and limits.

New cross-package types should live in the owning `@kontourai/station-contracts/*` module. Keep compatibility re-exports in `shared` only when needed for older callers.

Root `npm run dependencies:ci` also provisions development examples that depend on Station
workspace packages. Those examples are declared in the root `workspaces` list
and `pnpm-workspace.yaml`, so the managed pnpm install links workspace dependencies locally — which is required for private
workspace packages that cannot be resolved from the registry, and keeps the
published ones pinned to the in-repo source rather than the last release. Add a
new example there when its tests are part of the root verification corpus and
it owns dependencies that the root install must provide. Root-managed examples
use the repository's `pnpm-lock.yaml`; do not add a second lock inside the
example.

### Verified CI package-manager bootstrap

CI, Windows PR verification, iOS verification, and the paired PR/Nightly
Gallery workflows use the immutable `setup-verified-pnpm` action. It installs
exactly `pnpm@11.25.0` from the JavaScript package, after checking npm's
ECDSA registry signature against a reviewed fixed public key and checking the
archive against a pinned SHA-512 integrity value. Identity, version, origin,
signature, archive or extraction failures stop setup; there is no mirror or
unsigned fallback. Trust-root and package-version changes require source review.

The action installs Node through the pinned Node setup action, preserves the
existing `.cjs` package-manager discovery path on Windows, and runs no dependency
lifecycle scripts. `npm run dependencies:ci` remains the reviewed install owner.
The JavaScript artifact avoids the native platform-package metadata endpoints;
this does not establish the cause or availability of those network paths.
Release packaging retains its separately owned bootstrap until migrated.

### Dependency install deadline

The dependency bootstrap gives the inert pnpm install step a finite
deadline — twenty minutes on Windows, ten minutes elsewhere — so a wedged
install fails instead of hanging forever. That default is not a claim about the
slowest supported machine. A historical cold 1552-package install on an ARM64 handset took about eleven
minutes and exceeded its then-fixed bound. That observation, including the
reported `npm error signal SIGTERM`, is retained as sizing rationale; it is
not a current pnpm install benchmark.

Raise it on a host that is slow rather than stuck:

```bash
STATION_DEPENDENCY_INSTALL_TIMEOUT_MS=1800000 npm run dependencies:ci
```

The value is whole milliseconds and must be positive; a malformed value fails
loudly rather than silently restoring the default. Lifecycle hooks keep their
separate two-minute bound — the earlier `node-pty` compile measurement was about 27 seconds on that
handset. Re-measure the current graph and host rather than treating it as a
present build-time guarantee.

An interrupted install retains `.station-dependency-install` with its receipt
and any incomplete `node_modules` tree. A retry refuses while that guard
exists. Recover the checkout only when you control it and have confirmed that
the installer and its child processes stopped. Preserve any incomplete tree
in an owned inspection directory while the guard still holds. Move the
failed guard to the same directory last, then run `npm run dependencies:ci`
to install and verify a fresh tree. Use a fresh sibling checkout when the
original install's state is uncertain.


## Project Structure

See [Repository layout](repository-layout.md) for directory ownership, naming,
generated files, and where to put a new module or document.

```text
src-server/       Node backend, Hono routes, services, runtime adapters
src-ui/           React frontend
src-desktop/      Tauri desktop shell
packages/         Contracts, SDK, connect package, shared helpers, CLI
examples/         Plugin and provider examples
docs/             Strategy, guides, reference, design docs, Pages source
tests/            Playwright E2E specs and manifest
deployment/       Self-hosted broker and telemetry/monitoring Compose profiles
```

## CLI Reference

Common commands:

```bash
./station start
./station stop
./station doctor
./station upgrade
./station config get <key>
./station config set <key> <value>
./station agents <action>
./station projects <action>
./station skills <action>
./station connections <action>
./station registry <catalog> <action>
./station acp <action>
```

See [../reference/cli.md](../reference/cli.md) for the complete command reference.

### CLI and Station Control parity

People and scripts use the `station` CLI; agents use Station Control tools.
`scripts/cli-mcp-parity.json` classifies every tool in the authority table
(`src-server/tools/station-control-policy.ts`) and every CLI action in
`packages/cli/src/help.ts` as one of:

- a counterpart: `"cli": ["<verb> <action>"]` on a tool, or `"tools": [...]` on a CLI action, naming entries that exist;
- `"exempt"`: a category from `EXEMPT_CATEGORIES` in `scripts/cli-mcp-parity.mjs`, plus a one-line `"reason"`;
- `"missing"`: the number of the issue tracking the gap.

The `app` section records capabilities only the web app offers, keyed by
name with their `"route"`; one is covered only when it has both a CLI and a
tool counterpart. Keep section keys sorted.

`npm run cli-mcp:parity:check` runs in `ci:fast` and `docs:truth:gate`. It
fails on an unclassified or stale entry, a counterpart that does not exist, a
`missing` entry without an issue number, and a tool or CLI action newly
classified `missing` relative to the merge base with `origin/main`. That
ratchet is keyed by name, so the missing set can only shrink. When you build a
counterpart, change its entry from `missing` to the counterpart. The `app`
section is outside the ratchet, so recording a newly found gap there passes.
The check does not confirm that an `app` route exists, or that two
counterparts reach the same server route.

## New user-facing capabilities

Put a new capability behind a Station-wide Feature Preview, off by default,
only when it is not yet hardened and its off state protects the operator: it
spends credits, sends data off the Station, runs in the background, or writes
something hard to undo. Otherwise finish it before it lands, ship it without a
switch, or make a lasting choice a setting. At most 15 previews may be offered;
above that, a change that adds one retires another
([preview budget](feature-previews.md#preview-budget)). Follow
[Ship a feature preview](feature-previews.md) for scope, runtime binding,
entry-point gating, refusal behavior, tests, user documentation, and promotion. Device developer previews serve local developer
UI experiments and do not gate shared server behavior.

## Plugin Development

Use the [plugin guide](plugins.md) for scaffold templates, package formats,
build, preview and installation. The scaffold's `npm run build` calls the
public `@kontourai/station-shared/build` helper; it is distinct from rebuilding
Station's application bundles. A build does not install or grant the plugin.
Preview effects and approve the current installation before expecting runtime
contributions to become active.

Inside this checkout, use the managed root dependency lifecycle and declared
workspace packages. Do not use `npm link` or raw installs to replace pinned
SDK/CLI dependencies; a global link hides which checkout supplies the running
code. A standalone plugin outside this repository follows its own package and
lockfile contract. For SDK development, use the existing workspace build and
its consumer tests, then restart any consumer whose bundle must be rebuilt.
Do not assume a rebuilt SDK silently refreshes an already loaded plugin.

For an npm-owned standalone plugin outside this repository and its managed
workspaces, the plugin's own workflow can be:

```bash
cd my-plugin
npm install
npm run build
```

That example is not a root-checkout install command or a way to replace
Station's pinned workspace dependencies.

## Commit Messages

The required `PR title policy` commit status applies the same grammar to live
squash titles using trusted workflow code. It validates all open main-target
PRs sharing a head, so correcting one cannot hide another invalid title.
On open PRs, title and body edits rerun only that check. Edits after closure
leave the title status unchanged. A title correction cannot clear a source-check
failure.

Commit subjects follow the Conventional Commits grammar enforced by the
repository hooks:

```text
type(scope)?: subject
```

- **Types** (the whole vocabulary): `build`, `chore`, `ci`, `docs`, `feat`,
  `fix`, `perf`, `refactor`, `style`, `test`.
- **Scope** is optional, lowercase (hyphens allowed), and may be a comma
  list: `fix(ui,test): …`. There is no approved-scope list; name the area
  the change touches.
- `!` before the colon marks a breaking change: `feat(plugins)!: …`.
- One space after the colon, non-empty subject. No length cap — the repo's
  history runs p99=153 characters, and subjects routinely carry issue
  references.

**Exempt** (no format required): merge commits — capital-M `Merge …`
(git/GitHub generated) and this repo's hand-written lowercase `merge …`
subjects (`merge main`, `merge origin/main …`, `merge: …`) — plus
`Revert "…"` subjects and `fixup!` / `squash!` autosquash markers. Changesets
release commits already conform (`chore: version packages`).

Enforcement is **forward-only** — new commits, never history:

- `.githooks/commit-msg` refuses a non-conforming subject at `git commit`
  time with a message that teaches the format. Git has a technical bypass,
  but it is not the normal repair path or permission to bypass repository
  verification.
- `.githooks/pre-push` validates exactly the commits a push introduces (the
  push range), quoting each offending subject.

Both ride the repo's single hook mechanism (`npm run dependencies:ci` or
`npm run hooks:install` arms `.githooks/` via `core.hooksPath`). The
vocabulary constant and validator live in
`scripts/commit-message-gate.mjs`; its tests include corpus checks that the
last 100 non-merge `origin/main` subjects still pass and that every merge
subject in the last 3000 commits is exempt or conforming, so a vocabulary
that stops fitting the repo fails a gate rather than its contributors.

## Landing a pull request

`main` is governed by the **main requires green checks** ruleset, which
includes a merge queue. The ruleset is the authority for required checks,
batching, and merge method; read it rather than copying its values into
prose that drifts:

```bash
gh api repos/kontourai/station/rules/branches/main
```

- Check open PRs for overlapping files and fixes before starting another lane.
  Batch related changes that share one review and rollback. Keep unrelated work
  independent so a single failure does not hold the rest.
- **Iterate as a draft; mark it ready once, to land.** While a PR is a draft,
  and for the automation app's `changeset-release/main` PR, the heavy platform
  jobs (`build-ios-verification`, `Windows PR portable floor`, and the Gallery
  capture) skip on PR events and report `skipped`. Open the PR as a draft
  (`gh pr create --draft`) and run
  `gh pr ready <n> --repo kontourai/station` when you intend to land it.
  With `STATION_PR_HEAVY_CHECKS=when-armed`, ready same-repository PRs
  wait for arming or `full-checks` before spending CI or platform runners.
  GitHub accepts skipped checks, so the source policy holds the head until
  the slim Linux inner loop passes and both Windows and iOS either succeed
  or explicitly confirm no Windows-specific / native inputs changed. In
  every-push mode, let the ready checks appear before arming.
  The merge queue and coalesced `main` pushes run the Windows floor, and the
  iOS build when native inputs changed; the Gallery capture runs on armed or
  `full-checks` ready PRs only. Pre-landing Windows and iOS builds cover
  Windows-specific and native inputs only (unless `full-checks` is set);
  ordinary changes get their post-merge Windows and iOS verification on the
  coalesced `main` push, and a red one opens a `Main pipeline red` tracker.
- **`Landing proof` is the evidence for landing without the merge queue.**
  The trusted publisher sets this status next to `Source verification policy`.
  It turns green only when one run on the exact head ran the slim PR inner
  loop (and any outer-loop checks that were triggered, such as under
  `full-checks`), and Windows and iOS either passed or confirmed no
  platform-specific inputs changed on that head. GitHub counts a skipped
  required check as passed, so the ruleset must require this name before the
  queue goes.
  See [landing without the merge queue](testing.md#landing-without-the-merge-queue).
- **A fork's change lands through a reviewed maintainer branch.** A fork's own
  run cannot produce the landing proof. After reviewing the exact fork commit,
  a maintainer fetches `refs/pull/<n>/head`, pushes that same commit to a branch
  of this repository, and opens a pull request that names the original. The
  commits and their authors stay as they are; add a `Co-authored-by` line if
  the maintainer has to change something. All checks run there. Nothing copies
  fork code automatically, and no secret reaches it before the review.
- **Check the two common queue failures before arming.** For changes that
  can reach Home, inspect [first-paint feedback](#cold-home-first-paint) on
  the current head. For overlapping work, fetch main and run
  `git merge-tree --write-tree --name-only origin/main HEAD` from a clean
  worktree. A conflict needs a merge of main and focused verification of
  the resolution. Do not refresh a clean branch just because main moved.
  Coordinate edits to the same UI components and review-ledger records.
- **After a removal**, read the timeline reason and the failed candidate's
  job annotations. A group can contain earlier PRs. Attribute the first
  failing check to the composed diff before changing your branch. A stopped
  shard, missing receipt or failed aggregate can be a consequence. For a
  conflict, check the current main again before resolving it. For a failed
  test, reproduce the named case with the relevant changes together.
  Do not re-arm an unchanged failing candidate on speculation.
- **Move CI back to GitHub if a paid provider's runners fail.** Set one
  repository variable; see [choosing who runs CI](private-runner-partition.md#choosing-who-runs-ci).
- **Repair main when the queue cannot.** Merges go through the queue for
  everyone, admins included. If main is broken in a way no queued PR can pass, an
  owner can add the admin role to the bypass list of the `main requires green
  checks` ruleset, merge the repair after running its checks, then remove the
  bypass at once.
- **Check the iOS attempts before requeuing.** A merge group can ask
  GitHub for a Mac up to three times within the same run. It asks again
  only if the previous job was cancelled without a runner or any steps.
  A build that starts gets one attempt. Three missed allocations fail
  `build-ios-verification` and leave the PR out of the queue.
- **For older workflow runs**, when GitHub removes a PR
  because the required `build-ios-verification` job could not acquire a hosted
  macOS runner, landing automation can return the same human-enqueued head to
  the queue. It checks the job record and GitHub's acquisition annotation.
  An actual failure in another check blocks retry. A required check that is still
  running, that GitHub has not created yet, or that was cancelled at or after the
  removal can run on the next candidate.
  App-armed (`station-autoland`) PRs receive no automatic iOS retries.
  The dequeue report records each automatic attempt, up to two per head.
  Convert the PR to draft to opt out. If another candidate is still classifying
  its iOS changes, automation checks again after 30, 60 and 90 seconds.
  The two eligibility checks share this three-minute limit. If the other
  iOS build is still active, its classification is unresolved, or the app already
  has a queue entry, the retry waits for up to
  [two hours](mobile-release.md#pre-release-ci-verification-unsigned-debug-only--not-this-docs-flow).
  Read the report before requeuing manually.
- **Push once per fix round.** Every push restarts the PR's checks and
  cancels the run in progress. On 2026-11-16 one branch pushed 8 heads a
  median of about 9 minutes apart: a newer push cancelled all eight of its
  `PR: CI` runs, and the branch's workflows used 607 runner-minutes in
  total.
- **Arm auto-merge; do not merge by hand.**
  `gh pr merge <n> --repo kontourai/station --auto`. Auto-merge is opt-in per
  PR: a green PR that nobody armed sits forever, which is the usual reason a
  ready PR has not landed.
- **With `STATION_PR_HEAVY_CHECKS=when-armed`, arming starts the heavy
  checks.** An unarmed push without `full-checks` is zero-compute (only
  lightweight PR admission, PR title policy, and Secret Scan run), and
  `Source verification policy` stays pending with "heavy checks run once
  armed" until the run that arming starts (`PR armed`) passes on that head;
  a push to an armed PR runs the slim PR inner loop. Arm at your final push
  as before. For a full outer-loop run before arming, add the `full-checks`
  label and push or use **Re-run all jobs** on CI and the platform workflows.
  Retrying only failed jobs repeats the earlier CI admission decision.
  Unset or `every-push` (the default), every push runs the PR inner loop. See
  [heavy checks when armed](testing.md#heavy-checks-when-armed).
- **Pass no merge-method flag.** The `merge_queue` rule's `merge_method` owns
  the strategy, and `gh pr merge --squash` is refused with `The merge strategy
  for main is set by the merge queue`. The `pull_request` rule's
  `allowed_merge_methods` list does not grant permission to pass a flag.
- **Read the queue, not the exit text.** A refused method flag prints a `!`
  line that looks like a failure while the PR is queued anyway, and a second
  attempt then reports `already queued to merge`. `autoMergeRequest` is `null`
  for an entry already in the queue. The merge queue has no REST endpoint, so
  confirm once with this GraphQL query:

  ```bash
  gh api graphql -f query='{ repository(owner:"kontourai", name:"station") {
    mergeQueue { entries(first:20) { nodes {
      position state pullRequest { number } } } } } }'
  ```

  Never poll the queue; a red or conflicted dequeue shows only on the PR
  itself. A red entry is removed and the entries behind it rebuild.
- **Check source-size messages in the Windows portable floor.** The static
  ratchets step reports growth for the merged candidate. See the
  [source size ratchet](testing.md#source-size-ratchet) for rollout and fixes.
- **Done means `MERGED`.** Arming and queueing are not completion: work that
  opens a pull request is done only when that PR's state reads `MERGED`
  (`gh pr view <n> --repo kontourai/station --json state`). Watch it with the
  host's pull-request tooling, such as a PR subscription or notification,
  rather than a polling loop over the PR or the queue. A host without PR
  tooling reports the PR as armed, with its link, and stops there instead of
  reporting done. If it is dequeued,
  conflicted, or otherwise cannot merge, report exactly what blocks it instead
  of reporting done.
- **Branches need not be up to date** (`strict_required_status_checks_policy`
  is `false`), but two independently green PRs can still break `main` in
  combination. `.github/workflows/main-health.yml` files a P1 when that
  happens.
- **Keep authorship real.** The ruleset sets
  `require_extra_approval_for_unattributed_changes`, so a commit GitHub cannot
  attribute needs an extra approval. Credit delegates with a `Co-authored-by:`
  trailer.
- **Do not arm another lane's in-flight PR.** Coordinate with the owning
  session first; green checks do not make its merge yours.

## Review a change with the Open Factory example

Station's [factory.yaml](../../factory.yaml) and
[foreman](../../workers/foreman/worker.md) describe a change review in
[Open Factory Spec 0.2.0](https://github.com/warpdotdev/open-factory-spec/blob/b1eb020dfc8de1c475c6bfdc8d2a9b6274370785/SPEC.md).
After `npm run dependencies:ci`, try the last commit locally.

```bash
node scripts/open-factory-review.mjs check
node scripts/open-factory-review.mjs review --base HEAD~1
```

The [walkthrough](../../scripts/open-factory-review.mjs) prints the scope
and inspection prompts, lists committed paths that changed since the merge
base, and pauses at `maintainer_decision` with exit status 2. It shows a
digest of the diff. Inspect the diff yourself with `git diff HEAD~1...HEAD`.
For a branch review, use `--base origin/main` instead. Add
`--evidence path/to/test.log` for each file you want included in the digest.

To try the report stage, repeat the review command with
`--review-digest <printed-digest>` and one of the following options.

- `--decision approve`
- `--decision revise --notes "Add a test for a missing file"`
- `--decision cancel`

The command reports the supplied choice and exits 0 for all three outcomes.
An invalid definition, unreadable input, ambiguous choice or stale digest
exits 1. The digest binds the current definition, both commits, the diff and
each evidence file. Uncommitted code changes are outside the diff.

This optional example checks the [pinned schemas](../../schemas/open-factory/0.2.0/UPSTREAM.md)
and the specific Station workflow. It requires one inline foreman, the
scope → inspect → report path, an empty network policy and one unconditional
gate. The `x-station` extension defines the accepted replies. Other workflow
shapes, worker overrides, hooks and additional factory resources are unsupported.

The walkthrough runs no agents, authenticates no one and grants no access.
Treat its output as an exercise. [AGENTS.md](../../AGENTS.md) still governs
contributors, Flow evaluates evidence, and [GitHub checks and
reviews](#landing-a-pull-request) still govern merging.

## Conversation database retention

Conversation retention (the `conversationRetention` setting) joins the
runtime's activity checks with durable
ownership, request, and turn facts in
[`EventStore`](../../src-server/services/orchestration/event-store.ts).
The hot write lock covers eligibility, archive copy, and the hot commit.
[`ConversationRetention`](../../src-server/services/orchestration/conversation-retention.ts)
commits a complete cold copy before removing the hot rows and publishing the
archive marker. A crash before that hot commit leaves the original readable.
Reopen restores the original event ids, sequences, and content in a hot
transaction. Maintenance then reclaims redundant cold copies. Routine Station
home backups require all instances to stop, so they capture both databases
together.

The preview keeps conversations that exceed the 64 MiB or 100,000-row move
budget in the hot database. Windowed usage reports and message-search
drilldowns read only hot rows. Archived conversations are missing from both
until reopened.

Retention copies `tool.progress` rows unchanged. Draft [#5156](https://github.com/kontourai/station/pull/5156)
would compact superseded `tool.progress` rows from settled calls before
archival. The two changes are compatible and can ship independently. Each
mutation takes the same SQLite writer lock. Archive restore preserves the
rows that were present when the copy committed.

The promotion checks include large-history write latency during a move,
compaction interrupted by new runtime activity, exact archive replay after
restart, and archived history in analytics and search. See the
[configuration reference](../reference/config.md#conversation-database-retention).

## Verification

Before editing, route the intended paths with `gate:for`. Use the changed
selector when choosing affected evidence, then run the smallest named proof:

```bash
npm run gate:for -- <paths...>
npm run test:changed -- --base=origin/main --explain
npm run test:focused -- <selected-test-file>
npm run typecheck:<affected-lane>
npm exec -- biome check <affected-paths>
```

The changed selector prints a bounded summary of selected targets and lanes;
the complete explanation is retained in
`.kontourai/test-impact/changed-selection.json`. It is diagnostic: with
`--explain`, exit 0 only means the explanation was emitted; without it, exit 0 is a completed focused result.
Exit 3 is provisional/deferred and names the broader lane to run next. Its
receipt does not certify completion. Do not repeatedly launch `npm test`,
`test:full`, `verify:static`, `verify:local`, or full E2E while editing; those
host-coordinated lanes consume shared CPU and mutable-output leases.

`test:focused`, `test:changed`, `typecheck`, the code-health gate
(`node scripts/code-health-gate.mjs`) and the fallow audits wait for one
[host heavy-check slot](testing.md#host-heavy-check-slots) shared by every
worktree, so concurrent runs from several agents serialize instead of sharing
one memory limit. Let them wait rather than working around the queue.

To check a branch's committed changes with Veritas readiness, go through
Station's wrapper:

```bash
node scripts/run-veritas-readiness.mjs --changed-from origin/main --changed-to HEAD
```

Veritas uses the two-point range `A..B` for `--changed-from A --changed-to B`.
If `origin/main` advances beyond the branch's base, that range can include
changes from newer `main` that the branch never made. The wrapper uses the
merge base when the two refs have diverged and passes an ancestor such as an
explicit base SHA through unchanged. When invoking Veritas directly, pass
`--changed-from "$(git merge-base origin/main HEAD)"`.

Veritas 1.12.4 handles deleted paths during readiness even when a directory
replaces a deleted file or a file replaces the parent directory of a deleted
child. Readiness keeps those deletions in scope for boundary checks and
continues scanning new or modified files for content rules.

`npm run ci:fast` runs the state-primitives ratchet first, then affected
tests against `STATION_CI_FAST_BASE`, then fixed runtime, lockfile, workflow,
evidence-check registration, generated-output, documentation,
verification-policy, lint, governance and typecheck invariants. It is not
the full static/build chain or full Vitest corpus.
Hosted CI splits that work: `fast-checks-plan` selects once, zero to six
planned `fast-checks-shard` jobs (up to sixteen on `full-checks`, `merge_group`,
`push`, and `workflow_dispatch`) run the affected tests with Chromium installed
only on slices that use Playwright, and `fast-checks-statics` runs the fixed
invariants and workspace smoke without Chromium. Separate `fast-checks-journeys`
runs [browser smoke](../testing/browser-smoke.md) and enforces the entry CSS
budget on `merge_group`, `push: main`, `workflow_dispatch`, and `full-checks` PR
runs.
The `fast-checks` result combines job outcomes with exact-plan shard receipts;
the required `Source verification policy` context reconciles it (the
[ruleset](#landing-a-pull-request) lists required contexts). A failing shard also annotates each failed test and uploads its
redacted Vitest JSON report. After its summary line the shard log lists each
failed test as `file > name`, then failed suites and infrastructure errors,
because a job log shows an annotation's message but not its file or title. Local `ci:fast` remains unsharded; see the
[testing guide](testing.md#what-counts-as-tested) for evidence interpretation.
Ordinary pull requests use focused local evidence, normal push hooks, and required hosted checks.
Follow the [local feedback rule](testing.md#what-counts-as-tested).
GitHub's merge queue verifies the synthesized latest-main candidate.
Do not run `npm run full:regression`
locally merely because `main` moved.

### Cold Home first paint

For a same-repository UI build change carrying `full-checks` (or in the merge
queue and on coalesced `push: main`), check the **UI entry bundle delta
(report only)** summary in `PR: CI`. It also runs the cold Home probe on
two builds, the PR's head and its merge base with `main`. Both are fixed
commits, so the answer stays true while `main` moves. Growth that only the
combination with other landings causes shows in the merge queue and on
[main](testing.md#landing-without-the-merge-queue). Look for the
request and normalized byte deltas, including growth outside the entry chunk.
For a failure, inspect the per-asset changes in the log. Defer unnecessary
startup imports or use the approval path below for intentional growth.
The entry bundle report stays advisory. A confirmed cold Home regression
fails the PR's `fast-checks` aggregate unless the exact head has owner approval.
A missing or failed measurement gives no evidence: the queue decides, and
`Landing proof` stays pending. Leave headroom on both budgets where possible. Chunk boundaries
and compressed sizes can shift as other work lands or joins the group.

The `Cold Home first paint` check in `PR: CI` builds the merge group's exact
base and composed candidate. Before the Home composer paints, the candidate may
start no extra JavaScript request. It may add up to 1,024 normalized encoded
JavaScript bytes while the total stays within 780,000; above that total it may
add none. The probe runs seven cold Chromium pairs
with throttled network and CPU. For each asset and repeat request, including
modulepreloads and prefetches, the probe compares how often it starts before
the marker on each side. Two to five early starts on either side make the
request ambiguous and exclude its cost from both totals. Six or seven early
starts count when the other side has at most one early start. If both sides
have six or seven, their normalized byte sizes still count. Vite content
hashes are normalized before measuring full Brotli-11 body sizes. The report
lists each ambiguous request with both counts and warns when it was never
early on the base. It also includes raw transfer sizes and composer paint
time for each sample. [#6061](https://github.com/kontourai/station/issues/6061)

The marker is the second consecutive animation frame in which the Home
composer is visible within the viewport and the startup frame is absent.
The probe serves production assets on an OS-assigned loopback port with
fixture API responses. Browser cache and service workers are disabled.

To reproduce, run the following in both the base and candidate worktrees:

```bash
npm run dependencies:ci
STATION_BUILD_UI_DIR=dist-ui-first-paint npm run build:ui
```

Then run the same probe from the candidate worktree:

```bash
npm run install:playwright:ci
npm run ui:first-paint -- <base-worktree>/dist-ui-first-paint dist-ui-first-paint [report.json]
```

#### What every page loads

[vite-start-packs.ts](../../scripts/vite-start-packs.ts) decides which built file
holds which module. Everything that every page needs goes into the page's first
script, `main`, and packs in the order they are needed: `start-guard`,
`start-connect`, `start-shell` (Home and the sidebar), `start-chat` and
`start-rest`. The event stream and outbound queue can start immediately.
Focus reporting and speech services share `start-after`, which Home requests
after the first view or sooner if someone interacts with the page.

Left to itself the bundler gave each shared module a file of its own, and Home
asked for 198 scripts before it could paint. Everything else goes with exactly
the late parts that need it, so a page never loads a file it has no use for.

- **A part that no page goes without** belongs in `START_PACKS`, in the pack for
  the moment it is needed. A part that only some pages use does not: there it
  would cost every other page its bytes.
- **Safe mode stands apart.** `start-guard` holds the check of Home and Chat and
  the Safe mode page, and may import nothing from a pack after it: code that
  fails in one of those files must not take the way out along.
- **Pages outside the workspace** (signing in, a shared answer, a guest's Tasks)
  load none of this. What a start has in common with them is in `start-entry` and
  `start-guest`. The build finds these pages by their folders, `views/account` and
  `views/share`, and stops if one brings Home or Chat along.
- **A listed part stays in its own pack.** The build stops when something before it
  imports it as well, because then its faults would break there.
- **The build stops** then, and when a listed part is no longer loaded with
  `import()`, when a start part brings highlighting, Markdown, the terminal,
  documents or graphs along (`NEVER_AT_THE_START`), or when two files import each other. Such
  a circle can run code in the wrong order and leave the page white.
- **Do not load an index late.** `await import('@kontourai/station-sdk')` brings
  every name the package passes on. Import the name normally when it is in the
  first script anyway, or load the module that declares it.

If a feature needs more JavaScript before Home paints, explain the increase
in its PR and get the owner's approval. A designated maintainer applies
`first-paint-approved`, and a designated maintainer submits an approving
review on the current PR head. GitHub refuses an author's own approving
review, so a designated maintainer may instead comment
`first-paint-approved <full head SHA>` on the PR; that comment approves only
the head it names. The single-PR queue check verifies that head
against GitHub's queue entry and checks the latest review state per reviewer.
If approval arrived after a failed PR check, rerun the complete PR CI run
once so its trusted admission job can read the updated review and label.
A new head needs a fresh approval. The queue check records the increase and
approval together. Set the designated GitHub logins in the repository
variable `STATION_FIRST_PAINT_APPROVERS`.

For the initial hosted qualification, dispatch
`Cold Home first-paint A/A` with a full main SHA. One dispatch starts ten
independent comparisons that build that commit twice. Review ten passing jobs
and their sample artifacts before requiring `Cold Home first paint`. GitHub
enables the dispatch once the workflow exists on the default branch.

The web build prints normalized and raw gzip entry sizes. The 450,000-byte
normalized JS figure is a reporting reference. The build still checks the
entry asset graph, dependency provenance and entry CSS ceiling. The PR entry
bundle delta remains available for attribution.

### Local and hosted evidence

Prefer live acceptance before arming auto-merge for a change to a user journey
or integration when the affected runtime is available. Exercise a representative
changed path on the candidate revision with the actual app, engine, service,
or device. Use an isolated Station instance for local acceptance. Record the
revision, environment, path, and observed result in the PR. If access,
credentials, a device, or a reproducible provider condition is unavailable,
state which live case remains open and what the available checks exercised.
Keep the normal required checks and merge queue.

The reusable hosted workflow `.github/workflows/full-regression.yml` qualifies
one exact source SHA through every canonical phase and the Android viewport suite.
`Main: Qualification` runs after main pushes (one admitted push and one
replaceable pending push; a push that changes only the deploy ledger starts no
run), every six hours or manually. Scheduled/manual
requests retain distinct admission groups and cannot be displaced by a push. Push runs qualify
source only; scheduled/manual success then runs all five packaging/platform
validation families. Replaced pending revisions have no qualification claim. Optional
PR delivery families run in sequence after core fast checks, selected by a
trusted base-owned diff planner; required integration contexts stay unchanged.
Scheduled main qualification and tagged Stable RC/final releases require full qualification with bounded exact-source reuse; a scheduled run does not repeat a corpus that already failed tests on the same source within 24 hours (see [releasing](releasing.md)).

Nightly runs independently: an hourly eligibility decision enforces a six-hour
default publication minimum before source tests or builds. Eligible sources
must pass exact-SHA lint, all typecheck lanes, native boundary checks and real
browser smoke, followed by signed artifact and provider gates. That usability
gate does not emit a full qualification receipt. Manual Nightly recovery retains
the same gates. The hourly health watchdog reports stale qualification and
failed publication separately. See [the release process](releasing.md).
A manual `workflow_dispatch` of `PR: CI` remains the explicit diagnostic escape hatch.
Escalate to public native or full E2E lanes only when selector/policy output
names them or the final risk surface requires them.

Keep hosted source qualification and local verification receipts separate in
delivery evidence. Attach the hosted exact-SHA JSON and producer run, retaining
any original reused-run binding. The hosted `station.source-qualification`
schema is not a local version-3 verification receipt; consumer compatibility,
including Builder admission, must be verified through that consumer rather
than inferred from the attachment. Focused test commands remain diagnostics.
See [receipt boundaries](../reference/verification-receipts.md#hosted-source-qualification).

Useful focused commands:

```bash
npm run build:sdk
npm run build:connect
npm run basis:mcp:generate   # git-ignored Basis MCP app bundles; dependencies:ci and station build also run it
npm run build:server
npm run build:ui
npm run test:connected-agents
npm run test:e2e:product -- --spec=tests/<owned-product-spec>.spec.ts
```

Every Playwright spec must be assigned to exactly one bucket in `tests/e2e-manifest.mjs`.

Dependency updates retain lock and compatibility checks. Feature PRs, merge
queues and Nightly builds do not run advisory audits; the central scheduled
scan tracks disclosures, and RC/final publication enforces a fresh
exact-source floor. See [Dependency security](dependency-security.md) for graph
views, accountable ownership, trusted release policy and exception contracts.

Pushes that touch orchestration transfer inputs run the transfer gate from
`.githooks/pre-push`. It reads its baseline from
`STATION_TRANSFER_BASELINE_ROOT` and its capture liveness bound from
`STATION_TRANSFER_CAPTURE_TIMEOUT_MS`; see
[Pre-push orchestration transfer gate](testing.md#pre-push-orchestration-transfer-gate)
for baseline preparation and the slow-hardware override. Do not `--no-verify`
past it: no required CI check re-runs it.

Git holds its connection to the remote open while the hook runs. When the
hook's checks wait several minutes for a heavy-check slot, GitHub can close an
SSH connection before git sends anything, and the push fails after every check
passed. Push again without changing anything: the hook recorded the pass for
those exact refs and that clean checkout, and does not repeat the checks. See
[the recorded pass](testing.md#pre-push-orchestration-transfer-gate) for what
invalidates the record and how to avoid the wait.

## Observability

Every runtime feature should include OpenTelemetry instrumentation unless the plan explicitly explains why telemetry is not applicable. Add instruments in `src-server/telemetry/metrics.ts` using the existing `station.<domain>.<metric>` naming pattern.

Choose bounded, privacy-reviewed attributes such as provider, operation or
outcome; do not emit credentials, arbitrary paths or unbounded identifiers.
Instrumentation is observation, not a durable product receipt or proof of
collector delivery. [Monitoring](monitoring.md) owns the current export limits.

### Transcript layout tracing

When a conversation's transcript gains space below or above its rows while it
loads, or a reader loses their place, the opt-in transcript layout tracer
records what moved and why. It is off by default. While it is off, each
loading phase mark returns after two flag checks, and no observer attaches.
The observers ship in the lazily loaded transcript chunk, not the entry
bundle. The [entry module](../../src-ui/src/components/chat/transcriptLayoutTrace.ts)
decides whether tracing is on, and the [tracer](../../src-ui/src/components/chat/transcriptLayoutTracer.ts)
attaches to the transcript scroller when the list mounts.

Turn it on for one browser profile, then reload:

```js
localStorage.debug = 'app:transcript-layout'; // also prints each record
location.reload();
```

Only that explicit namespace turns it on. The implicit `app:*` logging of a
development build ([logger](../../src-ui/src/utils/logger.ts)) and the
Developer tools setting do not.

In the page console:

```js
__stationTranscriptTrace.dump();     // { capacity, total, dropped, records }
__stationTranscriptTrace.clear();
__stationTranscriptTrace.overlay(true); // live numbers in a corner; persists
                                        // (removed when the tracer detaches)
copy(JSON.stringify(__stationTranscriptTrace.dump())); // DevTools only
```

Every record carries the scroller's `scrollTop`, `scrollHeight`,
`clientHeight`, `distanceFromBottom` and whether the reader is scrolled up.
Its `kind` says what happened:

| Kind | Meaning |
| --- | --- |
| `resize` | A row (`row:<role>#<hash>`), the virtualizer spacer (`#virtualized-transcript-spacer`), the history controls, the scroller, or a sibling such as a loading skeleton changed height (`from` and `to`). |
| `scroll` | A scroll event, labelled `programmatic` when it lands on the transcript list's own last write, otherwise `reader`. The virtualizer's own scroll writes are not noted, so they read as `reader`. |
| `layout-shift` | A Chromium layout-shift entry and the rows or elements it names as sources. A chat switch does not record the browser's buffered entries twice. |
| `rows`, `sibling` | Rows mounted or removed in the transcript, and elements added beside it in the chat body. |
| `phase` | A named step: `pin-layout`, `pin-raf`, `content-repin`, `settled-repin`, `content-reanchor`, `clamp-repin`, `older-request`, `older-commit`, `scroll-to-bottom-*`, `turn-jump`, `virtualizer-*`, `dock-loading`, `lazy-chunk-resolved`, `markdown-renderer-resolved`, and `highlight-applied`. |

Records name elements without user content. A row appears as its role and a
one-way hash of its key, because a row key can embed message text. Other
elements appear by test id, or by tag, classes and ARIA role; accessible
labels, which can carry file names, are never read.

The buffer keeps the newest 2,000 records; `dropped` counts every record it
let go. Phase marks raised before the tracer attached (the dock's loading
phases) are replayed when it attaches, at most 200 of them; a
`pending-marks-dropped` phase counts any beyond that. A replayed mark has
`replayed: true`: its `t` is when it was raised, but its geometry was read at
attach. A production build minifies the loader name that `lazy-chunk-resolved`
reports. Layout-shift entries exist only in Chromium-based browsers.

To look at a phone layout against a running Station:

- **Desktop Chrome:** open the web UI of the Station under test, turn on
  device emulation (for example 390 x 844), and set CPU throttling to 4x or
  6x and a slow network profile in the Performance panel. The automated
  journey below uses the same 4x CPU throttle.
- **Android:** connect over USB with USB debugging on, open `chrome://inspect`
  on the desktop, and inspect the page in Chrome on the phone (or the app's
  WebView, in a build with WebView debugging enabled). Set `localStorage.debug`
  in that console, reload, and use the commands above.
- **iOS:** turn on Web Inspector on the device (Settings > Safari > Advanced),
  then use Safari's Develop menu on a Mac to inspect Safari (or the app's
  WebView, in a build that marks it inspectable).

`tests/transcript-load-stability.spec.ts` is the automated version: a
throttled 390 x 844 journey that holds the conversation-open read and the
late row chunks behind gates, samples transcript geometry every frame, and
attaches both that timeline and this tracer's dump to each test's results.
Run it with `npm run test:e2e:product -- --spec=tests/transcript-load-stability.spec.ts`.

## Docs And Pages

Public positioning belongs in `README.md` and the hand-authored Pages home.
Only Markdown listed in `docs/pages/public-docs.json` is published. Publication also follows the reader's public source/disclosure policy; tracked
bytes alone are not authority to expose arbitrary filesystem content. Source
review and Pages admission are separate decisions. Follow the
[documentation guide](documentation.md) before adding a public page.

Build the public site locally with:

```bash
npm run docs:pages:build
```

The generated `dist-pages/` directory is disposable and should not be edited by hand.

### UI component catalog

Run `npm run dev:ui -- --host 127.0.0.1 --port 4178 --strictPort` and open
`/component-catalog.html` on that development server. The catalog lists UI
source files in Station and its UI packages, including files that still
need a story or coverage through a composed example. The first stories use
the shared button, disclosure, and loading, empty, and error primitives.
The control stories also exercise action overflow, editable and disabled
switches, icon buttons, and settings provenance. Use the source filter and **Unmapped only** to check coverage.

Open **Inbox Task rows** in the catalog to compare the current row with
the proposed layout. The Inbox storyboard also has a direct entry at
`/inbox-storyboard.html`. It uses
Station’s Task row, status rendering, theme tokens, buttons, and swipe hook.
Compare the shipping row anatomy and the proposed attention actions with the
same fixtures. Toggle phone width and swipe left on a proposed row to reveal
actions. Replies, approvals, retries, acknowledgements, and snoozes use
temporary fixture state. They make no Station API requests.

When adding a story, give it a stable section ID and list the source files
it actually exercises in the catalog. For composed flows, use the same
fixtures for current and proposed views. Import the production components
and keep fixtures local. Catalog and storyboard entries run through Vite
in development and are outside the product build inputs.
