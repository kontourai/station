# @kontourai/station-cli

Station is Kontour's local-first agent workspace. It keeps execution history
and configured workflow evidence beside the work, on your laptop, a home
server, or another machine you connect to. A completed run is not a passed gate.

This package is the **client** CLI for those Stations. It is a terminal front end
for Stations that are already running: chat with agents, read and interrupt
sessions, and manage projects, tasks, and skills over HTTP. It also supports
selected host-local operations against an
existing installation. Building and installing a backend remain checkout
operations; see [What this CLI does not do](#what-this-cli-does-not-do).

## Availability

`@kontourai/station-cli` is published on npm. Check the live version and
available dist-tags before scripting an install:

```bash
npm view @kontourai/station-cli version dist-tags
```

Run the published stable client with `npx`:

```bash
npx @kontourai/station-cli@latest --help
```

`npx` resolves and caches the published version per invocation. For
latency-sensitive or scripted use, an explicit global install pins one version
instead: `npm install -g @kontourai/station-cli@<version-or-published-tag>`.
Use a channel tag only after `npm view` reports it.

The examples below use `station` for a globally installed command. With `npx`,
keep the `npx @kontourai/station-cli@latest` prefix on subsequent commands too.

**Inside a Station checkout**, `./station` runs that tree's TypeScript sources
— this is the local-invocation path when the registry isn't the point (working
on the CLI itself, or a channel tag you don't want to depend on):

```bash
./station <command> [args]
```

The separate `station-dev` shim runs the checkout's built CLI bundle and
checks its source timestamps for obvious staleness. That check is approximate;
`./station` does not use it. See [the CLI reference](https://github.com/kontourai/station/blob/main/docs/reference/cli.md#invocation)
for the entry-point and build boundaries.

`station --version` reports the CLI version. Bundles also report their stamped
build channel and source revision; the source launcher reports
`development source checkout` without a revision.

## Connect to a Station

Choose a Station you can reach. Setup saves it on this device, performs pairing
when needed, and deliberately selects the default Station.

```bash
npx @kontourai/station-cli@latest setup existing box-b https://box-b.tailnet.ts.net --pair
# or select the configured hosted endpoint
npx @kontourai/station-cli@latest setup hosted
```

`setup hosted` pairs with the fixed endpoint `https://station.kontourai.io`.
That command's existence does not establish service availability or your access
to it. Use `setup existing` for an endpoint you choose.

The CLI registers a device request and waits. An operator approves it **on the
host** (`station environment access approve <request-id>` there, with the
existing Station home selected; for a loopback address the printed command
also carries `--api-base=<address>`). If Station asks whose verified
Tailscale sign-in this is, type `mine` only for your own or `theirs` for
someone else's. The choice applies to all devices under that sign-in. In a
script, use `--my-device` or `--bind-person` for that choice. The operator
enters the six digits shown by the waiting CLI. On approval, the CLI stores
the issued bearer credential in the operating-system keyring and
saves only its reference with the Station entry. That Station becomes the
default only after pairing succeeds. On macOS the Keychain is reached through
`/usr/bin/security`, so one **Always Allow** survives upgrades. A Keychain wait
that nobody can answer fails with a remedy instead of hanging; see
[the CLI reference](../../docs/reference/cli.md).

That is the whole point of pairing: from then on, nothing needs a flag.

```bash
station agents list
station chat my-agent 'what changed today?'
```

Chat assigns a fresh turn key before sending. Use `--json` to retain
`clientTurnId` and `conversationId` in success, pending, or failure output, or
choose a key before sending with `--client-turn-id=<key>`. Reuse that key only
for a deliberate retry of the same operation; keep the original conversation
flag for a continuation. Inspect uncertain outcomes first. The CLI never
resends automatically. See [chat identity and retry](../../docs/reference/cli.md#chat)
for the error format and new-chat conversation binding.

From a Station checkout, local setup installs its durable per-user service and
then selects the conventional `kontour` Station:

```bash
./station setup local
```

## Connect another app over MCP

With the **Station in other apps** preview enabled, open **Station → Devices
with access → Use Station in another app (MCP)** on each Station.
Choose a separate name for each app. On desktop, choose **Pair this app**
when available. The bundled server updates with Station on the next MCP
reconnect. For CLI setup, run the generated read-only pairing command on the
MCP client computer. Approve the matching number and copy the stdio
configuration. Use HTTPS for remote Stations. Combine profiles with
`--include=<name>:read-only` to search several Stations from one connection.
With CLI setup the app runs `station mcp-clients serve --station=<name>`. The CLI
reads the device credential from the OS keyring. Start with `list_chats`, then
use a returned `chatId` with `read_chat` or `get_chat_lineage` to inspect
work across Sessions. See the
[local conversation server guide](https://github.com/kontourai/station/blob/main/docs/reference/cli.md#local-conversation-server)
for optional control and revocation.

## Saved Stations

These are the Stations this device can reach. Forgetting one only removes its
local entry and credential reference; it does not stop or delete the Station.
They are separate from the Environment where an Agent executes and the engine
that runs it.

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
```

```console
$ station stations list
  NAME     ENDPOINT                        CREDENTIAL
* box-b    https://box-b.tailnet.ts.net    available
  kontour  http://127.0.0.1:<channel-port> not-configured

* = default Station.
```

Commands using the shared target resolver select a Station in this order:

| | Source | Example |
|---|---|---|
| 1 | `--api-base=<origin>` | one direct bootstrap/diagnostic request |
| 2 | `--station=<name>` | `station chat --station=box-b` |
| 3 | `STATION_TARGET` | `STATION_TARGET=kontour station agents list` |
| 4 | Project Station selection | owner-controlled mapping set by `station stations project use` |
| 5 | Explicit default Station | set by setup or `station stations use` |
| 6 | Active local Station | owner-safe local service record |
| 7 | Loopback fallback | the selected channel's runtime-resolver server port (or `STATION_PORT`) |

## Guided triage

`station triage [--context-only] [--headless] [--agent=codex|claude] [--problem=<text>] [--search-issues]` writes a bounded,
owner-only diagnostic hand-off under `$STATION_ROOT/cache/triage/<uuid>`.
It contains redacted schema-v2 JSON, a readable summary, and a Station-owned
playbook. The context records the local runtime's log directory with the home
directory shown as `~`, never as a raw absolute path. With an existing
credential it uses the authenticated diagnostics-bundle seam, retaining only
bounded allowlisted app, doctor, and log-tail facts; it never persists bearer
values or bundle config. It never reads local-grant or pairing secrets,
databases, arbitrary environment data, or full logs.

Use `--context-only` when you want artifacts without agent probing or launch;
the same read-only source and authenticated remote facts are still collected.
When stdin and stdout are a terminal, Station starts Codex or Claude as an
interactive troubleshooting conversation: the agent inherits the terminal,
keeps its normal approval prompts, receives no mode or bypass flags, and
follows the same troubleshooting playbook (v2) as the in-app Station
Assistant. `--headless`, or input or output that is not a terminal, keeps the
one-shot diagnosis: Codex with approval disabled, its read-only sandbox, an
ephemeral session, and user config ignored, or Claude in safe plan mode with
only Read/Glob/Grep tools, using argv arrays and a run-local prompt file. With
both agents available, a terminal asks which to use; otherwise select one
explicitly. No available agent still leaves portable artifacts successfully.
The bundled triage command does not collect local host filesystem diagnostics
or run the source-only doctor report. `--search-issues` (or the equivalent TTY
confirmation) authorizes a fixed, read-only Station issue search. Launching an
agent separately makes the run files available to that agent and its
configured model service; use `--context-only` to collect without launching
one. In headless mode the first 64 KiB of agent stdout is re-redacted into
local `diagnosis.md` and `issue-draft.md`, including after an unsuccessful
exit. Live stdout is forwarded before redaction and stderr is inherited
directly. Stored-artifact redaction does not protect terminal output.

`station triage draft-report < report.json` reads `{"title", "fields"}` JSON
and prints the redacted report, its prefilled `troubleshoot-report.yml` link
and any overflow fields, using the same drafter as the in-app tool. It sends
nothing. Triage itself never repairs or posts to GitHub; an interactive agent
acts only through its own approval prompts and the playbook's filing checks.
Mode flags and playbook rules are requests to the installed agent, not
independent proof of that agent's enforcement.

The versioned store lives at `$STATION_ROOT/config/profiles.json` (default
`~/.station/config/profiles.json`) and is shared with native Desktop. It
never contains bearer material. A missing or unavailable OS credential store
fails closed; Station does not create a plaintext fallback. `station target`
shows the selected Station, endpoint, Environment association, credential
state, reachability, and applicable local-service state without starting or
substituting another Station.

Use `--pair` while adding or editing, or `station stations pair <name>`, to
authenticate a named Station through host approval. Plain add/edit intentionally
creates or updates only endpoint metadata and reports that no credential is
configured. Pairing does not replace an existing endpoint binding unless the
edit action or `--force` explicitly authorizes it.

Project selection is explicit and secret-free. `station stations project use`
records the canonical invoked directory and selected Station in the
owner-controlled shared store; repository files cannot redirect the target.
The selection names a saved Station and never embeds an endpoint or credential.

SDK-backed requests give up after 30 seconds. Override with
`STATION_REQUEST_TIMEOUT_MS=<ms>`, or `0` to disable the deadline. Streams —
orchestration and approval events and live monitoring — have no overall
deadline. Chat sends a bounded JSON acceptance request, then observes the turn
on a separate event stream. Knowledge reindexing and migration also opt out of
the request deadline. Operate uses the selected Station’s credential for its
session reads and live event stream.

Use `station checkpoints restore --thread=<id> --turn=<id> --station=<name>`
to inspect the affected paths. To restore, repeat the target and IDs and add
`--confirm`, `--preview-id=<id>`, and `--expected-current-tree-sha=<sha>` from
that preview. Both calls use the shared Station credential and request deadline.

## What this CLI does not do

**It does not build or install a backend.** Source-oriented commands such as
`build`, `dev`, `fresh`, `home`, `link`, `restart`, `shortcut`, `start`,
`stop`, `supervisor`, and `upgrade`, plus `setup local` and service installation, require a Station
repository checkout, not this published CLI. (A prebuilt server archive that
`install.sh` installed carries its own lifecycle CLI, which can also install a
service and run `upgrade`; see the reference.) Use the checkout's launcher:

```console
$ station start
Error: `station start` runs against a Station repository checkout, so it is not part of the published CLI.
Run it from the root of a Station checkout with the bundled launcher:
    ./station start
The published CLI drives Stations that are already running — see `station stations` and `--api-base`.
```

**Selected local operations are available in the published CLI.** `open`,
`doctor`, `environment show`, `environment credential show`, `environment offer`,
`environment access list|approve|deny|devices|scope|revoke|remove`, `environment operator passkeys`, `environment people`, and `service status|start|stop` support
an existing local installation. Local authorization validates the selected
owner-only home and the loopback listener; it does not create a missing home.
Bare host-approval commands prefer the live listener in the selected local home
before project or saved-default Stations; explicit targets keep their precedence.
Invoke `environment offer` for a single-use invitation with Standard access.
Type `mine` (`--my-device`) to approve your own device in advance or `theirs`
(`--bind-person`) to wait for approval. An account or a Tailscale sign-in
Station doesn't recognize as yours still needs review. Use `--require-approval`
to skip the question and always review the request. Choose `--scope` to change
ordinary Device permissions or `--browser-url=<web-origin>` to print a web link.
Protected management and consent permissions need separate promotion after pairing.
For a saved paired Station, `environment access devices|scope|revoke|remove`
use its paired credential and work remotely when the operator explicitly grants
`access:devices`. This is separate from using full access. Only the operator can
grant or remove this administrative scope; legacy `access:manage` does not
qualify. See [device administration](../../docs/reference/cli.md#environment) for
setup, revocation and mixed-version limits.

On the host or over SSH, run [`station service`](../../docs/reference/cli.md#interactive-station-service-menu)
to show a QR invitation, review pairing requests, revoke device access or check
server updates. The menu also starts and stops an installed OS service. A
supported launcher service can download a verified update and restart when
agent turns finish. Run `station open --manage` to open the Station overview
in a browser on the host.

`environment peers`, `environment credential rotate`, and `environment reset`
remain checkout-only. `station environment access request` is the requester
side of pairing and works as a remote client operation.

The packaged CLI never creates or starts a backend implicitly. A bare invocation (including `--inline`,
`--service`, and `--temp-home`) explains how to pair with an existing host or
how to use `./station` from a checkout. The command admission authority is
[distribution.ts](src/distribution.ts); command behavior is composed in
[cli.ts](src/cli.ts). This distribution distinction also appears in the
[architecture reading path](../../docs/architecture.md#reading-path).

`station --version` reports immutable bundle metadata: the CLI version, its
build channel, and the source revision stamped when that artifact was built.
It does not inspect a nearby checkout or a backend build manifest. Invoking
`./station --version` reports `development source checkout`, independent of
`STATION_CHANNEL`; it does not print a source SHA. A locally built bundle has
its own build-time provenance, including a dirty revision when applicable.

The package test packs one exact tarball, records its SHA-256, then installs
that same tarball into an isolated consumer with `npm install --ignore-scripts`.
This proves dependency resolution without claiming publication or
native-keyring behavior. Windows and physical native-keyring verification are
**NOT_VERIFIED** until exercised on those platforms.

`station --help` separates the interactive service menu and
`service status|start|stop` from checkout-only installation and removal.

## Requirements

- **Node 24** (`engines: 24.x`). The CLI is a bundle, not a binary; it needs a
  host Node.
- **A reachable Station for API commands.** With no Station saved, API commands
  use a running local desktop Station when available, then fall back to the
  selected channel's runtime-resolver loopback origin. Saved-Station management,
  local diagnostics, and existing-service control also use host-local storage
  or operating-system services; they are not all HTTP calls.

Transport failures name the Station that was targeted *and where that address
came from*, so a wrong-target mistake never looks like a broken Station:

```console
$ station agents list
Error: Can't resolve the host in https://box-b.tailnet.ts.net (default Station "box-b"). Check the address or inspect it with `station target --station=box-b`.
```

## Getting the full reference

```bash
station --help                 # grouped, one line per command
station <command> --help       # actions and flags for one command
station --version
```

`--help` is recognised at any depth, and per-command help carries the flag
detail. Unknown commands and actions fail with a diagnostic. Flag validation
belongs to each command; use the documented spelling, including
`--model-option=key=value` rather than a space-separated value.

New chats on the current environment at an IP-literal loopback Station use the
invocation directory by default. Use `--cwd=<path>` to choose a directory, or
`--project=<slug>` to use the Project's configured workspace. Other targets
choose their own default workspace unless you specify one. Continuations retain
their workspace and reject workspace flags.

Chat JSON reports an opening notice as `lastObservedRequest`. A legacy
`pendingRequest` with a responder command requires confirmation from Station.

The prose reference and availability table ship with the Station repository as
`docs/reference/cli.md`. Its implementation links and stated limits distinguish
current behavior from commands that need further qualification.

## Related packages

- [`@kontourai/station-sdk`](https://www.npmjs.com/package/@kontourai/station-sdk)
  — build a Station plugin: UI components, hooks, and typed host API access.
- [`@kontourai/station-shared`](https://www.npmjs.com/package/@kontourai/station-shared)
  — `buildPlugin`, manifest parsing, and the other runtime helpers.
- [`@kontourai/station-contracts`](https://www.npmjs.com/package/@kontourai/station-contracts)
  — the TypeScript contracts those packages are typed against.

## License

Apache-2.0, the same licence as the rest of the `@kontourai/station-*` family.
