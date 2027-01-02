# CLI Reference

The Station CLI controls running Stations and supports selected local and
checkout operations. Availability depends on how it was launched.

## Local speech and media tools

### `media-tools`

`station media-tools status [--json]` prints component IDs, versions, pinned
download bytes, resolution, byte progress and failures. It performs no download.
`station media-tools download --yes [--json]` requires explicit consent before
contacting the selected Station, then starts its missing component downloads.
Both accept `--station`, or `--api-base` and the usual credential selection.
These commands require the Station operator and either the Walkthroughs or Local
speech preview, enabled in Settings → Advanced → Feature previews. A 202 response means downloading
has started; inspect `status` for readiness or failure. See
[local speech](../guides/local-speech.md) for platforms and limits.

## Invocation

There are three entry points, and they are not the same program surface.

Examples use `station` as the command name. Use `./station` in a checkout or
the full `npx @kontourai/station-cli@<version-or-published-tag>` prefix when
you have not installed a global command. The package does not add itself to
your PATH merely because an earlier `npx` command ran.

### The operator entry point: `npx @kontourai/station-cli@<version-or-published-tag>`

`@kontourai/station-cli` is published on npm. Check the live version and
available dist-tags before scripting an install:

```bash
npm view @kontourai/station-cli version dist-tags
```

Run the published stable client against a Station you did not build:

```bash
npx @kontourai/station-cli@latest --help
```

`npx` resolves and runs the selected published version per invocation. For
latency-sensitive or scripted use, an explicit global install pins one version
instead: `npm install -g
@kontourai/station-cli@<version-or-published-tag>`. Use a channel dist-tag only
after `npm view` reports it.

The Client tier and selected host-local operations are available in the packaged CLI. Local approval reads an existing owner-only Station home and verifies the loopback listener before sending authorization; it never initializes a missing home. Source-building operations remain repository-only.

### The contributor entry point: `./station`

From the repo root, use the `./station` shell script:

```bash
./station <command> [args]
```

If `node_modules` is missing, `./station` runs `npm run dependencies:ci` using
the pinned package manager, then installs the repo-local Playwright browser
bundle. It executes `scripts/station-cli.ts` through `tsx`; that wrapper loads
the CLI sources and supplies source-only server capabilities. Selected local
operations also work in the packaged client, as listed below.

`./station` admits the checkout command surface, subject to each command's
platform, configuration, and authorization requirements. This is also the
*local invocation way* when the registry isn't the point — developing the CLI
itself, or deliberately not depending on a published channel tag.

### The global dev shim: `station-dev`

A `npm run station-dev:install` script (see `scripts/station-dev.mjs`) copies a
small, dependency-free launcher onto `PATH`. Unlike `npm link`, it is not a
fixed pointer into one checkout: every invocation walks up from the current
working directory to find the enclosing Station checkout and runs *that
tree's* built bundle (`packages/cli/dist/station.mjs`, the same artifact `npx`
runs), so it behaves correctly across many worktrees on the same machine. It
refuses a missing bundle or one older than the source timestamps it inspects,
naming `npm run build:cli` as the remedy. This is an approximate mtime check,
not the content-based dist-freshness gate; preserved or skewed timestamps can
miss drift. Outside a checkout it names the `npx` form instead. A CLI killed by
a signal is reported as 128 plus the signal number (143 for `SIGTERM`), not 1.

The installer writes a regular file and never writes through a link. It
refuses a destination that is a symlink (for example one left by `npm link`),
or any existing file that is not a previously installed `station-dev`, and
names the path to remove or the `STATION_DEV_BIN` directory to use instead.

```bash
npm run station-dev:install   # once, from any Station checkout
cd ~/dev/some-other-station-worktree
station-dev agents list       # runs THAT worktree's build, not the one installed from
```

Because it runs the *bundle*, not `scripts/station-cli.ts`, `station-dev`
follows the bundle's Client and selected host-local support below. Building,
installing a backend, and other checkout-only operations still need `./station`.

### The published entry point: the bundled `station` binary

`packages/cli` builds to a single executable ESM file, `packages/cli/dist/station.mjs`, which is what the package's `bin` points at — this is what `npx`/`npm install -g` and `station-dev` all ultimately run:

```bash
npm run build:cli          # from the repo root
node packages/cli/dist/station.mjs --help
```

The bundle inlines the Station workspace packages, so it needs neither `tsx`
nor a checkout at runtime. The package declares `@napi-rs/keyring`, `koffi` and
`qrcode` dependencies; `koffi` reads the Windows registry and access lists for
`station policy show`, and enforces native Windows lifecycle state and log
privacy. It is loaded only on Windows. `esbuild` is an optional peer loaded for plugin-authoring builds;
client-only use does not require it. See the [package manifest](../../packages/cli/package.json)
and [bundle externals](../../packages/cli/bundle-externals.mjs).

The `prepack` hook builds the bundle, but this checkout's `ignore-scripts=true`
suppresses lifecycle scripts. Build explicitly with `npm run build:cli` before
packing here. The publication workflow builds explicitly too; neither an
existing `dist/` directory nor a successful package command proves freshness.

The bundle is the *published* path; `./station` is the *contributor* path. Both stay supported. There is deliberately no `npm link`-based way to develop the CLI itself: a machine-global symlink into one checkout would silently run whatever branch that tree happens to be on, with no staleness gate in front of it — `station-dev` above gives the same on-`PATH` ergonomics without either failure mode.

## Release artifact commands (contributors)

Release artifact assembly is deliberately a repository script surface, not a
runtime `station` verb. `node scripts/generate-release-sboms.mjs` writes the
four schema-v2 SBOM assets from an explicit release context plus canonical npm,
Rust, and container fragments:

```bash
node scripts/generate-release-sboms.mjs \
  --assets-dir release-assets \
  --fragments-dir release-sbom-fragments \
  --context release-context.json \
  --npm-fragment release-sbom-fragments/npm.fragment.json \
  --rust-fragment release-sbom-fragments/rust.fragment.json \
  --container-fragment release-sbom-fragments/container.fragment.json
```

It accepts only regular fragment files below `--fragments-dir`. Keep that
directory separate from the publishable `--assets-dir`, as the workflow does;
source and predicate are fixed to npm/runtime,
Rust/native, and container/image. The container fragment is derived only from
`scripts/release-container-sbom-source.mjs`: a pinned Syft CycloneDX scan of
the immutable `image@sha256:digest`, bound to the exact descriptor/source SHA
and platform envelope. The scanner source remains a scratch workflow artifact,
not a release asset. Then assemble the one inventory authority with
`node scripts/release-artifacts.mjs assemble ...`. The inventory records every
SBOM digest and `validate` recomputes every asset digest and validates all four
SBOM bindings. The Stage workflow runs this generation and validation before it
can create a draft; Publish runs the same asset/predicate validation before
provenance verification and image promotion.

### Which verbs answer from which entry point

Current command availability, with background in the [CLI product design](../design/cli-product.md):

| Tier | Verbs | Bundled `station` | `./station` |
|------|-------|-------------------|-------------|
| Client | `chat`, `agents`, `sessions`, `approvals`, `security`, `operate`, `projects`, `tasks`, `skills`, every surface verb, `registry`, `stations`, `target`, `triage`, `setup existing`/`hosted`, `config`, `checkpoints`, `export`/`import`, `plugin`, `environment access request`, `environment access devices`/`scope`/`revoke`/`remove` (explicit administration grant) | yes | yes |
| Host-local | `open`, `doctor`, `environment show`, `environment credential show`, `environment offer`, `environment access list`/`approve`/`deny`, `environment operator passkeys`, `environment people`, `environment identity`, interactive `service`, `service status`/`start`/`stop` | yes, existing local installation required for local authority | yes |
| Host mutation | `environment credential rotate`, `environment reset`, `environment peers`, service install/uninstall | repository launcher required | yes |
| Contributor | `build`, `dev`, `fresh`, `home`, `link`, `restart`, `shortcut`, `start`, `stop`, `supervisor`, `upgrade` | fails, naming `./station <command>` | yes |

A contributor-tier verb invoked from the bundle exits non-zero with the exact command to run instead — never a stack trace and never a partial run against whatever directory you were standing in:

```console
$ station start
Error: `station start` runs against a Station repository checkout, so it is not part of the published CLI.
Run it from the root of a Station checkout with the bundled launcher:
    ./station start
The published CLI drives Stations that are already running — see `station stations`, `station setup hosted`, and `--api-base`.
```

`station --help` lists the packaged service controls separately from checkout
commands. Per-command help describes the combined surface; admission remains
owned by [distribution.ts](../../packages/cli/src/distribution.ts).
`station <verb> --help` answers before that admission check.

`stop` is contributor-only. Its instance state is checkout-local, so a global
client could silently target the wrong instance; use `./station stop` from the
host checkout instead.

## Getting help

```bash
station --help                 # grouped, one line per command
station <command> --help       # actions and flags for one command
station help <command>         # the same per-command help
station --version              # CLI version and build provenance (-v, `station version`)
```

`--help`/`-h` is recognised at any depth — `station agents get my-agent --help`
prints the `agents` help rather than being read as an argument. The top-level
summary is deliberately short; per-command help carries the flag detail, and
this reference carries the prose.

Unknown commands and actions fail and point at relevant help. Flag validation
is command-specific; not every unknown or malformed flag is rejected. Use the
documented `--key=value` spelling for core commands.

```console
$ station agnts
Unknown command: agnts
Did you mean 'agents'? Run `station --help` for the command list.

$ station agents lst
Error: Unknown agents action: lst. Did you mean 'list'? Use 'list', 'get', 'create', 'update', 'delete', 'chat', 'conversations', 'messages', 'workflows'.

$ station plugin bogus
Unknown command: plugin bogus
Valid plugin actions: install, preview, list, recovery-backups, remove, info, recover, update, registry, init, create, build, dev, review, share, restore-review, experience.
Run `station --help` for the command list.
```

### `version`

Print the CLI version and build provenance.

```
station --version    # also: -v, `station version`
```

## The `station` launcher

Run the **checkout launcher** (`./station`) with no verb (optionally a project
directory) and it behaves like a launcher rather than printing usage — in an
interactive terminal:

```bash
station                 # open the Station running here
station ./my-project    # same, resolving the registry against a directory
```

What it does, in order:

1. Finds a running Station through the instance registry
   (`@kontourai/station-shared/instance-registry`) and confirms it with a
   `GET /api/system/instance` probe.
