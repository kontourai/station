# Station

**Your coding agents, within reach.**

[![Docs](https://img.shields.io/badge/docs-kontourai.github.io-blue)](https://kontourai.github.io/station/)
[![Site](https://img.shields.io/badge/site-station.kontourai.io-blue)](https://station.kontourai.io)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="tests/screenshots.baseline/room-task-thread-dark-desktop.png">
  <source media="(prefers-color-scheme: light)" srcset="tests/screenshots.baseline/room-task-thread-light-desktop.png">
  <img src="tests/screenshots.baseline/room-task-thread-light-desktop.png" width="900" alt="A Station Task room for the Task Fix the Android sign-in crash. Maya Chen attaches a crash report and asks the agent Scout to find the cause. Scout answers with the cause and a Kotlin fix, and a teammate replies that it unblocks the release.">
</picture>

*The sample above illustrates the team workflow we're building. See
[current sharing limits](#current-sharing-limits) before inviting a teammate.*

Station runs coding agents on a computer you control. Start a fix at your
desk, check the tests from your phone and bring a teammate in when you need
a decision. The Task keeps the plan, work and review evidence together.
Station is open source and has a public SDK for plugins.

<table>
  <tr>
    <td align="center" valign="top"><img src="tests/screenshots.baseline/home.png" height="300" alt="Station Home on first start. It offers two coding agents and Station’s own engine, above the box where you describe what you want done."><br>Choose what does the work</td>
    <td align="center" valign="top"><img src="tests/screenshots.baseline/mobile-home.png" height="300" alt="Station Home on a phone, with the same choice of what does the work."><br>The same Home on a phone</td>
    <td align="center" valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset="tests/screenshots.baseline/task-capabilities-dark-mobile.png"><source media="(prefers-color-scheme: light)" srcset="tests/screenshots.baseline/task-capabilities-light-mobile.png"><img src="tests/screenshots.baseline/task-capabilities-light-mobile.png" height="300" alt="A Station Task room on a phone, listing its plan, work chats, and artifacts and receipts."></picture><br>Check a Task from anywhere</td>
  </tr>
</table>

<sub>Screens from Station’s automated UI gallery, using sample data. They are
regenerated with the gallery baseline.</sub>

[Product site](https://station.kontourai.io) ·
[Documentation](https://kontourai.github.io/station/docs/) ·
[Quickstart](docs/user/getting-started.md#quickstart) ·
[Product tour](docs/learn/walkthroughs.md) ·
[Concepts](docs/user/concepts.md) ·
[Contributing](CONTRIBUTING.md)

## Why Station

- **Bring the coding agents you already use.** Run a Station agent on a local
  or hosted model, or connect supported agent CLIs and compatible custom engines. Each
  engine keeps its own behavior and tool loop. Station supplies Project context,
  records its activity, and connects configured workflows.
- **Pick up where you left off.** Keep the plan, conversations, files,
  artifacts, and results linked to the work. When you reopen a Task, check that
  its recorded workspace is still available.
- **Direct work from another device.** Pair a phone, tablet, or laptop with
  scoped, revocable access. You can also send work to another computer you own
  over SSH, using that computer’s agents and credentials.
- **Review the changes and check results.** Configured workflows can attach
  gate results, missing evidence, review receipts, and exceptions to the Task.
  Creating or completing a Task doesn’t mean a gate passed.
- **Run it on your own machine.** Station data lives under `~/.station` by
  default. Networked features have their own settings and destinations; see
  [Data and privacy](#data-and-privacy).
- **Add a tool or work surface.** Plugins built on the public SDK can add
  layouts, agents, MCP tools, model providers, knowledge, and skills.

Station recognizes common coding-agent CLIs by name, and any command that
speaks the Agent Client Protocol can be added. See the
[engine table](https://github.com/kontourai/station/blob/main/docs/guides/connections.md#add-an-engine).

## Inspect the receipt

When an agent says “Tests passed,” choose **Keep**. On the Task’s **Overview**,
select **Inspect evidence** beside the kept answer to see what supports it.
For recorded gates and reviews, enable **Task review** and open **Details →
Verification evidence**.

| Open a recorded check | What you can inspect |
| --- | --- |
| Kept Flow gate | The original verdict and the standing of the evaluation and its evidence. A route-back can name the step to revisit. A blocked gate can require a human-accepted exception. |
| Independent review | Check the base and HEAD commits and whether requirements changed. **Review incomplete** means some reviewers did not finish. Findings are advisory. |
| [Requirement check](docs/user/task-acceptance.md) | The plan lines you chose, the commit, and what the reviewer observed, reproduced or could not verify. |

Station’s own contributor checks also produce
[verification receipts](docs/reference/verification-receipts.md) pinned to a
commit and workspace digest. A changed digest makes an earlier receipt
ineligible for reuse.

## What people use it for

| You want to… | In Station |
| --- | --- |
| Ship a code change you can stand behind | Open the repository as a Project, create a Task, pick an agent, and keep the commands that ran, their results, and the review receipts with the change. |
| Keep a long piece of work alive | A Task spans as many Sessions as it needs. Follow it from a paired device and come back to the same context, files, and evidence. |
| Use agents without a cloud account | A configured local model can provide inference without a cloud account. Tools, engines, and other enabled integrations retain their own network behavior. |
| Coordinate several agents | Delegate bounded work from one agent to another, or run it on a remote computer over SSH with that machine's own agents, credentials, and workspace. |
| Run Station on a server you control | Review the deployment recipe, image provenance, home ownership, and authenticated ingress. |
| Build a purpose-built work surface | Write a plugin using the public SDK: a review workbench, a release console, or a domain-specific layout. |

## Get Station

### Install the app

For a first try, use the [Nightly desktop downloads](docs/user/getting-started.md#nightly-desktop-downloads)
for macOS Apple silicon, Windows x64 or Linux x64. Download the installer for your computer,
open it, and launch Station. Nightly is a testing channel; see the linked guide
for signing and platform limitations.

### One-command server install

On macOS or Linux, paste this into Terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/kontourai/station/main/install.sh | STATION_CHANNEL=nightly sh
```

The signed Nightly archive includes Node.js. You do not need Git, a GitHub
account, or a source build. The installer starts Station and prints a sign-in
link. Later, launch it with:

```bash
~/.local/bin/station-nightly start
```

Using the full path works before your shell knows the `station-nightly` command.
For Windows PowerShell, updates, and connection help, follow
[Getting started](docs/user/getting-started.md#install-nightly).

### On your phone

Connect to a Station running on a computer. The phone uses that computer’s
agents and files; it does not need Node.js or coding tools. The phone apps are
distributed through Google Play internal testing and invited TestFlight
testing, so most people open the Station's address in the phone's browser. Follow
[Connect your phone](docs/user/getting-started.md#connect-your-phone).

<a id="run-from-source-macos-linux"></a>

### For contributors: run from source

Requires Node.js 24.x, npm 10 or newer, and git. On Linux, interactive
terminal panes additionally need a C++ toolchain (`g++`, `make`, `python3`);
without one Station still runs and reports that capability as degraded.

```bash
git clone https://github.com/kontourai/station.git
cd station
npm run dependencies:ci
./station start
```

Open the UI address the command prints, then follow
[First steps](#first-steps). The [developer guide](docs/guides/development.md)
covers instances, ports, temporary homes, and the desktop app build.

### Other ways to run Station

[Getting started](docs/user/getting-started.md) is the single owner of the install
steps. Use it for:

- the Windows PowerShell Nightly install, updates and uninstall;
- the [verified installer](docs/user/getting-started.md#install-or-upgrade)
  for a published Stable release, and the signed
  prebuilt-archive path;
- [the release list](https://github.com/kontourai/station/releases) and
  [release rings](docs/guides/release-rings.md) for what is currently published.

To self-host on a server with Docker or Compose, follow the
[deployment guide](docs/guides/deployment.md). It covers building the image,
home ownership, binding a workspace, and putting Station behind your own
authenticated ingress.

## First steps

1. Connect an agent. On Home, choose **Add** beside an engine Station found on
   this computer, or **Connect something else**. To add a model service, open
   **Customize**, then **Providers**, and choose **Add provider** (a local or
   hosted model service). To add an installed agent CLI by hand, open
   **Engines** and choose **Add engine**. Startup
   can register supported native CLIs and their default Agents; check their
   readiness before starting work. The
   [Connections guide](docs/guides/connections.md#add-an-engine) lists the
   engines Station knows by name and how startup adopts them.
2. Type a request on Home and choose **Start**. Chats retain their history.
3. Open a local project and choose **New Task** when you need a tracked
   deliverable or workflow. Follow the Task's execution and inspect the
   evidence its workflow records.

To continue from a phone, open the Station name at the top of the computer's
window and choose **Connect a device**, then follow
[Connect your phone](docs/user/getting-started.md#connect-your-phone) to pair it
with a code. **Nearby Stations** is an optional local-network path when the
computer's discovery setting is enabled.

If something is not ready, Station keeps the setup action visible. Run
`station doctor` for a local diagnosis.

## Status and limits

Station is in active development. Install the Nightly with one command, use a
Nightly desktop build, or run from source. The first Stable release is in
preparation; no Stable release is published yet.

Working with agents:

- **Works today:** you direct your own agents and continue from another device.
  A new chat in a Project starts with the Project's goal and instructions, and
  work on a Task with its decisions and open questions. A finished Task offers
  the decisions recorded in it as lessons, and you choose which ones the Project
  keeps. The Project needs a knowledge store for that.
- **As a preview, off by default:** a [personal agent chat](docs/user/houston.md)
  that tells you when your work needs you and can hand out work for you, and an
  agent that teammates can ask in a shared Task.
- **Not yet:** one lead of your own across all your Projects, and offering your
  own agents to others. Today teammates can only ask agents of whoever runs the
  Station. The
  [constitution](docs/strategy/constitution.md#who-directs-which-agent) says
  where this is going.

### Start alone. Bring someone in at the decision.

Work privately with your coding agent. When you need a second opinion,
publish a Task and invite a teammate to the Project. They can read the
brief and discuss the rollout window with you right beside the work.
You can keep working on your other Tasks without publishing them.

### Current sharing limits

Sharing is optional. On a Station with [sharing set up](docs/guides/deployment-authentication.md#invite-and-manage-people-from-a-project),
a Task invitation opens that Task and grants a **Project role** on acceptance.
Check the audience before you send the link. The role covers other published
Tasks, Project Room messages and files shared in those rooms.

- **Read** — your teammate signs in, accepts the invitation and gets their
  browser approved. New browsers start read-only.
- **Reply** — give them the Commenter role and enable **Participate in shared
  Projects** for their browser. They can then choose **Check access**.
- **Ask an agent** — on a personal Station, a Contributor with a participating
  browser can use the [Shared Task agents preview](docs/guides/agent-configuration.md#inspect-shared-task-models)
  to ask a local model about the Brief. The model has no tools or private Task history.
- **Review together** — with [Task review](docs/guides/agent-configuration.md#comment-on-a-shared-answer)
  enabled too, quote a passage, discuss it and choose which comments to send
  back. The discussion links to the revision. A Project admin can accept
  one exact answer per conversation. **Copy decision link** lets a teammate
  with access return to that version. Guests cannot edit the Brief.

Use [device pairing](docs/user/getting-started.md#connect-your-phone) to
continue your own work on another device.

Plugins reports incomplete update checks and keeps the updates it found. See the
[plugin guide](docs/guides/plugins.md) for installation, recovery and inspection.

Plugins can also provide team-specific work surfaces. See [integrating Station](docs/guides/integrating-station.md)
for supported extension contracts and deployment boundaries.

## For developers

| Area | Start here |
| --- | --- |
| Plugins and the SDK | [Build your first plugin](docs/guides/build-your-first-plugin.md), [plugin guide](docs/guides/plugins.md), [SDK reference](docs/reference/sdk.md), [runnable examples](examples/README.md) |
| CLI | [CLI reference](docs/reference/cli.md) for target and credential setup; `npx @kontourai/station-cli@latest --help` shows the published client's help |
| HTTP API and contracts | [API reference](docs/reference/api.md), [endpoint authorities](docs/reference/endpoints.md), [contracts](docs/reference/contracts.md) |
| Integrating Station | [Integrating Station into your company or project](docs/guides/integrating-station.md) |
| Architecture | [System overview and reading path](docs/architecture.md), [module interfaces and evidence](docs/architecture/module-map.md), [domain map](CONTEXT-MAP.md), [design records](docs/design/README.md) |
| Operating | [Deployment](docs/guides/deployment.md), [computer relationships](docs/guides/machine-relationships.md), [config reference](docs/reference/config.md) |
| Releases | [Release rings](docs/guides/release-rings.md), [Nightly](docs/guides/nightly.md), [channel ports](docs/guides/release-channel-ports.md) |

Published packages:
[`@kontourai/station-sdk`](https://www.npmjs.com/package/@kontourai/station-sdk) (plugin SDK),
[`@kontourai/station-cli`](https://www.npmjs.com/package/@kontourai/station-cli) (client),
[`@kontourai/station-contracts`](https://www.npmjs.com/package/@kontourai/station-contracts) and
[`@kontourai/station-shared`](https://www.npmjs.com/package/@kontourai/station-shared) (server, connection, and orchestration contracts plus shared helpers).

Station is built on Kontour's published primitives — Surface, Flow, Veritas,
Survey, and Flow Agents — through the same packages and contracts available to
any consumer. Learn more at [kontourai.io](https://kontourai.io).

## Documentation

The rendered [documentation site](https://kontourai.github.io/station/docs/)
publishes the end-user guides. The [documentation map](docs/README.md) routes
users, operators, plugin authors, contributors, and maintainers to everything
else in the repository.

For a guided overview-to-code path, use [Learn Station](docs/learn/README.md).
Its local interactive atlas connects concepts, module interfaces, canonical
documents, implementation, and evidence; Station Docs MCP draws from the same
manual and architecture sources.

## Contributing and support

- [Contributing](CONTRIBUTING.md) — issue-first, safe-direct, and
  discuss-first paths, source setup, and the pull-request contract.
- [Support](https://kontourai.io/support/) — setup and usage questions.
- [Security policy](SECURITY.md) — report vulnerabilities privately.

## Data and privacy

Networked features have their own settings and destinations: Providers,
Engines, remote computers, notification services, authentication providers, and
telemetry exporters can exchange data outside the local home. Some configured
features make startup or background requests; desktop builds also contact
their release feed. Read the repository's [data-flow inventory and review limits](docs/privacy-policy.md)
alongside the [public privacy policy](https://kontourai.io/privacy/station/).
Generated store declarations are not proof that every data flow has been assessed.

## License

Station is available under the [Apache License 2.0](LICENSE).