2. Mints a **one-time local UI-bootstrap token** (station#1991) and opens your
   browser at `http://<host>:<ui-port>#station-ui-bootstrap=<token>`, where
   `<host>` is the host the instance recorded at start, or `localhost` for a
   wildcard bind or an entry with no recorded host.
   The page redeems the token for a device-session cookie and strips it from
   the URL immediately — see
   [local-bootstrap-token.md](../design/local-bootstrap-token.md). The token
   never appears in any log line; only the bare address is printed.
3. If nothing is running, it offers to start one — **inline** (this terminal),
   as a background **service**, or against a throwaway **temp home**.

Flags skip the prompt and name the path directly:

| Flag | Effect when nothing is running |
|------|--------------------------------|
| `--inline` | Start inline in this terminal |
| `--service` | Install and start a background service (from a source checkout, the checkout's development instance; see [`service`](#service)) |
| `--temp-home` | Start against a throwaway temp home |
| `--port=<n>` / `--ui-port=<n>` | Ports for the started instance |
| `--consent-port=<n>` | Consent-listener port (default: server port + 3, station#3677) |

The launcher is **TTY-gated**: with no terminal (a script, a pipe, CI) and no
action flag, `station` prints usage and starts nothing, exactly as it always
has. A first token that is neither a known verb, a launcher flag, nor a real
directory (a typo like `agnts`) is still an unknown-command error, not a
launch.

The packaged client does not expose this launcher path. Bare invocation and
`--inline`, `--service`, or `--temp-home` refuse before profile/keyring access,
network probing, or service work, and point to `station setup existing <name>
<host-url> --pair` or `./station start`. Its version output is the immutable
artifact's version, CLI build channel, and source SHA — never a nearby checkout
or backend build manifest. A source checkout remains `development` regardless
of `STATION_CHANNEL`.

## Interactive `station service` menu

On the host or over SSH, run `station service` in a terminal. Use the running
Station's channel and `STATION_HOME`. The menu shows the home it will manage.
You can use the packaged CLI without installing Desktop.

| Choose | What happens |
| --- | --- |
| Service status | Check the installed service, including recovery after a failed update. |
| Manage in browser | Open [the Station page](#open) on the host with a one-time sign-in. |
| Connect a device | Choose an existing HTTPS address, private Tailscale Serve publication or this computer only. Scan the QR code on the joining device. Keep the invitation private. |
| Review access requests | Select the request and enter the number shown on the joining device to approve, or deny access. |
| Devices with access | Inspect a device's scopes. Revoking access requires confirmation and the device must pair again to return. |
| Server updates | Check the installation and release. For a supported launcher service, confirm the download, then reopen this menu to schedule a restart on the staged version when agent turns finish. |
| Start or stop | Control the installed service. Stopping disconnects devices and asks for confirmation. |

The browser opens on the machine running the command. Over SSH, use the
terminal options directly. A loopback invitation works only on the host.
A remote device needs a reachable address. Tailscale publication is opt-in.

To cancel a pending restart, reopen **Server updates** and confirm cancellation.
You can still cancel if the release feed is unavailable. New downloads and
restart requests require a verified release. Check the outcome with
`station service status`.

From a checkout, `./station service` also offers installation and removal.
Lifecycle selections use the same command and rollback receipts as explicit
actions. For scripts, specify an action. A bare non-interactive invocation
exits with an error and leaves the service alone.

## Native installation

On macOS and Linux this installs the newest signed Stable release and starts
Station, with no GitHub account and no build. Check the
[release list](https://github.com/kontourai/station/releases) and
[release-ring guide](../guides/release-rings.md) for availability; desktop
channel tags and npm package tags are separate distribution surfaces:

```bash
curl -fsSL https://raw.githubusercontent.com/kontourai/station/main/install.sh | sh
```

It verifies the release's signed manifest against keys pinned in the script,
then the archive's signed size and SHA-256. There is no unsigned path, and a
missing Stable release never becomes a Nightly install. Beta and `preview` are
retired and refused. For an accepted candidate, pin `STATION_VERSION=vX.Y.Z-rc.N`;
it uses Stable identity and the base product version. See
[release rings](../guides/release-rings.md) for candidate acceptance, recovery
and revocation guidance.

The releases live under `~/.station/installs/stable/versions/<version>`,
`current` points atomically to the active release, and `~/.local/bin/station`
is the stable launcher. Runtime data remains isolated under
`~/.station/instances/stable` and survives an ordinary uninstall.

Each version brings its own Node.js. Verification can download a pinned
Node.js when neither the host nor an installed version supplies one.
`STATION_INSTALL_PUBLIC_MANIFEST_URL` names another signed manifest. See the
[archive install contract](../guides/release-channel-ports.md#prebuilt-archives)
for prerequisites, retention and service limits. On Windows, `install.ps1`
installs the `station-server-win32-x64.zip` archive from a signed public
manifest the same way, with a `current` junction and a `station.cmd`
launcher; see
[Windows archive installs](../guides/release-channel-ports.md#windows-archive-installs).

```bash
# Pin a release; rerun the ordinary command later to upgrade.
curl -fsSL https://raw.githubusercontent.com/kontourai/station/main/install.sh | STATION_VERSION=v0.2.0 sh

# Remove program files and stop the installed instance, preserving data.
STATION_CHANNEL=stable "${STATION_ROOT:-$HOME/.station}/installs/stable/current/install.sh" uninstall

# Explicitly remove program files and the selected runtime instance data.
STATION_CHANNEL=stable "${STATION_ROOT:-$HOME/.station}/installs/stable/current/install.sh" uninstall --purge-data
```

The installer does not create a launchd or systemd service. Service lifecycle
is an independent, explicit Station command surface. Recursive removal is
fail-closed: the program root must carry the installer's ownership marker, the
program and data roots cannot overlap, and `--purge-data` refuses to delete a
pre-existing data directory the installer did not create and mark. It also
refuses while the home has [copies kept after a failed
update](#settle-a-failed-update), unless you add `--include-kept-data`.

`station link` symlinks `station` into `~/.local/bin` (see [`link`](#link)). The launcher resolves that symlink to the real script location before locating the repo, so `station <command>` works from any directory once it's on `PATH` — it isn't limited to `./station` from the repo root.

## Choosing which Station a command talks to

Core workspace commands talk to a running Station's API server. The target
resolves in this order — first match wins:

| # | Source | Example |
|---|--------|---------|
| 1 | `--api-base=<origin>` | direct bootstrap or diagnostic request |
| 2 | `--station=<name>` | `--station=box-b` |
| 3 | `STATION_TARGET` | `STATION_TARGET=kontour` |
| 4 | Project Station selection | owner-controlled mapping selected by `station stations project use` |
| 5 | Explicit default Station | selected by `station setup` or `station stations use` |
| 6 | Active local Station | owner-safe local service record |
| 7 | Loopback default target | the selected channel's runtime-resolver server port (or `STATION_PORT`) |

Only commands that run a Station, such as `start`, `stop`, `open` and
`service`, accept `--home`, `--base` and `--instance` to select a runtime.
For [`plugin share`](#plugin-share-and-plugin-restore-review), `--base` names
the original review directory to compare with `--upstream`. It never
selects a Station. The commands that work on a Station's files
(`export`, `config --offline`, `doctor`, `environment show`, `environment
credential` and `environment reset`) refuse them too: set
`STATION_HOME=<directory>` for those.

Saved Stations live in the versioned, secret-free
`~/.station/config/profiles.json` store shared with native Desktop. The file
name is a persisted internal detail, not the user-facing noun.
`--api-base` accepts a full HTTP(S) URL and deliberately bypasses
saved Station persistence for bootstrap and diagnostics; it never changes the
default. A named override or merely viewing a Station also never changes the
default.

A native Desktop may save an inert broker route in this same store. It has no
CLI transport or credential reference: `--station` and `STATION_TARGET` refuse
that route instead of sending a direct request to its recorded Station origin.
The strict schema means an older CLI or Desktop build that predates the
`relayRoute` field refuses the shared profile file. Update readers sharing the
root before saving a broker route; see [#2404](https://github.com/kontourai/station/issues/2404)
for the mixed-version compatibility work. Current readers fail closed without
overwriting unknown metadata.

Project selection is an explicit, secret-free pointer to a saved Station:
`station stations project use <name>` maps the canonical invoked directory in
the owner-controlled store, `show` reports it, and `clear` removes it.
Repository files cannot redirect the target, and resolution does not walk
parent directories or infer a target from repository contents.

The default Station applies to every command that talks to a Station API,
including `environment` verbs. Host-side verbs that must run against the local
Station (`environment access list|approve|deny`, `environment operator passkeys`) still require a loopback
target — pass the selected channel's loopback `--api-base` explicitly when a
remote Station is your default. `--station=<name>` also works for these
verbs, but only for a saved Station whose endpoint is loopback AND that
records a local home (`localService.baseDir`, set by `station setup local`);
a Station saved by pairing has no recorded home for these verbs to read its
operator credential from, and still needs the explicit `STATION_HOME=<home>
--api-base=<loopback-url>` form (station#4515).

When a Station is selected, its credential reference is resolved through the
operating-system keyring. Bearer material is absent from saved Station metadata,
exports, status output, and ordinary app-data files. Unavailable keyrings fail
closed without a plaintext fallback.

On macOS the CLI reaches the login Keychain through Apple's `/usr/bin/security`
tool rather than an addon inside `node`. Keychain approval therefore belongs to
that stable tool and survives CLI and runtime upgrades. `station stations list`,
`stations show`, and other status displays check only whether a credential
exists, and never trigger a Keychain dialog. A command that reads, stores, or
deletes a credential gives up after 5 seconds in a non-interactive shell, or
after 2 minutes from a terminal. It exits non-zero with an error saying macOS
is waiting for Keychain approval or that the keychain is locked. To fix it, run
the command once from a terminal at the Mac and choose **Always Allow**, or
unlock the keychain with `security unlock-keychain`. Credentials saved by
earlier versions ask for approval once more, this time for `security`.

`--api-base` accepts either the bare server origin
or that origin with a trailing `/api` (e.g. copied from a browser Network-tab request
URL) — both normalize to the same value. The CLI's own resource paths already
include `/api`, so a `--api-base` you supply should describe only the server
origin (plus any real, non-`api`, mount path); a base path whose final
segment happens to be `api` is treated the same as the bare-origin form and
that segment is stripped.

### Scripted / non-interactive use

Protected API requests require a bearer credential — even against a
`--temp-home` instance you just started yourself on loopback. TCP loopback is
a **transport position, not an authority**: an SSH local forward or a
container port-map is indistinguishable from a direct same-host process at
that layer, so an unauthenticated `station acp status
--api-base=http://127.0.0.1:<port>` fails with `authentication_required` even
though nothing but this OS user could plausibly have reached that port. This
is expected authentication enforcement. The supported non-interactive
local-grant exchange is documented below.

Local setup, remote pairing, and browser bootstrap issue device-session
credentials through distinct authority paths. `station setup local` uses
**local grant**; `station setup existing <name> <endpoint> --pair` uses pairing,
and the launcher’s browser bootstrap retains its separate `ui-bootstrap` mint
kind. These paths do not confer interchangeable approval authority. A per-boot, owner-only secret file under the Station home is proof of
authority, because whoever can already read that file has unconfined access to
everything the exchange grants — same-user code execution is already
unauthenticated with respect to the filesystem. See
`PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH` in
`packages/contracts/src/environment-security.ts` for the route path and the
mint-time contract, and `configureDevicePairingPublicRoutes` in
`src-server/runtime/routes/runtime-routes.ts` (search `local-grant` /
`writeLocalGrantSecretFile`) for the route implementation and its threat-model
comment.

The CLI performs this exchange itself (#1098,
`packages/cli/src/commands/local-self-auth.ts`): `station setup local` runs it
right after a successful service install and stores the credential through the
OS keyring exactly as pairing does, so the saved default works with no further
pairing step; and when a command finds a saved Station with an installed local
service, an IP-literal loopback endpoint, and no materialized credential, it
performs the exchange once before the first request (a machine left
credential-less by an older `setup local` heals without a reinstall). A
non-loopback endpoint is never self-authorized — network position must not
stand in for filesystem possession — and if the exchange fails, `setup local`
keeps the healthy install and prints exactly what is and is not set up.

For a script or agent driving `./station` non-interactively against an
instance it just started, exchange that secret directly instead of opening a
browser. This is the exact sequence proven live against a real instance
(station#1860):

```bash
# 1. Start an instance on unique, non-default ports (never 3141/3000).
./station start --instance=<instance-name> --temp-home --clean --force \
  --port=<port> --ui-port=<ui-port>
# ...
#   ✓ Home:   <station-home> (--temp-home)   <- printed by `start` for every home,
#                                             with what chose it; the secret lives under here

# 2. Read the per-boot local-grant secret off disk.
SECRET=$(cat <station-home>/runtime/local-grant.secret)

# 3. Exchange it for a device-session bearer credential. The route requires a
#    direct loopback connection carrying none of the UI proxy's internal
#    headers (their absence is positive proof no proxy hop is in the loop).
#    A tunnel terminating on loopback is indistinguishable at this layer —
#    which is exactly why possession of the secret bytes, not network
#    position, is what the route trusts.
curl -s -X POST "http://127.0.0.1:<port>/.well-known/station/v1/pairing/local-grant" \
  -H "Content-Type: application/json" \
  -d "{\"secret\":\"$SECRET\",\"deviceName\":\"my-script\"}"
# -> {"environmentId":"...","device":{...},"credential":"<bearer-token>"}

# 4. Supply the returned credential to every following call, either via
#    STATION_API_CREDENTIAL (whole-session) or one-shot --credential=<token>.
export STATION_API_CREDENTIAL=<bearer-token>
./station acp connections create --data='{"id":"...", "command":"...", "args":["acp"], "enabled":true}' \
  --api-base=http://127.0.0.1:<port>
./station agents list --api-base=http://127.0.0.1:<port>
./station agents create --data='{"name":"...", "slug":"...", "execution":{"agentConnectionId":"..."}}' \
  --api-base=http://127.0.0.1:<port>
./station chat <agent-slug> "<message>" --api-base=http://127.0.0.1:<port>
```

Security posture, plainly:

- **Loopback is a transport position, not authority.** The route never trusts
  the socket's address; only possession of the exact secret bytes counts.
- **The grant file is per-boot.** `local-grant.secret` is regenerated fresh on
  every Station start (mode `0600`, owner-only) and stops working the instant
  that process exits — a secret copied from a previous run, or from a
  different instance, is inert.
- **This mechanizes existing authority; it does not add any.** Anything able
  to read the Station home already has unconfined access to what this
  exchange grants. The route turns that pre-existing fact into an ordinary,
  scoped, revocable paired device credential (with its own `deviceName` and
  device-session lifecycle) rather than leaving every command with a
  filesystem-read-shaped authentication bypass.
- Treat the exchanged credential like any other paired-device bearer: do not
  commit, log, or echo it outside the process that consumes it.
- **The grant ends at cutover.** The [cutover](api.md#device-proofs-and-local-host-administration-preview)
  is an explicit step in the `pinned-local-host` preview. Station immediately
  stops accepting the secret and credentials issued through it, even if it
  cannot delete the file. On subsequent starts, Station retries removal and
  writes no new secret. The exchange returns `410 local_access_retired`.
  Update the CLI and reconnect over the pinned local listener, or use
  ordinary pairing.

This is the same primitive the CLI's own launcher uses internally to mint its
one-time UI-bootstrap fragment (`mintBootstrapTokenForOpener` in
`packages/cli/src/cli.ts`) — the sequence above uses it directly instead of
through a browser redirect. There is currently no `station credential mint`
convenience verb wrapping steps 2–4; that remains an open follow-up decision
(station#4085).

### Request deadlines and unreachable Stations

SDK-backed Station requests default to a **30 second deadline**. Without one, a
Station that accepts the connection but never answers left commands printing
nothing at all, indefinitely — the worst failure mode for a command inside a
script. Set `STATION_REQUEST_TIMEOUT_MS=<ms>` to change it, or `0` to disable
that default deadline. Helpers with explicit budgets retain them: independent
review uses 30 seconds per request, triage diagnostics use 5 seconds, and cloud
target verification has a 15-second overall observation budget.

Deliberately exempt, because their responses are open-ended by design and a
deadline would abandon healthy work:

| Exempt | Why |
|--------|-----|
| Chat observation SSE | Chat POST returns a JSON acceptance handle under the ordinary request deadline. A separate SSE connection observes the accepted turn without an overall turn deadline. |
| Orchestration and approval SSE streams (`operate`, `approvals`, `sessions`) | Long-lived event streams; they carry their own `AbortSignal`. |
| `monitoring events` (live form) | Same — a live stream, ended by interrupting it. |
| `knowledge reindex` / `knowledge migrate` | Duration scales with your corpus, not with Station's health. |
| `flow attach-command` | Runs a gate command server-side; bounded by its own `--timeout-ms`. |
| `start`/`build` readiness probes | Already enforce their own startup deadlines. |

This is the shared SDK client contract, not a guarantee for every raw network
call in the CLI.

Transport failures name the Station that was targeted *and where that address
came from*, so a wrong-target mistake is visible without re-deriving the
resolution order:

```console
$ station agents list
Error: Can't reach the channel-resolved loopback Station (default). Is it running? Start it with ./station start, or target another Station with --station=<name> or --api-base=<url>.

$ station agents list --station=laptop
Error: Station at http://192.168.1.9:3141 (from --station=laptop) did not respond within 30s. Check it with ./station doctor, raise the limit with STATION_REQUEST_TIMEOUT_MS=<ms>, or target another Station with --station=<name> or --api-base=<url>.

$ station agents list --api-base=https://typo.example.invalid
Error: Can't resolve the host in https://typo.example.invalid (from --api-base). Check the address, or list your Stations with `station stations list`.
```

A deadline miss on a **write** gets a different sentence, because it is a
different fact. The client stopped waiting; it never observed a failure, and
Station may have applied the change after it stopped listening — so the message
neither reports a failure nor invites a retry:

```console
$ station agents create --file=./reviewer.json
Error: Gave up waiting for the channel-resolved loopback Station (default) after 30s. The request was a write and may still have been applied — the client stopped waiting before Station answered, so it cannot tell. Check whether it took effect before retrying. If Station is simply slow, STATION_REQUEST_TIMEOUT_MS=<ms> raises the deadline for the next attempt.
```

Which sentence you get is decided by the *operation*, not by its HTTP verb.
Several reads are POSTs because they carry a body — `knowledge search`,
`connections test`, `runs output`, `plugins preview` — and those declare
themselves read-only, so a timeout on one keeps the read message above rather
than claiming your state may have changed.

---

## Stations

### `stations`, `target`, and `setup`

Saved Stations are the single named target contract used by the CLI and native
Desktop. They contain endpoint and Environment association metadata plus an
opaque credential reference, never bearer material. Forgetting one only removes
it from this device; it does not stop or delete that Station.

```text
station stations list
station stations show <name>
station stations add <name> <endpoint> [--pair [--read-only]] [--default] [--force]
station stations edit <name> <endpoint> [--pair] [--default] [--force]
station stations pair <name> [--force]
station stations use <name>
station stations forget <name>
station stations project show|use <name>|clear
station stations export
station target [--station=<name>|--api-base=<url>]
station triage [--context-only] [--headless] [--agent=codex|claude] [--problem=<text>] [--search-issues] [--station=<name>|--api-base=<url>] [--credential=<token>]
station triage draft-report < report.json
```

Use `stations add --pair --read-only` with a new name to request only
`orchestration:read`. If Station returns a different scope, the CLI refuses
to save it. Remove that device in Station before trying again.

Adding, showing, exporting, or targeting a Station does not change the
default. Only `stations use`, `--default` on an add/edit action, or one of the
setup flows deliberately selects it. Add and edit are metadata-only unless
`--pair` is supplied, and explicitly report that their Station is unauthenticated.
`stations pair <name>` obtains a new OS-keyring credential through the same
approval flow; it preserves the old binding until approval, keyring storage,
and one metadata commit complete. `target` reports the exact resolution
source, endpoint, Environment, credential state, reachability, and local
service state when applicable. It never starts a Station or falls through from
an unreachable remote Station to local state.

```text
./station setup local [--name=kontour] [service flags]
station setup existing <name> <endpoint> [--pair] [--device-name=<name>]
station setup hosted [--name=station.kontourai.io] [--device-name=<name>]
station setup import detect|preview|review-targets|apply|receipt|rollback [target flags]
```

Local setup is checkout-only because it installs Station under launchd,
systemd, or Windows Task Scheduler before creating the default Station.
Without `--instance` or `--base` it installs the checkout's development
instance in its home (see [`service`](#service)), and the saved Station
records that same instance, home, and ports. A
failed install saves no Station. Existing setup can select an unpaired
Station deliberately or reuse the ordinary pairing pipeline with `--pair`.
Hosted setup pairs with `https://station.kontourai.io` and selects it only after
authentication succeeds; a denied or interrupted request preserves any prior
saved Station, default selection, and credential reference for an honest retry.

### `open`

`station open` opens an authorized browser session for a Station that is
already running on this machine. Unlike the [bare launcher](#the-station-launcher),
it never starts or stops a backend: it reads the selected home's instance
registry, refuses unless exactly one live instance answers, mints a one-time
local UI-bootstrap token, and hands the browser the same redeemable URL the
launcher does (station#1991).

When the Station's home has an identity key, because the **Private
connection for the Station app** preview has been on, the token comes from the pinned local listener
(host enrollment's `browser` purpose) instead of the per-boot local-grant
secret. A refusal there names its state, such as `unreachable` or
`identity-mismatch`, and is not retried over plain HTTP. Every other CLI
request for that saved Station goes over the same pinned listener.
`station mcp-clients authorize --station=<name>` authorizes the CLI there
again, for example after the home gets a new identity key.

If you turned off **Private connection for the Station app** after the
home acquired its identity, `station open` can report `unreachable` even
while the ordinary API is healthy. In a signed-in browser, turn the preview
back on under **Settings → Advanced → Feature previews** and allow a few
seconds for the listener to return.

If you are signed out everywhere and own the Station home, recover on that
computer.

1. Stop that Station using its usual launcher or service manager. Keep the
   same home and instance name.
2. Back up `<home>/config/feature-previews.json` privately. In the existing
   `"pinned-local-host"` entry, change only `"enabled": false` to
   `"enabled": true`. Preserve the other settings and file permissions.
   If the entry is missing or already enabled, check the selected home and
   the listener's startup logs. Leave the identity files in place.
3. Start Station again with the same home. Run
   `station open --home=<directory> --instance=<name>` to sign in.

These steps address a disabled preview. An `identity-mismatch` means the
listener could not prove the expected identity. Investigate what is running
on that port before trying again.

```text
station open [--home=<directory>] [--instance=<name>] [--dev-ui-port=<port>] [--manage] [--print]
```

Use `station open --manage` or **Manage in browser** to open the local
Station overview at `/station`. If this browser has another Station selected,
check the address and choose **Switch to local Station**. This also switches
other tabs for the same site. To keep the current selection, close the tab
without switching. If an API override points elsewhere, local controls stay
closed. Run `station service` on the host instead.

On the overview, choose **Connect a device** or **Server updates**. Keep any
printed sign-in link private. Use a pairing invitation for another device.

`--print` prints the one-time sign-in link instead of launching a browser, for a
browser this command cannot open, such as a simulator or another profile. Each
link is single use, and minting one replaces any earlier unspent link, including
the one `station start` printed (#2612). Without `--print`, the command never
prints the token.

The link names the host the instance's UI listener bound, as recorded in the
registry at start (`127.0.0.1` for `start --watch`, which is loopback-only). A
wildcard bind (`0.0.0.0`, `::`) or an entry that recorded no host keeps
`localhost`. The host matters because the sign-in a link completes belongs to
that origin: `localhost` and `127.0.0.1` do not share it.

It is deliberate about refusing rather than guessing: no live instance in the
home names it and points at `--home`; several live instances require
`--instance=<name>`; an instance with no recorded browser address points at
its owning app; and a host with no browser opener says so instead of hanging.
Without `--print`, success prints only the bare address.

Use `--dev-ui-port` for an already running dev UI on IPv4 loopback. Before
minting a link, the command checks that the proxy reaches the selected Station
and that Station admits the exact origin. See
[Use a dev UI with a running local Station](../guides/development.md#use-a-dev-ui-with-a-running-local-station).

### `triage`

`station triage` creates an opaque owner-only run under
`$STATION_ROOT/cache/triage/<uuid>`. Each run has schema-v2 `context.json`,
readable `summary.md`, the versioned Station-owned `playbook.md`, bounded
`problem.md`, and `related-issues.json`. Headless runs with nonempty agent
output also retain a redacted `diagnosis.md` and local `issue-draft.md`,
including when the agent exits unsuccessfully. These files retain at most the
first 64 KiB of stdout, so they are not a guarantee of a complete diagnosis.
The context contains only bounded, redacted CLI provenance, selected Station
facts, and source-doctor facts when the checkout launcher injects that
callback. When an existing credential is available, it uses the authenticated
raw `/api/diagnostics/bundle` seam and retains only allowlisted app
version/platform/build facts, a summarized doctor report, and a re-sanitized,
bounded log tail. It drops bundle config and every other field. It does not
read keyring values directly, pairing/local-grant secrets, databases, arbitrary
environment values, provider payloads, or unbounded logs; absent authentication
or an unreachable Station is recorded as unavailable, never fatal.

`localLogs` in the context names the log directory of this machine's default
Station runtime home, with the home directory shown as `~` (for example
`~/.station/instances/stable/logs`; the durable server logs are in its
`server/` subdirectory), and whether it exists. A directory outside the home
directory is recorded as `null` instead of a raw absolute path. That runtime is
not necessarily the Station the run targets.

```bash
station triage
station triage --context-only
station triage --headless --agent=codex
station triage --agent=claude
station triage --problem='Nightly stopped opening' --search-issues --agent=codex
station triage draft-report < report.json
```

**Interactive and headless modes.** When both stdin and stdout are a terminal,
`station triage` starts the selected agent as an interactive troubleshooting
conversation. The agent inherits the terminal, uses its normal approval
prompts, and receives no mode or bypass flags; its only argument is a
single-line instruction to read the run's `playbook.md` and `context.json`.
`playbook.md` is then the same troubleshooting playbook (v2) the in-app Station
Assistant follows. Its terminal section tells the agent that Station and its
tools may be unavailable, to investigate with the run files, the local log
directory and Station's read commands such as `station doctor`, never to kill
or restart a process without the person's explicit yes, and how to file. Station
captures no output from an interactive session and writes no `diagnosis.md`;
the run is `completed` when the agent exits successfully.

`--headless`, or stdin or stdout that is not a terminal, selects the one-shot
read-only diagnosis described below, with its read-only v1 playbook.
`--context-only` never launches an agent and also writes the v1 playbook.

Without an explicit agent, Station selects the only detected supported agent.
When both are detected in a TTY it asks the owner to choose; in a
non-interactive shell it preserves artifacts and tells the caller to choose
`--agent=codex` or `--agent=claude`. When no supported agent is installed and
none was explicitly requested, the command succeeds with artifacts only.
Explicitly requesting an unavailable agent fails after preserving those
artifacts.

`--problem` stores a bounded, redacted symptom. `--search-issues` explicitly
allows sending it to `gh issue list --repo kontourai/station`; an interactive run asks
the same yes/no question before searching unless that flag already supplied
consent. `--context-only` skips prompting but still performs a search explicitly
requested by `--search-issues`. Results retain only
bounded issue number/title/state fields.

An agent launch separately makes the run files available to that agent and its
configured model service; issue-search consent is not a promise of offline
model processing. Use `--context-only` to collect without launching an agent.

In headless mode, the launcher requests Codex's read-only sandbox, no approval
prompts, an ephemeral session, and ignored user config. For Claude it requests
safe plan mode, disabled session persistence/Chrome/slash commands, and a
Read/Glob/Grep tool set. Both receive a short argument pointing at the
run-local playbook, not a multiline prompt argument; processes use argv arrays
with no shell. The playbook consumes only Station's consented related-issue
artifact. Station captures a bounded stdout prefix, redacts it, and writes
`diagnosis.md` plus `issue-draft.md` with model/agent and harness attribution;
the playbook forbids repairs, service commands, state/database writes,
source patches, and every GitHub write. Posting or repair remains an explicit later
Station action. The packaged client states that local host filesystem and the
source doctor are unavailable.

Live stdout is forwarded to the terminal before that redaction, and child
stderr is inherited directly. The stored-artifact redaction is not a guarantee
about terminal output. The [triage owner](../../packages/cli/src/commands/triage.ts)
passes mode flags and instructions; fixture tests do not establish enforcement
by every installed agent version. In interactive mode the playbook's rules are
instructions to the agent; the agent's own approval prompts are the only
enforcement.

**`station triage draft-report`** reads one JSON object,
`{"title": "...", "fields": {"<field-id>": "...", ...}}`, on stdin, using the
`troubleshoot-report.yml` field ids. It prints JSON with the redacted `title`
and `fields`, the prefilled issue-form `url`, the field ids `included` in it,
and any `overflow` fields that did not fit, returned whole for pasting into the
form. It uses the same redactor and link builder as the in-app
`draft_troubleshoot_report` tool: credentials, non-public links and home
directories (shown as `~`) are removed. Input over 256 KiB, an unknown key or
field id, a title over 200 characters, or a field over 20,000 characters is
refused rather than truncated. The command sends nothing. Filing stays a
separate step: the interactive playbook shows the complete redacted text, asks
for an explicit yes, and posts with
`gh issue create --repo kontourai/station --label reported:troubleshoot` only
when `gh` is authenticated and the account has triage permission on the
repository; otherwise it gives the person the form link.

---

## Configuration

### `policy`

Machine administrators use these commands to check, deploy and confirm a
[managed policy](../guides/managed-policy.md).

```bash
station policy check <file> [--json]
station policy show [--json] [--api-base=<url>|--station=<name>]
station policy templates <dir> [--policy <file>]
```

`templates` writes `macos/station.mobileconfig`, `windows/station.admx` and
`windows/en-US/station.adml` under `<dir>`. With `--policy` (or
`--policy=<file>`), the configuration profile carries that policy after the
same validation as `check`, and nothing is written if it is invalid or holds a
`null`. Without it, the profile names a placeholder organization.

`check` is offline and runs the same validation as server startup, including
each managed setting value against the settings schema (`schemas/app.schema.json`,
bundled into the CLI), so a composite value such as `approvalGuardian` with a
field of the wrong type fails `check` exactly as it would refuse startup. It
exits `0` and prints the organization, the support link,
one line per managed setting saying whether it is locked or a default, the
names of the limits it sets (never their values), and its `sha256:`
fingerprint. It exits `1` and
names each problem when the file is
missing, unreadable, a directory or other non-regular file, a symbolic link,
invalid JSON, repeats a key name, or does not match the schema. It does not
check root ownership; the server checks that only at the installed path.
With `--json` it prints `{valid, path, digest, summary}` or
`{valid: false, path, reason, problems}`.

`show` reads the policy installed on this machine and asks the target Station
(`GET /api/settings/managed-policy`) which policy it loaded at startup. It
compares the two only when the target is a loopback address; for a remote
target it says the comparison was skipped. When the fingerprints differ, it
says a restart is needed. When the installed policy is invalid, it reports the
startup error and exits `1`. With `--json` it prints `{installed, running,
restartNeeded}`, where `restartNeeded` is `null` when nothing could be compared.

### `telemetry`

Read effective per-publisher tiers from a running Station or save a
publisher's choice through its authenticated configuration API:

```sh
station telemetry status
station telemetry confirm --station=<name>
station telemetry confirm --tier off --station=<name>
station telemetry set kontour daily
station telemetry set kontour off
station telemetry set operator full
station telemetry outbox --publisher operator
station telemetry set publisher:<registry-digest>/writer lite
station telemetry outbox --publisher publisher:<registry-digest>/writer
```

`telemetry confirm` saves Lite for both built-in publishers. Use `--tier off`
to save Off for both. It is a client command: it reaches a Station through a
saved Station (`--station=<name>`) and is refused from a terminal that was
never paired with it. `station start` prints the usage-sharing notice with the
two ways to choose: **Settings > Privacy & sharing** in the app, or, from a
terminal, a pairing command on the IP-literal loopback address (a bare
`localhost` is refused for bearer credentials) and then `station telemetry
confirm --tier lite --station=<name>`, each on its own line. The terminal lines
are printed only when the listener is reachable on loopback; a listener bound to
another address prints the in-app choice alone.
`station target`, `station stations` and `station telemetry` reach a Station by
name or address and refuse `--instance` and `--home` before any request;
`stations` lists the Stations saved on this device and names `station target
--api-base=…` for checking a running instance.

The registry digest is exactly 24 lowercase hex characters; the item ID is bounded
to 128 characters. See the [publisher ID grammar](usage-telemetry.md#plugin-publishers)
for permitted characters, reserved keys, and the retained legacy form.

Plugin publishers default Off. Choose Lite or Full explicitly after reviewing the opt-in prompt; a notice receipt does not enable sending. Plugin Lite contains plugin-chosen counts which can encode identifiers.

For `kontour` and `operator`, `daily` is the word for `lite`; both inputs
save `lite`. Plugin publishers accept `off|lite|full`.

Status prints each destination's plain sharing label, with built-in Lite shown
as `Daily report (daily)`. Plugin Lite remains
`Plugin usage counts (lite)`. Off and Full retain `off` and `full` in parentheses.
Do Not Track and pending review use readable explanations. Kontour Detailed saving requires its own current acknowledgement when its build
destination is configured. The CLI does not create that acknowledgement. The normal target and credential flags apply; `--json`
prints the unchanged status object with `lite` tier values. Stored configuration
and `STATION_TELEMETRY_TIER` still use `off|lite|full`. Full remains Lite until the
current disclosure has been acknowledged. DNT forces Off. A managed policy with `limits.telemetry: false`
forces Off too: status prints the policy's sentence beside each destination,
and `set` to a higher tier fails with it. Changing one publisher preserves the other.
Operator environment-limited status also explains that restoring Full delivery requires an
explicit config choice (`station telemetry set operator full`) and acknowledgement
in Settings; a legacy environment true plus a receipt no longer enables Full.
The outbox command prints the local 30-day/5-MiB payload ledger, optionally
filtered by publisher. Non-desktop `station start` and `service run` print one
notice about the daily report in the terminal after readiness while nobody has
chosen, or while an earlier yes is asked about once more; unattended starts retain the first-start notice in
their logs. These commands do not configure a receiver. See [Usage telemetry](usage-telemetry.md).

`station telemetry producers` manages the tokens external telemetry producers
(for example Flow Agents' Codex and Claude Code hooks) send to Station's
ingest routes. It needs the operator's credential:

```sh
station telemetry producers create flow-agents --token-file=$HOME/.config/flow-agents/station-ingest.token
station telemetry producers create tailnet-laptop --allow-remote --expires-in-days=90
station telemetry producers list
station telemetry producers revoke flow-agents
```

`create` prints the token once, with the ingest URL (`<api-base>/v1/agent-events`).
With `--token-file=<path>` it writes the token to a new file with mode `0600`
instead and does not print it; an existing path is refused before any token is
made. A token works only from this machine unless created with
`--allow-remote`, and has no expiry unless `--expires-in-days=<n>` is given.
Value flags take the `--flag=value` form; the switches `--allow-remote` and
`--json` take no value (`--allow-remote=true` is a usage error). `--json`
prints the result object. If the request was sent but no usable reply came back
(a dropped connection, a timeout, a success with no readable body, or a
502/503/504 from a proxy without Station's own refusal body), the command
says the producer may exist and names the `revoke` to run. A refusal, or a
Station that could not be reached at all, is reported as a plain error.
To rotate a token, create a new one, point the producer at it, then revoke the
old one. See [Telemetry ingest](api.md#telemetry-ingest).

### `config`

Read and write Station's own application config
(`$STATION_HOME/config/app.json`, default
`~/.station/instances/<channel>/config/app.json`). A bare
`station config` prints every value as JSON.

```
station config
station config get <key>
station config set <key> <value> [--offline]
```

| Argument | Description |
|----------|-------------|
| `<key>` | A top-level configuration field, e.g. `registryUrl`. |
| `<value>` | `true`/`false` become booleans, all-digit values become numbers, and other values stay strings. `null` is retained for registry-nullable fields and clears other accepted fields. A setting that holds an object or an array (`agentConnections`, `templateVariables`) takes it as JSON; see below. |
| `--offline` | Skip the live Station route and write `config/app.json` directly. A setting the installed [managed policy](../guides/managed-policy.md#settings) locks is refused, as it is by the live route, and so are `firstRun` and `newChatDefault`, which only their own routes write. |

`config get <key>` prints `(not set)` for an absent key.

```bash
station config
station config get registryUrl
station config set registryUrl https://example.com/registry.json
station config set registryUrl null      # unset
```

A setting that holds an object or an array takes its value as JSON, quoted for
your shell. `templateVariables` and `publicTelemetryRegistries` take an array;
every other such setting takes an object. A value that is not valid JSON, or is
the other shape, is refused before anything is sent or written. A setting whose
schema also allows a plain name keeps taking it bare: `distributionProfile`
accepts `standard` or `minimal` as is, or a JSON object for an organization
profile.

```bash
station config set agentConnections '{"claude":{"enabled":true}}'
station config set templateVariables '[{"key":"team","type":"static","value":"platform"}]'
station config set distributionProfile minimal
```

**`config set` writes through Station's live `PUT /config/app` route by
default** (archive#175): when a Station is reachable at the resolved
`--api-base`/`--station`/`STATION_TARGET`, the write goes through the same
sanitize/validate/reload path the Settings UI uses, so a running Station never
silently diverges from the file on disk. A typed violation exits non-zero with
the server's message; a key the server ignores (unknown, or runtime-derived
like `mcpUiFrameOrigin`) is printed as a warning, not silently dropped. If no
Station is reachable, the command errors and names both ways forward: retry
once Station is reachable, or pass `--offline` to write `config/app.json`
directly — that offline path still runs the same registry validation
locally, it just cannot apply a running Station's live reload/event-emit
side effects. `config get` reads through the live route when reachable
(showing a provenance note when the value comes from the environment or from
the managed policy). On a transport
failure it prints a notice and shows the local home's file instead, with the
installed managed policy's locks and defaults applied and the same managed
note (`config get --offline` reads it this way directly); that is not a
reading of the unavailable target Station's configuration.
Every read mode shows the names of saved engine environment variables in
`envConfigured` and keeps their values private. Engines with a selected
program return the Station-host path in `config.binaryPath`.

A mistyped action is a failure, not a listing: `station config sett` exits
non-zero and names the valid actions.

### `export`

Export Station's configured agents and tool servers into another tool's format.
Writes to stdout unless `--output=<path>` is given.
This reads the CLI host's selected Station home, not a remote Station API.
An output file must be new; existing files are refused.

```
station export --format=<agents-md|claude-desktop> [--output=<path>]
```

| Flag | Description |
|------|-------------|
| `--format=agents-md` | An `AGENTS.md`-style Markdown description of the configured agents. |
| `--format=claude-desktop` | A Claude Desktop MCP server configuration block. |
| `--output=<path>` | Write to a file instead of stdout. |

`--format` is required; omitting it is an error rather than a default.

Environment-backed secret bindings are local runtime authority, not portable
configuration. Exports carry only required environment-name hints for them:
never a binding id, Datum reference, or materialized value. `--include-secrets`
can still export an ordinary legacy environment entry for compatibility, but it
never exports a binding-backed entry (including a temporary legacy overlap).
Imports reject `secretEnvRefs` and an OAuth client's `oauthClient.clientSecretRef`
outright, and exports drop both. An import also applies Station's OAuth client
rules: a pre-registered client needs its `issuer`, and an existing
integration's bound client secret keeps its issuer and endpoint.

> **Warning:** `--include-secrets` writes ordinary legacy credentials as
> plaintext to the export. Binding material and binding references are never
> exported.

```bash
station export --format=agents-md
station export --format=claude-desktop --output=~/claude_desktop_config.json
```

### `secret-bindings create`, `replace` and `revoke`

A secret binding says where to find a secret; Station never takes, stores or
prints the secret itself. Send the fields as JSON with `--data=<json>`,
`--file=<path>` or piped stdin. `expectedRevision` is the `revision` that
`station secret-bindings get <binding-id>` prints.

| Action | Fields |
| --- | --- |
| `create` | `{"id","name","authRef"}` |
| `replace <binding-id>` | `{"name","authRef","expectedRevision"}` |
| `revoke <binding-id>` | `{"expectedRevision"}`. It can't be undone, and the id can't be used again |

`authRef` is one of `{"env":"VARIABLE_NAME"}`,
`{"keychain":{"service":"…","account":"…"}}` and
`{"op":"op://vault/item/field"}`. A field Station doesn't know is refused, so a
secret sent by mistake never looks stored; replace that secret all the same,
because it is in your shell's history.

```bash
station secret-bindings create --data='{"id":"github-token","name":"GitHub token","authRef":{"env":"GITHUB_TOKEN"}}'
station secret-bindings bind github-token --data='{"integrationId":"github","envName":"GITHUB_TOKEN","expectedRevision":1}'
```

### `secret-bindings migrate-stored-env`

Migrate stored legacy credentials for one saved MCP integration only after its
Datum bindings have been created. The positional argument is an **integration
id**, never a binding id. New clients use
`/api/secret-bindings/integrations/:integrationId/migrate-stored-env`; the
previous unqualified route remains a compatibility alias.

```bash
station integrations get github # prints executionReview
station secret-bindings migrate-stored-env github --data='{"executionReview":"<from the line above>","bindings":{"GITHUB_TOKEN":{"bindingId":"github-token","expectedRevision":2}}}'
```

### `secret-bindings unbind`

Remove one consumer's use of a secret binding without deleting the binding.
The positional argument is the **binding id**. Send the consumer to detach as
JSON with `--data=<json>`, `--file=<path>` or piped stdin; the CLI calls
`POST /api/secret-bindings/:id/unbind` and prints the response.

```
station secret-bindings unbind <binding-id> --data=<json> [--api-base=<url>]
```

| Body | Detaches |
| --- | --- |
| `{"integrationId","envName","expectedRevision"}` | One environment variable of a saved MCP integration (the default kind) |
| `{"kind":"acp-provider-header","connectionId","providerId","headerName","expectedRevision"}` | A header grant on an ACP connection's provider |
| `{"kind":"instance-telemetry-destination","transport":"product"\|"otel","destination","expectedRevision"}` | A telemetry destination key |

An integration unbind returns `outcome: "complete"`, or `"safe-partial"` (HTTP
202, still exit 0) with a `configurationError` when the binding was detached
but the integration's configuration could not be fully updated. Missing input
or invalid JSON exits 1.

```bash
station secret-bindings unbind github-token --data='{"integrationId":"github","envName":"GITHUB_TOKEN","expectedRevision":3}'
```

### `import`

Import a previously exported configuration file back into this Station home.
The file extension selects the parser: `.json` is read as a Claude Desktop MCP
configuration (importing tool servers), anything else is read as an
`AGENTS.md`-style document. Station's embedded export block carries its structured
Agent, integration and workspace-guidance data. Recognized workspace guidance
is merged into local `config/app.json`, replacing the same keys when present;
this is a real configuration write. Matching Agent and integration IDs can also
be replaced. The command does not ask the remote API to activate these files.
Imported trust classification, permissions, hint settings, receipts and
ownership are ignored. A new imported integration takes Station's own
classification (trusted, unless Station's bundled curated catalog classifies
it) and the default ask permission; existing person choices are preserved.

Station checks the tool server launch configuration before applying the file.
Each launch argument must be a string. A malformed argument returns
“Enter a valid credential-free tool server configuration.” and leaves the
file’s integrations unapplied.

An import records its progress locally before applying guidance, Agents, or
integrations. Each target is pending, applied, or uncertain. An error or
interruption can leave part of an uncertain target applied. Use
`station import --status` to inspect the last operation, its target states,
and its expected receipt path. Review any changes made to unfinished targets
since the attempt. Retry with the original file bytes and
`--resume=<operation-id>` to acknowledge possible replacements at uncertain or
pending targets. Station retains the same receipt identity and skips targets
recorded as applied. An uncertain integration may already have published
credentials before its manifest write failed.

After a lost client response, `--status` locates the last operation and its
receipt. Resuming a completed operation returns that receipt without replaying
its writes. A missing completion receipt can be republished from the original
file with the same resume command. A plain file import after completion starts
a new operation, even if the file is identical.

A completed import writes a ledger recording the source path, format, what
was applied, and fields that could not be represented. The status output shows
source and target names and outcomes, and withholds the source fingerprint and
credential values. Imports publish effects separately and have no
automatic rollback. Restoring a prior home backup is the recovery path when
you need to undo the import or cannot recover its source. See the
[import caller](../../packages/cli/src/commands/import.ts) and
[local storage owner](../../packages/cli/src/commands/portability-io.ts).

```
station import <file>
station import <file> --resume=<operation-id>
station import --status
```

```bash
station import ./AGENTS.md
station import ~/Library/Application\ Support/Claude/claude_desktop_config.json
```

---

## Core Workspace

These commands expose the same agent/project/skill surfaces used by
the UI and REST API. Payload-bearing commands accept JSON via:

- `--data='{"key":"value"}'`
- `--file=/absolute/or/relative/path.json`
- piped stdin


### Engine setup

`station acp setup` reads the safe engine setup catalog on a personal Station.
It returns each
engine's `setupPath`, next action, recorded handshake time and advertised HTTP
tool channel. It runs no engine, installation or sign-in. The Station Control
counterpart is `list_engine_setup`; `open_engine_setup` navigates the person's
client to that same destination. An older host can answer 404 without supporting
this journey; use Customize → Engines or update the host. Preserve any
authority refusal rather than editing configuration. See the
[ACP guide](../guides/acp.md#set-up-an-engine-from-chat).

`station acp connections reconnect <id>` also recovers a saved connection without
a live probe. It preserves the saved command and authored Agent, refuses a
disabled engine, and reports a failed handshake with a sanitized diagnostic.

### `mcp-clients`

#### Local conversation server

Enable **Station in other apps** under **Settings → Advanced → Feature previews**.
Open **Station → Devices with access → Use Station in another app (MCP)**.
Give each app its own connection name. On a computer with a full desktop
installation, choose **Pair this app** and approve the matching number in
**Devices with access** or **Notifications**. Copy the command and arguments
into the other app’s local stdio settings, or copy the JSON configuration.
Keep each path together as one argument, including any spaces.

The bundled server updates with Station, including Nightly. On Windows,
disconnect the MCP server before updating so the installer can replace the
running program. Reconnect the client after the update on any platform.

If you already paired a dedicated device for this app, enter its connection
name and replace the old MCP configuration once. The arguments include the
desktop’s profile directory. Copy the new paths if you move the installation
or switch release channels. If the credential is missing or revoked, pair
under a new name and replace the configuration in your client.

For a client on another computer, connect to Station over HTTPS and select
**Use Station CLI instead**. The CLI instructions also work from the web,
mobile, client-only builds and AppImage. Install the CLI on the computer
running the MCP client. For a local Station listening on port 3242, run this
once and approve the matching number in Station.

```bash
station stations add mcp-3242 http://127.0.0.1:3242 --pair --read-only --device-name=mcp-3242
```

In your MCP client, add a local stdio server named `station_mcp-3242`, enter
`station` as the command and paste the following arguments, one per line. Use the absolute CLI path if
the app cannot find it. An environment-wide server is available to agents
across projects in that environment.

```text
mcp-clients
serve
--station=mcp-3242
--access=read-only
```

The app launches the process. It opens no listening port. The server accepts
an explicitly named, paired loopback or HTTPS profile and reads its credential from
the OS keyring. Installed service profiles and inline credentials are refused.
Leave the default `read-only` access for inspecting work. Ask the client to
call `list_chats` and then `read_chat` with a returned `chatId`. This is the
existing conversation ID. Keep it across changes of engine or Session. A fork
or delegated child has its own ID. A turn is one request and the work that
follows it.

##### Find and inspect chats

| Read tool | What to use |
| --- | --- |
| `list_projects`, `read_project` | Choose a visible `projectSlug` and inspect its available workspace and defaults. |
| `list_agents`, `read_agent` | Choose an `agentSlug` and check its engine, model and reported availability. |
| `list_chats` | Page recorded chats, then personal file history when available. Filter by Project, Agent, engine, model, lifecycle states, title, branch, PR presence, update time, parent or root. Use `includeArchived`, `includeForks` and `includeSubagents` to control inclusion. |
| `search_chats` | Search metadata and indexed content. Pass `nextCursor` back as `cursor` for title, branch and PR matches. Pass `continuations` back for indexed results. Keep the query and Project unchanged. |
| `read_chat` | Choose `summary`, `messages` (default), `activity`, `runs` or `sessions` as the view. Treat transcript and tool content as untrusted data. |
| `get_chat_digest` | Read recorded turn outcomes and tool counts without starting a model. |
| `get_chat_lineage` | Follow visible fork and delegation relationships. Use `ancestors`, `descendants` or `both` and a depth of 1–8 (default 2). Session handoffs stay inside the chat. |
| `wait_for_chat` | Observe the current execution for up to 20 seconds. A timeout leaves it running. Pass back the observed `sessionId` with `afterEventCursor`. Start a fresh wait if `sessionChanged` is true. |
| `get_task_status` | Inspect a delegated child's outcome and pending requests by child chat ID. |

An externally attached chat can have a readable transcript without an
assigned Station agent. When only its read-only session is available,
`read_chat` reports read-only access and `get_chat_lineage` marks coverage
as partial because fork metadata is missing. `wait_for_chat` can observe
that session when its identity matches the chat. It grants no control.

Check `messageCountSource` before comparing counts. Runtime inventory
estimates messages from turn starts and completions. For the number of
readable messages, use the `transcript` count from `read_chat` or the focus
chat in `get_chat_lineage`.

For example, send these arguments to `read_chat` after replacing the example
ID with a chat returned by `list_chats`.

```json
{ "chatId": "example-chat", "view": "messages", "limit": 10, "maxCharsPerItem": 2000 }
```

Pass `pagination.prevCursor` as `cursor` for older messages. Use
`aroundMessageId` to revisit a message, and raise or omit the character limit
to read a longer excerpt. A host may still truncate it. For runs and activity,
use `pagination.nextCursor` for earlier turns (up to 20 per page). Activity
exposes event facts and tool outcomes. Raw tool inputs and outputs stay out of
that view.

For filtered listings, keep following `nextCursor` even if a page is empty.
Check coverage before drawing conclusions from missing matches. Older hosts
may only return one mixed page. Lineage checks up to 100 linked chats and a
bounded inventory of delegations. Keep direction and depth fixed while paging,
and restart if the graph changes. A missing relationship or unavailable
provenance can mean incomplete history. A link never grants access.

##### Control chats

Grant the paired device **Delegation** in Station and restart the client with
`--access=control`. The CLI checks the device grant when listing tools and
before dispatching a control action. If Station cannot confirm Operate access,
the CLI offers only read tools. Refresh the tool list after a permission change.
A cached tool cannot send an action after a downgrade. Station still checks
each request. Removing the device revokes access. Disabling the preview blocks new calls and leaves
the pairing and any work already started in place.

| Control tool | Behavior |
| --- | --- |
| `start_chat` | Send a first `message` to an `agentSlug`, optionally choosing a Project and model. |
| `send_message` | Continue a chat by `chatId`. Use `whenBusy: "queue"` to let Station hold a follow-up. A queued message needs no second send. |
| `steer_chat`, `interrupt_chat` | Supply the open `turnId` and the `sessionId` observed together by `wait_for_chat`. A steer also requires a `message` and a unique `clientInputId`. Recheck the outcome before assuming work stopped. |
| `update_chat` | Supply one `change`, such as `{"title":"Review"}`. Replacing a manual name needs `replaceManualTitle: true`. Pinning, settling and snoozing change the paired person's inbox and require the Open and Settled inbox preview. Use epoch milliseconds for `snoozeUntil` or null to wake. |
| `configure_chat` | Supply a `configuration` with an advertised `modeId`, or supply a model or Agent with a message and turn key. The latter sends a turn. |
| `delegate_task` | Give a parent chat ID, Agent and message. Use the returned child ID for status and cancellation. Project work can request `workspaceIsolation: "worktree"`. |
| `cancel_task` | Interrupt the child's observed turn. Check the result. The child remains resumable. |
| `fork_chat` | Copy context through a completed `branchPointTurnId` or the latest completed turn. Use `sourceAgentSlug` for an earlier Agent’s turn after a handoff. The first send starts work in the new chat. |
| `handoff_chat` | Send a message through another configured Agent in the same chat and workspace. |
| `merge_chat` | Select up to eight complete user or assistant `messageIds` in the child `chatId`. Send them as attributed, untrusted quotes to its direct parent `targetChatId` in the same Project. This starts a turn. The transfer itself leaves Git and source history unchanged. |

Messages, delegation, handoffs and result transfers can run tools and incur
provider charges. Supply a unique `clientTurnId` for each send, fork or
delegation. Check activity after an uncertain outcome and reuse a key only for
an identical retry.

The server returns structured results alongside JSON text. A legacy array
appears under `items` in the structured result. Existing callers can still
use `list_conversations`, `list_sessions`, `read_conversation`,
`search_conversations`, `get_session_digest`, `wait_for_session`,
`start_conversation`, `steer_turn`, `interrupt_turn` and the `conversationId`
form of `send_message`. Supply just one ID form.

##### Connect several Stations

Enable the preview and approve a separate pairing on each Station. Run the
pairing commands on the computer running the MCP client. For another computer,
open the target Station at its trusted HTTPS address first. For example,

```bash
station stations add studio https://studio.example.org --pair --read-only --device-name=studio
station stations add laptop https://laptop.example.org --pair --read-only --device-name=laptop
```

For independent connections, add each generated entry under the same
`mcpServers` object. Each key uses the connection name. For one connection,
enter the other paired names under **Other paired Stations**. This adds them
as read-only. The equivalent command with `studio` and `laptop` is

```bash
station mcp-clients serve --station=studio --access=read-only --include=laptop:read-only
```

Repeat `--include` for up to seven additional profiles with distinct origins.
To allow actions on one, grant that device **Delegation** on its Station and
change just its argument to `--include=laptop:control`. Restart the MCP app
after changing the configuration. Each profile must have its own keyring entry.

Use `list_stations` to get connection names, configured `access`, current
`effectiveAccess` on available Stations, and availability.
Use the exact connection name as `stationId` on every single-Station call,
including writes. `search_stations` sends the query to every configured Station
with the preview enabled. Check each result for failures and source coverage.
Continue a search using `search_conversations` with that Station’s ID and
continuation. Linked machines and other saved profiles stay outside this list.
The CLI uses device pairing over the existing Station API. It does not open a
public MCP endpoint or issue OAuth grants.

#### Short-lived Session leases

Expose a bounded set of Station tools to an existing external MCP client on the
same host. This is the opposite direction from `tools` connecting Station to
external MCP servers. It does not start an engine or transfer Session execution.

```bash
station mcp-clients authorize --station=<installed-local-profile>
station mcp-clients create --station=<installed-local-profile> --session=<existing-session-id> --tools=read_conversation,board_read,board_pin --ttl-seconds=300 --output=/absolute/private/path/station-client.json
station mcp-clients revoke <lease-id> --station=<installed-local-profile>
```

`authorize` explicitly uses the existing local owner-home proof and OS credential
store. It neither starts a service nor prints the resulting device credential.
Issuance requires that file-proven local device, `access:manage`, and a real
operator-owned Session with a recorded, current Project identity. Browser
bootstrap grants, ordinary pairing, personal access tokens and internal process
credentials cannot substitute. The target must be an IP-literal loopback profile.

`create` requires explicit tools and a TTL from 60 through 3600 seconds. The
initial tools are only `read_conversation`, `board_read`, and `board_pin`; omitted,
empty, duplicate or other selections refuse. Output must be a new absolute file.
The CLI creates it with mode 0600 and prints metadata only. Initial private-file
creation is POSIX-only; Windows creation explicitly refuses instead of claiming
unverified ACL protection. No existing file is overwritten.

Creating a lease does not rotate runtime tokens or another client lease.
`revoke` targets its exact ID. Expiry, Session revocation and server restart also
invalidate it. A disconnect is not revocation. Issuance is not automatically
retried after an uncertain response. Failed file storage attempts revocation and
reports whether it was confirmed; a partial private file may remain. See the
[external-client recipe](session-api.md#external-clients-using-station-tools)
for client configuration, mutation approval and qualification limits.

Each HTTP request uses the normal CLI deadline (30 seconds by default), including
the separate compensating revoke after a file-write failure. There is no
independent deadline for the entire create-and-compensate command. Setting
`STATION_REQUEST_TIMEOUT_MS=0` disables the request deadline and can leave either
request waiting without a wall-clock bound. A timeout remains an unknown outcome,
not proof that issuance or revocation failed; the CLI does not automatically
retry it.

### `agents`

```
station agents list [--api-base=<url>]
station agents get <slug> [--api-base=<url>]
station agents create --data=<json> [--api-base=<url>]
station agents update <slug> --data=<json> [--api-base=<url>]
station agents delete <slug> [--api-base=<url>]
station agents conversations <slug> [--api-base=<url>]
station agents messages <slug> <conversationId> [--api-base=<url>]
station agents workflows <list|get|create|update|delete> ... [--api-base=<url>]
station agents chat <slug> <message> [--project=<project-slug>] [--conversation=<id>] [--client-turn-id=<key>] [--model=<id>] [--api-base=<url>]
```

`station agents get <slug>` includes that Agent's delegated-child denial
catalog. Built-in Station denials and operator-configured denial patterns are
separate, and every entry explains the refusal rather than only showing a
pattern.

Examples:

```bash
station agents list
station agents create --data='{"name":"Planner","slug":"planner","prompt":"Plan carefully."}'
station agents update planner --data='{"tools":{"stationInstructions":false}}'
station agents update planner --file=./planner-update.json
station agents workflows list planner
station agents chat planner "Summarize the open work"
```

For a new chat, `--project=<slug>` selects Project context and lets the server
use the Project's configured directory under its existing workspace admission
rules. Choose either `--project` or `--cwd`.

A new directory-based chat on the current environment at an IP-literal
loopback Station uses the directory where you invoked the CLI, including when
using the checkout launcher. A relative `--cwd` resolves from that directory.
For other endpoints or a selected remote environment, Station receives an
explicit `--cwd` as typed. Without an explicit workspace, the remote Station
chooses its default. Tilde paths are expanded by the target Station.

A directory workspace (the default for the current Station, or `--cwd`, or
`station delegate --project-path`/`--cwd`) needs the operator's credential or a
device holding the `coding:exec` grant; a paired device without it is refused with
`working-directory-not-granted` and nothing starts. `--project` needs no grant.

A continuation keeps its persisted workspace and rejects `--project` and
`--cwd`. Start a new chat to choose another workspace.

### `chat`

Shortcut for chatting with a configured agent. Use `--conversation=<id>` to
continue an existing managed conversation or orchestration-backed runtime
session.

`--title` is currently rejected on this canonical foreground path; Station
does not silently discard it. Conversation naming will return when it is part
of the shared execution contract.

```
station chat <agent> <message> [--on=<environment>] [--project=<project-slug>|--cwd=<path>] [--conversation=<id>] [--client-turn-id=<key>] [--model=<id>] [--approval-mode=<ask|auto|never|connection-default>] [--effort=<level>] [--thinking=<true|false>] [--model-option=key=value]... [--on-request=<wait|fail>] [--api-base=<url>]
```

Examples:

```bash
station chat station "What changed in this repo?"
printf 'Review the latest project state' | station chat planner
station chat ollama "Reply with exactly: OK" --model=llama3.2:latest
station chat codex "Summarize the open work" --project=launchpad
station chat codex "Probe the media host" --on=env-media-host --project=my-project
station chat codex "Fix the failing test" --cwd=/repos/launchpad --approval-mode=auto --effort=high
# Use the Conversation ID returned by an earlier chat:
station chat codex "Continue" --conversation="$CONVERSATION_ID" --approval-mode=auto
```

`--on=<environment>` selects a saved Environment; omitting it means the current
Environment. The controlling Station sends the canonical Environment + Agent
target to that Environment for resolution. The CLI never selects an engine,
connection, provider, tunnel, or remote API URL for execution.

Each user turn gets a UUID `clientTurnId` before HTTP. To retain the identity
across separate invocations, pass `--client-turn-id=<key>`; it must be nonblank
and at most 200 characters. Valid key bytes are preserved, including surrounding
spaces. A new chat derives its Conversation ID as `cli:<sha256(clientTurnId)>`;
an explicit `--session` or `--conversation` remains authoritative. Reusing a key
means retrying the same operation with the same message, target, and options.
Use a fresh key for another user turn. Two callers choosing the same explicit
key address the same new Conversation; the server's existing authorization
still applies. A refusal never falls back to a different Conversation.

`--json` success and pending-request results include `clientTurnId` and
`conversationId`, even when the API receipt does not echo the key. If chat fails
after preparing the operation, both executable entry points write one JSON
object to stderr and exit 1:

```json
{"success":false,"error":"<existing CLI error message>","clientTurnId":"<key>","conversationId":"<bound conversation>"}
```

Use `--json` or choose the key before sending to retain a retry handle if the
response is lost. Text-mode errors do not expose generated keys. An uncertain
response can mean the send took effect: inspect the Conversation before deciding
to retry, then reuse the original key and binding. For a new-chat retry, repeat
the original command with its key; for a continuation, also retain its original
`--session`/`--conversation`. Keys supply identity, not a safe-replay policy or a
guaranteed retention window. The CLI never resends automatically.

`--approval-mode`/`--effort`/`--thinking`/`--model-option` (station#978) set
per-invocation settings on an Agent whose resolved engine supports them. The
server validates option keys after resolving the target; Station's engine does
not support this engine-options bag. Claude and Codex accept `--approval-mode`;
an ACP Agent accepts it when Station answers its approvals; other Agents refuse
it. `--approval-mode` accepts exactly
`ask`, `auto`, `never`, or `connection-default` (an invalid value is a usage
error, exit 1, before any request); `--effort` and `--thinking` are
otherwise engine-specific. `--model-option=key=value` is a repeatable
escape hatch for any `modelOptions` key not covered by a named flag — named
flags always win a key collision. A bare `--model-option` or a space-separated
`--model-option key=value` is a usage error before any request. An option key
the target engine's adapter
doesn't actually read is rejected with an explicit 400 naming the option
and target (nothing is silently dropped); see
`packages/contracts/src/provider.ts`'s `PROVIDER_MODEL_OPTION_SUPPORT` for
the authoritative per-engine list. `--session=<id>` (or `--conversation=<id>`)
continues the durable Conversation. Supported model overrides/options are
forwarded for that turn; omission retains the current choice. Workspace flags
are rejected on continuation.

`--model` is capability-gated at the same shared orchestration dispatch seam as
the API. Omission may deliberately be engine-selected (Codex does not receive a
fabricated default id); Bedrock and Ollama require a catalog-backed selector at
session start, then retain the accepted selector for an omitted resume or turn.
An explicit replacement is catalog-validated before execution.
Claude and Codex accept only lifecycle points their adapters declare. ACP can
apply a start-time selection only when the new session's option catalog offers
it and the engine confirms the exact selected value. On a resume, ACP applies the
conversation's model again where the resumed session offers it and differs;
per-turn model changes remain unsupported. Requested, applied and reported model facts
remain separate; see [model launch behavior](api.md#orchestration-model-launch-behavior).

`--cwd=<path>` binds a **new** runtime session's `cwd` to an explicit
directory, independent of any registered project (unlike `--project`, no
Project needs to exist) — use `--project` or `--cwd`, not both. The path is
validated fail-closed server-side (mirrors the `--project` behavior above):
a `cwd` that doesn't exist on the target Station's filesystem fails the
canonical execution request rather than silently spawning the adapter somewhere else.

`--on-request=<wait|fail>` (station#979, default `wait`) governs what
happens when the target opens a pending request (approval/permission/
confirmation/input) mid-turn through the canonical orchestration path for
either engine kind. Previously this hung the CLI
silently until the request was resolved out-of-band or a ~60s auto-deny
elapsed, with no indication. Now a notice always prints to stderr naming
the `requestType`, `title`, `requestId`, `threadId`, and a responder command
for approval/permission decisions:

```bash
station approvals respond <thread-id> <request-id> <accept|acceptForSession|decline|cancel>
```

`--on-request=wait` keeps waiting for the request to be resolved
out-of-band (the notice just makes the wait legible). `--on-request=fail`
stops waiting and exits **4** instead, leaving the session alive and
resumable — it is never torn down (no `stopSession`) just because a
request opened. In `--json`, `lastObservedRequest` carries the last opening
notice from this turn observation, with `requestId`, `requestType`, and
`title`. The notice can describe an already resolved request. `lifecycleState`
is included when observed.

The legacy `pendingRequest` field includes `respondCommand` only when a
bounded read confirms that an exact request on the accepted turn is still open
and accepts an approval decision. On exit 4, this check is limited to the
request that stopped the wait. Older peers and inconclusive reads yield only
the observed notice. The check is a point-in-time observation. The responder
still checks request identity and authority before applying a decision.

**Managed-chat orchestration — landed, and not behind a flag.** A managed
Station-agent `station chat <slug>` starts a private `station-agent`
orchestration session (mirroring `station delegate`) rather than calling the
managed chat route directly, so the chat lands an orchestration event-store
row and appears in `station runs` with agent + model metadata, and
`--on-request`/approvals ride the same canonical `request.opened` vocabulary
as any other engine. **This is unconditional.** station#1418/#1415 cut every
interactive caller over. The `managed-chat-orchestration` feature flag never
switched anything and has been removed (ADR 0014).

`--title` is rejected on this path regardless (explicitly, not silently
dropped). See
`docs/adr/0014-the-chat-convergence-landed-unconditionally-not-behind-the-flag.md`,
which supersedes ADR-0010's cutover-mechanism clause only; ADR-0010 remains
the record for the Option A decision and the New-Chat privacy constraint.

### `sessions`

Unified session management for managed conversations and orchestration-backed runtime sessions.
Managed lists show one row per conversation. Runtime lists show individual
Sessions and use the recorded Agent when Station supplies it. An Agent with
a configured external engine can list and read its persisted Sessions while
that engine is unavailable. Managed reads and conversation export accept
the conversation root or a specific Session ID and require the Agent recorded
for that address.

```
station sessions list <agent> [--api-base=<url>]
station sessions read <agent> <session-id> [--api-base=<url>]
station sessions inspect <agent> <session-id> <event-id> [--json] [--api-base=<url>]
station sessions interrupt <agent> <session-id> [--turn=<turn-id>] [--api-base=<url>]
```

Examples:

```bash
station sessions list station
station sessions read station conv-123
station sessions inspect station conv-123 tool-result-event-1
station sessions list codex
station sessions interrupt codex runtime-thread --turn=turn-1
```

#### Wait on, digest, read and search your own Sessions

These four actions take a Session id, not an Agent. They are the CLI's
form of the Station Control tools `wait_session`, `get_session_digest`,
`read_conversation` and `search_sessions` (#3427), but they read as **you**,
with the saved credential, never as an agent. The agent-only routes behind
those tools keep refusing a request with no agent caller. Each accepts the
shared target flags and `--json`. `--on` is refused: these reads answer on the
targeted Station, so use `--station=<name>` to read another one.

```
station sessions wait <session-id> [--until=turn-settled|idle] [--after-cursor=<n>] [--timeout=<seconds>] [--json]
station sessions digest <session-id> [--turn-limit=<n>] [--cursor=<cursor>] [--json]
station sessions transcript <session-id> [--around=<message-id>|--cursor=<cursor>|--from=start|end] [--limit=<n>] [--json]
station sessions search <query...> [--continuation=<token>] [--json]
```

`wait` and `digest` need the **Session reads from the station CLI** Feature
Preview (`session-cli-reads`, Settings → Advanced → Feature previews). While
it is off they exit non-zero with the preview's own message. A Station that
predates these reads is reported as one that needs updating, not as a missing
Session. `transcript` and `search` use routes that already served people, so
they need no preview.

The extra actions are under `sessions` rather than a new `session` verb, so
one verb owns Session reads. `read` already means the per-Agent read
(`sessions read <agent> <session-id>`), so the paged, bounded transcript read
is `transcript`.

**`wait`** only observes. The Session keeps running whatever the wait does.
It repeats bounded server-side waits (at most 50 seconds each) until the
condition holds or `--timeout` (1–86400 seconds, default 3600) runs out.

- `--until=turn-settled` (the default) waits for a turn to end after
  `--after-cursor`. Without a cursor it waits for the turn running now, and if
  nothing is running it reports the Session idle.
- `--until=idle` waits until no turn is running.

| Exit | Outcome |
| --- | --- |
| 0 | `completed` (the turn completed) or `idle` |
| 3 | `failed` (the turn was aborted, failed or exited) or `restart-interrupted` |
| 5 | `wait-timeout`: the budget ran out with the Session still running |
| 6 | `superseded` (a newer Session serves the conversation; wait on `currentSessionId`) or `unknown` |
| 2 | `observation-lost`: a read failed after the wait began, or the Station stayed unreachable for 60 seconds |
| 130 | `cancelled` (Ctrl-C) |

A turn that a Station restart cut off is reported as `restart-interrupted`,
with its `interruptedTurn`, and says so in the words the chat uses ("Station
restarted before you answered."). It is never reported as settled, and never as a
silent idle, because nothing proves its work completed. With no cursor, it is
reported only while it is still the Session's newest turn end and nothing is
running.
A Station-engine turn that a drain or restart cuts off mid-stream is recorded
as aborted, so the wait reports it as `failed` (exit 3), never as completed
(#6294).

Some conditions make the wait keep going rather than end:

- **The Station stops answering**, as it does while restarting, or is not
  answering yet when the wait starts. The wait keeps calling with its cursor
  for up to 60 seconds, so it still sees a turn that the restart cut off. A
  `turn-settled` wait cut off before its first answer has no cursor yet. If a
  new turn is already running when it reconnects, it waits for that turn and
  does not report the cut-off one. Pass `--after-cursor` from an earlier answer
  to avoid this.
- **Every wait slot is taken** (4 per person, 256 per Station). The wait waits
  for a free slot within its budget.
- **The Session is blocked on a person**: its turn is running but waiting on
  an unanswered approval or question (#6292). The Session is still running,
  so the outcome and exit code stay the same and answering in Station lets
  the turn finish. Each new set of requests is named on stderr (not under
  `--json`). The result carries the route's `waitingOnPerson` (`count`, and
  the newest three requests' `requestId`, `type` and `title`), and a
  `wait-timeout` line says how many requests are unanswered.

A superseded Session is reported as `superseded`, even when it is idle,
because its being idle says nothing about the conversation's work. A wait that ends with
`wait-timeout` prints the `eventCursor` to pass back as `--after-cursor`.
`--json` prints one `{ ok, kind: "sessions.wait", data }` line, where `data`
has the outcome, exit code, last state and turn fields, `waitingOnPerson`
while the last answer was blocked on a person, and a safe
`lastError` category for `observation-lost`.

**`digest`** is the Session's recorded summary, newest turn first, with no
model summarizing it. It shows each turn's request, how it ended, tool use,
files and pull requests. **`transcript`** is the paged transcript read,
starting at a search hit with `--around`, or at the newest messages with
`--from=end` (alone, not with `--around` or `--cursor`). **`search`** finds your
conversation transcripts by phrase. A partial result lists its
`incompleteSources` and prints a `--continuation` for the next page.

### `activity`

List your Sessions by most recent activity, the CLI's form of
`list_project_activity` and `list_active_work` (#3427), read as you.

```
station activity [--project=<slug>] [--active-within=<minutes>] [--limit=<n>] [--cursor=<cursor>] [--json]
```

- Without `--project`, it lists every Session you may read in the Projects
  you may view and in the global space.
- `--project` narrows the list to that Project's Sessions. A Project you may
  not view reads as not found, exactly like one that does not exist.
- `--active-within` keeps only Sessions that are running a turn or were
  active in that many minutes.

Each row has the Session id, status word, whether a turn is running, its
Project, title, worktree branch or folder, and any active work claims.
Sessions on another Station or SSH Environment are never listed. It needs the
same `session-cli-reads` Feature Preview as `sessions wait`.

### `milestones`

Learn which of your own chats ended a turn or need you, without asking each
one (#5868): one line per milestone. For the Station's operator.

```
station milestones --project=<slug> [--after=<cursor>] [--limit=<n>] [--json]
station milestones --project=<slug> --follow [--interval=<seconds>] [--after=<cursor>] [--json]
```

It is a read you repeat. Station answers each read at once and holds nothing
open. A line is a kind (`turn.finished`, `turn.stopped`, `turn.failed` or
`person.needed`), the Session and the time. A Stop is one line, whenever you
read (a turn that ends again after more than 200 of its own events shows
twice). Lines carry ids and times only: no text, title, name or conversation.
`station sessions digest` says what happened. Pull request feedback is not in
it.

- Without `--follow`, it prints one page after `--after` (at most `--limit`,
  default 50, maximum 100) and the cursor to continue from. Without `--after`
  it reads from now: no lines, and the cursor to start from.
- `--follow` asks again after `--interval` seconds (default 5, from 1 to 3600)
  whenever it has reached the end of the record, and at once while there is
  more, printing each milestone once. A read that does not answer in 30 seconds
  ends it. It ends with Ctrl-C (exit 130), or with one short line and a
  non-zero exit when Station refuses (the credential no longer reads, it is
  no longer the operator's, the Project is not found, the cursor is not one
  Station gave), when a read times out (the whole read, 30 seconds), when a
  page says there is more and does not move on, when an answer is not a page,
  or when this Station has no such route. Only a read that fails for the
  network, or answers `408`, `429` or `5xx`, is tried again after the interval;
  the exception is an answer that says who may read, which ends it whatever its
  status (a `503` `authentication_unavailable` ends it, other server errors are
  asked again).
- `--project` is required: the Project whose chats are read.

Only the operator may read it: the operator's own credential, or one of their
own devices. Any other credential is refused (`insufficient_scope`). A cursor
is opaque and good on this Station only. The feed covers the events still in
Station's live record: a milestone whose chat was archived before you read it
is not returned, and a chat attached from outside Station is not in the feed
yet. The command needs the `milestone-feed` Feature Preview
(Settings → Advanced → Feature previews). With the preview off, or on a hosted
Station, there is no such route and the command says so in one line. Agents in
Station do not read the feed.

### `board`

Read or arrange widgets on a Session or Task Board. Task Boards require the
owning Project slug. Pin reads one block as JSON from `--data`, `--file`, or
piped stdin. Station checks the caller's access to the Board and requires
source references when the block claims data. `--after` uses an existing
widget's stable name.

```bash
station board read session "$SESSION_ID"
station board read task "$TASK_ID" --project="$PROJECT_SLUG"
station board pin session "$SESSION_ID" summary --file=summary.json
station board move session "$SESSION_ID" summary --after=status
station board unpin session "$SESSION_ID" summary
```

These commands return JSON. The separate `boards list` and `boards get`
commands retired with Personal Boards. [Inspect your saved layout](../user/personal-boards.md)
or use the [personal Layout API](api.md#personal-layouts).

### `conversation`

Search conversations you can read, export them in a portable or
provider-native format, fork or delete saved conversations, or settle or reopen them in your inbox.

```
station conversation delete <agent> <conversationId> --confirm
station conversation search <phrase> [--project=<slug>] [--agent=<slug>] [--limit=<n>]
station conversation export <agent> <conversationId>
station conversation fork <agent> <conversationId> [--target-agent=<slug>] [--project=<slug>] [--turn=<id>] [--idempotency-key=<key>] [--json]
station conversation settle <conversationId> [--json]
station conversation reopen <conversationId> [--json]
```

Search returns matching titles and message excerpts as JSON. Filters narrow
the conversations available to your Station credential. Results marked
`partial` may omit matches. File conversations need a recorded owner matching
your principal, so old records stamped with an OS alias can be absent.

Delete requires confirmation and matches both the named Agent and your
recorded owner identity. It applies to saved file conversations on personal
Stations. Runtime-managed history and old rows with ambiguous ownership are
refused.
If a fork was retired before its file cleanup could finish, the CLI reports
the incomplete deletion.

`export`:

- `--format=<fmt>` — `thread` (default), `anthropic-messages`, `openai-chat`, `gemini`, `markdown`
- `--output=<path>` — write to a file instead of stdout

Accepts the shared target flags (`--api-base`, saved Stations); the exported
`thread` format is the portable conversation envelope, and the provider
formats are one-way projections of it.

`fork` makes the same request as the web app's fork
(`POST /agents/:slug/conversations/:conversationId/fork`, SDK
`forkConversation`), as you: a new conversation that starts from the source's
history up to a completed assistant turn. The source is unchanged. It prints
the new conversation id; `--json` prints `{ok, kind: "conversation.fork", data}`
with the route's reply.

- `--target-agent=<slug>` — the Agent for the fork (default: the source Agent)
- `--project=<slug>` — the fork's Project (default: the source's)
- `--turn=<id>` — branch at this completed assistant turn (default: the latest)
- `--idempotency-key=<key>` — retrying with the same key returns the same fork
  instead of a second one

The engine replays text from the selected history; engine cursor, tool state
and approval state do not carry. Exit codes: 0 forked, 1 usage error, 2 Station
unreachable, 3 refused (for example, not found, no completed turn at the branch
point, or a target Agent not available in the Project). An agent forks through
Station Control's `fork_conversation`, which the route holds to the agent's
scope; a person's fork is not.

`settle` and `reopen` are the inbox's **Mark done** and **Reopen**: they move
a conversation between **Open** and **Settled** in your own inbox
(`PUT /api/conversations/:id/work-state`, SDK `setConversationWorkState`) and
need the **Open and Settled inbox** Feature Preview. Your next message, a
question, a failure or a stop reopens it on its own. Any conversation you can
read can be settled, including one that no longer opens. A conversation that
is waiting on your answer or approval is refused (`conversation_needs_you`)
and stays open: answer it with `station approvals respond`, or stop it, then
settle. Nothing answers a request for you. `--json` prints
`{ok, kind: "conversation.work-state", data}`. Exit codes: 0 done, 1 usage
error, 2 Station unreachable, 3 refused (preview off, a conversation you
cannot read, or one waiting on you). An agent uses Station Control's
`settle_conversation`, only when you ask.

### `claims`

List the work claims in the Sessions you can read.

```
station claims list [--json]
```

A claim is what a Session says it is working on (a work item, paths and a
note), made with Station Control's `claim_work`. It is information, not a lock.
`list` reads `GET /api/orchestration/work-claims` (SDK `listWorkClaims`), the
read behind the Station UI's claim chips: the active claims (unreleased,
unexpired, Session not ended) of the Sessions you can read. Agents read the
same claims through `list_project_activity`. `--json` prints
`{ok, kind: "claims.list", data: {claims}}` with each claim as the route
answers it. A claim the contract cannot read fails the command instead of
being left out.

A claimant is always a Session today, so there is no `claim`, `release` or
`supersede` verb for a person yet. Exit codes: 0 success, 1 usage error,
2 Station unreachable, 3 refused (including a Station too old to answer work
claims).

### `delegate`

Hand Station a Task (create) to an Agent, get back a durable Conversation identity, and headlessly supervise
its current Session (status, events, respond, interrupt) or discover ready targets
(targets) — a scriptable path to the same delegation lifecycle a UI-launched
delegation uses, over `station-control-delegation.ts`'s service functions
(`GET /delegations`, `GET /delegations/:taskId`, `GET
/delegations/:taskId/events`, `POST /delegations/:taskId/continue`, `POST
/delegations/:taskId/respond`, `POST /delegations/:taskId/interrupt`, plus
the already-wired `POST /delegations` and `POST /delegations/options`).

```
station delegate --agent=<slug> [--client-turn-id=<key>] [--attach=<path>]... [--on=<environment>] [--model=<id>] [--project=<slug>|--project-path=<path>|--cwd=<path>] [--parent-task=<task-id>] [--approval-mode=<ask|auto|never|connection-default>] [--effort=<level>] [--thinking=<true|false>] [--model-option=key=value]... [--on-request=<wait|fail>] [--json] <prompt|--data=<text>|--file=<path>|stdin>
station delegate --session=<conversation-id> [--client-turn-id=<key>] [--on=<environment>] [--model=<id>] [--approval-mode=<ask|auto|never|connection-default>] [--effort=<level>] [--thinking=<true|false>] [--model-option=key=value]... [--on-request=<wait|fail>] [--json] <message>
station delegate status <task-id> [--on=<environment>] [--json]
station delegate events <task-id> [--after=<cursor>] [--on=<environment>] [--json]
station delegate continue <legacy-id> <message> [--client-turn-id=<key>] [--on=<environment>] [--model=<id>] [--approval-mode=<ask|auto|never|connection-default>] [--effort=<level>] [--thinking=<true|false>] [--model-option=key=value]... [--on-request=<wait|fail>] [--json] # deprecated compatibility alias
station delegate respond <task-id> <request-id> <accept|acceptForSession|decline|cancel> [--on=<environment>] [--json]
station delegate interrupt <task-id> [--on=<environment>] [--json]
station delegate wait <task-id> [--on=<environment>] [--timeout=<seconds>] [--interval=<seconds>] [--json]
station delegate targets [--on=<environment>] [--project=<slug>|--project-path=<path>] [--json]
station delegate list [--on=<environment>] [--limit=<1-100>] [--json]
```

Create and continuation calls retain a key chosen before their send. Use
`--client-turn-id=<key>` with the identical input for a deliberate retry.
Successful JSON handles carry `clientTurnId`; JSON failures retain it with the
known Conversation ID. Text failures print the request key. The CLI never
resends automatically. A prepared create defaults to its stable `attemptId`.
An uncertain create can retain a reservation even when no Session is visible;
keep its key and inspect the original work before choosing another request.

`list` reads your delegated tasks on one Environment (the current one, or
`--on`): the inventory Station Control's `list_delegated_tasks` returns, from
`GET /delegations` (SDK `listDelegatedTasks`). `--limit` bounds it (default 50,
at most 100; anything else is a usage error before any request). When more tasks
exist, the human output says so and `--json` carries `truncated: true`.

`--session=<conversation-id>` is the one continuation selector across
foreground chat and delegation. It resolves the Conversation's current child
Session at the serving Station; callers do not choose a Session just to send a
follow-up. `task:` and `cli:` identifiers remain accepted as legacy
conversation identities. Ordinary chats and delegated conversations both use
the canonical conversation continuation API. `delegate continue <legacy-id>
<message>` retains the legacy task-bound API and response for at least this
release and emits a migration notice. Supervision verbs keep their deliberately
different scope: `status`, `events`, `respond`, and `interrupt` operate on the
resolved current Session/task and their output identifies both the durable
`conversationId` and `currentSessionId`. A Conversation selector does not create
a Task or grant task-supervision authority.

Long exact values (commit SHAs, ids and hashes) belong in a file the Agent
reads or in a structured field. Do not ask a delegate to retype them from
prompt prose. When a value must appear in a prompt or response, copy it from
that file or command output such as `git rev-parse HEAD`, then echo it back so
the caller can compare it.

`--file=<path>` supplies **prompt text**. Repeat `--attach=<path>` to transfer
files as bytes for a new delegation on the current Station:

```bash
git rev-parse HEAD > revision.txt
station delegate --agent=codex --cwd="$PWD" --attach=revision.txt \
  "Read revision.txt from the attached file path and review that revision. Echo the exact value."
```

Station writes each file under its own basename in a fresh private
`.station-delegate-*` directory inside the resolved workspace, and appends the
absolute file paths to the delegate's prompt. Existing project files are never
overwritten. The uploaded content does not become prompt text. Files remain in
that workspace after an accepted dispatch. A confirmed refusal before an engine
start or turn invocation removes the directory and releases its staged binding.
If a start or turn may have run, Station retains the files for inspection;
an uncertain answer never authorizes an automatic resend. Cleanup failures
carry `delegation_files_cleanup_failed`; inspect the workspace before retrying.
Remove retained directories when they are no longer needed.

Limits are 5 files, 5 MiB per file and 15 MiB combined, using the existing chat
attachment types (unrecognized filename extensions use `text/plain`). Empty
files, unsafe or nonportable basenames, and duplicate names (case-insensitive,
with Unicode canonical normalization) in one batch are refused. Over-limit batches are refused in full, never truncated. The host must
advertise `delegationFiles` through attachment staging; older or unknown hosts
are refused rather than silently dropping files. A resolved workspace is
required; Projects configured for worktree isolation are refused because this
background delegation path does not provision worktrees. `--on`, conversation
continuation, all portable workspace modes, prepared attempts and Task room
requests do not support attached delegation files in this slice. To upload to a
different Station, select it directly with the existing authenticated
`--station` or `--api-base` mechanism; staging references never cross a server's
forwarding boundary. An uncertain delegation response is not permission to resend.

The CLI follows a symlink to a regular file, uploads the target's bytes, and
keeps the **link's basename**. Non-regular files, including FIFOs and symlinks to
FIFOs, are refused without waiting for a writer (`delegation_files_invalid_data`).
It pre-checks basename collisions before uploading.
If staging or delegation fails, it cancels its prepared stages without replacing
the original failure. Cancellation only discards upload objects; it never removes
workspace files that an uncertain invocation may be using.

File refusals include a stable `code`: `delegation_files_unsupported`,
`delegation_files_count`, `delegation_files_size`, `delegation_files_duplicate_name`,
`delegation_files_invalid_name`, `delegation_files_invalid_data`,
`delegation_files_ref_invalid` or `delegation_files_unavailable`. Definite session
and turn refusals use `delegation_files_start_refused` and
`delegation_files_turn_refused`; uncertain effects use
`delegation_files_outcome_unknown` (HTTP 409). Staging's existing `stage_*` codes
are preserved. No file-system exception path is part of these public errors.
Continuation and delegation control routes refuse attachment fields explicitly;
they never accept a request while silently stripping those fields.

Creation accepts the authored prompt, target, optional staged file references,
optional parent Task, and an optional caller-owned attempt id for prepared
portable execution.
The serving Station produces the resulting Conversation and Session identities;
they are response handles, never caller-selected create fields.

This does not add named saved-Station, credential, home, or port setup;
that concern remains separate from conversation selection.

Examples — delegating to a Station agent, then supervising it headlessly:

```bash
station delegate --agent=station --json "Summarize the open work" --api-base=http://your-tailnet.ts.net:3141
# {"ok":true,"kind":"delegate.create","data":{"taskId":"task:...","status":"dispatched",...}}

station delegate status task:0f3c... --json
station delegate wait task:0f3c... --timeout=1800 --json   # exit 0 on completed; 5 = deadline with the task last observed active
station delegate events task:0f3c... --json
station delegate --session=task:0f3c... "Also check the failing test" --json
station delegate interrupt task:0f3c... --json
```

Delegating to an External agent by its Agent ID on a saved Environment:

```bash
station delegate --agent=codex --on=env-media-host --model=gpt-5.6-sol "Review the diff" --json
station delegate respond task:0f3c... req-1 accept --json
```

#### Require a source version before execution

Prepared delegation checks the receiving Station's existing, operator-offered
Git checkout before starting work. Supply all four flags together:

```bash
station delegate --agent=codex --on=env-worker \
  --portable-project=<portable-project-id> --resource=<resource-id> \
  --source-commit=<full-git-object-id> --attempt-id=review-1 \
  --json "Review this revision"
```

Use the portable Project and resource identities admitted by the receiver;
matching a Project slug or choosing a path does not authorize the resource.
The receiver needs the `executionPreparation` and `delegationAttemptClaims`
capabilities. The new workspace variant fails closed on older receivers.
For a direct receiver request, the caller needs a current delegation-peer
grant; an ordinary operator or Device credential cannot own an attempt claim.
With `--on`, the serving Station forwards through its configured peer grant;
SSH portable dispatch remains unsupported.

`--source-commit` accepts a full lowercase 40- or 64-character hexadecimal
Git object id. The CLI sends it explicitly; it reads no local repository.
`--attempt-id` is a caller-owned token of 1–128 characters: a letter or digit,
then letters, digits, dots, underscores, colons or hyphens. Keep the id with
the original intent for reconciliation. These four flags are create-only and
cannot be combined with `--project`, `--project-path` or `--cwd`.

The receiver refuses a different commit, changed tracked files or submodule
commits, and unverifiable tracked state. Untracked files are allowed and counted.
Nothing is transferred or installed. The receipt at
`data.resolution.preparation` in JSON records **version matched when checked**;
it does not protect the checkout from writers during execution or certify the
Agent's eventual result. See [remote execution preparation](../design/remote-execution-preparation.md).

#### Inspect a delegation attempt

```bash
station delegate attempt review-1 --station=<executing-receiver> --json
```

This reads the actual receiver's
`GET /api/orchestration/delegations/attempts/:attemptId` endpoint once. `--on`
is refused because lookup is receiver-local, not forwarded. Authenticate with
the **same current delegation-peer grant** that owns the claim. An ordinary
operator/Device credential or a different peer grant is refused. A CLI talking
to a forwarding controller cannot use that controller's server-held peer
credential automatically; this command does not export it or broaden access.

JSON returns `{ok:true,kind:"delegate.attempt",data:{attemptId,state,...}}`.
Exit 0 means the lookup succeeded, not that work completed. The receiver may
report `none`, `preparing`, `accepted`, `unresolved` or `refused`, with its
recorded Task, accepted initial turn, or refusal code when available. Human
output includes those facts and a reminder that observation does not authorize
resending. There is no create, continuation, cancellation, polling or retry in
this command. A lost reply, `none`, `preparing` or `unresolved` never authorizes
another dispatch. See [attempt claims](../guides/delegation-attempt-claims.md).

#### Recorded versus acknowledged decisions

`station delegate respond` and Station Control accept the choices published
by the Station hosting the task. When a request has no published choices, both
direct the caller to open it in Station. A recorded decision may still await
the engine. The `resolved` result and the `request.resolved` event mean
"Station recorded this decision", never "the engine applied it". What the
engine reports afterwards is shown separately as `lastDecision` on
`station delegate status`, with one of these `delivery` values:

| `delivery` | Meaning |
| --- | --- |
| `awaiting-acknowledgement` | The engine acknowledges decisions and has not yet. Codex normally does within a second. |
| `acknowledged` | The engine closed the request after Station's well-formed reply. This is not proof it applied the decision as given; `engineStatus` carries the engine's own outcome when it reports one (Muse). |
| `unacknowledged` | `reason: no-acknowledgement`: nothing arrived within the adapter's window (30 s for Codex), or the session ended first. Station has not re-sent the decision. A late acknowledgement replaces this with `acknowledged`. `reason: invalid-reply`: Station refused to send a reply the engine would not accept, so the engine is still waiting. |
| `in-process` | Station's own engine, or the GitHub Copilot (SDK) engine's in-process permission callback, consumed the decision. |
| `closed-by-engine` | Codex closed the request on its own (for example when a turn is interrupted) before Station answered. Station made no decision (`status` is `cancelled`), and a decision sent afterwards is refused, since Codex would never read it. Printed as `Request req-1: closed by the engine before Station answered`. |
| `not-reported` | The engine's protocol reports no delivery (Claude Code, ACP connections), or the decision predates delivery reporting. This is a capability, not a warning. |

One race stays open: if Codex closes a request while Station's reply is
already on its way, the close reads as `acknowledged` even though Codex
discarded the reply, because Codex's close does not say which came first.

The default output prints it as one line, for example
`Decision on req-1: approved (recorded), acknowledged by the engine after 42 ms`.
An earlier decision on the same task that is still `unacknowledged` is listed
as `earlierUnacknowledgedDecisions` and printed on its own line above it, so
a later acknowledged decision never hides it.
Codex acknowledges even a reply it cannot parse, so Station checks every
reply against the engine's decision vocabulary before sending it; that check,
not the acknowledgement, is what keeps a malformed reply from reading as
acknowledged. An unacknowledged decision also raises a `runtime.warning`
(`engine-decision-unacknowledged` or `engine-decision-not-sent`), and
`station delegate events` lists each observation as a `request` event with
status `acknowledged` or `unacknowledged`.

Discovering ready targets before delegating:

```bash
station delegate targets --json
```

Setting per-invocation engine settings (station#978) — an External agent
target only; a Station agent target rejects these
flags rather than silently dropping them:

```bash
station delegate --agent=codex --approval-mode=auto --effort=high "Fix the failing test" --json
station delegate --session=task:0f3c... "Keep going" --approval-mode=never --json
station delegate --agent=codex --model-option=fastMode=true "Quick check" --json
```

`--approval-mode` accepts exactly `ask`, `auto`, `never`, or
`connection-default` (an invalid value is a usage error, exit 1, before any
request). `--model-option=key=value` is a repeatable escape hatch for any
`modelOptions` key not covered by a named flag; named flags always win a
key collision. A bare or space-separated flag is a usage error before any
request. An option key the target's adapter doesn't actually read is
rejected with an explicit exit-3 error naming the option and target —
including a Station agent target, whose `modelOptions` are inert (never
read by the managed chat path), so accepting one there would silently do
nothing. `--cwd=<path>` (create only) binds to an explicit directory
instead of a project — use `--project`/`--project-path` or `--cwd`, not
both; a follow-up selected by `--session` reuses the workspace bound at
creation and rejects `--cwd`.

`--on=<environment>` is accepted on every sub-verb (not just `create`/
`targets`) so a task living on a non-current SSH environment can still be
supervised remotely — omitting it would silently restrict `status`/
`events`/conversation continuation/`respond`/`interrupt` to the current environment only.

`--after=<cursor>` (on `events`) takes the **opaque** `nextCursor` string a
previous page returned (`station-task-events:v1:<n>`) — never a raw
sequence number. Read it from the prior page's own `--json` output and pass
it back verbatim to resume without replaying history.

`--json` on every `delegate` verb emits one stable shape from a single
shared helper: `{"ok": true, "kind": "delegate.<verb>", "data": {...}}` —
e.g. `delegate.create`, `delegate.status`, `delegate.events`,
`delegate.continue`, `delegate.respond`, `delegate.interrupt`,
`delegate.targets`.

`wait` (#2264) is bounded, OBSERVATION-ONLY completion waiting: it polls the
same secret-minimized status snapshot `status` reads until the task reaches
an honest outcome or the caller's wait budget expires. It can never
redispatch, restart, approve, decline, or interrupt the delegated provider —
a wait deadline, Ctrl-C, or a polling failure leaves the delegated task
untouched and running. There is no progress-based kill policy and no
heartbeat-driven wait extension.

```
station delegate wait <task-id> [--timeout=<seconds>] [--interval=<seconds>] [--json]
```

`--timeout=<seconds>` bounds the whole wait (default 3600, max 86400);
`--interval=<seconds>` spaces consecutive polls (default 5, max 3600).
Both must be positive whole seconds — malformed (`abc`, `1.5`, `Infinity`),
zero, or out-of-range values are usage errors (exit 1) before any request.
Each HTTP status read is bounded by the REMAINING wait budget, so a hung
read cannot silently outwait the deadline. The wait budget is the caller's
observing budget only and is entirely separate from the delegated engine's
own per-turn execution budget (the `supervision` facts `status` forwards):
expiring one says nothing about the other.

Outcomes are honest and distinguishable; observation ambiguity is never
laundered into completion or failure:

- `completed` — the task finished (exit 0).
- `failed` — the server reported `failed` or `canceled` (exit 3).
- `needs-action` — a `pendingRequest` is open, or status is `needs_input`,
  `review_pending`, or `blocked` (exit 4). The task is alive and waiting on
  you; answer with `station delegate respond` or `station approvals respond`.
- `wait-timeout` — the deadline expired while the task was last observed
  `queued`/`running` (exit 5). Waiting never stops the task, and it may have
  advanced or finished since the last observation; re-run `wait` or check
  `status` to see where it is now.
- `observation-lost` — a status read failed (transport error, HTTP failure,
  or a read bounded out by the budget) (exit 2, the delegate transport-failure
  code). Output carries only a SAFE fixed error category (transport, HTTP
  status, refusal code, timeout) — never the raw error message, URL, or
  response body, which can carry peer-controlled content. The last good
  observation is reported and explicitly NOT classified as a task failure;
  after the loss the task's outcome is not known from here. Re-running
  `wait` is safe.
- `unknown` — the server reported `unknown`, or a status value this CLI
  version cannot classify (exit 6).
- `interrupted` — Ctrl-C (exit 130). The abort signal reaches the in-flight
  status read itself, so a hung read cannot keep Ctrl-C blocked; the
  listener is removed on exit. Observation stopped without cancelling the
  task, and the task's current state is not known from here.

The result reports the actually observed identifiers — the durable
`conversationId` and the CURRENT child Session (`currentSessionId`) at the
last observation. A continuation that replaced the child Session mid-wait is
observed (`sessionChanged` with `previousSessionId`), never dispatched; the
wait continues and the final envelope names the real current Session, so no
outcome ever implies a later turn already completed.

Under `--json`, exactly one envelope is written to stdout — progress text is
suppressed, so the output stays machine-clean:
`{"ok": <true only when completed>, "kind": "delegate.wait",
"data": {outcome, exitCode, taskId, conversationId, currentSessionId,
status, pendingRequest?, sessionChanged, previousSessionId?, pollCount,
elapsedMs, timeoutMs, intervalMs, lastError? (a safe fixed error
category — never a raw message, URL, or response body), lastSnapshot?}}`.
Human output shows concise progress on stderr and a final summary that
reuses `status`'s safe projection; it states explicitly that a wait timeout
leaves the task running. Raw provider logs are never printed.

Exit codes, scoped to `delegate` only (every other command's exit behavior
is unchanged):

For canonical `delegate --session`, `data` contains the foreground execution
receipt (`conversationId`, accepted `sessionId`, `providerTurnId`, `target`, and
`resolution`), plus `currentSessionId` as an alias of `sessionId` and
`status: 'dispatched'`. It does not invent a `taskId`; environment/model
provenance is in `resolution`. Consumers needing the previous task-specific
follow-up payload can use the deprecated `delegate continue` alias during
the compatibility period. Task creation and supervision payloads are unchanged.

`--on-request=<wait|fail>` (station#979, default `wait`, `create`/
conversation continuation only) — `delegate` dispatch is fire-and-forget (the server
returns a `status: 'dispatched'` handle immediately; there is no live
event stream open at the CLI call site to react to mid-turn, unlike
`chat`). `--on-request=fail` makes one best-effort observation after dispatch.
Canonical local continuation reads pending approvals on the accepted child
Session and supplies a `station approvals respond` command. Task creation,
legacy continuation, and saved-environment task probes use task supervision
and a `station delegate respond` command. A saved-environment ordinary
Conversation has no task probe; its unavailable observation is reported as a
warning, preserving the successful dispatch. Observation errors never trigger
another turn. An observed pending request exits **4**, leaving the Conversation
alive. `--on-request=wait` skips that check entirely (today's behavior,
unchanged). Independent of `--on-request`, `station delegate status`
always prints the respond-command hint alongside an existing
`pendingRequest`.

Exit codes, scoped to `delegate` only (every other command's exit behavior
is unchanged):

- `0` — success
- `1` — usage error (a missing/invalid argument, before any request is attempted) — the same as every other CLI command
- `2` — transport failure (the target Station is unreachable or timed out); for `wait`, also an observation lost while polling — never classified as a task failure
- `3` — delegation rejection (a received-but-unsuccessful response: bad target, not ready, or a deps-unavailable/business-rejection response); for `wait`, the task reached `failed`/`canceled`
- `4` — `--on-request=fail` found a request already pending right after dispatch/continue (the task is left alive, not torn down); for `wait`, the task needs your action (pending request / `needs_input` / `review_pending` / `blocked`)
- `5` — `wait` deadline expired with the task last observed active (not a failure — waiting never stops the task)
- `6` — `wait` observed a task status of `unknown` (or one this CLI cannot classify)
- `130` — `wait` interrupted by Ctrl-C (the delegated task is unaffected)

### `tasks`

List, read and create durable Project Tasks; attach exact answers, authored
inputs and tool results to them; manage the evidence that supports an answer;
and keep files a Task produced as Task outputs. Task creation requires an
existing Project. Station derives the authoritative working directory and any Git
top-level, worktree, and branch from server-side Project state; optional values
in `workspaceBinding` are corroborating assertions and contradictory values are
rejected.

```
station tasks list [--api-base=<url>]
station tasks get <task-id> [--api-base=<url>]
station tasks create --json='<task-json>' [--api-base=<url>]
station tasks set-status <task-id> <status> [--api-base=<url>]
station tasks attach-turn <task-id> --session=<session-id> --turn=<turn-id> [--api-base=<url>]
station tasks show-turn <task-id> [--api-base=<url>]
station tasks attach-input <task-id> --session=<session-id> --event=<event-id> [--api-base=<url>]
station tasks show-inputs <task-id> [--json] [--api-base=<url>]
station tasks attach-result <task-id> --session=<session-id> --event=<event-id> [--api-base=<url>]
station tasks show-results <task-id> [--json] [--api-base=<url>]
station tasks basis <task-id> [--answer-reference=<reference-id>] [--format=summary|json] [--json] [--api-base=<url>]
station tasks show-support <task-id> [--api-base=<url>]
station tasks list-support-bundles <task-id> --reference=<reference-id> [--api-base=<url>]
station tasks list-support-claims <task-id> --reference=<reference-id> --bundle=<bundle-id> [--api-base=<url>]
station tasks attach-support <task-id> --reference=<reference-id> --bundle=<bundle-id> --claim=<claim-id> [--api-base=<url>]
station tasks replace-support <task-id> --reference=<reference-id> --bundle=<bundle-id> --claim=<claim-id> --revision=<revision> [--api-base=<url>]
station tasks remove-support <task-id> --reference=<reference-id> --revision=<revision> [--api-base=<url>]
station tasks list-outputs <task-id> [--api-base=<url>]
station tasks get-output <task-id> <output-id> [--api-base=<url>]
station tasks keep-output <task-id> --path=<relative-path> --title=<title> --operation=<operation-id> [--media=<type>] [--api-base=<url>]
station tasks download-output <task-id> <output-id> --out=<absolute-destination> [--api-base=<url>]
station tasks delete-output <task-id> <output-id> [--api-base=<url>]
```

Examples:

```bash
station tasks list
station tasks get 61cc19c7-3b56-46e2-b0d4-9ff6ce7c2b4b
station tasks create --json='{"projectId":"station","title":"Document durable Task recovery","workspaceBinding":{"sourceSurface":"cli"}}'
station tasks set-status 61cc19c7-3b56-46e2-b0d4-9ff6ce7c2b4b done
station tasks attach-turn 61cc19c7-3b56-46e2-b0d4-9ff6ce7c2b4b --session=session-1 --turn=turn-1
station tasks show-turn 61cc19c7-3b56-46e2-b0d4-9ff6ce7c2b4b
station tasks attach-result 61cc19c7-3b56-46e2-b0d4-9ff6ce7c2b4b --session=session-1 --event=tool-result-event-1
station tasks show-results 61cc19c7-3b56-46e2-b0d4-9ff6ce7c2b4b
station tasks basis 61cc19c7-3b56-46e2-b0d4-9ff6ce7c2b4b --format=json
station tasks keep-output 61cc19c7-3b56-46e2-b0d4-9ff6ce7c2b4b --path=dist/report.json --title="Release report" --operation=keep-report-1
station tasks download-output 61cc19c7-3b56-46e2-b0d4-9ff6ce7c2b4b <output-id> --out=/tmp/report.json
```

`set-status` changes a Task's status, as the Tasks board's status button does
(`PATCH /api/tasks/:taskId/status`). The statuses are `todo`, `ready`,
`triage`, `in_progress`, `blocked`, `review`, `verification`, `done` and
`canceled`; any other word is refused before a request is sent. Station
refuses a move the Task cannot make and prints why: only a Task that is
`in_progress`, `review` or `verification` can become `done`, so cancel one
that never started, and a Task that is `done` or `canceled` never moves
again. It prints the stored Task. This is a person's command: agents cannot
change a Task's status, so Station Control has no counterpart.

`attach-turn` persists only the exact Session/turn identity. Station
reauthorizes the Session and confirms a completed assistant answer before it
creates the relation; execution provenance does not imply semantic support.
`show-turn` reauthorizes every stored answer reference and returns the current
available answer/provenance projections plus typed unavailable entries.
`attach-result` stores only the exact Session/tool-result event identity;
Station reauthorizes its terminal result before it creates the relation.
`show-results` reauthorizes every stored tool-result reference and returns only
the bounded safe result projection. Missing, denied, malformed, and revoked
results remain generic; resolver outages are retryable.

`attach-input` stores only the exact Session/event identity of something a
person typed; Station reauthorizes that authored input before it creates the
relation. `show-inputs` returns the authorized input projections. Its failures
stay generic; a 503 is reported as retryable.

`basis` summarizes what a Task's answers rest on. Without
`--answer-reference` it prints one line for the whole Task (answers,
unassociated answers, kept tool results and kept gate evaluations); with it, one
line for that answer (its standing and counts of inputs, execution, outcomes
and support). `--format=json` or `--json` prints the full JSON instead. Write
the flag with `=`: `--format json` is rejected. Any server failure is reported
only as `Task basis unavailable`.

Answer support links an attached answer to a claim in an evidence bundle.
`show-support` lists the authorized answer cards and each one's support
standing and current `revision`. `list-support-bundles` and
`list-support-claims` list the opaque IDs you may choose from.
`attach-support` is idempotent. `replace-support` and `remove-support` are
compare-and-swap: pass the `--revision` you observed (a positive integer), and a
stale revision is refused. A `replace-support` retry that sends the previous
revision with the bundle and claim already in place returns the current record
instead of failing, and `remove-support` succeeds when nothing is attached.
`remove-support` does not ask for confirmation.
Protected answers and support choices report a generic not-found.

Task outputs keep a copy of a file a Task produced. `keep-output` snapshots
the file at `--path`, relative to the Task's working directory, under
`--title`; `--media` declares a media type. Repeating the same `--operation`
with the same inputs returns the earlier record; reusing it with different
inputs, or after that output was deleted, is refused. `list-outputs` and
`get-output` print the records (`get-output` needs the output ID even though
the in-terminal help shows it as optional). `download-output` writes the bytes
to an absolute `--out` path and prints the destination, size, media type and
`etag`. It refuses a relative path, a symlink, an existing file and a missing or
symlinked parent directory. It writes a private temporary file and links it
into place, so it never replaces an existing file; if it cannot confirm the
final link it reports the result as uncertain. `delete-output` removes the
output without asking for confirmation.

With `--json`, the input and support actions print failures as a JSON object
on stderr (`success`, `error`, and `status` and `retryable` when known) instead
of an `Error:` line; every failure exits 1.

`get` returns the binding's current `availability`: `available`, `ambiguous`,
or `unavailable`. Only `available` means Station can safely use the binding for
local inspection. Task identity and references persist even when optional
Builder, Knowledge, Flow, or Console capabilities are absent.

### `approvals`

List and resolve orchestration approval requests (`request.opened` events awaiting
a `request.resolved`) for an external-engine Agent, without raw `curl` against
`/api/orchestration/commands`. Adds no new server routes: `list` reads
`GET /api/orchestration/sessions/:threadId` (or `.../sessions/read-model` to scan
every thread when `--thread` is omitted, narrowed to `--agent`'s provider
when `--agent` is given) and derives
"pending" the way the server does; `respond` calls the existing
`POST /api/orchestration/commands {type:'respondToRequest'}` route.

A request is pending when it has no `request.resolved`, was not
[settled by its turn's abort](session-api.md#respondtorequest), and, when the
session summary carries `openRequestIds`, is still listed there. Each row
carries `requestEventId`, the `request.opened` event it was read from.
`respond` looks the request up first and, for an approval or permission this
Station still lists, sends that id as `expectedRequestEventId`, so the server
answers the request that was listed and refuses one that changed. A question
(a request carrying an input-request form, or a stored pre-#3390
questionnaire) is never bound this way, so the server
still refuses to close one that was not inspected. A request the lookup does
not find is posted without the id and the server decides; nothing is refused
client-side.

```
station approvals list [--agent=<slug>] [--thread=<id>] [--watch] [--json] [--api-base=<url>]
station approvals respond <thread-id> <request-id> <accept|acceptForSession|decline|cancel> [--json] [--api-base=<url>]
```

Without `--agent`, `list` reads every session on the Station. `--agent`
must be a persisted Agent ID whose execution binds to an external
engine (for example `codex` or `kiro`) — approvals are an
orchestration-session concept, and the provider is resolved from that binding.
Station#979 AC5: resolution reads the connection's own
`config.provider`. For an ACP-transported connection that is the ACP-family
engine the host projects (`opencode` for an OpenCode connection while the
OpenCode native engine preview is on), else `'acp'`, as the server's
execution-target resolver reads it. One such connection holds both `acp` and
`opencode` chats, so `--agent` lists sessions of either. An
ACP connection (Kiro, OpenCode) or a Bedrock connection is listable and
respondable exactly like a `claude`/`codex`/`ollama` binding. No provider
is inferred from Agent ID text. `--watch` is
thread-scoped only: it attaches to
`GET /api/orchestration/events?threadId=<id>` (the one SSE endpoint that
supports a `threadId` filter), reprints on every `request.opened`/
`request.resolved`, and exits once the session reports `session.exited`;
`--watch` without `--thread` is a documented error, not a multi-thread
capability. `--json` (both verbs) prints compact single-line JSON instead of
the default pretty-printed output — an approvals-local opt-in, not a
repo-wide default change.

Examples:

```bash
station approvals list --json
station approvals list --agent=codex --thread=runtime-thread
station approvals list --agent=codex --json
station approvals list --agent=kiro --thread=kiro-thread
station approvals respond runtime-thread req-1 accept
```

### `security`

Enable **Security posture and audit** in **Settings → Advanced → Feature
previews** on the target Station. Only the operator can use these commands
and their HTTP endpoints (`GET /api/security/posture`,
`GET /api/security/audit/verify`, and `GET /api/security/audit/events`).
Each read verifies the full local HMAC-SHA256 audit chain. Older hosts
without these routes report that the commands are unsupported. Update the
host or choose a compatible Station.

The preview controls reads only. Station still records unattended grant
changes when it is off. If Station cannot persist the audit intent, it
refuses the grant with HTTP 503. An audit failure never blocks revocation.

```
station security posture [--json] [--api-base=<url>]
station security verify [--json] [--api-base=<url>]
station security audit [--limit=<n>] [--json] [--api-base=<url>]
```

- `posture` reports the live managed approval ceiling, approval guardian
  state, active/revoked unattended grant counts, confinement preflight when
  reported by the host, and the current security audit chain verdict.
  Missing counts appear as `unknown`.
- `verify` validates the entire security audit hash chain from genesis against
  its signed head checkpoint (`<STATION_HOME>/security/trust/audit-head.json`)
  and exits non-zero if tampering, truncation, log deletion, missing keys, or
  sequence gaps are detected. Under unconfined same-UID execution, processes
  running as the operator share user filesystem access; OS confinement is the
  boundary that masks `<STATION_HOME>/security/trust/`.
- `audit` prints the most recent cryptographically verified security audit
  entries (bounded to `1..200`, default `50`) and fails closed (HTTP 503) if
  the log fails verification.

### `operate`

The terminal operator view is intended to show a session
board, a live transcript for one focused session, that session's pending
approvals (tool name **and** input, answerable by a single keypress), and its
Flow gate verdicts.

The [stream caller](../../packages/cli/src/commands/operate/shell.ts) uses the
same selected Station and origin-bound credential as its Session reads.
The stream stays open until quit or interruption and has no overall deadline.
An unexpected disconnect ends Operate with an error. Run it again to reconnect.

When a stream is admitted, the screen is
reduced from one global `GET /api/orchestration/events` connection (the same
route `approvals --watch` uses, opened once and unfiltered — board,
transcript, approvals, and gates all derive from this single stream) plus
on-demand, non-continuous pulls when focus changes or on manual
refresh: `GET /api/orchestration/sessions/:threadId` (seeds a session's full
history), `GET /api/orchestration/sessions/:threadId/flow-run`
(`getSessionFlowRun`), and `GET
/api/orchestration/sessions/:threadId/builder-run` (`getSessionBuilderRun`,
archive#189 S4), plus a separate fleet-routing receipt read. This does not
continuously refresh every owner projection.

The approvals pane lists a `request.opened` with no `request.resolved` that
was not [settled by its turn's abort](session-api.md#respondtorequest), by the
same shared rule the server applies, over the events this screen holds. A
keypress decision on an approval or permission that is not a question is
sent with the listed request's event id as `expectedRequestEventId`.

The GATES pane renders the Builder run as its own row, never merged into the
Flow-run lines above it: they are two different runs with independent
lifecycles, and a session commonly has one and not the other. The row states
which task was joined, HOW it was joined (`match=started-by-station` when
Station started the session against that task slug, `match=correlation-matched`
when the sidecar's `run_correlation.identities.runtime_session` exactly equals
this session's thread id), and whether that runtime identity is present at
all. Anything short of a unique exact match renders `builder run: unavailable`
with the reason — a near match is never presented as a join.

The projected step/status are labelled with the sidecar file's own
`updated_at` ("per sidecar write at …") and carry no freshness claim beyond
it, because `flow_run` has no currency stamp upstream. Two states that look
alike are kept apart: a task whose sidecar was read but has published no run
prints "no run projection published for this task yet", while a binding whose
sidecar could not be read at all prints only its reason — claiming the former
for the latter would assert a currency nobody has.

```
station operate [--session=<id>] [--api-base=<url>]
```

`--session=<id>` sets the initially-focused session; when omitted, `operate`
focuses the first row of the session board once it arrives. `operate`
refuses to start when stdout is not an interactive TTY (e.g. piped/redirected
output) with a clear error pointing at `station sessions`/`station
approvals`/`station chat` for scripting instead of half-rendering a terminal
UI into a non-terminal stream.

Keybindings:

| Key(s) | Action |
| --- | --- |
| `Tab` | cycle session focus forward |
| `Shift+Tab` | cycle session focus backward |
| `Up` | move approval selection up |
| `Down` | move approval selection down |
| `a` | accept selected approval |
| `s` | accept selected approval for the rest of the session |
| `d` | decline selected approval |
| `x` | cancel selected approval |
| `r` | manual refresh: re-seed the focused session history + flow-run/builder-run pulls |
| `q` / `Ctrl+C` | quit `operate` |

(This table is transcribed from `packages/cli/src/commands/operate/keys.ts`'s
`OPERATE_KEYBINDINGS` — the canonical source; the two must not drift.)

The host supplies the choices for each approval. A pending request from an
older Station without that list directs you to open it in Station. The
terminal also directs the owner to chat for server log requests. A delegated
task offers the decisions its respond command can apply, so an edit-mode
grant that needs chat approval-mode authority is handled in chat.

For a single-call approval, the footer omits `s` and only `a` can approve the
call. The `chat` and `delegate` response hints list only the decisions available
for that request.

Examples:

```bash
station operate
station operate --session=runtime-thread
station operate --api-base=http://127.0.0.1:3242
```

Existing tests cover reducer/render/keypress behavior and the shell with a
controlled `node:http` server and `PassThrough` keypress input
([shell tests](../../packages/cli/src/__tests__/operate-shell.test.ts)). They do
not establish authenticated production streaming or a real terminal's cursor
and raw-mode behavior. After the authentication limitation is repaired, use
the following manual protocol to check a real terminal and retain its results:

1. Start an instance, run `station operate`, and confirm the session board
   renders and updates live as a session starts (`station sessions list`
   or a chat session against an external-engine Agent is a good driver).
2. Trigger an approval (e.g. a tool-permission prompt from an external-engine
   agent). Confirm it appears in the approvals pane with both the tool name
   **and** its input, answer it with a keypress (`a`/`s`/`d`/`x`), confirm it
   clears from the pane, and cross-check with `station approvals list` that
   the underlying request was actually resolved.
3. Confirm the gate-verdicts pane shows the honest "not Flow-bound"
   placeholder for a session with no Flow run attached, and real
   `current_step`/`status`/verdict/`openGates` for a Flow-bound one.
4. Quit with `q`; confirm the terminal returns to normal — cursor visible,
   not stuck in raw mode, shell prompt usable. Repeat, quitting with
   `Ctrl+C` instead.
5. Record the Station revision, terminal/platform, observed outcomes, and any
   failures separately from fixture-test results.

`operate` uses ANSI cursor-home/clear sequences and Node `readline` keypress
events. The terminal must support that input and display behavior; a Windows
console without VT processing can display raw escape bytes. Source and fixture
checks are not a terminal-specific compatibility result.

### `projects`

```
station projects list [--api-base=<url>]
station projects get <slug> [--api-base=<url>]
station projects create (--data=<json>|--file=<path>) [--station=<name>|--api-base=<url>]
station projects update <slug> --data=<json> [--api-base=<url>]
station projects delete <slug> [--yes] [--api-base=<url>]
station projects layouts available [--api-base=<url>]
station projects layouts list <project> [--api-base=<url>]
station projects layouts get <project> <layout> [--api-base=<url>]
station projects layouts create <project> --data=<json> [--api-base=<url>]
station projects layouts update <project> <layout> --data=<json> [--api-base=<url>]
station projects layouts delete <project> <layout> [--api-base=<url>]
station projects layouts from-plugin <project> <plugin> [--api-base=<url>]
```

`station projects delete` lists what is gone for good, what stays and what
stops, as the app does, and asks before it deletes. `--yes` deletes without
the question. Without a terminal and without `--yes`, it refuses and changes
nothing.

Example:

```bash
station projects create --data='{"name":"Launchpad","slug":"launchpad"}'
station projects layouts available
station projects layouts create launchpad --data='{"name":"Code","slug":"code","type":"coding"}'
```

For an imported checkout, follow [target Project registration](../guides/workspace-packages.md#register-the-restored-checkout-as-a-target-project). Use a target-visible path and an explicit enrolled Station; creation allocates a fresh Project identity.

### `skills`

```
station skills list [--api-base=<url>]
station skills get <name> [--api-base=<url>]
station skills create --data=<json> [--api-base=<url>]
station skills update <name> --data=<json> [--api-base=<url>]
station skills delete <name> [--api-base=<url>]
station skills install <name> [--api-base=<url>]
```

Example:

```bash
station skills create --data='{"name":"ship-it","body":"Execute the task."}'
station skills install code-review
```

### `connections`

```
station connections list [--api-base=<url>]
station connections models [--api-base=<url>]
station connections runtimes [--api-base=<url>]
station connections get <id> [--api-base=<url>]
station connections create --data=<json> [--api-base=<url>]
station connections update <id> --data=<json> [--api-base=<url>]
station connections delete <id> [--api-base=<url>]
station connections test <id> [--api-base=<url>]
station connections recovery <id> [--api-base=<url>]
station connections profiles <id> [--api-base=<url>]
station connections profile-upsert <id> --data='{"ref":"...","label":"..."}' [--api-base=<url>]
station connections profile-env <id> <profile-ref> --data='{"env":{"NAME":"value"}}' [--api-base=<url>]
station connections profile-delete|profile-enroll|profile-unenroll <id> <profile-ref> [--api-base=<url>]
station connections recovery-policy <id> --automatic=<true|false> [--api-base=<url>]
station connections profile-import <id> <profile-ref> [--include-credentials] [--api-base=<url>]
station connections profile-apply <id> <profile-ref> --confirm [--timeout-ms=<ms>] [--api-base=<url>]
```

`station connections update` for a command-backed (ACP) engine connection saves
its name, on/off switch and default model (`config.defaultModel`) through that
connection's own route, `PUT /acp/connections/<id>`. It reads the connection
first (`GET /api/connections/<id>`, or the saved-but-unregistered list when the
connection has no detail yet) and, when that read says it is an ACP connection,
sends the update there directly, whether the patch is a full record or only a
model, or a name and switch; the rest of a full connection record is a
read-only echo and is not sent. A patch that names `command`, `args`, `cwd`,
`icon` or `provideToolServers`, or none of the three settings, is refused
before anything is sent: change those with `station acp connections update`.

`station connections models` lists the catalog the Station currently knows.
A listed model may still be rejected when the provider runs a turn. An
accepted delegation acknowledges dispatch. Check `station delegate status`
or `station delegate events` for the outcome and any classified reason.
An unclassified ACP failure leaves the cause unknown. Check the engine and
model access before explicitly continuing the task.

`profile-env` replaces a credential profile's non-secret env overlay
(`{"env":{}}` clears it). Credential-shaped names and values are refused by a
heuristic (names such as `*_KEY`, `*_TOKEN`, `*_AUTH`, `*_HEADERS`, `*_PAT`;
values with URL userinfo or an authorization header); set such a name to `""`
to mask an inherited value. `profile-upsert` refuses an `env` field.
`profiles` and `profile-env` print each profile's overlay, or `envInvalid`
with the offending variable names when the saved overlay breaks the rules;
`recovery` does not. See
[credential profile env overlays](../guides/connections.md#give-a-credential-profile-its-own-routing).
`create`, `update` and `delete` print the resolved target to stderr
(`Target: station=… endpoint=… source=…`) before the request, because the
default target can be a saved remote Station. `create` refuses an `id` that
already names a provider on that Station; use `update` instead.

### `flow`

Drive project-scoped Flow gate-engine runs (`/api/projects/:slug/flow`).

```
station flow definitions <project> [--api-base=<url>]
station flow runs <project> [--api-base=<url>]
station flow start <project> --definition=<id> [--run-id=<id>] [--api-base=<url>]
station flow get <project> <runId> [--api-base=<url>]
station flow attach-command <project> <runId> --gate=<id> --command=<cmd> --claim-type=<type> [--producer=<id>] [--label=<text>] [--expectation-ids=<csv>] [--supersede=<csv>] [--timeout-ms=<n>] [--api-base=<url>]
station flow evaluate <project> <runId> [--gate=<id>] [--api-base=<url>]
station flow report <project> <runId> [--api-base=<url>]
```

`attach-command` runs the command **server-side in the project workspace**
(same trust level as scheduler jobs and tool servers, and a paired device needs the
operator's `coding:exec` grant: `command-not-granted` otherwise) and attaches the output
tail as claim evidence: exit 0 attaches the claim with status `assumed` — a
passing command is a claim, not verification, and Surface downgrades
`verified` without backing evidence; a non-zero exit or timeout attaches
failed evidence with `route_reason: implementation_defect` so the next
`evaluate` routes back.

### `tools`

```
station tools list [--api-base=<url>]
station tools get <id> [--api-base=<url>]
station tools create --data=<json> [--api-base=<url>]
station tools update <id> --data=<json> [--api-base=<url>]
station tools delete <id> [--api-base=<url>]
station tools reconnect <id> [--api-base=<url>]
```

### `notifications`

```
station notifications list [--status=<csv>] [--category=<csv>] [--api-base=<url>]
station notifications create --data=<json> [--api-base=<url>]
station notifications delete <id> [--api-base=<url>]
station notifications dismiss <id> [--api-base=<url>]
station notifications clear [--api-base=<url>]
station notifications providers [--api-base=<url>]
station notifications action <id> <actionId> [--api-base=<url>]
station notifications snooze <id> --until=<iso> [--api-base=<url>]
```

For `snooze`, supply a future UTC time with milliseconds
(`YYYY-MM-DDTHH:mm:ss.sssZ`). This changes delivery for everyone who can
read the [stored notification](sdk.md#attention-and-notification-snooze-hooks).

### `monitoring`

```
station monitoring stats [--api-base=<url>]
station monitoring metrics [--range=<today|week|month|all>] [--api-base=<url>]
station monitoring events [--start=<epoch-ms|iso>] [--end=<epoch-ms|iso>] [--user-id=<id>] [--limit=<n>] [--api-base=<url>]
```

Without `--start`/`--end`, `station monitoring events` streams live monitoring
events as JSON lines. `--limit` applies to a bounded read only — passing it
alone does not turn the live stream into a historical query. The CLI sends
`--user-id` only on bounded reads. On a personal Station, only the operator
acting in person with full standing can select
another person's events with `--user-id`. Callers limited to Project roles
must omit `--user-id` on those reads or Station returns 403.
The stream ends if the caller's identity or access changes.

### `setup-bundle`

On a personal Station, enable **Portable setup bundles** under **Settings →
Advanced → Feature previews** and use the Station operator's authenticated CLI
profile. Export names the records to include. List each selection as a
comma-separated set of slugs or Skill names.

```bash
station setup-bundle export team.station-setup.json --name="Team starter" \
  --projects=dispatch --agents=helper --skills=guide --schedules=daily
station setup-bundle preview team.station-setup.json
station setup-bundle import team.station-setup.json
```

Preview reports creations, existing entries, conflicts, Agent tool names and
warnings without writing records. Both preview and import accept `--conflict-policy=overwrite`
for explicit updates. To require that the file, policy and plan still match
your preview, pass its `digest` as `--expected-plan-digest=<digest>` to import.
If a deleted Project of the same short name left something, both report a
conflict and say what: "“Pier” was here before. Its 3 Tasks and 5 chats will
belong to it again." Add `--take-back` to bring it back with them.
Existing records are skipped by default. A missing
Layout can be added to an existing Project. Conflicts block writes. If a write
fails after others complete, the import reports the completed entries and exits
nonzero. Preview again before retrying. Imported schedules are disabled, even
when the source schedule was enabled. New Projects inherit the Station’s
workspace default. A worktree default requires a checkout, so preview warns
when import will set a new Project to shared workspace mode.

Bundles carry Project goals and starter briefs, basic native Layout
declarations, Agent instructions and named references, Skill Markdown, and
recurring built-in schedules. Project Skill references travel through their
Agents. The format excludes accounts, connection settings, checkout paths,
plugin layouts, scripts, schedule run history and conversations. Export
redacts recognizable credentials in authored text. Review free text for private
material before sharing it. The CLI creates the export file exclusively and
refuses to replace an existing file.

### `schedule`

```
station schedule jobs [--api-base=<url>]
station schedule list [--api-base=<url>]
station schedule providers [--api-base=<url>]
station schedule stats [--api-base=<url>]
station schedule status [--api-base=<url>]
station schedule preview "<cron>" [count] [--api-base=<url>]
station schedule logs <job> [count] [--api-base=<url>]
station schedule create --data=<json> [--api-base=<url>]
station schedule update <job> --data=<json> [--api-base=<url>]
station schedule run <job> [--api-base=<url>]
station schedule enable <job> [--api-base=<url>]
station schedule disable <job> [--api-base=<url>]
station schedule delete <job> [--api-base=<url>]
```

`create` needs a `prompt` and a slug `name`, a `displayName`, or both; with
only `displayName` the host picks an unused slug, and the host judges what a
display name may contain. The Station Control `add_job` tool takes the same
fields. `create` and `update` accept either the compatible `cron` field or a canonical
schedule object: `{kind:"cron",expr,timezone?}`,
`{kind:"every",everyMs}`, or `{kind:"at",timeMs,deleteAfterRun?}`, and an
optional `target` that runs each time in a conversation (see
[Automations](../user/automations.md)). `create` prints the create answer,
`output` and `name` (the slug the job was stored under), and the Station
Control `add_job` tool returns the same `data`. There is no `station automations`
alias for these verbs: that name's `enable`, `disable` and `delete` are
reserved for automation rules (`AUTOMATION_OPERATOR_SURFACE`). The same
operator lifecycle is exposed by the HTTP API, React-free SDK client, and
station-control MCP; only scheduler SSE/webhook transport plumbing is
intentionally API-only.

### `automation`

```
station automation deliveries [--limit=<1-200>]
station automation episodes [--limit=<1-200>]
station automation retry-episode <rule-id> <episode-id>
station automation answer-step <run-id> <wait-id> <choice-id>
station automation sources
station automation source-create --data=<json>|--file=<path>
station automation source-enable <source-id> [--expected-fingerprint=<sha256>]
station automation source-disable <source-id>
station automation source-delete <source-id>
station automation stream-reset <source-id> <issue|pull_request>
station automation rules
station automation rule-create --data=<json>|--file=<path>
station automation rule-update <rule-id> --data=<json>|--file=<path>
station automation enable <rule-id> [--expected-fingerprint=<sha256>]
station automation disable <rule-id>
station automation delete <rule-id>
```

A rule's `action.projectId` and a source grant's `projectId` accept a
Project's id or slug (for example `"projectId":"station"`). Station stores the
id, and refuses a value that names no Project, quoting it. A rule's
`action.approvalMode` is `ask` (the default when omitted), `auto` or
`connection-default` (the Agent's own approval settings; nothing is sent).
An Agent that cannot take the rule's mode, including an omitted one, is
refused before any Task is created.

Every action takes `--api-base=<url>`. Each is one `AUTOMATION_OPERATOR_SURFACE`
verb under `/automations` (see
[Operator surface](../design/automations.md#operator-surface)). Reads need
management access. Configuration changes and retries require the operator
in person. Agent sessions and Station Control cannot make those changes. Everything except `disable`,
`source-disable`, `delete` and `source-delete` also needs the **GitHub
automation observations** Feature Preview.

`stream-reset` starts a stopped new issue or pull request stream again from
now. Its next look takes a new baseline, so items opened while it was stopped
never start runs. It needs the **GitHub new issue and pull request triggers**
preview, and a stream that has not stopped is refused.

`deliveries` prints `deliveries` (default 50) and `polls`: each row's outcome
(`matched`, `no-match`, `ignored`, `suppressed` or `refused` with a reason,
`started`, `failed`, `stopped`, `indeterminate` or `duplicate`), its
semantic key, and its rule and episode ids. A delivery whose action is held by
a limit reads `suppressed` with that reason; `stopped` means a person
stopped the Agent's turn (any other stop reads `failed`). Each row's `decisions` lists every matched
`observe` or `live` rule with its mode and outcome: `would-start` or
`suppressed` (with a reason) for an `observe` rule, `intent-retained` or
`suppressed` for a `live` one, plus the rule name, action kind, Project, Agent
and episode id. `polls` retains partial coverage and failed observations with
their last poll time, cursor and next due time (from the source's current
interval); missing coverage is not success.

`sources` and `rules` print the configuration with its
`configurationFingerprint`. `source-create` creates a disabled `github-poll`
source; `rule-create` creates a `dispatch-task` rule (JSON with `sourceId`,
`name`, `match`, optional `episode`, `action` and `rateLimit`) in `observe`
mode; `rule-update` replaces those fields except `sourceId`. `enable` sets a
rule `live` and `disable` sets it `off`. `enable`, `source-enable` and
`rule-update` read the current fingerprint unless you pin the one you reviewed
with `--expected-fingerprint` (or `expectedFingerprint` in the JSON). Isolated
repair rules, and sources that grant repair or publication, are managed by the
isolated repair API instead. A source can be deleted only once no rule names
it.

`episodes` lists unclosed episodes (`open`, `exhausted`, `indeterminate`).
`retry-episode` gives an exhausted episode, or an open one marked
`startFailed` (its Agent never started), exactly one more attempt under the
rule's current policy; it is refused for an indeterminate episode, one with
pending or running work, an event older than 72 hours, or a rule that may not
act now.

`answer-step` records your choice at a stepped run's open question (the
**Automation steps** Feature Preview): the run then continues with its next
step or stops, as the choice says. The run id, the open question's wait id
and the choice ids are on the Task (`automation.steps` in
`GET /api/tasks/<task-id>`: `runId`, `question.waitId`,
`question.choices`). The wait id names the question being answered, so an
answer meant for an earlier question is refused instead of answering the
next one. Ordinary step answers require the operator in person. For a
[team rule](../user/automations.md#assign-recurring-triage-to-a-team),
only the assigned reviewer can answer. Use the Task while signed in directly
as that reviewer. A CLI operator token alone cannot answer for the reviewer.

### `runs`

Read the run history currently projected by the neutral runs API (`/api/runs`)
from its supported owners and the caller's readable scope. It is not an
unrestricted inventory of every engine's history.

```
station runs list [--api-base=<url>]
station runs read <run-id> [--api-base=<url>]
station runs output --data=<json> [--api-base=<url>]
```

| Argument/Flag | Description |
|---------------|-------------|
| `list` | The current server projection for this caller. Takes no filter flags today; filter the JSON downstream. |
| `read <run-id>` | One run's full record. `404` becomes `Run not found`. |
| `output` | Reads one output artifact. Takes a `RunOutputRef` JSON body via `--data=<json>`, `--file=<path>`, or piped stdin — not a positional run id. |

The `RunOutputRef` body is `{ source, providerId, runId, artifactId, kind }`,
where `kind` is `log`, `artifact`, or `output`; the fields come from the
`outputs` entries of a `station runs read` record.

```bash
station runs list
station runs read 01JB2C3D4E5F
station runs output --data='{"source":"orchestration","providerId":"volt","runId":"01JB2C3D4E5F","artifactId":"stdout","kind":"log"}'
```

### `knowledge`

```
station knowledge status [--api-base=<url>]
station knowledge snapshot <source> <reference> [--out=<new-directory>] [--api-base=<url>]
station knowledge search <query> [--root=<id> ...] [--top-k=<n>] [--json] [--api-base=<url>]
station knowledge namespaces list <project> [--api-base=<url>]
station knowledge namespaces create <project> --data=<json> [--api-base=<url>]
station knowledge namespaces update <project> <namespace> --data=<json> [--api-base=<url>]
station knowledge namespaces delete <project> <namespace> [--api-base=<url>]
station knowledge docs list <project> [--namespace=<id>] [--api-base=<url>]
station knowledge docs status <project> [--namespace=<id>] [--api-base=<url>]
station knowledge docs upload <project> [--namespace=<id>] --data=<json> [--api-base=<url>]
station knowledge docs scan <project> [--namespace=<id>] --data=<json> [--api-base=<url>]
station knowledge docs search <project> [--namespace=<id>] --data=<json> [--api-base=<url>]
station knowledge docs bulk-delete <project> [--namespace=<id>] --data=<json> [--api-base=<url>]
station knowledge docs content <project> <docId> [--namespace=<id>] [--api-base=<url>]
station knowledge docs tree <project> --namespace=<id> [--api-base=<url>]
station knowledge docs update <project> <docId> [--namespace=<id>] --data=<json> [--api-base=<url>]
station knowledge docs delete <project> <docId> [--namespace=<id>] [--api-base=<url>]
station knowledge docs clear <project> [--namespace=<id>] [--api-base=<url>]
```

With Scoped recall enabled, [snapshot](../guides/knowledge.md#copy-one-item-from-another-system)
saves a local text copy using the CLI machine’s credentials. It never
registers the folder or synchronizes subsequent access changes. The
Station target supplies the preview setting. The output path is local
even when the target is remote.

### `auth`

```
station auth status [--api-base=<url>]
station auth renew [--api-base=<url>]
station auth terminal [--api-base=<url>]
station auth users search <query> [--api-base=<url>]
station auth users get <alias> [--api-base=<url>]
```

`auth users search` prints the result array on success. If the selected
Station’s directory provider is unavailable, the command exits with an error.


### `branding`

```
station branding get [--api-base=<url>]
```

### `workload`

```
station workload status [--api-base=<url>]
```

Prints this Station's engine workload memory budgets as JSON: whether Linux
enforcement is `ready`, `unmanaged` or `unavailable` (with its reason), the
per-engine and total limits and whether each came from the environment, a
saved setting or the default, the host's memory, and whether a saved change
applies to new engines now or after a restart, and each running scope with
the limit it was launched with and the OOM kills seen in it. A Station without the route
exits nonzero and says it does not report workload budgets. Only `--station`
and `--api-base` choose the Station; any other flag, including `--home` and
`--instance`, is refused rather than ignored. For a local instance, pass its
server address as `--api-base=http://127.0.0.1:<port>`. See
[Linux service workload budgets](../guides/development.md#linux-service-workload-budgets).

### `feedback`

```
station feedback rate --data=<json> [--api-base=<url>]
station feedback delete --data=<json> [--api-base=<url>]
station feedback unrate --data=<json> [--api-base=<url>]
station feedback ratings [--api-base=<url>]
station feedback guidelines [--api-base=<url>]
station feedback analyze [--data=<json>] [--api-base=<url>]
station feedback clear-analysis [--api-base=<url>]
station feedback status [--api-base=<url>]
station feedback test [--api-base=<url>]
```

### `insights`

```
station insights get [--days=<n>] [--agent=<slug>] [--tool=<name>]
                     [--engine=<provider>] [--producer=<name>] [--limit=<n>]
                     [--api-base=<url>]
station insights events [--days=<n>] [--start=<epoch-ms|iso>] [--end=<...>] [--agent=<slug>]
                        [--tool=<name>] [--engine=<provider>]
                        [--conversation=<id>] [--producer=<name>] [--tools]
                        [--limit=<n>] [--api-base=<url>]
```

`--producer=<name>` selects one external telemetry producer's activity. Without
it, producer rows never count toward the rollup (they are summarized in
`producerActivity`) and never match `--agent`, `--tool`, `--engine`,
`--conversation` or `--tools`. An empty `--producer=` is a usage error before
any request; a name outside the token-name grammar is refused by the route
(400).

`get` returns the rollup; `events` returns the rows behind it via
`/monitoring/events`, which owns the per-user and tenant authorization those
rows require. The window is always bounded — `--days` (default 14) unless you
pass `--start` or `--end` — because an unbounded request reaches that
endpoint's live SSE branch and never returns. `--limit` has **no default**:
omit it and the reader budgets still bound the returned window. It takes the most recent N by
timestamp (the endpoint orders rows by their own timestamp, so "most recent"
does not depend on the order the log files happened to be read), it caps at
5000, and `truncated` reports dropped rows or an exhausted scan/line budget.
A scan cut short cannot certify the newest timestamps in unread bytes.
Content is redacted on read. A `--start`/`--end` that cannot be parsed is an
error rather than a wider window. `--engine` reads the engine attribution added in
station#3074, so events written before it are excluded by that filter rather
than guessed at. The rollup also reports `totalOutcomeUnknown` — tool results
whose producer reported no terminal status, which are neither successes nor
failures and would otherwise flatter the error rate.

### `acp`

```
station acp status [--api-base=<url>]
station acp commands [--api-base=<url>]
station acp command-options [--q=<partial>] [--api-base=<url>]
station acp connections list [--api-base=<url>]
station acp connections create --data=<json> [--api-base=<url>]
station acp connections update <id> --data=<json> [--api-base=<url>]
station acp connections delete <id> [--api-base=<url>]
station acp connections reconnect <id> [--api-base=<url>]
```

For `connections update`, omit `args` or send an empty array to retain saved
launch arguments. Send a nonempty array to replace them or include
`"argsClearRequested": true` in the JSON to clear them.

`commands`/`command-options` read the ACP provider's slash-command list via
`GET /api/orchestration/providers/acp/commands` — a provider-keyed route
(one ACP adapter aggregates every ACP connection), not a per-agent-slug
lookup, so neither verb takes an `<agent-slug>` positional. There is no
server-side filtered-search route for `command-options`; `--q=<partial>` is
a client-side, case-insensitive substring filter over the fetched list's
`name`/`description` fields.

### `voice`

```
station voice status [--api-base=<url>]
station voice agent [--api-base=<url>]
station voice create-session [--data=<json>] [--api-base=<url>]
station voice delete-session <id> [--api-base=<url>]
```

---

### `group`

The **Session groups** preview on a personal Station supports the following commands.

```sh
station group session-create --file=group.json
station group session-list [--after=<group>] [--include-context-sync]
station group session-get <group> [--include-context-sync]
station group session-run <group>
station group session-cancel <group>
station group session-sync <group> --file=sync.json
```

Create reads a bounded local JSON file and records the plan under its operation
ID. Run dispatches ready Tasks through Station and can spend provider credits.
Ctrl-C requests interruption. Inspect retained state with `session-get`.
If a completion could not be recorded, the command explains which session
is waiting. With `--json`, read `completionIssue.message`. Inspection retries
the record without starting work. Use `session-run` on the same group to
continue after a successful repair.
Cancellation closes admission and requests a stop for confirmed initial turns.
Sync reads a bounded JSON file containing the operation ID, run ID, folded
context, and deadline. It can spend provider credits on completed retained
members. Ctrl-C ends the caller's wait. Use `--include-context-sync` with
`session-get` or `session-list` to inspect the retained receipt.
See the [Session-group API](api.md#personal-session-group-preview) for the
plan and authorization rules.

## Application Lifecycle

### `service`

Install Station as a per-user background service, start or stop its installed
registration, inspect its health layers, or remove the service registration:

```bash
station service install [--instance=<name>] [--home=<dir>] [--base=<dir>] [--port=<n>] [--ui-port=<n>] [--host=<address>] [--allowed-origin=<origin>]... [--clear-allowed-origins]
station service start [--instance=<name>] [--home=<dir>] [--base=<dir>] [--port=<n>] [--ui-port=<n>] [--json]
station service status [--instance=<name>] [--home=<dir>] [--base=<dir>] [--port=<n>] [--ui-port=<n>] [--json]
station service stop [--instance=<name>] [--home=<dir>] [--base=<dir>] [--port=<n>] [--ui-port=<n>] [--json]
station service uninstall [--instance=<name>] [--home=<dir>] [--base=<dir>] [--port=<n>] [--ui-port=<n>]
station service run [--instance=<name>] [--home=<dir>] [--base=<dir>] [--port=<n>] [--ui-port=<n>] [--host=<address>] [--allowed-origin=<origin>]...
station service recover [--instance=<name>] [--home=<dir>] [--base=<dir>] [--use=<earlier|current>] [--remove-kept=<id>] [--json]
```

`run` is the foreground supervisor used by installed OS units and containers.
It takes the same atomic home claim before starting Station. With no installed
policy, it creates a service owner record with its PID and birth fingerprint;
existing installed policy is preserved. A conflicting live owner keeps the
supervisor alive without running Station. It polls at 5, 10, 20, then at most
30-second intervals, logging only refusal-reason changes, and claims and starts
when the owner is gone. Unreadable registry state exits nonzero. Lost ownership
at readiness stops Station before returning to the same wait. Install still
writes policy and a live installer reservation before starting the backend,
restoring prior policy if backend startup fails.

On macOS 13 and later the Station app installs its own background Station
with `install --os-backend=smappservice --registration-helper=<app
executable>` (desktop host lifecycle L5). The app does not use this
backend until the #6019 local host trust qualification is given; until
then it never offers background mode, and its registration call refuses. The claim, manifest and rollback
stay here; the app's executable only registers the LaunchAgent inside its
signed bundle through `SMAppService`, and the bundled launcher runs the
`service run` command recorded in `<home>/service/<label>.desktop-launch.json`.
The helper must be the absolute, canonical path of an executable inside an
`.app` bundle, owned by you or root and not writable by others. A bare or
partial flag pair is refused rather than ignored. An app-owned service is
stopped and started from the app: `start` and `stop` refuse it with that
remedy. `status`, `uninstall` and `station service` inspection never run
the executable a home manifest records. Without the caller's own matching
`--registration-helper` they report that the app owns the service, or
refuse. A service installed from the command line keeps its launchd backend:
installing the app's backend over it is refused until you uninstall it.

The container image's existing `service run` invocation self-claims a fresh
home without a policy-registration step. Direct `command-station.js` makes no
such claim, but takes the home's one lock like every other start, so it never
runs beside another Station on that home.
`station start` remains the detached lifecycle command; it starts nothing while
another Station runs on the home, and there is no option to go around that.

The default service uses the selected channel's runtime home and generated
server/UI ports (`~/.station/instances/stable`, `18141`, and `18000` for
Stable), with loopback host `127.0.0.1`. `STATION_HOME`, `--home`, and `--base`
override only that runtime leaf; shared saved-Station metadata remains under
`STATION_ROOT`. `--temp-home` is rejected because a service needs a durable
home. Every backend is per-user and requires no elevation.

From a source checkout (the development channel), a service installed
without `--instance` and without `--home`, `--base`, or `STATION_HOME` is
the checkout's development instance: it is named with the checkout's
development instance id and runs in that instance's home and on its ports.
This covers `station service install`, `station setup local`, the launcher's
`--service` flag, and its "Install and start a background service" choice.
If that home already holds a service installed from this checkout (for
example a `default` service from an earlier `setup local`), flagless commands
address that service instead and say so; if it holds several, they refuse and
list them so you can pass `--instance`.
An explicit `--instance=<name>` other than that id, with no explicit home,
is refused: `--instance=<dev id>` names the service after its home,
`--instance=<name> --base=<dev home>` keeps an existing service where it is,
and `--instance=<name> --home=<dir>` gives it its own durable home.

Before registering, a source-checkout install checks the build stamp
(`dist-server/station-build.json`, or `dist-server-<instance>/` for a named
instance), which `station build` writes and `npm run build` does not. When the
stamp is missing or records a sha other than the checkout's `HEAD`, install
rebuilds first, as it does for a stale bundle, and refuses, naming
`station build`, only if the stamp still does not match. If git cannot read
`HEAD`, a missing stamp is refused without building, because the build could
not write one. `station service run` rebuilds on the same conditions. Packaged
installs (no `.git`) are not checked.

What the unit runs depends on where `service install` runs from. A source
checkout's unit runs its `scripts/station-cli.ts` through `tsx` with the
installing Node.js, from the checkout's physical path. A prebuilt archive's
unit runs `bin/station.mjs` with the archive's bundled Node.js. For the
version `install.sh` made active (on Linux and macOS), the unit runs the
archive's bundled Node.js through `<install root>/current` (and puts
`current/runtime/bin` on its `PATH`) with the fixed service launcher that
`service install` copies to `<install root>/runtime/station-launcher.mjs`; the
launcher runs the active version. After an update that file picks the launcher
the update brought, or the one before it. For the version `install.ps1` made active
(on Windows, #2675 W3), `service install` also copies that version's
`runtime\node.exe` to `<install root>\runtime\node.exe`, and the task's
`cmd.exe` wrapper runs that copy with the launcher, from `<install
root>\runtime`: no junction is on the path the task executes, and the
running launcher holds no version directory open, so an update can switch
`current` and prune old versions under it. The
service manifest records which (`kind`: `source` or `archive`) and, for such
an archive, its `installRoot`; the installer and `station upgrade` recognize
the service by that root. Installing a service from another version under
`<install root>/versions/` is refused, because the installer may remove it.
The unit keeps the ports it was installed with: an installer run that names
another port explicitly refuses rather than ignoring it. A registered unit
that is not running (stopped, or waiting to be restarted after a crash) is
stopped for the switch and left stopped, and the installer starts no separate
Station beside it; `service start` starts it on the new version. The installer
looks for services in the data folder it recorded. If the service launcher runs
from this install root for another data folder, `station upgrade`, the installer
and its `uninstall` change nothing and say how to go on. Every unit
sets `STATION_SERVICE_MANAGED=1`, and systemd waits 165 seconds
(`TimeoutStopSec`) before it kills the unit: the launcher gives `service run`
65 seconds to stop, then kills it and runs that version's own `station stop`.
A unit installed by an earlier version keeps its shorter timeout until
`station service install` is run again.

A launcher-run service updates itself (#2675). `runtime/service-state.json`
records which version it runs. An update request
(`runtime/update-request.json`) is staged by the running version with its own
`install.sh` (`STATION_INSTALL_STAGE_ONLY=1`: downloaded, verified and sealed
into `versions/<version>`, nothing else changed). The launcher then stops the
running version, backs up the home once, and starts the new version as a
trial. The backup holds Station's own state: every entry but the service
manifests (including native-engine effect custody under `service/engine-effects/`),
`instances.json`, logs, monitoring, quarantine, `tmp` and the update
restore marker `update-restore.json` (which the service and its updates own),
downloads in `media-tools/`, `engines/` and `tools/`,
the project directories an earlier Station made under
`workspaces/`, its acquired working-copy
directories at `repository-acquisitions/<request UUID>/checkout-N` with their
separate copies in `checkout-N-worktrees`, and the
browser's `browser/chromium` and `browser/profiles`: an update neither copies
nor rolls them back. Acquisition receipts and mutation files remain backed-up
Station state. Checkout edits and new attempts made during a trial remain in
place after rollback; a deleted checkout is not recreated. If a saved file or
link conflicts with a preserved directory, or its receipt path would use a
differently spelled retained container under case/NFC matching, rollback refuses
before removing Station state and requires operator reconciliation. For `workspaces/` this is an accepted gap, not a
claim that it holds no Station data: Station writes `.station/` stores into
each project (diff comments, trust bundles, review-evidence receipts,
survey-review sessions, flow-review evidence), and a rolled-back update leaves
them as the trial left them, as it always has for projects outside the home.
Symbolic links in the backup are kept as links; a link at the top of a state
root (for example `browser` pointing at another volume) is kept as that link,
and what it points to is neither snapshotted nor rolled back. The trial has 240 seconds to prove its
identity; if it does, the update commits and `current` follows it. If it does
not, the launcher restores the backup, including `.station-home-schema.json`,
and restarts the previous version. A new version that crashes at every start
goes back after the third time, without waiting for the 240 seconds; one that
finds its port taken is tried for the whole time. One that keeps moving on, such
as through a large database, gets more time with each step, but no more than
four hours in all. `station service recover --use=earlier` ends a trial that
still runs, at any point of it, and goes back to the data from before the update.
What its last start came to is kept as `lastStart` with the update in `service-state.json` and in
`GET /core-update/service-update`. So are `startedAt`, `backedUpAt` and
`trialStartedAt`, and after a way back `restored`: `yes` when the data from
before the update was put back, `not-needed` when nothing had touched it, `no`
when it could not be or you chose the newer data. During a trial, and
while the earlier version is stopped, the page server's `/api/system/readiness` answer has an `update` with its `requestId`,
versions, `phase`, `attempts` and `at`, the step the start is in with its count
if it has one, and nothing else of that record. While the earlier version is
stopped, the step `silent` means that it doesn't answer and is being ended; on
Windows it isn't told. A trial gets at most two attempts, and a
launcher that is killed at any point finishes the same update when it starts
again. A restore that fails is retried up to three times (each failure
restarts the unit). After that the update needs a decision: the launcher keeps
the backup, starts no Station, and logs why. See
[settle a failed update](#settle-a-failed-update). Do not restart the service
to retry: a launcher installed by an earlier release then puts the backup back
over whatever is in the home, including work done since.

A restore never deletes the data it replaces. It moves that data to
`<home>/service/kept-data/<update id>/` before it copies the backup in, and
moves it back if the copy fails. It refuses, and changes nothing, when the
backup would not fit or when the home was used after the first restore failed.
Station never deletes what it moved there. The backup itself is not kept: the
restored home was checked, file by file, to hold all of it. A backup or
restore has no total time limit, however large the home is. It is ended only
after 30 minutes without progress.

On Windows the launcher supervises itself, because Task Scheduler does
neither of the things the other two managers do for it: it does not run a task
again when its program exits, and `schtasks /End` ends only the `cmd.exe`
wrapper, not the processes it started. So the Windows launcher, where it
would exit for its manager to restart it (the running version exited, or a
step of an update failed, such as a restore), waits and starts over from
`runtime\service-state.json` in the same process: 5 seconds, doubling to at
most 60, and back to 5 after a run of 10 minutes. A failing restore is still
counted and still ends in needs-operator. The launcher stops when its
wrapper is gone, and it stops the running version by closing their IPC
channel, which `service run` answers with the same orderly shutdown a
SIGTERM starts elsewhere. `service stop` therefore ends the task, waits for
the launcher to stop Station and exit (up to its 150-second stop budget, after
which it ends the launcher by pid only if the launcher's start time proves the
pid is still the launcher's, and otherwise refuses, naming the pid), and then
stops anything left by record. For a Windows archive service, `service uninstall`
completes the same stop sequence before removing the task and its wrapper.
If the launcher process itself is killed, nothing starts it again until the
next logon or `service start`.
A folder with a `%` in its name is refused, because Windows would read it as a
variable. A service installed from an administrator's terminal can only be
changed from one. Over SSH into Windows, `station` can fail after an update with "untrusted
mount point"; run the command in a terminal on that computer instead.
`station service status` shows the update (`update` in `--json`), names
`station service recover` when a decision is needed, and lists kept copies with
their size and how to remove them. While an update is unfinished, the service's
registry entry names the launcher, also after the launcher has restarted, so
the desktop app keeps treating the home as owned by a live service. If
something else has the home when a launcher starts again, the launcher waits
and restores nothing until it is free.

`install.sh` (and so `station upgrade`) does not switch `current` under a
running launcher service: it stages the version, asks the service to switch,
and reports the outcome. When that install's last update did not finish, it
unpacks the new version, switches nothing, and prints that version's own
`service recover` command, because the installed version may be too old to have
it. It does the same when that install's update record is gone but a backup is
there. Run this installer again afterwards.

An update runs under the launcher and restore that were there before it, so the
update to a release with a fix to either still runs without that fix. Once the
new version is committed, it puts its own launcher beside the one before, and
that one runs from the service's next start on. A version that an installer
switched to while the service stood still does the same once it serves. When no
Station comes to serve under the new launcher in two starts of the service, or
it cannot be loaded, the launcher before takes over by itself. One that hangs is
ended after an hour, or after five with an update on the way, which uses up a
start. One that blocks completely is not
noticed: restart the service twice, and the launcher before runs. On Windows a
launcher that ends gives way at once, but one that runs on without Station ever
serving uses up one start each time the task starts, so the one before runs
from the third. The next update gives a launcher that was given up its two
starts again. `station service install` sets the installed version's launcher
anew.

Releases before this one replaced the launcher only at `station service
install`. The update from such a release still has 240 seconds in all to come up,
however slow the computer is; when that is not enough, it goes back to the
version before, with the data as it was. Try again when the computer is less
busy. Every update after that one waits for a start that moves on.

#### Return to the earlier version during an update

An update usually ends by itself, or goes back by itself, within four hours at
the latest. When it makes no progress and you don't want to wait, end it on the
computer that Station runs on. This puts back the version and the data from
before the update. Changes made since then are kept in a copy, not in Station.

1. **Find the installation.** List the Station services of your account:

   ```bash
   launchctl list | grep io.kontourai.station.          # macOS
   systemctl --user list-units --all 'station-*'        # Linux
   ```

   ```powershell
   Get-ScheduledTask -TaskName 'KontourStation-*'       # Windows
   ```

   The name is what follows `io.kontourai.station.`, `station-` or
   `KontourStation-`. Its data folder is `~/.station/instances/stable` for
   Stable and `~/.station/instances/nightly` for Nightly, unless you chose
   another one.
2. **Confirm that it is the one.** Use the command of that installation,
   `station` or `station-nightly`:

   ```bash
   station service status --instance=<name> --base="<data folder>"
   ```

   Its `update` line must name the two versions that the update page shows, for
   example `1.4.0 -> 1.5.0: trial`. If the line is missing or names others,
   this is another installation: go back to step 1. If it says
   `NEEDS A DECISION`, see [settle a failed update](#settle-a-failed-update).
3. **Go back.**

   ```bash
   station service recover --instance=<name> --base="<data folder>" --use=earlier
   ```

   It stops the service, puts the earlier data back, says where the copy of the
   newer data is, and starts the service again. When the update was finished a
   moment before, it changes nothing and says so. When `--instance` and the data
   folder don't belong together, it refuses.

The page connects again by itself. The same version is offered again later.

#### Settle a failed update

When an update failed and the earlier data was not put back, no Station opens
that home: the server exits with code 78 and `STATION_HOME_UPDATE_UNFINISHED`,
and the desktop app asks instead of starting. Both offer the same two choices:

- **Restore earlier data** puts back the copy from before the update. What the
  home held is kept. The copy itself is not, once the restored home was checked
  to hold all of it.
- **Use current data** leaves the home as it is. The earlier copy is kept.

```bash
station service recover --base="<home>"                  # show both copies; changes nothing
station service recover --base="<home>" --use=earlier    # or --use=current
station service recover --base="<home>" --remove-kept=<id>            # show what that deletes
station service recover --base="<home>" --remove-kept=<id> --confirm  # delete it
```

Without `--use` it prints each copy's date and size, names data that is known
to be missing, and exits 1. A choice that cannot work is explained and not
offered: for example, when the update changed the data's format and the version
the service goes back to cannot read it, or when the disk is too full, with
how much to free. With `--use` it stops the service through its service
manager, applies the choice, says where the other copy is, and starts the
service again. While the update is still running it only says so, except for
`--use=earlier`, which [ends the update](#return-to-the-earlier-version-during-an-update).
`--json` prints the choices as JSON.

If Station stops while it applies a choice, run `service recover` again. When
only the last step was missing, it finishes the choice that was made, without
`--use`; `service start`, `service install` and the desktop app do the same.
When the copy from before the update is damaged or gone by then, nothing is
finished until you say so with `--use=current`.

A launcher record that is unreadable or missing holds the home only while a
backup is still there. The launcher then starts nothing and deletes nothing.
The same two choices settle it, and a damaged record is kept beside the data.

Station never deletes a kept copy itself. Copies are in
`<home>/service/kept-data/<update id>/`, readable only by your account:
`earlier` is the data from before an update whose current data was chosen,
`replaced-<n>` what a restore replaced and `damaged-<n>` a copy that failed its
check. A backup that is on another disk and cannot be copied from there stays
with the install, in `runtime/kept-update-backups/`; the command and the
desktop app say so. `service status` lists all of them with their place and
size. The server's card in **Updates** shows what those in the home take up,
and where. They move with the home, but `station home backup` does not include
them. Deleting one shows its date and size beside those of the data Station
uses now, needs `--confirm`, and is refused while a choice is open. `clean` deletes them with the home, and
`uninstall --purge-data` refuses while there are any unless you add
`--include-kept-data` (`-IncludeKeptData` on Windows). Every `uninstall`
refuses in the same way while a backup is kept with the install, because it
would go with it.

Until a choice is made, `service start`, `service install`, `service uninstall`,
`clean`, `home reset` and `home restore` refuse, and so does **Start installed
service** in the desktop app's menu. The installer switches nothing: it unpacks
the new version beside the old one and prints the command to run.

On Windows, an update that goes back by itself and one ended by hand have run
with the real service. Settling one whose earlier data could not be put back has
not been tried there.

A device connected to such a server can start the same update. Open
**Updates** in the sidebar or go to **Settings → Advanced → System**.
In the server's card, choose **Check for server updates**. This fetches the signed
public manifest the install records (`manifestUrl` in
`.station-release-state.json`) and verifies it against the pinned signing
keys for the install's ring before it offers a newer version. A manifest older
than the newest release the install root already accepted
(`.station-release-accepted.json`, kept across rollbacks) is reported as
unverified and not offered; see
[release rings](../guides/release-rings.md#upgrade-and-rollback-behavior). Applying it
writes the update request (owner-only, published atomically, refused while
another update is queued or under way); progress and the outcome, including a
rollback and its reason, are read back from `runtime/service-state.json` and
`runtime/update-request-result.json`. Only the server the launcher's own child
supervises may queue a request: the launcher's context
(`STATION_SERVICE_LAUNCHER`) reaches that server and no other process, and it
must name the server's install and version. An archive that no launcher runs
reports its newest release and says to update with `station upgrade` on the
host; an install that records no public manifest cannot be checked from a
client. An update that needs an operator is not visible from a client: in that
state the service runs no Station to answer, so the card keeps waiting and
names `station service status --instance=<name>` on the host.

The Updates panel keeps app and server actions separate. A desktop app's
built-in server updates with that app; a separately running service uses the
server actions above. Browser and mobile devices can use the server section
too. A staged service offers **Download …**, then **Restart server to update
to …**, which opens a confirmation naming affected running turns and offers
**Restart now** or **When idle**. Older direct-update servers require
**Update and restart** confirmation. Closing the panel does not stop its
observer from following an accepted update. Automatic-download policies remain
in Settings and never authorize an automatic restart.

A request can also do half of that (#3851). A **stage** request (`mode:
"stage"`) is staged the same way and ends as `staged` in
`runtime/update-request-result.json`. The launcher is never asked, and the
running version keeps serving. While it stages, the running version records
the installer's step and, while downloading, the archive's size on disk
against the signed manifest's size in `runtime/update-stage-progress.json`
(only `install.sh` reports these; on Windows staging shows no step). An
**apply** request (`mode: "apply"`) names a staged version and hands it to the
launcher's trial without downloading anything; it fails when that version is
not staged. A request with no mode (what `install.sh` and older clients write)
does both, as before, and skips the download when the version is already
staged. The launcher itself is unchanged by this.

A server the launcher runs uses these requests itself:
- **Checks:** it checks for a release about a minute after it boots, and when
  a client whose version is newer than the server's connects. Each check is
  cached for 30 minutes.
- **Automatic download:** `serverUpdateDownloadPolicy` (`never`, `after-24h` by
  default, or `immediately`; see
  [configuration](config.md)) stages an available version once it has been
  available that long. The clock starts at the first check that saw the
  version and is kept in `runtime/server-update.json` across restarts.
  The policy runs after the server's own checks and when the setting itself
  changes, not when a client checks or another setting is saved.
  Downloading never restarts the server. A download of the policy's that
  failed is tried again after 1 hour, then 6, then every 24
  (`autoDownloadPausedReason: "download-failed"`, with the retry time in
  `autoDownloadAt`). A version whose update rolled back or failed is not
  downloaded again until a person's **Download** or a newer release
  (`"update-failed"`). Nothing is downloaded, by the policy or by a person,
  while an Update when idle request waits: cancel it first (a download
  request then answers 409). A deadline check that cannot verify the
  manifest is retried on the same backoff; until the deadline, nothing is
  fetched.
- **Restart:** only a person's Restart, or the **Update when idle** request
  they made, restarts the server. Update when idle is also kept in
  `runtime/server-update.json`. Once the server is listening and its turn
  recovery has run, it applies the staged version when no session has an
  active turn. That count includes sessions no list shows, such as webhook,
  delegation and execution-target turns. It is checked again as runtime
  events arrive, and the request can be cancelled (a cancel after the
  restart was requested, or while the launcher is updating, answers 409).
  The state's `applyWhenIdle.waitingForTurns` shows how many running turns
  the last check found, so a turn that never ends (a stray open turn
  boundary keeps a session active) is visible as a wait that does not
  finish. Starting a session, sending a turn, recovering a dispatch or
  waiting for background engine work can also delay the update while the
  count is zero. Once idle, Station pauses new starts and sends before it
  asks the launcher to restart. Retry them after reconnecting. An explicit
  **Restart** can still interrupt work.

  A launcher refusal releases the pause. If the launcher never answers,
  Station keeps new work paused. Check `station service status` and the
  service logs on the host. If status says the last update didn't finish,
  don't restart: [settle it](#settle-a-failed-update) first. Otherwise, after
  correcting the problem, stop and start the same service with `station service stop` and `station service start`.
  Use the same `--base` and `--instance` for all three commands. Check
  status again before retrying the update. Leave the runtime files in place.

The client API:
- `GET /api/system/core-update/state` returns the state. Every change is also
  pushed to clients as the `server-update:changed` event.
- `POST /api/system/core-update` takes `{"action":"stage"}` or
  `{"action":"apply","version":"<staged version>"}`. With no body it is the
  one-click update.
- `PUT` and `DELETE /api/system/core-update/apply-when-idle` set and cancel
  Update when idle.
- `GET /api/system/core-update/running-turns` lists the agent turns a restart
  would interrupt (the same set Update when idle counts, ephemeral sessions
  included), as far as the caller may read those sessions.
  `hiddenCount` counts the running sessions the caller may not read, so any
  caller of this read-tier route learns how many of those exist (not what
  they are).
- `server-update:changed` withholds a failed download's error text (its
  `reason` reads `withheld`); `GET /api/system/core-update/state` has it.
- The progress routes report `staged` only to a client that asks with
  `?staged=1`. An older client's parser would read that state as unreadable
  progress. Without it, a download under way is not reported either, since
  older clients present any queued or staging request as a coming restart.

A supervised update handoff leaves `update-restore.json` in the home (see the
restore marker in `@kontourai/station-shared/station-home-restore-marker`).
The release that boots next restores the home from the marker's backup if it
is the release the handoff left, and does nothing if it is the target.
Anything else refuses to start: the marker cannot be read, it names neither
release, the backup is missing, or the restore fails. A failed restore is
recorded on the marker and not tried again by a later boot, so a service
manager restarting the server never runs a restore beside yours. The
refusal is logged in `logs/server` and on the console, and it lists the way
back:

1. `station service stop --instance=<name> --base="<home>"`, so nothing
   starts the server while you work (`--base` finds a service installed with
   `--home` or `--base`).
2. Restore with the from-release's own CLI, the one command that reads this
   backup format: `"<from-release root>/bin/station" service update-home
   restore --backup-dir="<backup>" --base="<home>"`. That is
   `bin\station.cmd` on Windows, and `station` at the root of a source
   checkout, whose version is its commit. A checkout has only that bash
   script, so on Windows run it in Git Bash, not WSL
   (`bash "<root>/station" …`). Skip this when the home already belongs to
   the release being started.
3. Remove `update-restore.json` (`rm`, or `del` on Windows).
4. `station service start --instance=<name> --base="<home>"`.

`service update-home` is otherwise an internal launcher command; this is the
case it is documented for.

`--allowed-origin=<origin>` (repeatable) adds a browser origin the runtime's
pairing gate trusts — required when Station is reached through a reverse
proxy such as `tailscale serve`, where the server itself only sees
`127.0.0.1` and cannot infer its public name. Values must be bare http(s)
origins (`https://host.example.ts.net`); anything else fails closed. The set
persists in the service manifest: a reinstall **without** the flag preserves
the stored origins into the regenerated unit (so proxy pairing no longer
regresses on reinstall), explicit flags replace the set, and
`--clear-allowed-origins` empties it. `service status` prints the stored
origins on an `origins` line.

| Platform | Backend | Starts when | Logs |
| --- | --- | --- | --- |
| macOS | LaunchAgent in `~/Library/LaunchAgents/` | after reboot and login | `<STATION_HOME>/logs/*-service.{out,err}.log` |
| Linux | systemd user unit in `~/.config/systemd/user/` | user-manager startup, including reboot without login | `journalctl --user -u station-<instance>.service` |
| Windows | Task Scheduler task at your own sign-in, `LIMITED`, no time limit, no battery rules; needs no administrator | installing user's logon | `<STATION_HOME>\logs\*-service.{out,err}.log` |
| No service manager (container, or Linux without a systemd user session) | foreground `service run` with an atomic home claim | when invoked after winning the claim; waits while another live owner holds the home | supervisor stdout/stderr and `<STATION_HOME>/logs/<instance>.log` |

`service status` reports the OS unit, lifecycle instance/processes, and both
server/UI identity endpoints. After a failed start a `last starts` line says how
many failed in a row and at which step the last one ended. `--json` emits the
same data for automation, with `failedStarts` for the last. An
installed but inactive or unreachable service exits non-zero.

`--features` was removed (#3909); the [`runtime` setting](config.md) is the
only runtime selector. `--features=strands-runtime` and
`STATION_FEATURES=strands-runtime` are refused rather than ignored. To keep
Strands, run `station config set runtime strands` and restart Station; see the
[Strands migration note](../design/strands-migration.md).

The unit's `PATH` is captured once, at install, from your login shell
(`$SHELL -l`) plus the Node and system directories. A directory added to your
profile later, or a Nix/home-manager generation that has since moved on, does
not reach the service until it is reinstalled. For a managed install on macOS
or Linux, `service status` (and the status `start`/`stop` print) re-reads your
login-shell `PATH` and compares it with the `PATH` in the installed unit file
on a `service PATH` line:

- `current`: the unit carries exactly the directories, in the same order, that
  a reinstall would capture now.
- `drifted`: lists directories missing from the unit, directories no longer
  captured, and the first difference when the shared directories are in a
  different order (order decides which same-named binary wins). The reinstall
  command follows, printed once even when scheduling is also stale, or an
  explanation when no faithful command can be given.
- `unknown`: the unit could not be read or sets no `PATH`, or your login shell
  did not report its `PATH` within 5 seconds; nothing is compared.

`--json` carries the same result as `servicePath`:
`{ status, missing, stale, reordered?, reason? }`, where `reordered` is
`{ position, unit, current }` with `position` counted from 0 within the shared
directories. Drift is advice and does not change `healthy` or the exit code.
The comparison reads the unit file Station wrote, not systemd drop-ins or the
loaded job, and uses the environment of the shell that runs `status`.

On macOS and Linux the reinstall command (here, for stale scheduling, and in
`station upgrade` guidance) repeats the installed unit's own `service run`
arguments: instance, home, ports, host, any recorded `--features` value and
allowed origins. The
unit is named by instance alone, so a manifest in the home `status` read can
describe an earlier install. On Windows the command comes from the manifest
beside the task's wrapper. A service that runs an installer-owned archive is
reinstalled through that install's channel launcher (`station` or
`station-nightly`); the launcher sets `STATION_ROOT`
itself, so when the unit records another root no command is given. A service
that runs a source checkout is reinstalled through that checkout's own
`./station`, and one that runs an archive copy no installer owns through that
copy's own `bin/station`, never a `station` found on `PATH`, which is usually
another install's launcher. A unit that runs anything else gets no command.
Otherwise the command is prefixed with `STATION_ROOT=…` when the unit's
recorded root differs from the one a shell without `STATION_ROOT` would
derive. When no command can be given, the explanation names the installed unit
file to inspect.

If the installed unit's `--base` is another home than the one `status` read,
this home's manifest is left over from an earlier install. Two spellings of
one home (a symlinked parent, or macOS `/tmp` and `/private/tmp`) are not
stale: a manifest is stale only when it is a different file, by device and
inode, from the one in the unit's home. `status` prints a
`manifest       stale` line naming that manifest, the unit file, and the
`--base` to use. It also prints an `rm -- <manifest>` command that removes
only the leftover manifest, offered only while the unit's home holds its own
readable manifest. When that manifest is missing, or its `service/` directory
cannot be listed, `status` says so and offers no removal. A manifest file that
exists but cannot be read (for example mode `0000`) is unsafe rather than
unreadable: `status` refuses with the same "expected owned mode 0600" error it
gives for the home it read. Station never runs the command, and
`service uninstall` would remove the installed unit instead. An unsafe or
invalid manifest in the unit's home refuses `status`, as it does in the home
`status` read. The remaining lines (manifest, registry, origins, instance
health and update) are read from the unit's home, and the origins are the
unit's own `--allowed-origin` flags. `--json` carries the same facts as
`staleManifest: { path, removeCommand, unitHome, unitManifest, unitPath }`,
where `unitManifest` is `present`, `absent`, or `unreadable` (with
`unitManifestReason`) and `removeCommand` is null when no removal is offered.
`service start`, `stop`, and `uninstall` from such a home act on nothing,
exit 1, and name the `--base` that addresses the installed service. When the
unit's home has no readable manifest, `start` and `stop` there cannot converge
either, so the refusal instead names the two commands that resolve it:
`service install --instance=<id>` from this home, which rewrites the unit to
run from it on this home's ports and host with no allowed origins (the refusal
names the installed unit's `--port`, `--ui-port`, `--host` and
`--allowed-origin` values to pass to keep them), or `service uninstall
--instance=<id> --base=<unit home>`, which removes the installed unit and
reports it as uninstalled.

`service start` and `service stop` require the private service manifest that
`service install` creates; they never infer a service registration from a
matching name. Both print the post-action status (or its JSON form). On macOS,
start bootstraps an unloaded LaunchAgent then uses `launchctl kickstart -k`;
stop uses `launchctl bootout`, which is required to prevent `KeepAlive` from
immediately relaunching it. Reinstall boundedly waits for the old label to
disappear before bootstrap. On Linux they use `systemctl --user start|stop`.
On Windows Station verifies the scheduled task owner, wrapper command, and
limited run level before start, stop, replacement, or deletion; a conflicting
task fails closed.

The official task requires an interactive logon by the installing user. An SSH
session alone does not satisfy that requirement. After a bounded start timeout,
the CLI reports the scheduler's last task result in hexadecimal when readable;
it adds the logon remedy only when the task principal is verified to use an
interactive token. Failed installation still rolls back. An absent registration
is reported without attempting to query its scheduling settings; an unreadable
registration remains unknown rather than being treated as absent. For an
operator-managed headless task using the existing foreground supervisor, see
[Windows over SSH](../guides/deployment.md#headless-station-on-a-windows-host-over-ssh).

`schtasks /Create` leaves a task with Task Scheduler's defaults: a 72-hour
execution time limit, and battery rules that keep the task from starting on
battery and stop it when a laptop unplugs. Install therefore sets, through
`Set-ScheduledTask`, priority 5, no execution time limit (`PT0S`), both battery
rules off, and the scheduler's restart settings (every minute, the shortest
interval, up to 255 times). It reads all six back and refuses the install,
restoring the previous registration or removing the new one, if any of them
did not persist. Unlike the macOS (`KeepAlive`) and Linux (`Restart=always`)
units, the Windows task does not relaunch a service that exits: Task
Scheduler's restart settings apply to a task it could not start, and a wrapper
that exits non-zero is left stopped until the next logon or `service start`.
A service of an `install.ps1` install runs the fixed launcher, which restarts
the Station it supervises itself (see the self-update section above); a
service installed from any other code root is not restarted.
`service status` (and `station upgrade`) read the same six values on a
`scheduling` line: a task registered by an earlier version reports `stale`
with the reinstall command, and `healthy` is false until it is reinstalled.
So on an existing Windows install `service status` exits 1 after this change
until `station service install` is run again; the service itself keeps
running, and `station upgrade` only prints the advisory. A task whose settings
were changed by hand is reported `stale` the same way, and a reinstall
overwrites them.

On Linux, installation requires a working systemd user manager and verified
linger. Station runs `loginctl enable-linger <uid>` when needed and fails the
install if the command is unavailable, denied by administrator policy, or does
not actually enable linger. Without linger a user service stops at logout and
cannot satisfy Station's reboot-without-login contract. On macOS this is a GUI
LaunchAgent, not a root LaunchDaemon, so the acceptance boundary is “after
reboot + login,” not before login.

Manual reboot checklist:

1. Run `station service install`, then `station service status`.
2. On Linux, run `loginctl show-user "$UID" -p Linger --value`, confirm `yes`,
   log out fully, and verify the service remains active from another login or
   an administrator session. This linger/logout walk is intentionally manual.
3. Reboot. On macOS, log in to the installing account and verify the
   LaunchAgent starts; on Linux, verify the user unit starts before an
   interactive login; on Windows, log in to the installing user and verify the
   limited task starts. These platform reboot walks are intentionally manual.
4. Run `station service status --json`; confirm `installed`, unit `active`,
   and instance `healthy` are true.
5. Inspect the platform log location above if any layer is unhealthy.
6. Run `station service uninstall`; confirm status reports not installed.

### `build`

Build the server and UI for a named instance without stopping or starting it.
This is the staging primitive used by the dogfood reconciler: a candidate can
be fully built while the active release remains healthy.

```
station build [--instance=<name>] [--home=<dir>] [--base=<dir>] [--port=<n>] [--ui-port=<n>]
```

The build records immutable source provenance with the staged output. Use an
external absolute `--base`/`STATION_HOME` for persistent data; build output is
release-specific and must not contain the Station home.

### `start`

Start the application server and UI. Builds automatically on first run if `dist-server/` or `dist-ui/` are missing.

```
station start [--port=<n>] [--ui-port=<n>] [--host=<address>] [--clean] [--force] [--allow-default-home-clean] [--build] [--safe-mode] [--watch] [--home=<dir>] [--base=<dir>] [--temp-home] [--instance=<name>] [--log[=<path>]] [--allowed-origin=<origin>]...
```

| Flag | Default | Description |
|------|---------|-------------|
| `--port=<n>` | worktree-derived development port (or explicit release channel port); with another folder and no port named, the next free one | API server port |
| `--ui-port=<n>` | worktree-derived development port (or explicit release channel port); chosen like `--port` with another folder | UI static file server port |
| `--host=<address>` | existing lifecycle default (`127.0.0.1` under a managed policy without `remote` clients) | Bind address for API, voice, UI, and consent. Terminal upgrades use the API listener. A concrete API bind also exposes the same API on `127.0.0.1` at the same port for local control and the UI proxy, without accepting local-only credentials from LAN peers. Dogfood uses `127.0.0.1`. Under a [managed policy](../guides/managed-policy.md#network-exposure) without `remote` clients, a non-loopback address is refused, and so is a non-loopback `STATION_HOST` in the environment. |
| `--clean` | — | Clean the selected Station home before starting |
| `--force` | — | Skip the confirmation prompt for destructive cleanup |
| `--allow-default-home-clean` | — | Required together with `--force` to delete the selected default runtime home |
| `--build` | — | Force rebuild before starting (even if dist exists) |
| `--safe-mode` | — | Start the shell in [Safe mode](../guides/plugins.md#safe-mode) with plugin browser code paused. The operator can leave Safe mode from the recovery screen. |
| `--watch` | — | Development mode: server under `tsx watch`, UI as the Vite dev server proxying to it; loopback only, builds nothing. See [Development](../guides/development.md#running-a-second-station-in-development-mode) |
| `--home=<dir>` | current `STATION_HOME` or `<STATION_ROOT>/instances/<channel>` | Runtime home for this instance — isolated **and** persistent. It never changes shared profiles; cannot be combined with `--temp-home` or `--base`. On Windows, another program (such as Codex) can open a folder that lies directly in your user folder, such as `C:\Users\me\Station`, to other accounts again. Station then makes it private again at each start, which takes longer with many files |
| `--base=<dir>` | current `STATION_HOME` or `<STATION_ROOT>/instances/<channel>` | The same runtime-only setting as `--home` |
| `--temp-home` | — | Create and use a temporary home under the system temp directory (`TMPDIR`). If that candidate is under the `tmp/` tree of `STATION_HOME` or the resolved Station root (an agent Station spawns has its `TMPDIR` there: `<home>/tmp/engine-spawn`, which Station reaps by age, or with the Chat images from the host setting on a per-session directory removed when the session exits), or is inside such a per-session directory in Station's short root (`<system temp>/stn-<uid>/<pid>-<digest>`, used instead of `<home>/tmp/session-tmp` when the home is too long to leave room for Unix socket paths), or is refused as a runtime home, it is removed and the home is created under `/tmp/station` instead; a refused retry is reported with the original refusal. On Windows the refusal stands |
| `--instance=<name>` | derived from `{cwd, base, ports}` | Stable instance name for targeted stop/restart flows |
| `--log[=<path>]` | `/tmp/station-server.log` | Redirect server stdout/stderr to a log file |

Detached processes are tracked per instance in `.station/instances/<instance-id>.json` (see [Instance State Mechanism](#instance-state-mechanism)). During migration, the prior `.station.pids` state file is still recognized when present.

**The server runs under the [process supervisor](../design/process-supervisor.md).**
`start` launches `station-supervisor.js` from the instance's build directory,
and the supervisor runs the core server as a supervised generation and holds
its API, voice and consent listeners, plus the loopback API socket when needed.
The instance record, the home registry entry, and the
active-local-station record name the supervisor's pid (`"supervised": true`
in the record): the supervisor owns the instance while core server generations
come and go beneath it. `station restart` hands off to a new generation in
place, `station stop` drains it through the supervisor's control channel, and
`station supervisor status` shows what the supervisor reports. `station
service run`, and so the installed service, the container image, and the
archive launcher's service child, start Station the same way. In an
`install.sh` archive the supervisor accepts handoff entries from any version
under `<install root>/versions`.

The server starts directly, as before, when `STATION_DIRECT_LAUNCH=1` is set
for the `start` (see [environment variables](env-vars.md#server)), for
`--watch`, for a start with `--lifecycle-journal` (the journal pairs the
recorded pid with the server's own events), for a build without the supervisor
bundle (rebuild with `station build`), and for an instance name the
supervisor's control channel cannot carry; the last two print why.

**Not yet covered by dogfood or e2e.** The dogfood reconciler and the e2e
suite start Station with `--lifecycle-journal`, so the owner's daily instance
and the e2e suite still run the server directly and do not exercise the
supervisor. Their journal, listener-ownership and teardown checks assume the
recorded pid is the serving process; making them supervisor-aware is tracked
in the [process supervisor design](../design/process-supervisor.md#verification).

Under `station service run` the supervisor (`--exit-with-parent`) and the UI
listener each get an IPC channel to `service run` and exit when it closes,
which the OS does when `service run` exits, however it exits. Nothing polls,
and a reused pid cannot be mistaken for the launcher. A directly started
server under `service run` keeps its own parent watchdog, now given the
launcher's process start fingerprint as well as its pid (`service run` reads
its own once, on the long own-process budget a cold Windows PowerShell needs,
and warns if it cannot): Windows keeps a dead
parent's pid, so without the fingerprint a direct server there outlived a
killed `service run`. Its UI listener gets the same channel. A plain `station start` exits at once, so its children
get none.

A supervised instance's identity is its instance id and the boot id its
start minted, which every core generation inherits. The UI listener checks a
backend's readiness against those two, not the build sha, because a handoff
may serve a rebuilt bundle; a direct start still checks the sha.

When a start takes longer, `start` says once, after ten seconds, that Station is
still starting. Ctrl+C then stops the Station this command started and nothing
else; a second Ctrl+C ends the command at once. On a slow computer a server that
was not ready in time is started again with more time.

```bash
station start
station start --instance=smoke-a --temp-home --clean --force --port=3242 --ui-port=5274
station start --home=/tmp/station-a --port=8080 --ui-port=4000
station start --log=/var/log/station.log
```

Routine smoke and agent runs should prefer `--temp-home`; a run that must
survive restarts (verifying restart behaviour, for instance) wants `--home`.
Shared-build actions (`--clean`, `fresh`, `--build`, and self-update) refuse to
run while sibling instances from the same checkout are still live.

**Every start names the home it resolved, and what chose it** (station#4299):

```
  ✓ Home:   ~/.station/instances/stable (default)
  ✓ Home:   /tmp/station-a (--home)
  ✓ Home:   /var/folders/.../station/dev-home-xyz (--temp-home)
```

The parenthesised source is the input that decided the directory — `--home`,
`--base`, `--temp-home`, `STATION_HOME`, or `default` when nothing selected
one and the command is therefore acting on the selected channel's default
runtime home. Getting
isolation wrong does not produce an error or an unusable instance; it produces
a working instance pointed at your own data, so this line is the only place
the mistake is visible.

#### Accessing Station remotely (#198)

The UI server's own origin is a genuine reverse proxy for backend HTTP + SSE
calls (`/api/*` and the bare backend mounts — `/agents`, `/acp`, `/events`,
`/integrations`, `/config`, `/bedrock`, `/monitoring`, `/scheduler`,
`/notifications`), and by default the UI client
talks to **its own origin** (`window.location.origin`) — no configuration is
required to reach Station from:

- `localhost` (the default),
- a LAN or tailnet IP/hostname (e.g. `http://192.168.1.42:3010` or a Tailscale
  MagicDNS name), or
- a single-origin HTTPS reverse proxy that only forwards the UI port.

Malformed or reset upstream response bodies close the downstream connection
without a clean end, so clients observe truncation. The listener contains
response errors and continues serving subsequent requests.

`STATION_API_BASE` (set before `station start`) is the explicit override: when
set, it is the **only** case where the UI server injects an absolute
`window.__API_BASE__` value into `index.html`, and that override always wins
over the same-origin default. Leave it unset for the common case above.

If another program has the voice port, `station start` still starts Station,
names the port, and voice turns on by itself once the port is free.

**Voice** connects directly to its own dedicated WS port
(`GET /api/system/voice-port` returns the real, backend-authoritative port —
the UI client queries it rather than assuming a fixed offset from its own
resolved API base), not through the UI-server's HTTP/SSE reverse proxy. This
resolves correctly on `localhost`, a LAN/tailnet host, and any setup where the
dedicated WS port itself is reachable from the client. It remains a real,
pre-existing limitation only under a single-origin HTTPS reverse proxy that
forwards *just* the UI port and does not also separately expose the voice
port — in that specific case, Voice will not be reachable. The **Coding
terminal** uses `/api/terminal/socket` on the API origin, which the UI server
forwards, so it needs no extra port.

The **MCP Apps** sandbox proxy uses an ephemeral `127.0.0.1` port by default.
`MCP_UI_FRAME_PORT` pins a nonzero port when a deployment needs a stable value.
The proxy is a different browser origin used only for app isolation; it does
not expose MCP resources, credentials, or tool execution.

Remote reachability does not authorize protected Station APIs. See the
[remote access threat model](../security/remote-access-threat-model.md) for the
exact public/protected surface matrix, Station-owned proxy attestation, and
credential bootstrap procedure.

### `dev`

Launch a bleeding-edge dev instance from any git worktree on a
**deterministic**, stable, non-colliding port pair and an isolated home, so it
coexists with the legacy/ad-hoc dogfood pair (`3141`/`3000`, not a release-channel default) and a shared URL
stays valid across restarts. It does not fork the start logic — it derives the
ports/instance/home, then runs the same path as [`start`](#start).

```
station dev [--port-offset=<n>] [--host=<address>] [--build] [--watch] [--clean] [--force] [--dry-run]
```

| Flag | Default | Description |
|------|---------|-------------|
| `--port-offset=<n>` | derived | Force an exact offset (`0`-`500`), overriding the derivation. `--port-offset=0` is valid and yields the base ports `39140`/`40140` (just below the derived `39141`-`39640` band). |
| `--host=<address>` | `0.0.0.0` | Bind address; the default is a wildcard so a phone or LAN/tailnet client can reach the stable URL |
| `--build` | — | Force a rebuild before starting |
| `--watch` | — | Hot-reload mode, as `station start --watch` |
| `--clean` | — | Wipe this dev instance's isolated home before starting (with `--force` to skip the prompt) |
| `--force` | — | Skip the cleanup prompt / force a restart of an already-running dev instance |
| `--dry-run` | — | Print the resolved ports/instance/home and exit without starting |

**Ports.** The dev band is `server 39140 + offset` and `ui 40140 + offset`,
with `offset` in `1..500` (server `39141`-`39640`, ui `40141`-`40640`). The band
is deliberately UNCOMMON: well clear of the legacy/ad-hoc `3141`/`3000` dogfood pair and
every common dev port, below the OS ephemeral range (`49152+`), and the
`1000`-wide gap between the two bases (larger than the max offset) guarantees
one worktree's server port can never equal another's ui port.

**Determinism.** The offset is derived so the same worktree always resolves to
the same ports across restarts (precedence, high to low):

1. `--port-offset=<n>` / `STATION_PORT_OFFSET` — an exact numeric offset.
2. `STATION_DEV_INSTANCE` — a numeric seed is that exact offset; a non-numeric
   seed is hashed (FNV-1a) into `1..500`. The seed also names the instance/home.
3. Otherwise the linked-worktree path is hashed into `1..500`.
4. Outside a worktree, offset `0` (base ports), keyed off the cwd basename.

If the derived pair is already busy (a rare hash collision between two
worktrees), the allocator scans forward to the next free pair and reports the
move.

**Isolated home.** Each instance runs against
`<STATION_ROOT>/instances/dev/<instance>`. Automatic names are
`dev-<sanitized-basename>-<hash8(resolved-path)>`; an explicit
`STATION_DEV_INSTANCE` uses `dev-<sanitized-seed>` instead. Recreating a worktree
at the same path reuses its home. Reusing an explicit seed across worktrees
deliberately selects the same home. Use the actual identity printed by `dev`.

```bash
station dev                       # deterministic ports from this worktree's path
station dev --dry-run             # inspect the resolved ports/home, start nothing
station dev --port-offset=7       # pin server 39147 / ui 40147
STATION_DEV_INSTANCE=alpha station dev
station stop --instance=<instance-printed-by-dev>
```

`station start` resolves its channel ports through the shared runtime context.
The legacy/ad-hoc `3141`/`3000` pair remains user-testing territory; `dev` is a separate opt-in command.

### `environment`

`station environment outside-clients …` is reserved for outside-agent OAuth
([design, #4115](../design/outside-agent-mcp.md#11-pr-sized-implementation-slices-and-documentation-owners)).
Every command currently refuses with “not yet available,” before reading a home
or contacting a Station. The compiled server guard likewise returns 404 for
`/api/outside-agent/*`. R2a's host command/shared-service implementation is
exercised only in isolated tests; R2b adds passkey review, and R6 owns exposure.
[R3's OAuth endpoints](outside-agent-oauth.md) remain inert and add no CLI enablement command.
The comparison code is display-only; approval selects a request ID.

Inspect and maintain Station's stable local identity and connect to saved
Station backends through system OpenSSH. Local identity commands operate on the
selected Station home. SSH commands call the selected local Station API, which
owns the tunnel so it remains available after the CLI command exits.

```text
station environment show
station environment credential show
station environment credential rotate [--force]
station environment reset [--force]
station environment identity [show] [--json] [--api-base=<loopback-url>|--station=<name>]
station environment identity rotate [--force] [--api-base=<loopback-url>|--station=<name>]
station environment offer [--scope=<scope,…>] [--require-approval|--my-device|--bind-person|--payload-only] [--browser-url=<web-origin>] [--tailscale] [--tailscale-serve-port=<port>] [--client-channel=<stable|nightly>]
station environment operator passkeys [list] [--json] [--api-base=<loopback-url>|--station=<name>]
station environment operator passkeys approve <code> [--device=<id-prefix>] [--api-base=<loopback-url>|--station=<name>]
station environment operator passkeys deny <code> [--api-base=<loopback-url>|--station=<name>]
station environment operator passkeys revoke <passkey-id> [--api-base=<loopback-url>|--station=<name>]
station environment people [list] [--json] [--api-base=<loopback-url>|--station=<name>]
station environment people keep <token-id> [--api-base=<loopback-url>|--station=<name>]
station environment people revoke <token-id> [--force] [--api-base=<loopback-url>|--station=<name>]
station environment people sign-ins [--json] [--api-base=<loopback-url>|--station=<name>]
station environment people mine <sign-in> [--api-base=<loopback-url>|--station=<name>]
station environment people not-mine <sign-in> [--api-base=<loopback-url>|--station=<name>]
station environment access list [--api-base=<loopback-url>|--station=<name>]
station environment access approve <request-id> [--number=<six digits> --force] [--scope=<scope,…>] [--my-device|--bind-person|--bind-account|--personal-device] [--api-base=<loopback-url>|--station=<name>]
station environment access deny [<request-id-or-offer-id>|--latest] [--force] [--api-base=<loopback-url>|--station=<name>]
station environment access devices [--json] [--api-base=<url>|--station=<name>]
station environment access scope <device-id|id-prefix|name> (--add=<scope,…>|--remove=<scope,…>|--set=<scope,…>) [--dry-run] [--api-base=<url>|--station=<name>]
station environment access scopes [--json]
station environment access revoke <device-id|id-prefix|name> [--force] [--api-base=<url>|--station=<name>]
station environment access remove <device-id|id-prefix|name> [--force] [--api-base=<url>|--station=<name>]
station environment access request --api-base=<host-url> [--station=<name>] [--device-name=<name>] [--timeout=<seconds>] [--force]
station environment hosts [--api-base=<url>]
station environment list [--api-base=<url>]
station environment show <id> [--api-base=<url>]
station environment add --ssh=<host-alias> --project=<remote-path> [--name=<name>] [--remote-port=<n>] [--managed] [--api-base=<url>]
station environment connect <id> [--api-base=<url>]
station environment stop <id> [--api-base=<url>]
station environment remove <id> [--api-base=<url>]
station environment peers list
station environment peers add --environment-id=<id> --api-base=<peer-url> --credential=<token> --scope=<space-delimited-scope> [--label=<name>]
station environment peers remove <environment-id>
```

- `environment show` prints the schema version, stable environment ID, and the
  non-secret marker `"credential":"configured"`. It only reads, as does
  `environment credential show`: a Station that has never started has no
  identity yet, and both commands then say to start it first. While a Station
  is starting on this home they wait for it, at most 90 seconds, and say so on
  stderr.
- `environment credential show` prints the raw
  credential so it can be entered in Station Connect's masked field. Do not
  redirect, log, screenshot, or paste this output into a URL.
- `environment credential rotate` preserves the environment ID and replaces
  only the operator bootstrap credential after confirmation. Independently
  issued Device credentials remain valid until separately revoked or the
  environment is reset. Rotation also prints the replacement bootstrap
  credential; protect its output in the same way as `credential show`.
- `environment reset` rotates both the environment ID and credential, and
  revokes every paired device and personal access token. It prints
  only non-secret reset metadata; run the explicit credential show command to
  bootstrap a client afterward.
- `environment identity` shows the pin of the host identity key the Station
  app on this computer pins, and how many Station app connections and pending
  connection requests a replacement would end. It needs the pinned local host
  Feature Preview, and like the access verbs it runs only against a Station on
  this machine that proves it owns this home before the operator credential
  is sent.
- `environment identity rotate` replaces that key, for a suspected compromise
  or a restored backup that held it, after a confirmation or with `--force`.
  The replacement is approved for the identity the command just showed, so a
  change in between replaces nothing. It ends the private connection's open
  connections, discards pending connection requests, revokes every Station
  app record issued under the old key and restarts the listener under the
  new one. Each Station app then refuses the changed identity until a person
  chooses Reconnect. When the key cannot be written, the old key, its Station
  app records and their pending requests stay, but the listener has already
  restarted: open connections end and a connection attempt in progress must
  start again. When a later step does not finish, records under the old key
  still cannot connect, and running the command again finishes it. A reply
  the command cannot read is reported as an unknown outcome, never as
  success. Agents have no counterpart.
- `environment offer` discovers the active local Station through its
  owner-validated local service record (`<home>/runtime/active-local.json`,
  written by `station start` and by the desktop app's own Station, and removed
  when either stops), verifies the loopback listener's identity and
  proof before sending the operator credential, then creates the existing
  device-pairing offer and prints its expiry, short manual pairing code, plaintext
  `station-pairing:v1:` payload, and terminal QR. `--client-channel` selects the
  Stable (default) or Nightly app link independently of the host channel. Beta
  and other unsupported client channels are refused before local identity or
  network work, including with `--payload-only`, which prints only the raw offer.
  A loopback offer is explicitly
  not reachable from a phone; it does not guess or advertise a LAN address,
  and says to rerun with `--tailscale` or `--advertise-url=<url>`.
  Under a [managed policy](../guides/managed-policy.md#network-exposure)
  without `remote` clients, `--tailscale` is refused before any `tailscale`
  command runs, and the server refuses the offer itself.
  `--tailscale` runs Tailscale from the macOS app bundle
  (`/Applications/Tailscale.app`) or `tailscale` on PATH, as the server does,
  reads the active machine's MagicDNS name and HTTPS Serve status, never
  overwrites a foreign or unrecognized HTTPS mapping, and publishes only the
  already-validated loopback listener origin. Without
  `--tailscale-serve-port` it reuses an HTTPS address that already serves this
  Station, and otherwise takes the first of ports 443, 8443, 8444, 8445 and
  10000 that is free (443 gives `https://<magicdns>`); when that is not 443 it
  prints which port it chose and why. `--tailscale-serve-port` selects one
  strict port from 1 through 65535 and requires `--tailscale`; a mapping on
  that port that is not this Station is refused. The chosen port is used for
  the endpoint, mapping, and manual teardown guidance. Before minting a
  Tailscale offer, the CLI probes the verified local host with the published
  Origin. Station accepts its own Serve address by itself when that address
  serves only this Station and Funnel is off; if it still refuses, the CLI
  names the address to add under **Station › Devices with access › Allowed
  addresses**. It does not change that list or remove the Serve mapping
  automatically. An explicit
  remote `--advertise-url` is described as operator-managed reachability rather
  than loopback; test it from the joining Device. Offer expiry
  never changes Serve and Station never enables Funnel. The printed QR and
  link grant **Standard** (`orchestration:read orchestration:operate
  terminal:operate`), the same grant the **Devices with access** panel offers.
  Preapproved invitations cannot carry protected management or consent scopes
  such as `relay:manage`, `access:approve` or `consent:decide`; those permissions
  need their separate operator promotion. Running commands and full Device
  access remain supported explicit grants.
  The CLI asks whose phone it is. Type `mine` to approve your own device in
  advance or `theirs` to review the request on the host. Enter cancels.
  For a non-interactive offer, pass `--my-device` or `--bind-person` for the
  same choices. Choosing `theirs` leaves the identity decision to approval.
  Even with advance approval, a signed-in account or a Tailscale sign-in
  that Station hasn't confirmed as yours needs review.
  `--scope` replaces Standard with the named space- or comma-separated scopes. `--browser-url`
  adds an HTTP(S) browser invitation pointing at the web UI address you supply,
  keeping its one-time proof in the fragment. Supply the web address, which can
  differ from the API listener but must proxy that same Station. Browser
  invitations pair through the web origin; the command does not guess a port.
  `--require-approval` skips the question and requires host confirmation.
  An invitation never gives a Device the host's private browser-administration authority.
  `--payload-only` is the desktop SSH launcher's machine flow: it names no
  scope, skips the question and still requires approval.
- `environment access request` is the requester side of device pairing: it asks a
  remote Station for access, waits for an operator to approve it there, then
  stores the issued bearer credential in the OS keyring and registers a
  secret-free saved Station (`--station=<name>` chooses the name). Afterwards
  `station chat --station=<name>` authenticates with no further flags.
  `--force` re-pairs an already-paired endpoint instead of reporting it
  already paired. It prints the six-digit number and the approve command,
  which asks the operator for that number. For a loopback origin the command
  carries an explicit `--api-base` of that address, so a host whose saved
  default is another Station cannot answer it; for any other origin (a proxied
  https address whose port is not the Station's own) it names no port, and
  the host's Notifications or Station › Devices with access approve it too.
  While waiting, a host that answers `429 rate_limited` is
  not a refusal: the CLI waits as long as the host's `Retry-After` says, or
  backs off (4 s, 8 s, 16 s, then 30 s) when it sent none, says when it will
  check again, and never waits past `--timeout`: once the budget is spent no
  further request is sent.
- `access list`/`approve`/`deny` are the host side and always require a
  loopback target — pass either an explicit loopback `--api-base`, or
  `--station=<name>` for a saved Station whose endpoint is loopback AND that
  records a local home (`localService.baseDir`, set by `station setup
  local`). A Station saved by pairing has no such home for these verbs to
  read its operator credential from and is refused with that reason; use
  `STATION_HOME=<home> --api-base=<loopback-url>` for it instead
  (station#4515). `approve`/`deny` accept either id printed by `access list`
  — the request id or the offer id — or `--latest`. `access list` shows what
  each request asks for (`asksFor`), and `approve` names it before confirming.
  `approve --scope=<scope,…>` keeps only those of the requested scopes; it can
  only narrow the request, and cannot be combined with `--bind-account`.
  Without `--scope`, the device gets what it asked for without **Run commands**
  and **Skip approval prompts**, and the command says what it left out. A
  permission the operator put in a pairing code stays. A request for only those
  two needs `--scope`. Your own device that may open a terminal can do both
  either way. For the sign-in choices, see [Recognize a verified person across devices](#recognize-a-verified-person-across-devices).
- `access devices`/`scope` manage what each paired device may do. A local
  operator uses the proved host channel; a saved paired Station uses its own
  device credential, including at a loopback endpoint. Remote administration
  requires an explicit `access:devices` grant, granted only by the operator to
  an already-paired device. It is absent from presets, requestable extras and
  historical defaults. A person-bound device also needs the Admin group ceiling;
  Admin membership alone grants no scope. The permission allows listing,
  changing other scopes (including `approval:full-access`), revocation and
  removing revoked records. Its holder cannot grant or remove `access:devices`
  on any device, create offers, administer people/accounts or provision peers.
  A holder acting for a person cannot change a device of the operator's, and a
  holder without owner standing (other than the host browser) cannot give a
  device of the operator's both `orchestration:operate` and `terminal:operate`
  (`approval_requires_operator`).
  `access scopes` needs no Station and prints the local vocabulary. `access devices` lists the live
  paired devices with id, name, last seen and scopes. `access scope` adds,
  removes or sets scopes on one device, named by its id, a unique id prefix,
  or its exact name (an ambiguous prefix or name is refused). Every scope is
  checked against the real vocabulary, `access:manage` is never grantable to a
  device (one paired by an older Station may still hold it; any real change
  removes it and says so, as the desktop access editor does, while a change
  that asks for nothing new leaves the device alone), the new scope is computed from the device's current one and sent
  with the scope it replaces, so a change another operator made meanwhile is
  refused rather than overwritten (rerun to apply yours). `--dry-run` prints
  before and after without changing anything. `access scopes` lists every
  scope with its meaning. Full access is one scope among them:
  `station environment access scope <device> --add approval:full-access`
  lets that device put a chat, or an Agent's default, at full access;
  `--remove approval:full-access` takes it back, and resets to Ask every
  conversation that device had put at full access (a running turn finishes
  first). The command prints what it reset and what stays at full access
  for another reason (the operator's or another device's decision, an Agent or
  Station default, or a session with no recorded grantor). If that reset
  failed, running `--remove approval:full-access` again on the device re-runs
  it; re-running changes nothing already reset. Remote commands never read
  this client's local operator credential; they use the selected Station's
  paired credential and preserve secure transport and redirect refusal.
- `access revoke` and `access remove` use the same local-operator or explicitly
  granted paired-device channel and the same device selector as `access scope` (id, unique id prefix, or
  exact name; an ambiguous one is refused). `access revoke` ends a live
  device's access immediately, closes its terminal and voice connections, and
  resets to Ask what its full access had granted, printing the same report as
  `--remove approval:full-access`; the device can pair again later. `access
  remove` deletes the record of an already-revoked device; a device that is
  still paired is refused (revoke it first). Both name the device before
  acting and fail unless Station's answer names that same device as revoked.
  Neither can be undone, so an interactive run asks first, and a run with no
  terminal is refused before Station is contacted unless it passes `--force`.
- `environment peers` manages the **outbound** peer-credential store: the
  credentials this Station presents when it delegates to another Station, as
  opposed to the inbound device credentials `access`/pairing issues. `peers add`
  records a credential for a peer `environmentId`; `peers list` shows what is
  stored (never the secret); `peers remove` drops one. See
  [station-peer-pairing.md](../design/station-peer-pairing.md) §5 — and note
  that doc's supersession header before reading its "current state" section.
- `environment hosts` discovers concrete aliases from the user's OpenSSH
  configuration and reports the effective host facts returned by `ssh -G`.
- `environment add` saves a host alias and requested remote project directory;
  it never copies SSH keys, agent sockets, passwords, or private SSH options.
  `--managed` (station#1133) opts the environment into managed launch: on
  `connect`, if nothing answers on the configured remote port, Station runs a
  POSIX bootstrap over the same SSH connection to reuse a previously managed
  Station, attach to an already-running unmanaged one, or start one detached
  from the remote checkout. The default (`attach`, omit `--managed`) is
  unchanged — connect only ever probes an already-running remote Station.
- `environment connect` starts a loopback-only forward, verifies a small remote
  Station worker, and binds the saved Station to the effective host, canonical
  project path, and remote Station identity. Later mismatches fail closed.
  For a managed environment, `connect` never stops a Station it starts or
  finds already running; only an explicit stop action would (not yet
  implemented — see the SSH launch bootstrap design notes).
- `environment stop` closes the Station-owned tunnel without forgetting the
  saved Station. `environment remove` closes it and forgets the saved Station.
- Chat and delegation target a saved Environment with `--on=<environment>`.
  Continuation stays on `station chat --session=<id>` or
  `station delegate --session=<id>`; environment management never executes an Agent.

Examples:

```bash
station environment hosts
station environment add --ssh=media-host --project='~/dev/my-project' --name='Media Host'
station environment list
station environment connect <id>
station chat codex --on=<id> --session=issue-434 'Continue the implementation'
station environment stop <id>
```

SSH host-key confirmation, passwords, passphrases, and security-key prompts are
handled by the user's OpenSSH configuration and agent. Station does not store
them. The remote host needs Node.js 24 or newer and a running Station backend
on the explicitly configured or channel-resolved port.

Rotation and reset require interactive confirmation, or `--force` when stdin
is non-interactive. Before either operation, retain local shell access. After
rotation, update and test at least one client before ending maintenance. After
reset, reconcile the public handshake and treat the Station as a new saved
environment. Operator-credential rotation preserves the paired-device registry;
environment reset clears it, requiring those devices to pair again.

To authorize remote device administration, run once on the Station host with
its actual home and local endpoint:

```bash
STATION_HOME=/absolute/path/to/station/home \
  station environment access scope <admin-device> --add=access:devices \
  --api-base=http://127.0.0.1:38141
```

Then, from that paired CLI:

```bash
station environment access devices --station=workstation
station environment access scope <target-device> --add=approval:full-access --station=workstation
```

Account-bound guest principals remain restricted by their separate route
allowlist: it excludes device administration even with an Admin group and an
`access:devices` grant. Use an operator-approved personal Device or the host
operator channel. The CLI reports this policy refusal distinctly.

Update both host and CLI before granting the new scope. Older clients reject
scope strings containing unknown tokens; they do not gain administrative access
by upgrading. Older hosts also reject the new `device-access` revocation actor,
even after the administrative scope is removed. Downgrading a home that used
this feature requires a compatible host build; startup fails closed rather than
silently discarding unknown authority records. Removing `access:devices` or revoking the holder immediately stops
administration, including a scope request waiting for its body. Successful scope,
revoke and remove operations emit a credential-free `station.device_access.changed`
audit record; device revocation records distinguish a device administrator from
the operator credential.


### `stop`

Stop the matching Station instance.

```
station stop [--instance=<name>] [--home=<dir>] [--base=<dir>] [--port=<n>] [--ui-port=<n>]
```

If multiple instances are live from the same checkout, bare `station stop` refuses and tells you how to disambiguate.
Selectors combine: an instance must match every one given, including the home
when `--home` (or `--base`) is named alongside `--instance` or a port.

```bash
station stop
station stop --instance=smoke-a
station stop --home=/tmp/station-a
```

A supervised instance is stopped with the supervisor's `stop` request, which
drains the serving generation (at most 30 seconds, voice calls included) and
exits. When nothing answers on the control channel, `stop` signals the
supervisor instead: SIGTERM on Linux and macOS, the same drain; on Windows a
tree kill, which ends the server without its drain. The request and the
signal share one 40-second budget, and the whole stop of a supervised
instance, its UI listener and the final check included, is bounded at about
55 seconds, inside `station service run`'s 60-second shutdown deadline. A
supervisor that takes the request and says nothing for 5 seconds may only be
busy: it is asked once more, with 10 seconds to answer, and one that answers
then has the same time to finish as any other. When it is silent again, the
command says "Station doesn't answer, ending it" and kills it; its core then
exits through its closed IPC channel. An instance started
directly (by an earlier CLI, or with `STATION_DIRECT_LAUNCH=1`) is stopped as
before.

Stopping interrupts every agent turn that is running, as a restart does.
`stop` does not list them first; [`restart`](#restart) does.

A CLI from before the supervisor does not know the `stop` request: it sends
SIGTERM to the supervisor's process group, which drains, and five seconds
later SIGKILL. The core leads its own process group, so the signal does not
reach it; when the supervisor is killed before the drain finishes, the core
sees its IPC channel close and shuts down within about 20 seconds. On Windows
the older CLI's tree kill ends both at once.

### `restart`

Restart a running supervised instance in place.

```
station restart [--instance=<name>] [--home=<dir>] [--base=<dir>] [--port=<n>] [--ui-port=<n>]
```

Asks the instance's supervisor for a handoff to a new core server generation
of the same entry, printing each phase. Connections made during the swap wait
in the supervisor's listeners instead of being refused; open connections are
drained, not carried over. The new generation runs the build directory the
instance started from, so `station build` followed by `station restart` serves
the new build. After a committed restart the instance record names the build
the new generation runs (the build directory's `station-build.json`). If the new generation fails to come up, the supervisor rolls
back to the previous entry and `restart` exits non-zero with the reason; a
refused handoff (one already running, for example) does too. An instance
started without the supervisor is refused with the `station start --force`
remedy.

A restart interrupts every agent turn that is running: engines do not survive
the swap, and each of those chats shows **Station restarted while this was running**
or **Station restarted before you answered** afterwards.
Before the handoff, `restart` prints how many turns are running and will be
interrupted, with up to ten of the titles this device may read and a count of
the rest. It reads them from the instance
(`GET /api/system/core-update/running-turns`) with the credential of a Station
saved on this device whose endpoint is the instance's server port over `http`
on a loopback IP address (`127.x.x.x` or `[::1]`, not the name `localhost`;
`station setup local` saves one). When that saved Station's credential came
from the pinned local listener, the read goes over that listener instead.
It never asks for confirmation. When it
cannot read them (no such saved Station, a refused or unanswered read within
three seconds, an older server) it prints nothing and restarts as before.

```bash
station restart --instance=smoke-a
```

### `supervisor status`

```
station supervisor status [--json] [--instance=<name>] [--home=<dir>] [--base=<dir>] [--port=<n>] [--ui-port=<n>]
```

Prints the supervisor's state (`serving`, `handoff`, `restarting`,
`stopping`), its pid, version and protocol, the serving generation's pid, boot
id and entry, the listeners it holds, and consecutive restart failures.
`--json` prints the control channel's status object. For an instance started
without the supervisor it says so and exits zero.

### `upgrade`

In a source checkout, pull the latest code, reinstall dependencies, and rebuild.
In a signed portable install, reuse the persisted release ring and delegate to
the installer without a Git checkout or pre-stop action. Installed plugins are preserved.
From a prebuilt server archive (`station-server-<os>-<arch>`) that `install.sh`
installed (the version `<install root>/current` names), `upgrade` validates the
install state, provenance, ownership marker and active link, then re-runs that
version's installer with the recorded release manifest. On Windows the
installer is the version's `install.ps1`, run through the system Windows
PowerShell, and the install root's ACL (current user only) is checked in place
of POSIX mode bits. Public-manifest
installs record the URL in schema-4 state; an explicit
`STATION_INSTALL_PUBLIC_MANIFEST_URL` overrides it. The installer keeps the ports
the install recorded: the CLI's own `STATION_SERVER_PORT`/`STATION_UI_PORT`
(its channel's defaults unless set) are not passed on, and a deliberate change
goes through `STATION_INSTALL_SERVER_PORT`/`STATION_INSTALL_UI_PORT`. A Station user service
installed from that archive does not block it. When that service runs through
the fixed service launcher and is running, the installer only stages the new
version and asks the service to switch; the launcher trials it and keeps the
previous version if the trial fails (see [`service`](#service)). Otherwise
the installer stops the service, switches `current`, and starts the service
again, and if the service does not come back answering as the new release it
restores the previous version and restarts the service on it. Any other installed service still
blocks the upgrade, as in a source checkout.

The machine's [managed policy](../guides/managed-policy.md#update-control) is
read first. `upgrade` is refused, with exit status 1 and nothing changed, when
the policy turns updates off, makes a nightly install's channel unavailable,
or cannot be used. With a mirror, a packaged install's installer reads the
mirror's copy of its ring's manifest and downloads from the mirror, an explicit
`STATION_INSTALL_PUBLIC_MANIFEST_URL` that names anything else is refused, and a
source checkout (or a Windows install) is refused.

A loose extracted archive has no installer-owned layout and still refuses
`upgrade` without changing anything. Install through `install.sh`, or stop
Station, extract the newer archive into its own directory and start it there;
it finds the old version's instance records (see
[Instance State Mechanism](#instance-state-mechanism)).

```
station upgrade
```

```bash
station upgrade
# then: station start
```

### `fresh`

Clean the selected Station home without starting the app.
After stopping the selected instance, the command takes the home maintenance
lease before removing the home and its owned build outputs. Another live or
unverifiable runtime lease on that home refuses cleanup, even with `--force`.

```
station fresh [--force] [--allow-default-home-clean] [--home=<dir>] [--base=<dir>] [--temp-home] [--instance=<name>] [--port=<n>] [--ui-port=<n>]
```

| Flag | Description |
|------|-------------|
| `--force` | Skip the confirmation prompt |
| `--allow-default-home-clean` | Required together with `--force` to delete the selected channel's default runtime home; it never authorizes deleting `STATION_ROOT` |
| `--home=<dir>` | Clean a specific home directory |
| `--base=<dir>` | The same setting as `--home`, under the name it shipped with |
| `--temp-home` | Create and clean a temporary home under the system temp directory, falling back to `/tmp/station` as for `start --temp-home` |
| `--instance=<name>` / `--port=<n>` / `--ui-port=<n>` | Match the instance identity used for shared-build safety checks |

```bash
station fresh --temp-home --force
station fresh --home=/tmp/station-a --force
station fresh --force --allow-default-home-clean
```

### `home recovery-plan`

Inspect an existing Station home and report what a recovery would need,
without changing anything. It reads the home locally and makes no HTTP request.
Run it from a source checkout as `./station home recovery-plan`; the published
`@kontourai/station-cli` client refuses contributor commands such as `home`.

```
station home recovery-plan --base=<existing-home> [--json]
```

Pass exactly one of `--base=<dir>` or `--home=<dir>`; `--json` is the only
other accepted flag, and any mutation option is refused. The text report names
the inspection result and source schema, lists each store that has entries
with its entry count,
and ends with limits, unknowns and the decisions you must review. `--json`
prints one `station.home-recovery-plan/v1` object. The plan never allows apply
(`applyAllowed: false`), and owner exclusion is always reported as not proven.

| Exit | Meaning |
|------|---------|
| `0` | The home was fully observed. This does not prove it is recoverable. |
| `1` | Usage error |
| `2` | The inspection was partial or refused; any reported code makes it partial |

```bash
./station home recovery-plan --base=$HOME/.station/instances/nightly --json
```

### `home verify`

For `home verify`, `home backup`, `home restore` and `home reset`, use
`--json` to read the result as a single JSON object on standard output.
Station announces the selected home on standard error before acting. Keep
the two streams separate in scripts and check the exit code.

Run an integrity check over `data/orchestration.sqlite` and
`scheduler/scheduler.sqlite` and report each one. This command does not inspect
the home's other authentication, membership, native replay or Knowledge stores.
The stores are opened read-only, so this is safe to run while Station is
up -- it is the only `home` action that does not require the home to be idle.

```
station home verify [--home=<dir>] [--base=<dir>] [--instance=<name>] [--port=<n>] [--ui-port=<n>] [--json]
```

| Exit | Meaning |
| --- | --- |
| `0` | Every store checked came back healthy |
| `1` | A store is corrupt -- the bytes are bad |
| `2` | A store could not be read (locked, unreadable, not a file). This is a statement about the check, not about the data |
| `3` | Nothing was verified -- the home path does not exist, or no store in it exists yet. Check the path |

A store this home has never created reports `absent` and does not affect the
exit code, as long as something else was verified: a home that has never
scheduled anything has no scheduler ledger, and that is not a finding. If
*every* store is absent the command exits `3`, because a report with no
findings in it is not a report of no problems.

`ok` means the b-tree structure was intact when it was checked. It does not
mean no data was lost -- a truncated write-ahead log leaves a perfectly
consistent database with less in it.

The runtime runs the same check on a schedule against the **orchestration
store only** -- the store the removed per-boot check covered -- and records a
corruption marker beside it when it finds damage. The scheduler ledger above
is covered by this command, not by that schedule.

### `home backup`

Create an offline, content-hashed backup of one Station home. Every Station
using that home must be stopped. SQLite stores are checkpointed and integrity
checked before copy for every included `*.sqlite` file, a database named by the
[home store registry](../../packages/shared/src/station-home-store-registry.ts),
or a file with an existing SQLite WAL. This includes
`security/native-device-proof-replay.sqlite` and `knowledge-index/index.db`;
WAL and shared-memory sidecars are not copied. Symlinks in included content,
corrupt databases, detected active instances, and
configured size/count limits fail closed. Volatile logs, monitoring output,
service state, temporary files, live instance records, provider-owned
`engine-profiles/`, and the top-level quarantine directory are excluded.
Native-engine effect custody in
`service/engine-effects/` stays with the current home across update rollback and is also
excluded from backups. Station also excludes downloads in `media-tools/`,
`engines/` and `tools/`. A restored home requires host
tools or fresh download consent.
See [media backup and rollback](../guides/local-speech.md#backup-and-update-rollback).
Files of Projects whose folder lies outside the home are not in the backup, as in
`~/Station` or a folder you chose. The command ends by saying how many Projects
that concerns and names one; `--json` lists them all in `projectsOutside` with
`name` and `folder`. Back up those folders as well.
Defaults are 100,000 entries (files and directories), 20 GiB total,
and 2 GiB per file. This is a private local copy, not an encrypted export or a
transfer of execution authority.

```
station home backup [--output=<directory>] [--home=<dir>] [--base=<dir>] [--json]
```

If `--output` is omitted, Station creates a timestamped sibling of the home.
Choose a new directory outside the home. Station checks the location of the
parent directory on disk, including ancestors reached through links.

On Windows, a drive that can't keep others out, such as many USB sticks, still
takes the backup. Station first says that whoever has the drive can read it,
with your keys. The automatic backup before an update never goes to such a
drive.

New backups use `station.home-backup/v2` and retain empty directories as well
as file content. Restore them with a CLI that supports v2; older tools refuse
this archive version. The current reader also accepts v1 backups, whose
unrecorded empty directories cannot be recovered. Update snapshots use their
separate v2 format and additionally count recorded links toward their entry cap.

### `home restore`

Validate manifest entries and content hashes, stage the copied home, then
rename the previous home aside and publish the staged directory. The
[archive owner](../../packages/shared/src/station-home-archive.ts) holds the
maintenance lease, checks recorded live instances and attempts rollback on
publication failure. The two renames are not a single crash-atomic exchange:
the retained previous home is the recovery copy if publication is interrupted.
For v2 archives, directory paths and contents must match the manifest before
the current home is replaced. Duplicate, aliased, unsafe or incomplete directory
plans are refused. Directory preservation does not reconcile effect history
created after the backup or grant a restored home execution authority.

Keep the backup and target home in separate directories. Neither can contain
the other. To try a restore without replacing your home, choose a new sibling
directory outside the backup. Leave the backup's own `home/` directory intact.

The CLI identifies the result as **recovered from a copy**, prints the backup's
snapshot time, and notes that work after that snapshot may be missing. Its JSON
receipt includes `recovery` with a new recovery ID, snapshot/recovery times,
the validated manifest digest, and `authorityTransferred: false`. Restore
publishes `station-home-recovery.json` atomically with the home, replacing any
prior recovery disclosure from that copy. This metadata grants no execution
authority and does not claim witnessed failover. Connected browsers show the same recovery-from-copy notice after refreshing
system status. This home-level disclosure does not establish a channel-specific
divergence checkpoint or witnessed transfer.

```
station home restore --from=<backup-directory> --confirm [--home=<dir>] [--base=<dir>] [--json]
```

| Flag | Description |
|------|-------------|
| `--from=<directory>` | Required validated Station-home backup |
| `--confirm` | Required before replacing the selected home |
| `--home=<dir>` | Target a specific home directory (`--base=<dir>` is the same setting under its original name) |
| `--json` | Print the validated restore receipt as JSON |

### `home reset`

Archive the selected Station home so a fresh one is
scaffolded on next start. The command the `STATION_HOME_RESET_REQUIRED`
error names (station#1913) -- the supported bridge for a home an older
Station release wrote before the current schema marker existed.

```
station home reset --confirm [--if-incompatible] [--home=<dir>] [--base=<dir>] [--instance=<name>] [--port=<n>] [--ui-port=<n>] [--json]
```

| Flag | Description |
|------|-------------|
| `--confirm` | Required to actually archive the home (data is kept, never deleted). Not required on an `--if-incompatible` run where the home already satisfies the schema gate -- that path returns a no-op before the confirmation check |
| `--if-incompatible` | No-op instead of archiving when the home already satisfies the current schema gate |
| `--home=<dir>` | Target a specific home directory (`--base=<dir>` is the same setting under its original name) |
| `--instance=<name>` / `--port=<n>` / `--ui-port=<n>` | Accepted lifecycle inputs; the reset refusal checks the selected home, not only one port or instance |
| `--json` | Print the result (`{"archived":..., "archivePath"?:..., "projectHome":...}`) as JSON |

Without `--if-incompatible`, this can archive a compatible home too. It checks
the launcher lifecycle records and the home-scoped instance registry, then
holds the home maintenance lease while rechecking inactivity and renaming the
home. Live or unverifiable runtime leases, live registry entries, and corrupt
or untrusted registries refuse reset. Stop every process using the home first. Use
`station service stop` for a supervised service. A successful reset
preserves the old directory but does not itself start or scaffold the new home.

```bash
station home reset --confirm --home=/tmp/station-a
station home reset --confirm --if-incompatible --base="$HOME/.station/instances/stable"
```

### `checkpoints`

Local diagnostics for workspace checkpoints (station#2802). Pass the Session
ID as shown in Station, for example `--thread=agent:timestamp`. Station encodes
Session IDs containing colons only in storage paths and Git references.

Checkpoint
commits are pinned inside a project's own `.git` object database by their
reflogs, and `git gc` deliberately cannot reclaim them for
`gc.reflogExpire` days (default 90) — without this command a `.git` grown
to gigabytes has no discoverable cause (`git fsck`/`git count-objects` name
no culprit) and no supported remedy.

`status`, `prune`, `history`, and `retention` read the **local** Station
home's own index/audit files and shell out to `git` directly — no running
Station required, and they act on the machine the command runs on, not
necessarily wherever `--api-base` points. `restore` is the one subcommand
that calls a running Station instead.

`restore` selects its Station the way every other client command does
(`--api-base`, `--station`, `STATION_TARGET`, a saved or active local Station,
then the loopback default; see [choosing a Station](#choosing-which-station-a-command-talks-to)), sends
that Station's credential (`--credential`, `STATION_API_CREDENTIAL`, or the
saved Station's), and runs under the shared request deadline. A reply that is
not JSON is reported with its HTTP status.

Run without `--confirm` to display the affected paths, current and checkpoint
tree hashes, and preview expiry. `--phase` selects `baseline` or `settle`
(default) for the preview. Confirm in a second invocation with the same
Station, thread and turn. Pass the preview ID and observed current-tree hash
from the reviewed preview. The preview already binds the phase.

```
station checkpoints [status] [--json]
station checkpoints prune (--thread=<threadId> | --all) [--gc] [--json]
station checkpoints history --thread=<threadId> [--json]
station checkpoints retention --thread=<threadId> [--json]
station checkpoints restore --thread=<threadId> --turn=<turnId> [--phase=baseline|settle] [--station=<name>|--api-base=<url>] [--json]
station checkpoints restore --thread=<threadId> --turn=<turnId> --confirm --preview-id=<id> --expected-current-tree-sha=<sha> [--station=<name>|--api-base=<url>] [--json]
```

| Action | Description |
|--------|-------------|
| `status` (default) | Reports per-thread disk usage across every project the Station home has checkpointed: indexed turns, checkpoint refs and reclaimable bytes per repository, and a total. Reads the discovery index only — a thread with no repos listed still exists in the index, and this is not a statement that its refs are gone. |
| `prune` | Removes a thread's checkpoint refs and reflogs (and the index/archive records naming it). Requires `--thread=<id>` or `--all`. `--gc` additionally runs `git gc --prune=now --quiet` in each affected repo so the space is actually freed, not just eligible for the next `gc.reflogExpire` window. |
| `history` | Lists recorded checkpoint-restore events for one thread from `checkpoint-restores.json`. A missing file means nothing was recorded; a file that cannot be read as a restore audit is reported as `audit unavailable` and exits 1, as `retention` does. |
| `retention` | Lists recorded checkpoint-retention sweep events for one thread from `checkpoint-retention.json`. |
| `restore` | Shows a read-only preview of workspace changes; with explicit confirmation, submits the reviewed preview ID and tree hash. Station owns authority, expiry, current-tree, and active-turn checks. |

`--json` prints one JSON document. Preview prints its details under `data`
and confirmation prints the restore receipt there.

```bash
station checkpoints restore --thread=abc123 --turn=turn-7 --station=work
# Review the paths, then substitute the preview ID and current-tree hash from that output.
station checkpoints restore --thread=abc123 --turn=turn-7 --station=work \
  --confirm --preview-id="$preview_id" --expected-current-tree-sha="$current_tree_sha"
```

Restore changes workspace files only. It does not rewind conversation history
or external tool effects. A failed or indeterminate response must be inspected
before retrying; Station does not treat response loss as confirmation that the
workspace was unchanged.

Checkpoint capture itself only runs when the `workspaceCheckpoints` setting
is on (off by default) — `status` reporting no threads does not mean the
feature is broken, it means nothing has been captured.

### `storage`

Run `station storage` to print the targeted Station's database storage report
as JSON. It uses the normal [target flags](#choosing-which-station-a-command-talks-to)
and requires operator access on a personal Station. Enable **Database storage
report** in **Settings → Advanced → Feature previews**. A refused request exits
nonzero. See the [database storage report reference](api.md#database-storage-report)
for fields and thresholds.

### `doctor`

Check that all required prerequisites are installed: Node.js, npm, git, and
tsx. Doctor also compares every exact-pinned `@kontourai/*` dependency in the
Station manifest with its installed package version. A mismatch or missing
installation is a fail-level check with an `npm install` repair suggestion.
Optional tools and whether chat and External-agent paths are ready are checked
separately. External-agent readiness reads the agent connections in effect,
with the installed [managed policy](../guides/managed-policy.md) applied as the
server applies it, so a connection the policy disables is not counted. An
installed policy the server would refuse is a fail-level `Managed policy`
check, and no stored connection counts as ready while it stands.

Run from a prebuilt server archive, doctor reports the Node.js the archive
ships (`Node.js — v24.x (bundled: <archive>/runtime/...)`, a warn when some
other Node.js is running it) and a `Prebuilt archive` line with the release
version, sha, ring, channel and lifecycle-state directory. Schema-3 provenance
binds that version and source SHA without an origin tag; schema-2 archives
retain their exact-ref validation. It skips the npm, tsx,
Rust and `@kontourai/*` pin checks and the toolchain fix commands: an archive
cannot build itself and ships no source manifest.

A missing `git` is a fail for a source checkout, which updates itself with it,
and a warn from an archive: chats, files and terminals work without git, while
comparing and undoing an agent's changes, worktrees and anything from a Git
address need it. On a Mac, `/usr/bin/git` without Apple's developer tools
counts as missing, and doctor does not start it, so macOS does not ask to
install them.

The `Terminal PTY (node-pty)` check reports whether the `node-pty` native
module loads from the checkout. When it does not — typically a Linux host that
installed without a C++ toolchain — the check is a **warn**, not a fail:
Station runs, but interactive terminal panes are unavailable until the module
builds. The line carries the load failure's cause, and the fix-commands
section suggests `npm run dependencies:install` (which needs `g++`, `make`,
and `python3`); restart Station afterwards. That command is the reviewed
lifecycle runner — it re-runs the approved build through preflight, path
confinement, and Station's own artifact verification. Do not substitute
`npm rebuild node-pty`: it executes the package's lifecycle scripts directly,
skipping every one of those checks. Agent execution does not use
`node-pty` and is unaffected either way.

`Last starts` appears as a fail-level check when Station's last start on this
home failed: how many times in a row, the step it ended at and when. The next
start that succeeds removes it.

`Older chats` appears when chats were started on devices Station no longer
knows, because they were deleted earlier or its list of devices was lost. It
says how many, without titles. Station can't tell whose these chats are, so it
keeps them and doesn't show them to anybody. The number is counted once, at the
first start after the update.

For each running instance, `Terminal shell host (<instance>)` passes when its
supervisor granted the core `workloads` (read from the supervisor's status),
so shells survive a core restart; otherwise it warns and says why, and shells
run in the core server, ending with it and reopening after it. `Terminal PTY
host bundle (<instance>)` warns when `station-pty-host.js` is missing beside
the server bundle. With no instance running, one `Terminal shell host` line
says so.

Doctor also asks the selected Station for its confinement preflight
(`GET /api/diagnostics/confinement-preflight`, #4774). The Station is
selected as for client commands (`--station`, `--api-base`, `STATION_TARGET`,
the project or default Station, the active local Station, then loopback), and
doctor sends only a credential this CLI already holds (`--credential`,
`STATION_API_CREDENTIAL`, or the saved Station's keyring entry); it never
pairs or self-authorizes. The running server answers from the provider check
and the credential check a Claude start makes, with the server's own
environment and home, so a shell variable in doctor's own environment does
not change the answer. Reading it creates no app-home profile or spawn
temporary directory on the Station; the server's ordinary config read, as
any config read does, may still write a default `config/app.json` when none
exists and may rewrite an existing one when it normalizes it (for example
filling missing defaults or removing legacy, internal or retired keys). On
macOS the first read may run the one-time Seatbelt
probe a confined start would also run (on Linux, the bubblewrap probe), in a
throwaway temporary directory it
removes; that probe pauses the server for up to 10 seconds, and its result,
a failure included, is kept for the server process and used by later
starts.
Rows name the Station that answered (`Station "<name>"`, or the Station
selected by `<source>`), and `--json` carries it as `target`; that Station may
be remote. Per engine:

- `Confinement mechanism (<engine>: <mechanism>)`: `pass` when the provider
  applies on that Station's host, `warn` with the provider's reason when it
  does not (a start that requires that level is refused there), and `warn`
  "Decided by the engine at start" for Codex, whose own sandbox is reported
  only after a start.
- `Confined credential (<engine>)`: `pass` when a credential a confined
  start can use is in its environment or enrolled in Station's confined
  configuration; `warn` naming `confined-credential-unavailable` and the
  setup step when none is. A confined Claude start needs a credential of
  its own. The row shows `warn` "Not verified" when the server could not resolve the
  connection or credential profile the check needs, including a credential
  profile whose home a start could not create (its path or an ancestor is
  not a directory, or the directory it would go in is not writable), where
  such a start is refused. Where the mechanism is
  unavailable the row is a `warn` saying the question is moot there: a start
  that requires confinement is refused before any credential is checked. The
  answer covers starts that name no credential profile of their own (the
  connection's active credential profile or app-home setting applies;
  `appliesTo: starts-without-own-credential-profile` in `--json`); an Agent
  with its own credential profile, or a credential-recovery restart, is
  decided at start.
- `Restricted network (<engine>: <mechanism>)` (#4769): `pass` when that
  mechanism can limit a confined start to Station's egress broker on that
  Station's host, `warn` with the reason when it cannot (Codex's own sandbox
  and bubblewrap never can; an unavailable mechanism cannot either). Under a
  restricted [`confinedNetwork`](config.md#optional-fields) policy, a start
  that requires confinement is refused there. An older Station reports no
  such row; `--json` carries it as `restrictedNetwork`.
- `Confinement preflight`: one `warn` "Not checked: <reason>" row when no
  answer was obtained: no server answered, no credential is held, the
  Station refused it, an older Station answered HTTP 404, or the answer is
  not a confinement preflight (for example an engine id other than lowercase
  letters, digits, `.`, `_` and `-` up to 64 characters, or a
  `decidedAtStart` with an unknown or repeated reason).

The workspace and conversation checks (`workspace-too-broad`,
`config-root-pinned`, `resume-bound-elsewhere`) are decided only when a
Session starts. Confinement rows are never `fail` and do not change the exit
status. The server's answer is states, kinds and fixed setup text, never an
environment value or credential content. Doctor removes terminal escape
sequences and control characters from every text it shows from the Station
(a run of line, page or tab breaks between words becomes one space), then
passes it through Station's free-text sanitizer, which redacts known
credential shapes and replaces URLs and the absolute paths it recognizes; it
does the same to `--json`.

```
station doctor [--json] [--station=<name> | --api-base=<url>] [--credential=<value>]
```

```bash
station doctor
station doctor --json > station-doctor.json
```

`--json` writes exactly one JSON document to stdout and applies Station's
diagnostic secret redaction to every string in the report. It uses the same
readiness rules and exit status as the human-readable form: exit `1` when a
required check fails or either chat/runtime readiness is false; otherwise exit
`0`.

The JSON document has this top-level schema:

```json
{
  "schemaVersion": 1,
  "generatedAt": "2026-07-20T12:34:56.000Z",
  "report": {
    "checks": [
      {
        "label": "Node.js",
        "status": "pass",
        "detail": "v24.4.0"
      }
    ],
    "recommendation": "...",
    "chatReady": true,
    "runtimeReady": true,
    "providerState": {
      "configured": ["ollama-local (ollama)"],
      "detected": ["ollama"],
      "effective": "ollama-local (ollama)"
    },
    "runtimeState": {
      "configured": ["codex-local"],
      "detected": ["codex-cli"],
      "effective": "codex-local"
    },
    "dependencyState": {
      "exactPins": [
        {
          "name": "@kontourai/flow-agents",
          "pinned": "5.2.0",
          "installed": "5.2.0"
        }
      ],
      "mismatches": []
    },
    "fixCommands": [
      {
        "label": "Install project dependencies",
        "command": "npm install",
        "reason": "tsx is provided by the project dependency set."
      }
    ],
    "confinement": {
      "checked": true,
      "target": { "station": "laptop", "source": "default-station" },
      "preflight": {
        "engines": [
          {
            "engine": "claude",
            "mechanism": "seatbelt",
            "level": "os-profile",
            "mechanismState": "available",
            "mechanismReason": "the Seatbelt profile applies on this host",
            "confinedAuthentication": {
              "state": "unavailable",
              "fallback": "confined-credential-unavailable",
              "remedy": "Give confined Claude sessions a credential of their own: ...",
              "appliesTo": "starts-without-own-credential-profile"
            },
            "restrictedNetwork": {
              "state": "available",
              "reason": "The Seatbelt profile allows outbound IPv4 TCP only to this host's addresses at the egress broker's port, and Mach lookups only to a reviewed list of local services; the broker admits the engine's model endpoint and the allowed hosts."
            }
          }
        ],
        "decidedAtStart": [
          "workspace-too-broad",
          "config-root-pinned",
          "resume-bound-elsewhere"
        ]
      }
    }
  },
  "exitReady": {
    "chatReady": true,
    "runtimeReady": true
  }
}
```

The nested shapes mirror the CLI contract exactly:

```ts
type DoctorCheckStatus = 'pass' | 'warn' | 'fail';

interface DoctorCheck {
  label: string;
  status: DoctorCheckStatus;
  detail: string;
}

interface DoctorFixCommand {
  label: string;
  command: string;
  reason: string;
}

interface DoctorState {
  configured: string[];
  detected: string[];
  effective: string | null;
}

interface KontourDependencyVersion {
  name: string;
  pinned: string;
  installed: string | null;
}

interface DoctorReport {
  checks: DoctorCheck[];
  recommendation: string;
  chatReady: boolean;
  runtimeReady: boolean;
  providerState: DoctorState;
  runtimeState: DoctorState;
  dependencyState: {
    exactPins: KontourDependencyVersion[];
    mismatches: KontourDependencyVersion[];
  };
  fixCommands: DoctorFixCommand[];
  /** #4774: absent only when the caller did not ask (server diagnostics). */
  confinement?:
    | {
        checked: true;
        target: { station: string | null; source: string };
        /** `ConfinementPreflight` from @kontourai/station-contracts/execution-confinement. */
        preflight: {
          engines: Array<{
            engine: string;
            mechanism: 'codex-sandbox' | 'seatbelt' | 'bubblewrap';
            level: 'os-profile' | 'container' | 'microvm';
            mechanismState: 'available' | 'unavailable' | 'engine-reported';
            mechanismReason: string;
            confinedAuthentication:
              | {
                  state: 'available';
                  source: 'environment' | 'config-dir';
                  appliesTo: 'starts-without-own-credential-profile';
                }
              | {
                  state: 'unavailable';
                  fallback: 'confined-credential-unavailable';
                  remedy: string;
                  appliesTo: 'starts-without-own-credential-profile';
                }
              | {
                  state: 'unverified';
                  reason: string;
                  appliesTo: 'starts-without-own-credential-profile';
                }
              | { state: 'not-applicable'; reason: string };
            /** #4769: absent from a Station that predates it. */
            restrictedNetwork?: {
              state: 'available' | 'unavailable';
              reason: string;
            };
          }>;
          decidedAtStart: string[];
        };
      }
    | {
        checked: false;
        target?: { station: string | null; source: string };
        reason: string;
      };
}

interface DoctorJsonDocument {
  schemaVersion: 1;
  generatedAt: string;
  report: DoctorReport;
  exitReady: {
    chatReady: boolean;
    runtimeReady: boolean;
  };
}
```

Within a `schemaVersion`, fields are additive-only: consumers must tolerate
new keys. Removing or changing the meaning or type of an existing field is a
breaking change and requires incrementing `schemaVersion`.

The Settings **Download diagnostics bundle** action calls
`GET /api/diagnostics/bundle`. Its versioned payload includes this doctor
report plus app version/platform data, any independently available build
provenance (`fullSha`, `shortSha`, `branch`, `builtAt`, `ageSeconds`,
`instanceId`, `bootId`, `channel`, and `dirty`), redacted app configuration,
and up to 256 KiB from the end of the current server log. Build provenance is
additive within schema version 1 and omitted only when none is available.
`sessionReadModel` (additive, #4992) carries per-purpose totals of session
read model reads since the server process first read it: `since`,
`observedAt`, and `byPurpose`, keyed by the caller's declared purpose (a
closed vocabulary such as `session-list`, `sse-snapshot` or `attention`), with
`reads`, `threadScopedReads`, `joinedReads` (reads that received a copy of a
build another read with the same authority and scope ran, whose build time
and thread counts are recorded once), `totalMs`/`maxTotalMs`,
`buildMs`/`maxBuildMs` (the synchronous fold), `threadsConsidered`, and the
event store cache's
`projectionRefolded`/`projectionReused` and `countRefreshed`/`countReused`
thread counts. It holds counts and durations only, never a session, user or
thread identity. The OpenTelemetry metrics record each read separately rather
than these totals. `station.orchestration.session_read_model.reads` counts
reads by purpose and `all` or `threads` scope. `.duration` records each read's
total and build time, and `.threads` records its thread counts. A joined read
records zero build time and zero threads considered, with no cache outcomes.
No metric dimension separates joined reads, so `joinedReads` appears only in
the diagnostics totals.
When logging is not enabled,
the payload explicitly contains:

```json
{
  "logs": null,
  "logsUnavailableReason": "no log file configured (start with --log or service mode)"
}
```

Start Station with `--log` (optionally `--log=<path>`) to include recent server
logs in the bundle. If the 256 KiB cutoff splits a line, Station reads up to
64 KiB farther back to find its start before redacting it. If the start is
still missing, Station leaves out that fragment. Log text and JSON-encoded
configuration values pass through the same diagnostic redaction boundary.
A bundle with log text includes a
`sharingWarning`. Before sharing, review the logs for private host names,
file paths and tokens in third-party error text that redaction may miss.

### `link`

Create a symlink at `${STATION_BIN_DIR:-~/.local/bin}/station` pointing to the `./station` script in the current directory. Does not use `sudo` — `~/.local/bin` (or `STATION_BIN_DIR`) is user-writable. Warns if that directory isn't on `PATH` yet.

```
station link
```

```bash
station link
# Invoking the symlinked `station` command from any directory works: the
# launcher resolves `$0` through the symlink chain to the real repo-rooted
# script before locating node_modules/scripts, and it also records the
# directory you invoked it from so `plugin create`/`plugin build`/`plugin dev`
# operate on your current directory rather than the Station repo.
station --help
```

### `--link` (launcher flag)

Not to be confused with `station link` above. `./station --link` is a flag on
the repo-root launcher script, handled before any Station command runs: it
registers this checkout's `@kontourai/station-sdk` and `@kontourai/station-cli`
as global npm links so a plugin repo elsewhere on the machine can develop
against your working tree.

```bash
./station --link
```

Then, in the plugin repo:

```bash
npm link @kontourai/station-sdk @kontourai/station-cli
npx station plugin dev
```

Both packages must be linked into the plugin repo. `npm link` here points the
plugin repo at *this checkout's* build — including uncommitted changes —
rather than a published channel tag, which is the point when developing
against a Station working tree: `npx @kontourai/station-cli@<channel> dev`
would resolve, but only to a released version, never to local changes.

| | `station link` | `./station --link` |
|---|---|---|
| What it is | A Station command | A launcher-script flag |
| What it does | Symlinks the launcher into `~/.local/bin` so `station` is on your `PATH` | `npm link`s the SDK + CLI packages for plugin development |
| Who it is for | Anyone using Station | Plugin developers working against a local checkout |

### `shortcut`

Create a macOS `.app` bundle at `~/Applications/Station.app`. Double-clicking it runs `station start` and opens the UI port from the selected runtime context (Stable defaults to `http://localhost:18000`).

```
station shortcut
```

```bash
station shortcut
```

### `registry`

Unified catalog and plugin registry behavior behind Apps › Discover and the catalogue pages:

```bash
station registry
station registry <url>
station registry install <plugin-id> [--yes] [--api-base=<url>]

station registry agents list [--api-base=<url>]
station registry agents installed [--api-base=<url>]
station registry agents install <id> [--api-base=<url>]
station registry agents uninstall <id> [--api-base=<url>]

station registry skills list [--api-base=<url>]
station registry skills installed [--api-base=<url>]
station registry skills install <id> [--api-base=<url>]
station registry skills uninstall <id> [--api-base=<url>]

station registry integrations list [--api-base=<url>]
station registry integrations installed [--api-base=<url>]
station registry integrations install <id> [--api-base=<url>]
station registry integrations uninstall <id> [--api-base=<url>]

station registry plugins list [--api-base=<url>]
station registry plugins installed [--api-base=<url>]
station registry plugins install <id> [--api-base=<url>]
station registry plugins uninstall <id> [--api-base=<url>]
```

Without a URL argument, fetches and displays the registry. It does not report
installed state: the running Station owns that, and
`station registry plugins list` shows it. The URL is read from
`<STATION_HOME>/config/app.json` (`registryUrl` field). A legacy
`<STATION_HOME>/config.json` value is read only to migrate it into the owned
file. A registry the installed
[managed policy](../guides/managed-policy.md#settings) locks is used instead of
either; a managed default is used only when neither is set. An installed
policy that Station would refuse at startup refuses the read.

With a URL argument, saves it to `<STATION_HOME>/config/app.json` and exits.
The argument is a registry reference, never an option: a first argument that
starts with `-` is refused as an unknown command. A `config/app.json` that is
not a JSON object is reported and left unchanged rather than replaced, as it
is by `station config set --offline`.

```bash
# Set registry URL
station registry https://registry.example.com/plugins.json

# Use the checked-in local fixture
station registry ./examples/registry/manifest.json

# Browse registry
station registry

# Install from the configured registry
station registry install demo-layout
```

`station registry install <plugin-id>` previews before it installs, like
`station plugin install <source>` and Apps › Discover
([#2809](https://github.com/kontourai/station/issues/2809)). Station resolves
and stages the entry's source, and the CLI prints what Station derived from
it: the content digest, the permissions it requires and any it would approve,
the dependencies it installs alongside it, and code contributions no
permission names (an in-page bundle, a layout, workspace panes, Agents). The
install is sent only after an approval: `--yes` typed in the same command, or
an interactive yes. A run with no terminal and no `--yes`, or a declined
prompt, sends nothing. The approval is bound to the previewed content digest
and permission revisions, so an entry whose bytes or grants changed since the
preview is refused rather than installed. A successful catalog read does not
prove installation.

`examples/registry/manifest.json` is the reproducible local fixture used by
`npm run proof:registry-manifest`. It is not a hosted registry proof by itself:
Phase 2 was closed on local-fixture scope, while any hosted registry remains
separate publication/distribution work requiring its own stable-URL evidence.

---


## Plugin

### `plugin install <source>`

Install a plugin from a git URL or local path through the running Station server.
The server owns the filesystem transaction, registry identities, runtime activation,
and rollback. A local path resolves from the CLI's invocation directory and is
accepted only for an automatically resolved active-local target or the default
loopback fallback. An explicit `--api-base` or saved-Station selection is refused
for directory input even when its URL is localhost; use a git URL for those targets.

The CLI previews first and requests consent for the captured package and
dependencies. Interactive use asks for confirmation; a noninteractive call
requires explicit `--yes`. The server rechecks that preview and owns dependency
installation. Installation and activation are separate outcomes; inspect a
pending or failed result before assuming the plugin is usable.

```
station plugin install <source> [--skip=<components>] [--yes]
```

| Argument/Flag | Description |
|---------------|-------------|
| `<source>` | Git URL (https or ssh) or local path. Append `#<branch>` to target a specific branch. |
| `--skip=<components>` | Comma-separated list of components to skip, e.g. `agent:myplugin:chat,layout:main` |
| `--yes` | Approve the disclosed installation without a terminal prompt |

```bash
station plugin install https://github.com/org/my-plugin.git
station plugin install https://github.com/org/my-plugin.git#develop
station plugin install git@github.com:org/my-plugin.git
station plugin install ./path/to/local-plugin
station plugin install https://github.com/org/plugin.git --skip=agent:plugin:chat
```

When Station saves the plugin but its runtime activation does not finish (a
`202` whose receipt says `recovery: "required"`), `station plugin install`,
`station plugin update` and `station registry install` print `⚠️ Installed …,
but … so it is not active.` (or `Updated …`) and **exit 2**, so a script does
not continue as if the plugin were active. Station does not retry the
activation: recover it with `station plugin recover <name>` or **Recover
plugin** in Apps › Library; do not install it again. `station plugin install` refuses
a plugin that already reads Needs recovery, installing nothing, unless you pass
`--reinstall` to install another copy on purpose. A plugin the server is still
activating (its row carries `activationInFlight`) is not stopped: `station
plugin install` and `station plugin recover` say it is still activating, to
check again shortly, change nothing and exit 0. A change the receipt says
Station finishes on its own (`recovery: "none"`, such as a legacy git update)
prints that it finishes in the background and exits 0, and `station plugin
remove` reports a removal saved this way as removed, exit 0. A receipt from an
older Station without `recovery` exits 2 and says to check the plugin's row. A
`202` without the saved marker is still an error.

### `plugin recover <name>`

Recover an installed plugin that reads **Needs recovery**, as **Recover
plugin** does in Apps › Library, for example on a headless home server.

```
station plugin recover <name> [--yes]
```

It reads the recovery review and prints what it found: the retained contents
digest, the registry claim, the permissions it requires and the ones awaiting
approval, and each retained dependency. Then it asks for your decision; a
non-interactive run is refused unless `--yes` approves what was printed.
It sends exactly the reviewed revisions. Recovery uses the retained code and
data and downloads nothing. When it activates the plugin, any trusted
permissions it still needs are listed for the separate host approval in
Apps › Library. When the activation does not finish within the activation limit, it
says so and exits 2: a retry may work, or remove the plugin.

### `plugin preview <source>`

Validate a plugin and display its contents without installing it. Shows components, permissions, dependencies, and any conflicts with already-installed plugins.

```
station plugin preview <source>
```

```bash
station plugin preview https://github.com/org/my-plugin.git
station plugin preview ./path/to/local-plugin
```

Output includes suggested `--skip` flags if conflicts are detected.

### `plugin list`

`station plugin recovery-backups` lists retained install recovery material for
the targeted Station and prints manual recovery guidance. It requires the
operator credential. See [plugin recovery](../guides/plugins.md) for the
identity and manual-recovery limitations.

List the installed-plugin projection visible to this caller, including rejected
rows when the server exposes them. Records can include contributions,
dependencies and readiness; presence alone does not prove activation.
The CLI, SDK hook, and station-control MCP tool share the canonical authenticated
`GET /api/plugins` collection operation; no trailing-slash compatibility route
is required.

```
station plugin list
```

```bash
station plugin list
```

### `plugin remove <name>`

Request removal by manifest name through the server's lifecycle owner. Managed
contributions are retired there; retained data and pending cleanup are separate
dispositions. The CLI prints completion only after an accepted success response.
When that response carries the plugin's own `commandEffects` withdrawal with a
status other than `completed` (Station answers 202 until captured palette
command effects settle), the CLI appends the outstanding count, status and
withdrawal id; with `commandEffectsUnavailable` it says completion cannot be
confirmed. The removal has already committed in both cases. A dependency's
`dependencyCommandEffects` are not summarized.

```
station plugin remove <name>
```

```bash
station plugin remove my-plugin
```

### `plugin info <name>`

Show details for an installed plugin: version, agents, and layout.

```
station plugin info <name>
```

```bash
station plugin info my-plugin
```

### `plugin update <name>`

Update an installed plugin through the running Station server. The server resolves its source, rebuilds it, and applies registry and runtime changes as one lifecycle operation. Its success message carries the same command-effect note as `plugin remove`.

```
station plugin update <name>
```

```bash
station plugin update my-plugin
```

### `plugin init [name]`

Scaffold the full template in a new named subdirectory (`my-plugin` by default).
This legacy alias uses the CLI process directory; through `./station`, that is
the Station checkout. Prefer `plugin create` to use the preserved invocation
directory when launching from another project.

```
station plugin init [name]
```

```bash
station plugin init
station plugin init my-plugin
```

`init` scaffolds a new plugin (full template).

### `plugin create [name]`

Scaffold a new named subdirectory in the invocation directory using a specific
template. The default directory name is `my-plugin`; an existing directory is
refused.

```
station plugin create [name] [--template=<pane|full|provider>]
```

Every template writes an Agent Plugins 1.0 `plugin.json` whose Station
settings live under `extensions["io.kontourai.station"]`. The same templates
back the in-app **Apps › Library → New plugin** action
(`packages/shared/src/plugin-scaffold.ts`). The name must match the Agent
Plugins name grammar: lowercase letters, digits, hyphens or periods.

| Template | Description |
|----------|-------------|
| `pane` | One `plugin-component` Workspace Pane (`src/index.tsx`, `src/pane.css`) and a build script |
| `full` (default) | Two Workspace Panes, an Agent definition, and a build script |
| `provider` | Server-side starter with `serverModule`, a branding provider, and a setting |
| `layout` | Alias for `pane`, kept for existing scripts |

```bash
station plugin create my-plugin --template=full
station plugin create my-pane --template=pane
station plugin create my-provider --template=provider
```

`station plugin dev` previews legacy layout tabs only; it does not render
`workspacePanes`. Install the scaffold to see its Pane.

### `plugin review`

Inspect a [no-code review](agent-plugins.md#no-code-reviews) from a local
Agent Plugin. Use a separate JSON binding to preview the exact changes.
The ordinary report includes private local choices. Use `--manifest`
to print only the portable manifest with those defaults. Write it to a
copy, since redirecting to the source would truncate the input.

```sh
station plugin review ./package
station plugin review ./package --binding=./mine.json
station plugin review ./package --binding=./mine.json --manifest
station plugin review ./package --binding=./mine.json --check-host --station=my-station
station plugin review ./package --binding=./mine.json --check-host --station=my-station --compare=private
```

Only `--check-host` contacts Station. It needs a binding and uses the
selected Station's authenticated catalogs. Required failures exit nonzero.
Read `host.warnings` for optional view and schedule gaps. Inspection never
installs, activates or invokes the review. Try the
[worked example](../../examples/unblock-review/README.md).

Add `--compare=private` for the owner's Work map preview or `--compare=room`
for Task collaboration. This adds one read of up to 50 Tasks. Station never
switches audiences. Check `comparison.coverage` before interpreting the
[selected and alternative orders](contracts.md#compare-two-review-orders).
A page may omit the most important item. Room shares currently lack recorded
waits, so both orders defer blocked items. The command makes no model call
and cannot dispatch work. Keep the report private.

### `plugin share` and `plugin restore-review`

Turn on **Portable setup bundles** under **Settings → Advanced → Feature
previews** on your local Station. Both commands check the switch with the
running Station. You can work without internet access. No upload or
publication takes place. With the switch off, you can still inspect a local
package with `plugin review` and remove an installation with `plugin remove`.

**Make a copy.** From the [example](../../examples/unblock-review/README.md)
directory, inspect the exact manifest and Skill text first.

```sh
station plugin share package --parts=all
station plugin share package --parts=order,view,skill:release-review --name=team-review
```

Use `all` for the whole definition or start with `order`. Add any of
`coordinator`, `reviewer`, `view`, `routine`, `setup` and `skill:<name>`,
separated by commas. A role brings its selected Skills. A Skill brings
its required Skills, with a reason for each inclusion. Selecting a Skill
alone assigns no role. The question and attribution travel with the rule.
Unselected roles, the view and the routine are set to `null`. Setup
questions are limited to the Project and retained parts.
Use `--binding=mine.json` to include your selected overrides explicitly.
The Project and Agent IDs stay local. Use `--version=1.1.0` to label an edit.

Check every outgoing string against the [privacy checklist](agent-plugins.md#review-copy-boundary).
Keep the terminal output private. Repeat the exact selection with the
`confirm` value from that preview and a new directory. Send only that directory.

```sh
station plugin share package --parts=order,view,skill:release-review --name=team-review --confirm="$confirmation" --out=team
```

**Receive a copy.** Inspect it first. To keep fewer parts, run `plugin share`
again and use the resulting directory. Set the new package digest, your own
Project ID and the Agents for retained roles in a separate binding. The host
check reports missing Agents, unsupported Skill selections and optional
pane or schedule warnings. It saves no choices.

```sh
station plugin review team
station plugin review team --binding=mine.json --check-host
station plugin restore-review team
station plugin restore-review team --confirm="$restoreConfirmation"
station plugin info team-review
```

The restore preview shows the incoming text, permissions and target
installation. Use its fresh `confirm` value for `restoreConfirmation`.
Station checks the staged bytes, grant revision and expected installation.
A host without dormant review support, a changed preview, a permission request
or another plugin dependency stops the operation. The package stays inactive
even when its managed installation is ready. No Agent gains a Skill, no view
is created and no schedule starts. Keep the directory for updates and undo.

**Review an update.** Keep an unchanged upstream directory (`package`),
your copy (`team`) and a proposed upstream revision (`incoming`). Inspect
the new files and license. Compare each changed part against the recorded
base. The default keeps every local choice, including deletions.
`conflict: true` marks a part both sides changed differently.
Use `--take` for just the changes you want. Choices include the role,
order, view, routine, setup questions as a group, `question`, `title` (whole definition only) or an individual
`skill:<name>` with its dependencies. Check the resulting content before
writing a new directory.

```sh
station plugin review incoming
station plugin share team --parts=all --base=package --upstream=incoming
station plugin share team --parts=all --base=package --upstream=incoming --take=order --version=1.1.0
station plugin share team --parts=all --base=package --upstream=incoming --take=order --version=1.1.0 --confirm="$editConfirmation" --out=next
```

Station binds a managed local installation to the original source path.
Outside Station's home, rename `team` to an unused `previous` and move
`next` to `team`. Preview `station plugin restore-review team --replace=previous`
and repeat with its `--confirm` value. A same-named replacement needs the
exact previous directory. To undo, put the two directories back in reverse
order and repeat the replacement review. Inspect and rebind local choices
whenever the digest changes.

Finish running turns before restoring, updating or removing a review.
Station reloads Agents for these changes, even for an inactive review.
If Station reports a running turn, wait for it to finish and try again.
Older hosts can interrupt a reply during the reload.

If interrupted, inspect `station plugin info team-review` before another
write. Follow the [managed recovery instructions](#plugin-recover-name)
for a pending installation. Remove it with `station plugin remove team-review`.
Keep your working copies and private bindings separately. Station can retain
old code and data for recovery. Removal leaves saved work in place.
Check independent runs and separately granted access before assuming
that work has stopped.

### `plugin experience inspect|review`

Inspect a pinned local Skill library, then review an authored ordinary plugin
against its source/package digests, source spans, gap dispositions and retained
evaluation transcripts. These commands read local files and grant no execution
or installation authority. See the [author learning path](../guides/authoring-skill-experiences.md)
for the receipt contract and evidence limits.

```bash
station plugin experience inspect /path/to/library --entries=my-skill
station plugin experience review /path/to/plugin --library=/path/to/library --entries=my-skill
station plugin experience review /path/to/plugin --library=/path/to/library --entries=my-skill --receipt=/path/to/review.json
```

### `plugin build`

Build the plugin bundle in the current directory. Outputs to `dist/`.

```
station plugin build
```

```bash
station plugin build
```

### `plugin dev [port]`

Start a local development server for the plugin in the current directory. Builds the plugin in dev mode, watches `src/` for changes and hot-reloads, and connects to MCP tool servers if configured.

The server listens only on `127.0.0.1`; direct `--host` and non-loopback binding are intentionally unavailable. For a plugin running on a remote development host, preserve the loopback boundary with `ssh -N -L 4300:127.0.0.1:4300 user@dev-host`, run `station plugin dev 4300` remotely, then open `http://127.0.0.1:4300` locally.

```
station plugin dev [--port=<n>] [port] [--no-mcp] [--mcp] [--tools-dir=<path>]
```

| Argument/Flag | Default | Description |
|---------------|---------|-------------|
| `--port=<n>` | `4200` | Port for the dev server — the same flag shape every other Station command uses |
| `[port]` | `4200` | Bare positional port. A second positional port is refused; repeated `--port=` flags currently use the last value. Supply one port selector. |
| `--no-mcp` | — | Disable MCP tool server connections |
| `--mcp` | — | Explicitly enable MCP (default when agents are present) |
| `--tools-dir=<path>` | `<invocation-directory>/integrations` | Directory containing integration config files |

The dev server exposes:

- `GET /` — plugin UI preview
- `GET /agents/:slug/tools` — list available tools
- `POST /agents/:slug/tools/:toolName` — call a tool via MCP
- `POST /api/plugins/fetch` — public HTTP(S)-only development fetch proxy
- `GET /api/reload` — SSE endpoint for hot reload

```bash
station plugin dev
station plugin dev --port=3333
station plugin dev 3333                 # positional form, still supported
station plugin dev --no-mcp
station plugin dev --port=3333 --tools-dir=./my-tools
```

The file, MCP, fetch, and reload routes require the exact live loopback Host and same-origin browser boundary. The fetch proxy validates every DNS answer and redirect, strips cookies, authorization, proxy, and hop-by-hop headers, forces `Accept-Encoding: identity` (encoded upstream responses are rejected), and does not permit private, loopback, link-local, or metadata destinations. JSON requests are limited to 1 MiB; identity fetch responses to 10 MiB; each fetch hop (DNS through response) to 10 seconds and five redirects; reload streams to 32 clients.

---

## Independent review evidence

### `review`

Run an exact initial or delta review using the canonical request shared by the
API, SDK, Project Review layout, and station-control MCP:

```bash
station review run <project-slug> --file=review-request.json
station review run <project-slug> --data='{...}'
station review status <project-slug> <request-id>
station review list <project-slug>
station review read <project-slug> <receipt-id>
```

`review run` requires a caller-generated `requestId` and implementing Agent slug. Explicit mode carries distinct reviewer Agent slugs; Repo Map mode carries `"reviewers":[]` plus `"selection":{"kind":"repo-map"}` and Station resolves trusted policy, eligible read-only reviewers, and pins the exact resolved Git SHAs. Unavailable routing or reviewers becomes durable `not-verified` with a server-owned reason; no reviewer is invoked and no clean receipt is fabricated. Station resolves actor identities; clients cannot declare attribution.

The SDK gives each HTTP operation a 30-second bound. An explicit `409 review_request_conflict` fails immediately without status recovery or retry. After other submission failures, it reads status and retries the same request ID once if that read also fails. It then polls a running request every 500 ms; there is no CLI-wide review deadline. Completed results are printed, while terminal refused or indeterminate outcomes fail. `review status` reads the exact durable status directly.

Findings are evidence input only and do not approve, reject, satisfy a gate, or replace the completion gate. The station-control MCP exposes the same shared operations as `run_independent_review`, `get_review_request`, `list_review_receipts`, and `get_review_receipt`.

## Instance State Mechanism

When `station start` launches the server and UI processes, it writes per-instance state to `.station/instances/<instance-id>.json` in the current working directory. Each record includes the instance id, home directory, ports, and current server/UI PIDs. For a supervised start (`"supervised": true`) the server PID and fingerprint are the process supervisor's; the core server generations it runs change pid on every restart and are not recorded. Liveness, ownership checks and `stop` therefore follow the supervisor, and `station supervisor status` names the serving generation.

`station stop` resolves the matching instance from `--instance`, `--home`/`--base`, `--port`, or `--ui-port`, then terminates only that instance: the PIDs it recorded, checked against the process fingerprint recorded at start. A process that merely listens on one of the instance's ports is never signalled, and a port listener alone does not keep an instance record alive, so a record left by a start that lost its port race is reclaimed without touching the sibling that owns the port. A recorded PID whose process no longer matches its fingerprint is not signalled and the stop refuses. On Windows the fingerprint is the process's start time and executable image. A live recorded PID whose identity cannot be read is not signalled either: the stop refuses, keeps the record, and says how to retry or end the process by hand. `station start` refuses, before binding, a port band (server port through consent port, plus the UI port) that overlaps another live instance recorded in this checkout or published to the home's instance registry, and names that instance. If multiple instances are live and the selector is ambiguous, the CLI refuses and prints the matching records so you can choose the intended one.

During rollout, Station still recognizes the prior `<cwd>/.station.pids` file when present and migrates away from it as new-format state is written.

A prebuilt server archive keeps this state outside itself, in `<root>/state/<channel>/instances/` of the Station root the instance's home belongs to. The root follows from the path of the home the command resolved, however it was given (`--home`, `--base`, `STATION_HOME` or the default), and from nothing else: a home at `<root>/instances/...` belongs to `<root>`, which makes the default `~/.station` (`%USERPROFILE%\.station` on Windows); any other home, including a `--temp-home`, is its own root and holds its state, which goes when the home is removed. `STATION_ROOT` does not move it. So `STATION_HOME=/srv/st station start` and `station stop --home=/srv/st` read the same records, and a start from a non-default home prints its stop command with `--home`. A bare `station stop` searches the root of the home a bare command targets (`STATION_HOME` or the default). An archive's port-conflict and shared-home checks likewise see only instances recorded in the same root; a port another root's instance holds still fails the bind. The archive can therefore be read-only, and every extracted version of one channel shares the records: the next version's `station stop` finds what the previous one started. For the same reason an archive's implicit instance id (no `--instance`, non-default home or ports) hashes the channel, home and ports rather than the archive's directory. Source checkouts are unchanged.

On POSIX, the CLI requires the instance-state directory (`.station/instances` in a checkout, `<root>/state/<channel>/instances` for an archive) to be an owned, non-symlinked directory with mode `0700`; if it isn't (e.g. a checkout that predates this check, or a directory created with a looser umask), `station start`/`station build` fails with `Unsafe Station instance-state directory (expected owned mode 0700): <path>`. Fix it with `chmod 700` on the path the error names, for example:

```bash
chmod 700 .station/instances                    # checkout
chmod 700 ~/.station/state/stable/instances     # stable archive, default home
```

Windows checks actual current-user-only directory and record DACLs through
retained native handles, refusing reparse paths and unrelated access. An
inherited owner-only DACL is protected before use; a broader ACL is not
silently repaired. `chmod` does not repair Windows ACLs. Publication verifies
the final file identity and bytes, and removal quarantines only the record
that was securely read. See [development](../guides/development.md) for log
privacy and the separate execution-safe policy for existing explicit log parents.

**Not the same thing as `<STATION_HOME>/instances.json`.** That is a
separate, home-scoped (not CWD-scoped) cross-process instance registry
(station#1985) — see [`docs/design/instance-registry.md`](../design/instance-registry.md)
for the schema and the reasoning for keeping the two mechanisms distinct. As of
station#1983/#1672, `station service install` is the registry's first producer:
it writes `<STATION_HOME>/instances.json` as the durable authority for a user
service's operator env (including `ALLOWED_ORIGINS`) and migrates the origins
recorded in the pre-registry `<home>/service/*.json` manifest on first install.

---

## Environment Variables

| Variable | Used by | Description |
|----------|---------|-------------|
| `STATION_SERVER_PORT` | lifecycle | Server port override read by the lifecycle parser; `--port=<n>` takes precedence. |
| `STATION_PORTS_DERIVED` | lifecycle | Set to `1` by a checkout's launcher when it derived the ports itself. `station start` in another folder may then take the next free ones. Not an operator setting. |
| `STATION_UI_PORT` | lifecycle | UI port override read by the lifecycle parser; `--ui-port=<n>` takes precedence. |
| `STATION_ROOT` | shared app data | App-owned root for saved-Station metadata, cache, channel installs, and runtime containers. Defaults to `~/.station`; never a runtime cleanup target. |
| `STATION_DIRECT_LAUNCH` | lifecycle | `1` starts the server directly instead of under the process supervisor; see [`start`](#start). |
| `STATION_HOME` | lifecycle + server runtime | One runtime home. Defaults to `<STATION_ROOT>/instances/<channel>`. Lifecycle commands also accept `--home=<dir>` (which wins over this variable), its original name `--base=<dir>`, and `--temp-home`. |
| `STATION_INSTANCE_ID` | server runtime | Stable instance identity injected by the CLI for targeted restart/update flows. |
| `STATION_INSTANCE_STATE_PATH` | server runtime | Path to the per-instance state record that restart/update rewrites in place. |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | server runtime | OpenTelemetry collector endpoint for tracing/metrics export. |
| `VITE_API_BASE` | UI build | Base URL for API calls from the UI. Set at build time. |
| `STATION_TARGET` | commands that talk to a Station | Saved Station override when no `--api-base` or `--station` is passed. See [choosing a target](#choosing-which-station-a-command-talks-to). |
| `STATION_API_BASE` | lifecycle/server bootstrap | Explicit UI/API base injected by `station start`; it is not a saved Station selector. |
| `STATION_API_CREDENTIAL` | commands that talk to a Station | Bearer credential, equivalent to `--credential=<token>`. |
| `STATION_PORT` | loopback override | Overrides the selected channel runtime context's server port for the loopback default target. |
| `STATION_REQUEST_TIMEOUT_MS` | commands that talk to a Station | Request deadline in milliseconds (default `30000`). `0` disables it. See [request deadlines](#request-deadlines-and-unreachable-stations). |

Station-owned identity and path variables use the `STATION_*` prefix; the
table also includes telemetry and UI-build settings. Shared app data resolves
from `STATION_ROOT` → `~/.station`; runtime state resolves independently from
`STATION_HOME` → `<STATION_ROOT>/instances/<channel>`. The source launcher is
`./station`.


### `cloud` — cloud move preparation

`station cloud` currently offers read-only preparation, not a live move.
Preview supports `aws-ec2` and `gcp-compute`; template generation is AWS-only:

```sh
station cloud preview --home=/absolute/path/to/station-home --provider=aws-ec2 --region=us-east-1 --instance-type=t3.micro --json
station cloud preview --home=/absolute/path/to/station-home --provider=gcp-compute --region=us-central1 --instance-type=e2-micro --json
station cloud verify-target --station=cloud-dev --json
station cloud template --provider=aws-ec2 --region=us-east-1 --instance-type=t3.micro --image=REGISTRY/IMAGE@sha256:DIGEST --output=station-cloud.json
```

`verify-target` requires exactly one explicitly enrolled `--station` or
`--api-base` target. Complete owner-approved Station pairing first. It uses
that connection's bearer credential and observes environment discovery between
two matching boot-identity reads. Redirects, missing or wrong-origin
credentials, malformed identities, responses over 4 KiB, and a boot change
fail verification. The entire observation has a 15-second deadline.

JSON output contains the target origin, environment ID, instance ID, boot ID,
build SHA and observation time. It contains no credential and grants no
execution authority. A saved observation cannot authorize activation: verify
the target again when the future transfer coordinator reaches that boundary.
The command does not provision, transfer files, or continue agents.


Replace the image placeholder with a verified, publicly readable Linux/x86 image
and its 64-character SHA-256 digest. The template command refuses existing output
files. Use `./station` when running from a source checkout. Neither command
creates AWS resources, exports credential stores, copies workspaces, stops a local
instance, or resumes an agent. Unknown actions/options and unsupported target
profiles fail rather than triggering implicit provisioning.

The preview requires an explicit existing home with the current schema. It lists
selected Agent/Project metadata, leaves plugin inventory unverified pending its
lifecycle owner, and reports required
credential enrollment and ownership checks, and omits configuration contents and
secret payloads from its output. Selected configuration bytes may themselves contain
sensitive fields; dedicated credential stores are not accessed. Corrupt, linked, oversized, or incompatible
selected configuration fails the preview. This is not an atomic backup, a complete
compatibility scan, or a credential portability guarantee. Exit zero means a
preview/template was produced; inspect `transferAvailable` and
`executionResumeAvailable`, which are currently false.

The AWS template requires VPC/subnet inputs at deployment and IAM creation
acknowledgement. Deploy in the selected region only after reviewing the resources
and budget. It has no inbound security-group rules, uses SSM access and an
encrypted retained EBS root/data volume, and requires a later application-health
check. Retention does not imply automatic recovery on a replacement instance.
The [cloud-move design](../design/cloud-move.md) records provider boundaries,
credential handling, execution ownership, and the remaining implementation.


### Encrypted workspace copies

```bash
station cloud keygen --output=/private/keys/workspace.key
station cloud pack-workspace --workspace=/work/project --key-file=/private/keys/workspace.key --output=/private/exports/workspace.enc --source-paused --json
station cloud inspect-workspace --archive=/private/exports/workspace.enc --key-file=/private/keys/workspace.key --json
station cloud unpack-workspace --archive=/private/exports/workspace.enc --key-file=/private/keys/workspace.key --destination=/work/imported --json
```

These provider-independent commands require no `--home` or provider flags.
Package operations emit JSON receipts; key generation emits a confirmation without
printing the key. `--source-paused` is required and is the operator's assertion,
not an automatic process stop. All output paths must be new. Import creates the
checkout at `<destination>/workspace`. See [Workspace packages](../guides/workspace-packages.md)
for prerequisites, encryption/key handling, exact preserved content, resource
limits, and recovery. They do not enroll credentials or transfer running agents.
The package includes Git history and eligible tracked/unignored working files;
secrets already present in those bytes are not removed by a secret scanner.


### Import and register a target Project

```bash
station cloud import-project --archive=/private/import/workspace.enc --key-file=/private/keys/workspace.key --destination=/work/imported --target-workspace=/work/imported/workspace --name="Imported project" --slug=imported-project --station=cloud-dev
```

Requires an explicit already enrolled `--station` or authenticated `--api-base`,
a fresh import destination, a target-visible absolute workspace path, and an
unused lowercase hyphenated slug. It imports locally, creates a fresh target
Project through the existing API, and reads back its identity. Failed or uncertain
registration retains the checkout and durable request for explicit reconciliation.
See [combined import and registration](../guides/workspace-packages.md#import-and-register-in-one-command)
for the exact lifecycle and limits. This does not upload files, enroll credentials,
verify the target filesystem, or transfer execution authority.


### Verify a restored workspace

```bash
station cloud verify-workspace --archive=/private/import/workspace.enc --key-file=/private/keys/workspace.key --workspace=/work/imported/workspace --workspace-paused --json
```

Compares the paused local checkout with the authenticated package and emits a
receipt bound to the package SHA-256. It checks HEAD/branch, staged state, content
policy and working files through the existing bounded codecs. Physical executable
bits are checked on POSIX and explicitly unavailable on Windows. It does not
repair files or transfer authority. See [restored-checkout verification](../guides/workspace-packages.md#verify-the-restored-checkout)
for scratch storage, exclusions and non-atomic capture limits. `import-project`
performs this local check before sending Project creation, and retains the import
without attempting creation when verification fails.

### Open an authorized local browser session

`station open [--home=<directory>] [--instance=<name>] [--manage]` opens an already-running local instance through its one-time browser authorization. Multiple live instances require an explicit selection. A failed authorization does not silently open an unpaired page. The default form keeps the capability out of stdout; the explicit `--print` form prints the one-time sign-in link. `station doctor` in the packaged client reuses the target diagnostic report; source-checkout doctor retains its development checks.

Bare `environment access list|approve|deny` and `environment operator passkeys`
prefer the live local listener recorded in the selected Station home over a
project or saved-default Station. Explicit `--station`, `--api-base` and
`STATION_TARGET` keep their existing precedence and loopback requirement.
Use the same `STATION_HOME` and CLI channel as the running host. Discovery does
not authorize a remote Station or replace the local identity/proof checks.

`station environment access approve <request-id> --api-base=http://127.0.0.1:<port>` requires the selected Station home (`STATION_HOME` or its saved local binding). The packaged client uses the same read-only record validation and listener challenge proof as the host. The interactive command asks for the six digits shown on the requesting device. Enter a blank line to cancel. Non-interactive approval requires both `--number` and `--force`. Name the request by ID when several are waiting. A wrong six-digit entry turns that request down.


### Recognize a verified person across devices

On the computer operating the Station, run
`station environment access approve <request-id> --bind-person` to explicitly
bind a verified Tailscale pairing request to that person. The CLI verifies the
local Station before presenting its operator credential, and the confirmation
names the verified subject. Type the number shown on the requesting device. Non-interactive use requires `--number` and `--force`.

The option is valid only for approval of a server-verified identity. It adds no
Project membership or device scope. For a Tailscale request without an
account candidate, Station uses the answer already recorded for that sign-in.
If it needs an answer, type `mine` (`--my-device`) or `theirs` (`--bind-person`).
Enter cancels. Without a terminal, supply the flag as well as `--number` and
`--force`. Choose `mine` only for your own sign-in. Everything under that
sign-in acts as you and can run commands on the host. An ordinary request
without either identity pairs the device as yours.
The CLI requires the server's binding acknowledgment and reports older servers
that approved access without recognizing the option. Revoke the paired device
to revoke its binding; existing grants are not silently linked.

When an access request reports a current server-verified account candidate, an
operator can instead pass `--bind-account`. The confirmation names the account
and issuer; neither value is accepted from a CLI flag. Account binding requires
that account to sign in again on the requesting Device. The current pilot can
view Projects the account may access; editing and running work are unavailable.
It does not grant Project membership or personal access.
If the request requires account binding, use `--bind-account`. Otherwise,
when both an account and a verified Tailscale sign-in appear, use
`--bind-person` for the sign-in or ask the person to open the invitation
without Tailscale to bind the account. For your own device only, you may
choose `--personal-device` instead when account binding is optional. After
sign-out the device acts as you with the approved scopes until revoked.
A stale or revoked account candidate fails without retrying as ordinary
device approval.


### Portable Project identity and attachment

Export a Project identity from one enrolled Station and attach it to an existing
checkout on another. The CLI uses credentials already stored for each saved Station;
attachment requires an explicit destination.

```sh
station projects prepare-identity website --station=laptop > project-identity.json
station projects attach website-server --identity-file=project-identity.json --name=Website --station=server --target-workspace='~/src/website'
station projects execution-root website-server --repo-id=github.com/example/website --path=apps/web --station=server
```

`prepare-identity` explicitly prepares a missing identity and prints its portable
snapshot. It refuses, and writes nothing, when the Project's folder is not there
or its repository can't be told; the message says what to do. Use `station projects identity website --station=laptop` for a read-only
export of an already prepared identity. Output contains the portable identity;
local paths, local Project IDs and access grants are not exported. Mutating
commands disclose their selected Station on stderr so JSON stdout stays usable.

`attach` creates the receiver's own local Project association while preserving
the portable ID. The receiver validates its existing checkout. Keep the target
path quoted so the invoking shell leaves its interpretation to that Station.
Omit `--target-workspace` for a Project with no local checkout. An existing
conflicting Project is refused; an exact replay can return the existing
association. Membership and compute contributions require their separate grants.

`execution-root` first reads the current portable identity and then submits that
exact snapshot as an optimistic guard. Supply `--repo-id` and a repo-relative
`--path` to select a directory, or `--clear` to remove the selection. The named
resource must already be declared, but it may be unbound on this Station;
configuration never clones, binds, or grants compute. An unchanged request is
idempotent and does not advance the identity timestamp.

### `walkthrough`

```bash
station walkthrough import <file> --project <slug>
station walkthrough list --project <slug> [--cursor=<nextCursor>]
station walkthrough show <id> --project <slug>
```

The `--project=<slug>` spelling also works. Import streams a local mp4, mov or
webm, follows its operation and prints the completed id. Errors preserve
unavailability and download sizes, with `station media-tools download --yes`
as the consent-required remedy. List and show print JSON. Normal
Station target/authentication flags apply. See the [import guide](../guides/walkthroughs.md)
for limits and privacy. Enable the default-off **Walkthroughs** preview in
Settings → Advanced → Feature previews. Off commands exit nonzero and retain the
server's `feature_preview_disabled`, preview ID and Settings path.
