/**
 * `station --help`, `station <verb> --help`, and the action vocabulary the
 * error paths quote back.
 *
 * One table drives three surfaces that used to drift apart: the top-level
 * summary, per-command help (which did not exist — `station agents --help`
 * printed `Error: Missing action for agents`), and the "you typed something
 * that isn't an action" messages. Keeping the valid actions in a single place
 * is what lets an unknown action name its siblings instead of dumping the
 * whole manual.
 *
 * The full prose reference stays in `docs/reference/cli.md`; this is the
 * in-terminal short form.
 */

import {
  AUTOMATION_OPERATOR_OPERATIONS,
  AUTOMATION_OPERATOR_SURFACE,
} from '@kontourai/station-contracts/automation';
import { REVIEW_EVIDENCE_OPERATOR_OPERATIONS } from '@kontourai/station-contracts/review-evidence';
import { SCHEDULER_OPERATOR_OPERATIONS } from '@kontourai/station-contracts/scheduler';
import { resolveStationRuntimeContext } from '@kontourai/station-shared/runtime-path-resolver';
import { PEOPLE_USAGE } from './commands/environment-people.js';
import { terminalApprovalDecisions } from './commands/operate/keys.js';
import {
  bundledAvailabilityNote,
  isBundledDistribution,
} from './distribution-info.js';
import { ENVIRONMENT_ACCESS_ACTIONS } from './environment-access-actions.js';

interface VerbSpec {
  /** One line in the top-level summary. */
  summary: string;
  /** Usage line(s) for per-command help. Defaults to `station <verb> <action>`. */
  usage?: string[];
  /** Valid actions, used by help and by unknown-action suggestions. */
  actions?: string[];
  /** Extra lines (flags, notes) appended to per-command help. */
  detail?: string[];
  /** Command talks to a running Station, so the target flags apply. */
  targets?: boolean;
  /** Group heading in the top-level summary. */
  group: Group;
}

type Group =
  | 'Lifecycle'
  | 'Stations'
  | 'Configuration'
  | 'Plugins'
  | 'Core Workspace'
  | 'Setup';

const runtimeHelp = (() => {
  const context = resolveStationRuntimeContext();
  const channelHome =
    context.channel === 'dev'
      ? '<STATION_ROOT>/instances/dev/<worktree-id>'
      : `<STATION_ROOT>/instances/${context.channel}`;
  return {
    channelHome,
    loopbackApiBase: `http://127.0.0.1:${context.serverPort}`,
    serverPort: context.serverPort,
    uiPort: context.uiPort,
  };
})();

const TARGET_FLAGS = [
  'Target flags (any command that talks to a running Station):',
  '  --station=<name>        Target a Station saved on this device',
  '  --api-base=<url>        Target one Station directly for bootstrap/diagnostics',
  '  --credential=<token>    Authenticate (or set STATION_API_CREDENTIAL)',
  '  --verbose               Print the resolved Station and endpoint to stderr',
  '',
  'Resolution order: --api-base, --station, STATION_TARGET, the deliberate',
  `project Station selection, the default Station, the active local Station, then ${runtimeHelp.loopbackApiBase}.`,
  'Requests give up after 30s; override',
  'with STATION_REQUEST_TIMEOUT_MS=<ms> (0 disables the deadline).',
];

const VERBS: Record<string, VerbSpec> = {
  start: {
    group: 'Lifecycle',
    summary: 'Start the application (auto-builds if needed)',
    usage: ['station start [options]'],
    detail: [
      'Options:',
      '  --clean               Wipe and rebuild before starting',
      '  --force               Skip confirmation prompt (use with --clean)',
      '  --allow-default-home-clean',
      '                        Explicitly allow deleting the selected channel default home',
      '  --build               Force rebuild before starting',
      '  --safe-mode           Start the shell with plugin browser code disabled',
      '  --watch               Development mode: server restarts on source edits, UI is the Vite',
      '                        dev server (hot reload) proxying to it. Loopback only; use a',
      '                        distinct home and ports (see docs/guides/development.md)',
      `  --home=<dir>          Runtime home (default: STATION_HOME or ${runtimeHelp.channelHome})`,
      '  --base=<dir>          Same as --home, under its original name',
      '  --temp-home           Create and use a throwaway home under the temp dir',
      '  --instance=<name>     Stable instance name for targeted stop/restart',
      `  --port=<n>            Server port (resolved default: ${runtimeHelp.serverPort})`,
      `  --ui-port=<n>         UI port (resolved default: ${runtimeHelp.uiPort})`,
      '  --consent-port=<n>    Consent listener port (default: server port + 3)',
      '  --host=<address>      Bind server and UI to an IPv4/IPv6 address',
      '  --log[=<path>]        Redirect server output to a log file',
    ],
  },
  dev: {
    group: 'Lifecycle',
    summary: 'Launch a per-worktree dev instance on stable, uncommon ports',
    usage: ['station dev [options]'],
    detail: [
      'Runs the same start path as `station start`, but derives a',
      'DETERMINISTIC, per-worktree server/UI port pair and an isolated home so',
      'a bleeding-edge dev instance never collides with the reserved dogfood',
      'release channels and a shared URL stays valid across restarts. Binds 0.0.0.0',
      'by default so a phone or LAN/tailnet client can reach the stable URL.',
      '',
      'Options:',
      '  --port-offset=<n>     Force an exact port offset (0-500)',
      '  --host=<address>      Bind address (default: 0.0.0.0)',
      '  --build               Force rebuild before starting',
      '  --watch               Hot-reload mode (see `station start --watch`); loopback only',
      "  --clean               Wipe this dev instance's isolated home first",
      '  --force               Skip cleanup prompt / force restart',
      '  --dry-run             Print the resolved ports/home and exit',
      '',
      'Ports: server 39141-39640, ui 40141-40640 (deliberately uncommon:',
      'clear of the reserved dogfood and common dev ports, below the OS',
      'ephemeral range). Home: <STATION_ROOT>/instances/dev/<worktree-id>',
      '(external to the worktree, so it survives a worktree cleanup).',
      '',
      'Env overrides (precedence high to low):',
      '  STATION_PORT_OFFSET   Exact numeric offset (wins over everything)',
      '  STATION_DEV_INSTANCE  Seed: numeric = exact offset, else hashed; also',
      '                        names the instance/home',
      '  (else) the worktree path is hashed to a stable offset',
    ],
  },
  build: {
    group: 'Lifecycle',
    summary: 'Build application artifacts without stopping or starting',
    usage: ['station build [options]'],
    detail: [
      'Options:',
      '  --instance=<name>     Build for a stable named instance',
      '  --home=<dir>          Station home used to resolve the instance',
      '  --base=<dir>          Same as --home, under its original name',
      '  --port=<n>            Server port used to resolve the instance',
      '  --ui-port=<n>         UI port used to resolve the instance',
    ],
  },
  stop: {
    group: 'Lifecycle',
    summary: 'Stop a running application instance',
    usage: ['station stop [options]'],
    detail: [
      'Options:',
      '  --instance=<name>     Stop a named instance',
      '  --home=<dir>          Stop the instance using a specific home',
      '  --base=<dir>          Same as --home, under its original name',
      '  --port=<n>            Match by server port',
      '  --ui-port=<n>         Match by UI port',
    ],
  },
  restart: {
    group: 'Lifecycle',
    summary: 'Restart a running instance in place, through its supervisor',
    usage: ['station restart [options]'],
    detail: [
      'Hands the instance to a new core server generation. Connections wait',
      "in the supervisor's listeners during the swap instead of being refused;",
      'a generation that fails to come up is rolled back to the one that was',
      'serving. Runs the build the instance was started from, so a',
      '`station build` followed by `station restart` serves the new build.',
      'An instance started without the supervisor (STATION_DIRECT_LAUNCH=1, or by an',
      'earlier CLI) is refused; restart it with `station start --force`.',
      '',
      'Options:',
      '  --instance=<name>     Restart a named instance',
      '  --home=<dir>          Restart the instance using a specific home',
      '  --base=<dir>          Same as --home, under its original name',
      '  --port=<n>            Match by server port',
      '  --ui-port=<n>         Match by UI port',
    ],
  },
  supervisor: {
    group: 'Lifecycle',
    summary: "Show a running instance's process supervisor",
    actions: ['status'],
    usage: ['station supervisor status [options]'],
    detail: [
      'Prints what the supervisor reports: its state, the serving core',
      'generation, the listeners it holds, and recent restart failures.',
      '',
      'Options:',
      '  --json                Print the supervisor status as JSON',
      '  --instance=<name>     Target a named instance',
      '  --home=<dir>          Target the instance using a specific home',
      '  --base=<dir>          Same as --home, under its original name',
      '  --port=<n>            Match by server port',
      '  --ui-port=<n>         Match by UI port',
    ],
  },
  fresh: {
    group: 'Lifecycle',
    summary: 'Remove the selected home + shared build output',
    usage: ['station fresh [options]'],
    detail: [
      'Options:',
      '  --force               Skip confirmation prompt',
      '  --allow-default-home-clean',
      '                        Explicitly allow deleting the selected channel default home',
      `  --home=<dir>          Runtime home to clean (default: STATION_HOME or ${runtimeHelp.channelHome})`,
      '  --base=<dir>          Same as --home, under its original name',
      '  --temp-home           Create and clean a throwaway home under the temp dir',
      '  --instance=<name>     Stable instance name for targeted cleanup',
      '  --port=<n>            Server port used for instance targeting',
      '  --ui-port=<n>         UI port used for instance targeting',
    ],
  },
  cloud: {
    group: 'Lifecycle',
    summary: 'Prepare cloud environments and copy encrypted Git workspaces',
    actions: [
      'preview',
      'verify-target',
      'template',
      'keygen',
      'pack-workspace',
      'inspect-workspace',
      'unpack-workspace',
      'verify-workspace',
      'import-project',
    ],
    usage: [
      'station cloud preview --home=<path> --provider=<aws-ec2|gcp-compute> --region=<region> --instance-type=<type> [--json]',
      'station cloud verify-target --station=<enrolled-target> [--json]',
      'station cloud template --provider=aws-ec2 --region=<region> --instance-type=<type> --image=<digest-pinned-image> --output=<new-file>',
      'station cloud keygen --output=<new-key-file>',
      'station cloud pack-workspace --workspace=<checkout-root> --key-file=<key> --output=<new-package> --source-paused',
      'station cloud inspect-workspace --archive=<package> --key-file=<key>',
      'station cloud unpack-workspace --archive=<package> --key-file=<key> --destination=<new-directory>',
      'station cloud verify-workspace --archive=<package> --key-file=<key> --workspace=<restored-checkout> --workspace-paused',
      'station cloud import-project --archive=<package> --key-file=<key> --destination=<new-directory> --target-workspace=<server-path> --name=<name> --slug=<slug> --station=<enrolled-target>',
    ],
    detail: [
      'Read-only metadata preview. Does not export credentials or move running work.',
      'GCP preview supports e2-micro, e2-small, and e2-medium; template generation is currently AWS-only.',
      'Whole-setup transfer and resume remain unavailable. Workspace packages copy data only.',
      'Packages include reachable Git history and non-ignored working files, which may contain secrets.',
      'unpack-workspace creates a fresh workspace without registration. import-project also creates and reads back a fresh target Project.',
      'Neither operation enrolls credentials or executes code. Failed registration retains the import for explicit reconciliation.',
    ],
  },
  home: {
    group: 'Lifecycle',
    summary:
      'Inspect recovery, verify, back up, restore, or archive a Station home',
    usage: [
      'station home recovery-plan --base=<existing-home> [--json]',
      'station home verify [--json] [options]',
      'station home backup [--output=<directory>] [options]',
      'station home restore --from=<directory> --confirm [options]',
      'station home reset --confirm [options]',
    ],
    actions: ['recovery-plan', 'verify', 'backup', 'restore', 'reset'],
    detail: [
      '`recovery-plan` reports bounded selected-field observations only. It',
      'requires an explicit --base or --home, writes nothing and opens no',
      'credential/app-home, database, history or plugin payloads. It neither',
      'migrates nor authorizes migration. Exit 2 means partial/refused inspection;',
      'exit 0 does not prove recoverability or owner exclusion. Unknown payloads',
      'remain unverified. No --temp-home, --confirm or mutation flags are accepted.',
      '`verify` runs an integrity check over the SQLite stores this home',
      'owns and reports each one. It opens them read-only, so it is safe to',
      'run while Station is up. Exit 1 means a store is corrupt; exit 2 means',
      'a store could not be read, which is not the same claim.',
      '`backup` creates a content-hashed, schema-bound offline snapshot.',
      '`restore` validates every file and atomically swaps the selected home,',
      'retaining the previous home beside it for recovery.',
      '',
      'The gate that fails a home with `STATION_HOME_RESET_REQUIRED` is',
      'intentionally strict: an old, marker-less, or wrong-version home is',
      'never absorbed. `station home reset` is the supported bridge --',
      'it renames (never deletes) the existing home aside with a',
      'timestamp, so a fresh one is scaffolded on next start. Copies kept after',
      'a failed update move with it.',
      '',
      'Options:',
      '  --output=<directory>  Backup destination (backup only)',
      '  --from=<directory>    Validated backup source (restore only)',
      '  --confirm              Required: archive the home (data is kept,',
      '                         never deleted)',
      '  --if-incompatible      No-op instead of archiving when the home',
      '                         already satisfies the current schema gate',
      `  --home=<dir>           Runtime home to act on (default: STATION_HOME or ${runtimeHelp.channelHome})`,
      '  --base=<dir>           Same as --home, under its original name',
      '  --instance=<name>      Stable instance name used for instance',
      '                         targeting and the running-instance refusal',
      '  --port=<n>             Server port used for instance targeting',
      '  --ui-port=<n>          UI port used for instance targeting',
      '  --json                 Print the result as JSON',
      '',
      'Every action except `verify` refuses while a Station instance for the',
      'target home is running -- stop it first with `station stop`.',
    ],
  },
  upgrade: {
    group: 'Lifecycle',
    summary: 'Pull latest + rebuild (keeps plugins)',
    usage: ['station upgrade'],
    detail: [
      'Refuses while an installed Station service supervises this Station:',
      'stop it with `station service stop`, upgrade, then `station service start`.',
      '',
      'Options:',
      "  --ignore-service-state  Proceed when an installed service's running",
      '                          state cannot be determined (never when it is',
      '                          reported running)',
    ],
  },
  service: {
    group: 'Lifecycle',
    summary: 'Install and manage Station as a user service',
    actions: [
      'install',
      'start',
      'status',
      'stop',
      'uninstall',
      'run',
      'recover',
    ],
    detail: [
      'In a terminal, run station service with no action to manage the local server, connect devices or check for updates.',
      '',
      'run is the foreground supervisor: it runs the server and UI in the',
      'current process and never returns. It is what the installed systemd',
      'unit, launchd plist, and container image invoke, and it is the way to',
      'supervise Station on a host with no service manager (a container, or',
      'any Linux without a systemd user session). Use install/start for a',
      'durable OS-registered service; use `station start` to launch detached.',
      '',
      'recover settles an update that failed and whose earlier data was not',
      'put back. On its own it shows both copies, with dates and sizes, and',
      'changes nothing. The copy you do not choose is kept.',
      '',
      'Options:',
      '  --json                status, recover: print machine-readable output',
      '  --use=<earlier|current>  recover: which data to use',
      '  --remove-kept=<id>    recover: show the copies kept for one update, and',
      '                        delete them with --confirm',
      `  --home=<dir>          Runtime home for the service (default: STATION_HOME or ${runtimeHelp.channelHome})`,
      '  --base=<dir>          Same as --home, under its original name',
      '  --instance=<name>     Stable service instance name',
      `  --port=<n>            Server port (resolved default: ${runtimeHelp.serverPort})`,
      `  --ui-port=<n>         UI port (resolved default: ${runtimeHelp.uiPort})`,
      '  --host=<address>      Bind server and UI (default: 127.0.0.1)',
    ],
  },
  stations: {
    group: 'Stations',
    summary: 'Manage Stations saved on this device and pick a default',
    usage: [
      'station stations list',
      'station stations show <name>',
      'station stations add <name> <endpoint> [--pair [--read-only]] [--default] [--force]',
      'station stations edit <name> <endpoint> [--pair] [--default] [--force]',
      'station stations pair <name> [--force]',
      'station stations use <name>',
      'station stations forget <name>',
      'station stations project show|use <name>|clear',
      'station stations export',
    ],
    actions: [
      'list',
      'show',
      'add',
      'edit',
      'pair',
      'use',
      'forget',
      'project',
      'export',
    ],
    detail: [
      'A bare `station stations` lists the Stations saved on this device.',
      'Saved Station metadata references credentials retained only in the OS credential store.',
      '',
      ...TARGET_FLAGS,
    ],
  },
  open: {
    group: 'Stations',
    summary: 'Open an authorized browser session for a running local Station',
    usage: [
      'station open [--home=<directory>] [--instance=<name>] [--dev-ui-port=<port>] [--manage] [--print]',
    ],
    detail: [
      'Uses the selected local Station home and one-time browser authorization. Never starts or stops a backend.',
      '--manage opens the Station page for pairing, access and server updates.',
      '--dev-ui-port signs in through an already running IPv4 loopback dev UI after validating its proxy target and exact allowed origin.',
      '--print prints the one-time sign-in link instead of launching a browser, for a browser this command cannot open (a simulator, another profile).',
      'Each link is single use, and a new one replaces any earlier unspent link, including the one `station start` printed.',
    ],
  },
  target: {
    group: 'Stations',
    summary: 'Show the exact Station and endpoint a command will use',
    usage: ['station target [--station=<name>|--api-base=<url>]'],
    detail: [
      'Reports the Station, endpoint, Environment identity, credential state,',
      'reachability, and local-service state when the endpoint is local.',
      'It never starts a Station or substitutes another target.',
    ],
  },
  triage: {
    group: 'Stations',
    summary: 'Troubleshoot with an agent or collect diagnostics',
    usage: [
      'station triage [--context-only] [--headless] [--agent=codex|claude] [--problem=<text>] [--search-issues] [--station=<name>|--api-base=<url>] [--credential=<token>]',
      'station triage draft-report < report.json',
    ],
    detail: [
      'Creates owner-only portable artifacts below <STATION_ROOT>/cache/triage.',
      '--context-only skips agent probing and launch, but retains read-only',
      'source-doctor and authenticated remote diagnostics.',
      'When stdin and stdout are a terminal, starts Codex or Claude as an',
      'interactive troubleshooting conversation with its normal approval',
      'prompts. --headless, or input or output that is not a terminal, runs',
      'the one-shot diagnosis in hardened Codex read-only mode or Claude safe',
      'plan mode and saves diagnosis.md and issue-draft.md.',
      '--problem adds a bounded redacted symptom. --search-issues explicitly',
      'authorizes sending it to the fixed read-only Station issue search.',
      'When both agents are available, a TTY asks; a non-interactive shell',
      'requires --agent=codex or --agent=claude.',
      'The packaged client uses remote diagnostics; station doctor reports target, access and service state.',
      'Triage itself never repairs, changes Station state, patches source, or posts to GitHub;',
      'an interactive agent acts only through its own approval prompts.',
      'draft-report reads {"title","fields"} JSON on stdin and prints the',
      'redacted report, its prefilled issue-form URL and any overflow fields.',
    ],
  },
  setup: {
    group: 'Stations',
    summary:
      'Set up a local, existing, or hosted Station; import existing setup',
    usage: [
      'station setup local [--name=kontour] [service flags]',
      'station setup existing <name> <endpoint> [--pair] [--device-name=<name>]',
      'station setup hosted [--name=station.kontourai.io] [--device-name=<name>]',
      'station setup import detect|preview|review-targets|apply|receipt|rollback [options]',
    ],
    actions: ['local', 'existing', 'hosted', 'import'],
    detail: [
      'Setup is the deliberate boundary that selects a default Station.',
      'Local setup installs a durable per-user service from a Station checkout.',
      'Hosted setup pairs with https://station.kontourai.io through the same OS-keyring path.',
      'Existing setup pairs only when --pair is supplied.',
      'Import is content-free: detect supported sources, preview reviewed metadata, then apply explicit item choices.',
      '  station setup import detect [target flags]',
      '  station setup import preview <source-id> [target flags]',
      '  station setup import review-targets <preview-id> --data={"items":[...]} [target flags]',
      '  station setup import apply <preview-id> --data={"witnessId":"..."} [target flags]',
      '  station setup import receipt|rollback <receipt-id> [target flags]',
    ],
  },
  environment: {
    group: 'Stations',
    summary: 'Manage environment identity, credentials, and SSH hosts',
    usage: [
      'station environment show',
      'station environment credential show|rotate [--force]',
      'station environment reset [--force]',
      'station environment offer [--scope=<scope,…>] [--require-approval|--my-device|--bind-person] [--browser-url=<web-origin>] [--tailscale] [--tailscale-serve-port=<port>]',
      ...ENVIRONMENT_ACCESS_ACTIONS.map(({ usage }) => usage),
      'station environment operator passkeys [list] [--json] [--api-base=<loopback-url>|--station=<name>]',
      'station environment operator passkeys approve <code> [--device=<id-prefix>] [--api-base=<loopback-url>|--station=<name>]',
      'station environment operator passkeys deny <code> [--api-base=<loopback-url>|--station=<name>]',
      'station environment operator passkeys revoke <passkey-id> [--api-base=<loopback-url>|--station=<name>]',
      ...PEOPLE_USAGE,
      'station environment hosts',
      'station environment list',
      'station environment show <id>',
      'station environment add --ssh=<host> --project=<remote-path> [--remote-port=<n>]',
      'station environment connect|stop|remove <id>',
      'station environment peers list',
      'station environment peers add --environment-id=<id> --api-base=<peer-url> --credential=<token> --scope=<space-delimited-scope> [--label=<name>]',
      'station environment peers remove <environment-id>',
    ],
    actions: [
      'show',
      'credential',
      'reset',
      'offer',
      'access',
      'hosts',
      'list',
      'add',
      'connect',
      'stop',
      'remove',
      // #765 D3: `peers` was implemented and documented (docs/reference/
      // cli.md, environment.ts's own USAGE) but hidden from this table, so
      // `station environment --help` denied the verb the Computers page tells
      // users to run. `offer` above had the same usage-but-not-actions gap.
      'peers',
      // Who can connect and their access tokens, for an owner without the app.
      'people',
    ],
    detail: [
      'Approving asks for the six-digit number the device shows. Scripts pass --number with --force.',
    ],
  },
  'media-tools': {
    summary: 'Inspect or download pinned local media and speech tools',
    usage: [
      'station media-tools status [--json]',
      'station media-tools download --yes [--json]',
    ],
    actions: ['status', 'download'],
    targets: true,
    group: 'Configuration',
    detail: [
      'Operator only. Downloads require explicit --yes. Status reads show byte progress and failures.',
    ],
  },
  policy: {
    summary:
      'Check a managed policy file, show the installed policy and whether the running server loaded it, or write deployment templates',
    usage: [
      'station policy check <file> [--json]',
      'station policy show [--json]',
      'station policy templates <dir> [--policy <file>]',
    ],
    actions: ['check', 'show', 'templates'],
    targets: true,
    group: 'Configuration',
    detail: [
      'check is offline: it runs the same validation as server startup, exits 1 with each problem, or prints what the policy does.',
      'show reads the installed system policy and its fingerprint, compares it with what the running server loaded, and says when a restart is needed. Only a target on this machine is compared. It exits 1 when the installed policy is invalid.',
      'templates writes macos/station.mobileconfig, windows/station.admx and windows/en-US/station.adml under <dir>. With --policy, the profile carries that policy after the same validation as check.',
      'See docs/guides/managed-policy.md.',
    ],
  },
  telemetry: {
    summary:
      'Read or change per-publisher telemetry tiers; manage telemetry producer tokens',
    usage: [
      'station telemetry status',
      'station telemetry confirm [--tier lite|off]',
      'station telemetry set <kontour|operator> <off|daily|full>',
      'station telemetry set publisher:<id> <off|lite|full>',
      'station telemetry producers create <name> [--allow-remote] [--expires-in-days=<n>] [--token-file=<path>]',
      'station telemetry producers list',
      'station telemetry producers revoke <name>',
    ],
    actions: ['status', 'confirm', 'set', 'producers'],
    targets: true,
    group: 'Configuration',
    detail: [
      'daily is the daily report to kontour or operator; the saved value and --json say lite.',
      'Plugin Lite contains plugin-chosen counts and can encode identifiers.',
      'DO_NOT_TRACK forces Off. Full requires the current disclosure acknowledgement.',
      'A producer token is accepted only on POST /v1/agent-events, /v1/traces and /v1/logs.',
      'It works from this machine only unless created with --allow-remote. The secret is shown once.',
    ],
  },
  config: {
    group: 'Configuration',
    summary: 'Read and write Station configuration values',
    usage: [
      'station config              Show all config values',
      'station config get <key>    Show one value',
      'station config set <key> <value> [--offline]',
    ],
    actions: ['get', 'set'],
    detail: [
      'Set a value to the literal string "null" to unset it. Keys are the',
      'top-level fields of <STATION_HOME>/config/app.json.',
      '',
      "`config set` writes through Station's live PUT /config/app route by",
      'default (station#175), so a running Station never diverges from disk;',
      '--offline writes config/app.json directly instead (still validated).',
      'Unreachable without --offline is an error naming both options.',
    ],
  },
  export: {
    group: 'Configuration',
    summary: 'Export Station configuration for another tool',
    usage: [
      'station export --format=<agents-md|claude-desktop> [--output=<path>] [--include-secrets]  (--include-secrets writes ordinary legacy credentials as plaintext; binding refs never export)',
    ],
    detail: [
      'Options:',
      '  --format=<format>     Required. agents-md or claude-desktop',
      '  --output=<path>       Write to a file instead of stdout',
    ],
  },
  import: {
    group: 'Configuration',
    summary: 'Import a previously exported configuration file',
    usage: [
      'station import <file>  (requiredEnvNames is an untrusted informational hint; Station fails closed when a configured stored credential reference is missing during hydration)',
      'station import --status  (show local progress and the expected receipt path)',
      'station import <file> --resume=<operation-id>  (acknowledge retry or recover a completed receipt)',
    ],
  },
  plugin: {
    group: 'Plugins',
    summary: 'Install, inspect, scaffold, build, and preview plugins',
    usage: [
      'station plugin install <source> [--skip=<components>] [--yes] [--reinstall]',
      'station plugin preview <source>',
      'station plugin list|build',
      'station plugin recovery-backups',
      'station plugin remove|info|update <name>',
      'station plugin recover <name> [--yes]',
      'station plugin init [name]',
      'station plugin create [name] [--template=<pane|full|provider>]',
      'station plugin dev [--port=<n>] [flags]',
      'station plugin review <plugin> [--binding=<json>] [--manifest | --check-host [--compare=private|room]]',
      'station plugin share <plugin> --parts=all|order,... [--binding=<json>] [--name=<copy>] [--version=<version>] [--base=<plugin> --upstream=<plugin> --take=<parts>] [--out=<new-directory> --confirm=<digest>]',
      'station plugin restore-review <plugin> [--replace=<previous-plugin>] [--confirm=<digest>]',
      'station plugin experience inspect <library> --entries=<skill,...>',
      'station plugin experience review <plugin> --library=<path> --entries=<skill,...> [--receipt=<json>]',
    ],
    actions: [
      'install',
      'preview',
      'list',
      'recovery-backups',
      'remove',
      'info',
      'recover',
      'update',
      'registry',
      'init',
      'create',
      'build',
      'dev',
      'review',
      'share',
      'restore-review',
      'experience',
    ],
    detail: [
      'Install, preview, list, update, and remove use the configured running',
      'Station server so every lifecycle mutation shares registry authority.',
      'Local sources require a Station on the same filesystem; use git URLs',
      'for remote Stations.',
      '',
      'install previews the source first and prints what installing it would',
      'require — permissions, dependency ids, and the parts that run in',
      "Station's own page — then asks. The approval travels with the install",
      'and the server refuses to write anything without it. A non-interactive',
      'run must approve what it saw with --yes.',
      '',
      'Options:',
      '  --skip=<components>   install: skip components (comma-separated)',
      '  --yes                 install: approve the printed disclosure without',
      '                        prompting (required when stdin is not a TTY)',
      '  --template=<name>     create: pane, full, or provider (layout = pane)',
      '  --port=<n>            dev: preview server port (default: 4200).',
      '                        A bare positional port still works.',
      '  --no-mcp              dev: disable MCP tool connections',
      '  --tools-dir=<path>    dev: tool configs directory',
      '',
      'The dev server binds 127.0.0.1 only; use SSH local port forwarding for',
      'remote development.',
      '',
      'review checks a local no-code package and previews binding changes.',
      'Only --check-host reads the selected Station. Nothing is installed or started.',
      '',
      'share and restore-review require Portable setup bundles on the local Station.',
      'Choose all or order with optional view, routine, setup, coordinator, reviewer',
      'and skill:<name>. Check every outgoing string before repeating with --confirm.',
      'restore-review installs inactive. To replace an installation, supply its',
      'previous directory with --replace and keep the original source path.',
      '',
      'experience inspect emits bounded local sources, literal dependency edges,',
      'gaps and an agent authoring prompt as JSON. review without --receipt emits',
      'the current source/package digests; with a receipt it checks author approval,',
      'source spans and evaluation transcript bytes. This grants no runtime authority.',
    ],
  },
  registry: {
    group: 'Plugins',
    summary: 'Browse and install from the plugin/catalog registry',
    usage: [
      'station registry [url]',
      'station registry install <id> [--yes]',
      'station registry <agents|skills|integrations|plugins> <action>',
    ],
    actions: ['install', 'agents', 'skills', 'integrations', 'plugins'],
    detail: [
      'install previews the plugin, prints what it requires and contributes,',
      'and installs only after you approve it (--yes approves without a prompt).',
      '',
      'Catalog actions: list, installed, install <id>, remove|uninstall|delete <id>.',
      '',
      ...TARGET_FLAGS,
    ],
  },
  agents: {
    group: 'Core Workspace',
    summary:
      'List/get/create/update/delete agents (get shows delegation denials)',
    targets: true,
    actions: [
      'list',
      'get',
      'create',
      'update',
      'delete',
      'chat',
      'conversations',
      'messages',
      'workflows',
    ],
    detail: [
      'station agents get|update|delete <slug>',
      'station agents chat <slug> <message>',
      'station agents conversations <slug>',
      'station agents messages <slug> <conversation-id>',
      'station agents workflows <list|get|create|update|delete> <slug> [id]',
      '',
      '`agents get` includes the built-in delegated-child denial catalog and',
      'any denials configured for that Agent, as separate groups.',
      '',
      'create/update read JSON from --data=<json>, --file=<path>, or stdin.',
      'Set tools.stationInstructions to false to turn off Station guidance for an Agent.',
    ],
  },
  chat: {
    group: 'Core Workspace',
    summary: 'Chat with an agent',
    targets: true,
    usage: ['station chat <agent> <message...> [--on=<environment>]'],
    detail: [
      'Options:',
      '  --on=<environment>   Run on a saved Environment (default: current)',
      '  --session=<id>        Continue a Conversation (--conversation alias)',
      '  --client-turn-id=<id> Reuse an operation key for a deliberate retry',
      '  cwd                    New chats use the current process directory',
      '  --cwd=<path>          Explicit directory for a new chat',
      '  --project=<slug>      Project context at the current process directory',
      '                        (use --cwd or --project, not both)',
      '  --model=<id>          Select a model for this session/turn',
      '  --title=<text>        Reserved; rejected until canonical execution supports it',
      '  --approval-mode=<v>   ask|auto|never|connection-default (Engine connections only)',
      '  --effort=<v>          Reasoning effort, e.g. low|medium|high (engine-specific)',
      '  --thinking=<bool>     true|false — enable adaptive thinking (engine-specific)',
      '  --model-option=k=v   Escape hatch: any modelOptions key not covered above',
      '                        (repeatable; named flags above win on key collision)',
      '  --on-request=<v>      wait|fail (default wait) — see below',
      '  --json                Emit machine-readable output instead of a stream',
      '',
      '--approval-mode/--effort/--thinking/--model-option only apply when the',
      'selected Agent supports them. The target Environment resolves the Agent,',
      'engine, and model; connections and engines are not execution selectors.',
      'The server rejects this engine-options bag for a Station-engine Agent. An option key',
      "the target engine doesn't read is rejected with an explicit error naming",
      'the option and target, never silently dropped. Changed options apply from',
      'the next turn when resuming a session with --session=<id>.',
      '',
      'Use --model-option=key=value. A bare or spaced flag is a usage error.',
      'New local chats default to the invocation directory. For other targets,',
      'omit workspace flags to use the target default. --project uses the',
      'configured Project directory. Continuations reject --cwd and --project.',
      'Chat acceptance has the SDK request deadline. Its separate observation',
      'stream has no overall turn deadline.',
      'Each new user turn gets a UUID unless --client-turn-id is supplied.',
      'Keys must be nonblank and at most 200 characters; valid bytes are preserved.',
      '--json returns clientTurnId and conversationId for prepared chat operations,',
      'including their success, pending-request and failure results.',
      'New chats derive their conversation from the key; an explicit --session',
      'or --conversation remains authoritative. Reuse a key only for a retry',
      'of the same operation, with the same input and target. Inspect uncertain',
      'outcomes first; the CLI never resends automatically. Use --json or choose',
      'the key before sending to retain a handle if the response is lost.',
      '',
      'If the agent opens a pending request (approval/permission/confirmation/',
      'input) mid-turn, a notice naming it and the exact station approvals',
      'respond command prints to stderr instead of the CLI hanging silently.',
      '--on-request=wait (default) keeps waiting for the request to be resolved',
      'out-of-band; --on-request=fail exits 4 instead, leaving the session alive',
      'and resumable (never torn down just because a request is open). --json',
      'reports lastObservedRequest and lifecycleState when observed. It includes',
      'pendingRequest with a respond command when Station confirms the exact',
      'request is still open and answerable.',
    ],
  },
  sessions: {
    group: 'Core Workspace',
    summary:
      'List/read/inspect/interrupt sessions; wait on, digest, read and search them',
    targets: true,
    usage: [
      'station sessions list|read|interrupt <agent> [sessionId]',
      'station sessions inspect <agent> <sessionId> <eventId> [--json]',
      'station sessions wait <sessionId> [--until=turn-settled|idle] [--after-cursor=<n>] [--timeout=<s>] [--json]',
      'station sessions digest <sessionId> [--turn-limit=<n>] [--cursor=<c>] [--json]',
      'station sessions transcript <sessionId> [--around=<messageId>|--cursor=<c>|--from=start|end] [--limit=<n>] [--json]',
      'station sessions search <query...> [--continuation=<c>] [--json]',
    ],
    actions: [
      'list',
      'read',
      'inspect',
      'interrupt',
      'wait',
      'digest',
      'transcript',
      'search',
    ],
    detail: [
      'inspect resolves the exact owner-authorized terminal tool result; protected failures stay generic and 503 responses are retryable.',
      '  --turn=<id>           interrupt: target a specific turn',
      '',
      'wait, digest, transcript and search read your own Sessions by id, as you',
      '(the saved credential), never as an agent. wait and digest need the',
      'Session reads from the station CLI Feature Preview (Settings → Advanced →',
      'Feature previews).',
      '',
      'wait only observes: the Session keeps running whatever happens here.',
      '  --until=turn-settled  (default) a turn ends after --after-cursor, or the',
      '                        turn running now; nothing running reads as idle',
      '  --until=idle          no turn is running',
      '  --timeout=<s>         wait budget, 1-86400 seconds (default 3600)',
      'Exit codes: 0 completed or idle; 3 the turn ended without completing,',
      'including a turn a Station restart interrupted; 5 the wait budget ran out;',
      '6 superseded by a newer Session (wait on currentSessionId) or',
      'unclassifiable; 2 observation lost (or the Station stayed unreachable',
      'for 60 s); 130 Ctrl-C.',
    ],
  },
  activity: {
    group: 'Core Workspace',
    summary: 'List your Sessions by recent activity, optionally in one Project',
    targets: true,
    usage: [
      'station activity [--project=<slug>] [--active-within=<minutes>] [--limit=<n>] [--cursor=<c>] [--json]',
    ],
    detail: [
      'Every Session you may read, newest activity first: status, whether a',
      'turn is running, worktree and branch, and active work claims.',
      '--project narrows to one Project you may view; --active-within keeps',
      'Sessions running a turn or active in that many minutes.',
      'Needs the Session reads from the station CLI Feature Preview.',
    ],
  },
  milestones: {
    group: 'Core Workspace',
    summary:
      'Follow turns that ended and chats that need you, across your chats',
    targets: true,
    usage: [
      'station milestones --project=<slug> [--after=<cursor>] [--limit=<n>] [--json]',
      'station milestones --project=<slug> --follow [--interval=<seconds>] [--after=<cursor>] [--json]',
    ],
    detail: [
      'One line per milestone in one Project’s chats of your own: a turn',
      'finished, was stopped or failed, or a chat needs a person. A Stop is',
      'one line. Ids and times only; station sessions digest says what',
      'happened. Only the Station’s operator reads it; any other credential',
      'is refused.',
      '  --project=<slug>     the Project to read (required)',
      '  --after=<cursor>     continue from the cursor an earlier run printed;',
      '                       without it a read starts from now',
      '  --limit=<n>          at most n lines, 1 to 100 (default 50)',
      '  --follow             ask again after --interval, printing what is found',
      '  --interval=<seconds> pause between reads when caught up (1 to 3600, default 5)',
      'It is a read you repeat: Station answers at once and holds nothing',
      'open. It covers the events still in Station’s live record: a chat',
      'archived before you read it is not in it, and a chat attached from',
      'outside Station is not in it yet. --follow ends with Ctrl-C',
      '(exit 130), or with one line and a non-zero exit when Station refuses,',
      'a read takes over 30 seconds, an answer is not a page, or this Station',
      'has no such route; it asks again only after a network failure, 408,',
      '429 or a server error (not one that says who may read).',
      'Needs the Milestone feed Feature Preview (Settings → Advanced →',
      'Feature previews); with it off, or on a hosted Station, there is no',
      'such route.',
    ],
  },
  board: {
    group: 'Core Workspace',
    summary: 'Read or arrange widgets on a Session or Task Board',
    targets: true,
    usage: [
      'station board read <session|task> <id> [--project=<slug>]',
      'station board pin <session|task> <id> <name> [--project=<slug>] [--data=<block-json>|--file=<path>] [--tab=<id>] [--tab-title=<title>] [--size=<sm|md|lg|full>] [--after=<name>]',
      'station board unpin <session|task> <id> <name> [--project=<slug>]',
      'station board move <session|task> <id> <name> [--project=<slug>] [--tab=<id>] [--after=<name>]',
    ],
    actions: ['read', 'pin', 'unpin', 'move'],
    detail: [
      'Task references require --project. Session references use the Session ID alone.',
      'Pin also reads block JSON from stdin. Data claims require source references.',
      '--after places a widget after another widget by its stable name.',
    ],
  },
  boards: {
    group: 'Core Workspace',
    summary: 'Read your saved Personal Boards',
    targets: true,
    usage: ['station boards list', 'station boards get <slug>'],
    actions: ['list', 'get'],
  },
  conversation: {
    group: 'Core Workspace',
    summary:
      'Search, delete, export, fork, settle (mark done) or reopen conversations',
    targets: true,
    usage: [
      'station conversation delete <agent> <conversationId> --confirm',
      'station conversation search <phrase> [--project=<slug>] [--agent=<slug>] [--limit=<n>]',
      'station conversation export <agent> <conversationId>',
      'station conversation fork <agent> <conversationId> [--json]',
      'station conversation settle <conversationId> [--json]',
      'station conversation reopen <conversationId> [--json]',
    ],
    actions: ['delete', 'export', 'fork', 'settle', 'reopen', 'search'],
    detail: [
      'export:',
      '  --format=<fmt>        thread (default), anthropic-messages, openai-chat, gemini, markdown',
      '  --output=<path>       write to a file instead of stdout',
      'fork (a new conversation from the history up to a completed turn;',
      'the source is unchanged):',
      '  --target-agent=<slug> Agent for the fork (default: the source Agent)',
      "  --project=<slug>      Project for the fork (default: the source's)",
      '  --turn=<id>           branch at this completed assistant turn (default: latest)',
      '  --idempotency-key=<k> retrying with the same key returns the same fork',
      'Exit codes (fork): 0 forked, 1 usage error, 2 Station unreachable,',
      '3 refused (not found, not a completed turn, target not available).',
      "settle / reopen (the inbox's Mark done and Reopen, in your own Open",
      'and Settled inbox; needs that Feature Preview). Your next message, a',
      'question, a failure or a stop reopens it on its own. A conversation',
      'waiting on your answer or approval is not settled: answer it',
      '(station approvals list, then respond) or stop it first. Exit codes:',
      '0 done, 1 usage error, 2 Station unreachable, 3 refused (preview off,',
      'not found, or waiting on you).',
    ],
  },
  claims: {
    group: 'Core Workspace',
    summary: 'List the work claims in the Sessions you can read',
    targets: true,
    usage: ['station claims list [--json]'],
    actions: ['list'],
    detail: [
      'A claim is what a Session says it is working on (a work item, paths, a',
      "note), made with Station Control's claim_work. It is information, not a",
      'lock. list shows the active claims (unreleased, unexpired, Session not',
      'ended) of the Sessions you can read, as the Station UI shows them.',
      'A claimant is always a Session today, so there is no claim, release',
      'or supersede verb for a person yet.',
      'Exit codes: 0 success, 1 usage error, 2 Station unreachable, 3 refused',
      '(including a Station too old to answer work claims).',
    ],
  },
  approvals: {
    group: 'Core Workspace',
    summary: 'List/respond to orchestration approval requests',
    targets: true,
    actions: ['list', 'respond'],
    detail: [
      'station approvals list [--agent=<slug>] [--thread=<id>] [--watch] [--json]',
      'station approvals respond <thread-id> <request-id> <decision>',
      'Without --agent, list covers every session on the Station.',
    ],
  },
  security: {
    group: 'Core Workspace',
    summary: 'Inspect live security posture and verify the audit log',
    targets: true,
    actions: ['posture', 'verify', 'audit'],
    detail: [
      'station security posture [--json]',
      'station security verify [--json]',
      'station security audit [--limit=<n>] [--json]',
      'Enable Security posture and audit in Settings → Advanced → Feature previews.',
      'Operator-only reads of confinement preflight, approval guardian state,',
      'unattended grants, and the HMAC-chained security audit log.',
    ],
  },
  operate: {
    group: 'Core Workspace',
    summary: 'Terminal operator view for a hosted run',
    targets: true,
    usage: ['station operate [--session=<id>]'],
    detail: [
      'Requires an interactive terminal. For scripting use sessions/approvals/chat.',
    ],
  },
  group: {
    group: 'Core Workspace',
    summary: 'Create, inspect, and supervise personal Station Session groups',
    targets: true,
    usage: [
      'station group session-create --file=<group.json> [--json]',
      'station group session-list [--after=<group>] [--include-context-sync] [--json]',
      'station group session-get <group> [--include-context-sync] [--json]',
      'station group session-run|session-cancel <group> [--json]',
      'station group session-sync <group> --file=<sync.json> [--json]',
    ],
    actions: [
      'session-create',
      'session-list',
      'session-get',
      'session-run',
      'session-cancel',
      'session-sync',
    ],
    detail: [
      'Requires the Session groups preview on a personal Station.',
      'session-create records the plan. session-run and session-sync can spend provider credits.',
      'Ctrl-C requests interruption. It does not establish provider termination.',
      'Commands print terminal-safe JSON. Use session-get to inspect retained state.',
    ],
  },
  delegate: {
    group: 'Core Workspace',
    summary: 'Delegate tasks or continue conversations',
    targets: true,
    usage: [
      'station delegate --agent=<slug> [--on=<environment>] [options] <prompt|--data=<text>|--file=<path>|stdin>',
      'station delegate --session=<conversation-id> <message> [--on=<environment>] [options]',
      'station delegate attempt <attempt-id> [--station=<receiver>] [--json]',
      'station delegate status <task-id> [--on=<environment>]',
      'station delegate events <task-id> [--after=<cursor>] [--on=<environment>]',
      'station delegate continue <legacy-id> <message> [--on=<environment>] [--model=<id>] (deprecated compatibility alias)',
      'station delegate respond <task-id> <request-id> <decision> [--on=<environment>]',
      'station delegate interrupt <task-id> [--on=<environment>]',
      'station delegate wait <task-id> [--on=<environment>] [--timeout=<seconds>] [--interval=<seconds>]',
      'station delegate targets [--on=<environment>] [--project=<slug>|--project-path=<path>]',
      'station delegate list [--on=<environment>] [--limit=<1-100>]',
    ],
    actions: [
      'attempt',
      'status',
      'events',
      'continue',
      'respond',
      'interrupt',
      'targets',
      'wait',
      'list',
    ],
    detail: [
      'Options (create):',
      '  --agent=<slug>        Delegate to an Agent',
      '  --client-turn-id=<id> Reuse the same key and input for a deliberate retry',
      '  --on=<environment>    Run on a saved Environment (default: current)',
      '  --model=<id>          Select a model for this task',
      '  --project=<slug>      Bind to a project (or --project-path=<path>)',
      '  --cwd=<path>          Bind to an explicit directory instead of a project',
      '                        (no registered project required; use --project/',
      '                        --project-path or --cwd, not both)',
      '  --portable-project=<id> --resource=<id> --source-commit=<full-oid>',
      '  --attempt-id=<id>     All four opt into version-matched preparation;',
      '                        use instead of --project/--project-path/--cwd.',
      '                        Checks the receiver checkout; no transfer or setup,',
      '                        and no protection against changes during execution.',
      '  --parent-task=<id>    Create a child task of an existing one',
      '  --attach=<path>       Attach a file as bytes (repeatable; new current-host tasks)',
      '  --approval-mode=<v>   ask|auto|never|connection-default (create + continue,',
      '                        Claude and Codex accept it; an ACP Agent accepts it',
      '                        when Station answers its approvals; others refuse it)',
      '  --effort=<v>          Reasoning effort, e.g. low|medium|high (create + continue,',
      '                        engine-specific)',
      '  --thinking=<bool>     true|false — enable adaptive thinking (create + continue,',
      '                        engine-specific)',
      '  --model-option=k=v   Escape hatch: any modelOptions key not covered above',
      '                        (repeatable; named flags above win on key collision)',
      '  --on-request=<v>      wait|fail (default wait, create + continue) — see below',
      '',
      'attempt reads the executing receiver directly, with the same live',
      'delegation peer credential that owns the claim. --on is unsupported.',
      'Ordinary operator/device credentials do not grant attempt lookup.',
      'Lookup success means the observation succeeded, not the work completed.',
      'Never resend based on none/preparing/unresolved or a lost reply.',
      '',
      'list shows your delegated tasks on one Environment (the current one, or',
      "--on): the same inventory as Station Control's list_delegated_tasks.",
      '--limit bounds it (default 50, at most 100); a longer inventory says so.',
      '',
      '--after=<cursor> (events) is the opaque nextCursor a previous page',
      'returned (station-task-events:v1:<n>), never a raw sequence number.',
      '',
      'wait (#2264) polls status until an honest outcome or the wait budget',
      'expires. OBSERVATION ONLY: a deadline, Ctrl-C, or a polling failure',
      'never dispatches, interrupts, restarts, or answers anything — waiting',
      'never stops the delegated task. --timeout=<seconds> bounds the whole',
      'wait (default 3600, max 86400); --interval=<seconds> spaces the polls',
      '(default 5, max 3600); each status read is bounded by the remaining',
      'budget. --timeout=0 or a malformed value is a usage error. Under',
      '--json, exactly one envelope is printed: ok is true only when the',
      'task completed; data.outcome distinguishes completed, failed,',
      'needs-action, wait-timeout (deadline, last observed active),',
      'observation-lost (not a task failure), unknown, and interrupted,',
      'alongside the observed conversationId/currentSessionId.',
      '',
      `decision (respond) is one of: ${terminalApprovalDecisions()
        .map(({ decision }) => decision)
        .join(', ')}.`,
      '',
      "An option key the target engine doesn't support (including a Station agent",
      'target) is rejected with an explicit error naming the option and target,',
      'never silently dropped. --cwd is create-only; continue reuses the cwd bound',
      'at creation.',
      '',
      'create/continue dispatch is fire-and-forget (no live wait), so',
      '--on-request=fail makes one follow-up status check right after dispatch:',
      'if a request is pending, it prints the request and the matching',
      'approvals/delegate respond command and exits 4 instead of the',
      'ordinary success output; --on-request=wait (default) skips that check.',
      'status/events always surface a pendingRequest with its respond command',
      'when one is open, regardless of --on-request.',
      '--session accepts a Conversation created by chat or delegation; it',
      'does not create a Task. Task supervision verbs remain task-bound.',
      'Unavailable post-dispatch observation is a warning, never a retry.',
      '',
      'Exit codes (delegate only): 0 success, 1 usage error, 2 transport',
      'failure (Station unreachable/timed out; also wait observation lost —',
      'not a task failure), 3 delegation rejection (bad target, not ready,',
      'or a deps-unavailable response — including an unsupported modelOptions',
      'key), 4 --on-request=fail found a request already pending right after',
      'dispatch, or wait observed needs_input/review_pending/blocked/a',
      'pendingRequest (session/task left alive). wait additionally: 5 wait',
      'deadline expired with the task last observed active (not a failure),',
      '6 task status unknown/unclassifiable, 130 interrupted by Ctrl-C',
      '(task unaffected).',
    ],
  },
  projects: {
    group: 'Core Workspace',
    summary: 'CRUD projects and project layouts',
    targets: true,
    actions: [
      'list',
      'get',
      'create',
      'update',
      'delete',
      'layouts',
      'identity',
      'prepare-identity',
      'execution-root',
      'attach',
    ],
    detail: [
      'station projects identity <slug> [--station=<source>] > project-identity.json',
      'station projects prepare-identity <slug> [--station=<source>]',
      'station projects execution-root <slug> (--repo-id=<resource-id> --path=<relative-path>|--clear) [--station=<target>]',
      'station projects attach <local-slug> --identity-file=<file> --name=<name> --station=<destination> [--target-workspace=<destination-path>]',
      'identity reads an existing portable snapshot; prepare-identity explicitly creates a missing identity. Neither exports local paths or grants.',
      'execution-root selects or clears a repo-relative execution directory under an exact identity guard. It does not bind a checkout or grant compute.',
      'attach requires an explicit destination (--station or --api-base). Omit --target-workspace for a Project with no local checkout; the destination validates any supplied path.',

      'station projects layouts <available|list|get|create|update|delete|from-plugin> ...',
    ],
  },
  tasks: {
    group: 'Core Workspace',
    summary:
      'List, get, create, set status (mark done), attach exact answers, inputs, or tool results, support them, and keep immutable task outputs',
    targets: true,
    usage: [
      'station tasks list|get|create [options]',
      'station tasks set-status <taskId> <status>',
      'station tasks attach-turn <taskId> --session=<sessionId> --turn=<turnId>',
      'station tasks show-turn <taskId>',
      'station tasks attach-input <taskId> --session=<sessionId> --event=<eventId>',
      'station tasks show-inputs <taskId> [--json]',
      'station tasks attach-result <taskId> --session=<sessionId> --event=<eventId>',
      'station tasks show-results <taskId> [--json]',
      'station tasks show-support <taskId>',
      'station tasks basis <taskId> [--answer-reference=<referenceId>] [--format=summary|json] [--json]',
      'station tasks list-support-bundles <taskId> --reference=<referenceId>',
      'station tasks list-support-claims <taskId> --reference=<referenceId> --bundle=<bundleId>',
      'station tasks attach-support <taskId> --reference=<referenceId> --bundle=<bundleId> --claim=<claimId>',
      'station tasks replace-support <taskId> --reference=<referenceId> --bundle=<bundleId> --claim=<claimId> --revision=<revision>',
      'station tasks remove-support <taskId> --reference=<referenceId> --revision=<revision>',
      'station tasks list-outputs <taskId>',
      'station tasks get-output <taskId> <outputId>',
      'station tasks keep-output <taskId> --path=<relativePath> --title=<title> --operation=<operationId> [--media=<mediaType>]',
      'station tasks download-output <taskId> <outputId> --out=<absolute destination>',
      'station tasks delete-output <taskId> <outputId>',
    ],
    actions: [
      'list',
      'get',
      'create',
      'set-status',
      'attach-turn',
      'show-turn',
      'attach-input',
      'show-inputs',
      'attach-result',
      'show-results',
      'basis',
      'show-support',
      'list-support-bundles',
      'list-support-claims',
      'attach-support',
      'replace-support',
      'remove-support',
      'list-outputs',
      'get-output',
      'keep-output',
      'download-output',
      'delete-output',
    ],
    detail: [
      'create accepts --json=<json> as well as --data/--file/stdin.',
      "set-status changes a Task's status, as the Tasks board's status button does: `station tasks set-status <taskId> done` marks it done. Statuses: todo, ready, triage, in_progress, blocked, review, verification, done, canceled. Station refuses a move the Task cannot make: only a Task that is in_progress, review or verification can become done (cancel one that never started), and a Task that is done or canceled never moves again.",
      'attach-turn stores only the exact Session/turn identity; Station reauthorizes the completed assistant answer before attaching it.',
      "show-turn reopens the Task's authorized exact answer projections, including supported execution provenance when present.",
      'attach-input stores only the exact Session/event identity; Station reauthorizes the authored input before attaching it.',
      "show-inputs reopens the Task's authorized authored-input projections. Protected input failures stay generic; 503 responses are retryable.",
      'attach-result stores only the exact Session/tool-result event identity; Station reauthorizes the terminal result before attaching it.',
      "show-results reopens the Task's authorized safe tool-result projections. Protected result failures stay generic; 503 responses are retryable.",
      'show-support reopens authorized answer cards and their bounded support standing.',
      'attach-support is idempotent; replace-support is explicit compare-and-swap and requires the observed --revision.',
      'Support bundle and claim selectors are opaque authorized IDs; protected answers and support choices report generic not-found.',
      'download-output requires an explicit absolute destination and refuses symlink or existing paths.',
    ],
  },
  skills: {
    group: 'Core Workspace',
    summary: 'List/get/create/update/delete/install skills',
    targets: true,
    actions: ['list', 'get', 'create', 'update', 'delete', 'install'],
  },
  connections: {
    group: 'Core Workspace',
    summary: 'Manage model/runtime connections and credential recovery',
    targets: true,
    usage: [
      'station connections list|models|runtimes|get|create|update|delete|test [options]',
      'station connections recovery <connection-id>',
      'station connections profiles <connection-id>',
      'station connections profile-upsert <connection-id> --data={"ref":"...","label":"..."}',
      'station connections profile-env <connection-id> <profile-ref> --data={"env":{"NAME":"value"}}',
      'station connections profile-delete|profile-enroll|profile-unenroll <connection-id> <profile-ref>',
      'station connections recovery-policy <connection-id> --automatic=<true|false>',
      'station connections profile-import <connection-id> <profile-ref> [--include-credentials]',
      'station connections profile-apply <connection-id> <profile-ref> --confirm [--timeout-ms=<ms>]',
    ],
    actions: [
      'list',
      'models',
      'runtimes',
      'get',
      'create',
      'update',
      'delete',
      'test',
      'recovery',
      'profiles',
      'profile-upsert',
      'profile-env',
      'profile-delete',
      'profile-enroll',
      'profile-unenroll',
      'recovery-policy',
      'profile-import',
      'profile-apply',
    ],
    detail: [
      'Credential recovery is manual-first. `recovery` prints the safe application',
      'projection without local labels; `profiles` is the management view and may',
      'show local labels. Automatic recovery remains off until explicitly enabled',
      'with `recovery-policy` and profiles are explicitly enrolled.',
      '',
      'profile-env replaces a profile\'s non-secret env overlay ({"env":{}} clears it).',
      'Credential-shaped names and values are refused (heuristic); set such a name to "" to mask it.',
      'Automatic recovery only switches between profiles with the same overlay.',
      '',
      'profile-import excludes credentials by default. Pass --include-credentials',
      'only when you explicitly intend to provision them into the selected credential profile.',
      'profile-apply requires --confirm because it runs a provider-backed check and',
      'only reports adoption after that check succeeds.',
    ],
  },
  flow: {
    group: 'Core Workspace',
    summary: 'Drive project Flow runs',
    targets: true,
    usage: ['station flow <action> <project> [run-id] [options]'],
    actions: [
      'definitions',
      'runs',
      'start',
      'get',
      'attach-command',
      'evaluate',
      'report',
    ],
    detail: [
      'attach-command runs a gate command server-side and has no client',
      'deadline; its own --timeout-ms=<ms> bounds it.',
    ],
  },
  tools: {
    group: 'Core Workspace',
    summary: 'Manage tool servers (MCP integrations)',
    targets: true,
    actions: ['list', 'get', 'create', 'update', 'delete', 'reconnect'],
  },
  'mcp-clients': {
    group: 'Core Workspace',
    summary: 'Connect an external client to Station tools',
    targets: true,
    actions: ['authorize', 'create', 'revoke', 'serve'],
    detail: [
      'serve --station=<paired-profile> [--access=read-only|control] [--include=<profile>:read-only|control] runs a stdio server for up to eight paired HTTPS or loopback Stations. Enable Station in other apps under Settings → Advanced → Feature previews. Defaults to read-only.',
      'authorize explicitly uses the existing owner-home local grant for the selected installed profile; it prints no credential and starts no service.',
      'create requires --session=<id> --tools=<comma-separated names> --ttl-seconds=<60..3600> --output=<absolute new path>.',
      'Uses a file-proven local operator profile; remote, browser and internal-process credentials cannot issue leases.',
      'The private output contains the scoped bearer; stdout contains metadata only. Restart, Session revocation, expiry or explicit revoke invalidates it.',
      'revoke <lease-id> revokes only that external-client lease. Creation has no automatic retry and does not start an engine.',
      'Initial private-file creation supports POSIX hosts; it does not claim Windows ACL qualification.',
    ],
  },
  'secret-bindings': {
    group: 'Core Workspace',
    summary: 'Manage operator-owned MCP secret bindings',
    targets: true,
    actions: [
      'list',
      'get',
      'create',
      'replace',
      'revoke',
      'bind',
      'unbind',
      'migrate-stored-env',
    ],
    detail: [
      'A binding says where to find a secret. Station never takes, stores or prints the secret itself.',
      'Send the fields as --data=<json>, --file=<path> or piped stdin. "expectedRevision" is the "revision" that `get` prints.',
      `create: --data='{"id":"demo-token","name":"Demo token","authRef":{"env":"DEMO_TOKEN"}}'`,
      `  authRef is {"env":"VARIABLE_NAME"}, {"keychain":{"service":"…","account":"…"}} or {"op":"op://vault/item/field"}.`,
      `replace <binding-id>: --data='{"name":"…","authRef":{…},"expectedRevision":1}'`,
      `revoke <binding-id>: --data='{"expectedRevision":1}' (can't be undone)`,
      `bind or unbind <binding-id>: --data='{"integrationId":"github","envName":"GITHUB_TOKEN","expectedRevision":1}'`,
      `migrate-stored-env <integration-id>: --data='{"executionReview":"…","bindings":{"GITHUB_TOKEN":{"bindingId":"demo-token","expectedRevision":1}}}'`,
      '  "executionReview" comes from `station integrations get <integration-id>`.',
    ],
  },
  notifications: {
    group: 'Core Workspace',
    summary: 'Manage inbox and approval notifications',
    targets: true,
    actions: [
      'list',
      'create',
      'delete',
      'dismiss',
      'clear',
      'providers',
      'action',
      'snooze',
    ],
  },
  monitoring: {
    group: 'Core Workspace',
    summary: 'Query monitoring stats, metrics, and events',
    targets: true,
    actions: ['stats', 'metrics', 'events'],
    detail: [
      'A bare `events` follows the live stream and runs until interrupted;',
      'pass --start/--end/--user-id for a bounded query instead.',
    ],
  },
  'setup-bundle': {
    group: 'Core Workspace',
    summary: 'Export, preview, and import portable Station setup',
    targets: true,
    actions: ['export', 'preview', 'import'],
    detail: [
      'station setup-bundle export <file.station-setup.json> --name=<name>',
      '  Select records with --projects, --agents, --skills, and --schedules (comma-separated).',
      'station setup-bundle preview <file.station-setup.json> [--conflict-policy=skip|overwrite]',
      'station setup-bundle import <file.station-setup.json> [--conflict-policy=skip|overwrite]',
      '  Use --expected-plan-digest=<digest> to require the plan returned by preview.',
      '  Use --take-back to bring back a deleted Project with the Tasks and chats it left.',
      'Enable Portable setup bundles in Settings → Advanced → Feature previews.',
    ],
  },
  schedule: {
    group: 'Core Workspace',
    summary: 'Manage scheduled jobs and scheduler status',
    targets: true,
    actions: [
      'list',
      'jobs',
      ...SCHEDULER_OPERATOR_OPERATIONS.filter(
        (operation) => operation !== 'list',
      ),
    ],
    detail: [
      'station schedule preview <cron> [count] [--timezone=<iana>]',
      '',
      'preview evaluates the expression in --timezone; omitted means UTC,',
      'which is how the scheduler treats a schedule with no zone. A local',
      'weekday rule has no correct fixed-UTC spelling, so pass the zone the',
      'expression is written in or the instants will not be the ones it fires',
      'at.',
    ],
  },
  automation: {
    group: 'Core Workspace',
    summary: 'Manage Automation sources, rules and episodes; read deliveries',
    targets: true,
    actions: AUTOMATION_OPERATOR_OPERATIONS.map(
      (operation) => AUTOMATION_OPERATOR_SURFACE[operation].cli,
    ),
    detail: [
      'station automation deliveries [--limit=<1-200>]',
      'station automation episodes [--limit=<1-200>]',
      'station automation retry-episode <rule-id> <episode-id>',
      'station automation answer-step <run-id> <wait-id> <choice-id>',
      'station automation sources',
      'station automation source-create --data=<json>|--file=<path>',
      'station automation source-enable <source-id> [--expected-fingerprint=<sha256>]',
      'station automation source-disable <source-id>',
      'station automation source-delete <source-id>',
      'station automation stream-reset <source-id> <issue|pull_request>',
      'station automation rules',
      'station automation rule-create --data=<json>|--file=<path>',
      'station automation rule-update <rule-id> --data=<json>|--file=<path>',
      'station automation enable <rule-id> [--expected-fingerprint=<sha256>]',
      'station automation disable <rule-id>',
      'station automation delete <rule-id>',
      '',
      'Deliveries are bounded projections: outcome, reason, rule and episode',
      'ids. A delivery held by a limit reads suppressed with its reason.',
      'Changes need the operator in person (never an agent session). This',
      'surface creates and edits dispatch-task rules only; isolated repair',
      'rules keep their own surface. Sources are created disabled and rules',
      'in observe mode. enable/source-enable/rule-update read the current',
      'configuration fingerprint unless you pin one. retry-episode gives an',
      'exhausted episode exactly one more attempt under the current rule.',
      'answer-step records your choice at a waiting run’s question; the Task',
      'shows the run id, the question’s wait id and the choices (Automation',
      'steps preview). An answer naming an earlier question is refused.',
      'stream-reset starts a stopped new issue or pull request stream again',
      'from now: items opened while it was stopped never start runs (GitHub',
      'new issue and pull request triggers preview).',
    ],
  },
  runs: {
    group: 'Core Workspace',
    summary: 'Read global run history through the neutral runs API',
    targets: true,
    actions: ['list', 'read', 'output'],
    detail: [
      'station runs list',
      'station runs read <run-id>',
      'station runs output --data=<RunOutputRef json>',
      '',
      'output takes a { source, providerId, runId, artifactId, kind } body via',
      '--data=<json>, --file=<path>, or stdin — the fields come from a run',
      "record's own outputs entries.",
    ],
  },
  review: {
    group: 'Core Workspace',
    summary: 'Run and inspect independent review evidence',
    targets: true,
    actions: [...REVIEW_EVIDENCE_OPERATOR_OPERATIONS],
    detail: [
      'station review run <project> --file=<request.json>',
      'station review status <project> <request-id>',
      'station review list <project>',
      'station review read <project> <receipt-id>',
      '',
      'Reviewer findings are evidence input, never a merge or gate verdict.',
    ],
  },
  walkthrough: {
    group: 'Core Workspace',
    summary: 'Import and read Project Walkthrough recordings',
    targets: true,
    actions: ['import', 'list', 'show'],
    detail: [
      'station walkthrough import <file> --project <slug>',
      'station walkthrough list --project <slug> [--cursor=<id>]',
      'station walkthrough show <id> --project <slug>',
      '',
      'Import follows a long-running operation and prints its Walkthrough id.',
      'Missing tools report downloads and station media-tools download --yes.',
      'Recordings remain on the host; imports require Project drive authority.',
    ],
  },
  knowledge: {
    group: 'Core Workspace',
    summary: 'Query and rebuild the knowledge index',
    targets: true,
    actions: [
      'snapshot',
      'reindex',
      'migrate',
      'status',
      'search',
      'namespaces',
      'docs',
      'documents',
    ],
    detail: [
      'Options:',
      '  --root=<id>           reindex: rebuild only this root (omit for all)',
      '                        search: scope to this root (repeatable; omit for all)',
      '  --top-k=<n>           search: maximum number of results',
      '  --json                search: print the raw results array as JSON',
      '  --project=<slug>      migrate: migrate only this project (omit for all)',
      '',
      'snapshot <source> <reference> [--out=<new-directory>]',
      '  Defaults to a new folder in your home. Avoid shared directories.',
      '  Save one local copy for Scoped recall. Connect the folder separately.',
      '  Sources: github, notion, drive, confluence, linear, qdrant, mcp, json.',
      '  See Settings → Your knowledge → Connect folder for setup.',
      '',
      'search <query> prints current records with their source and excerpt.',
      'Scoped recall adds local text matches and works without a search model.',
      '',
      'reindex and migrate have no client deadline — they run as long as the',
      'corpus needs.',
    ],
  },
  auth: {
    group: 'Core Workspace',
    summary: 'Check auth status and user directory info',
    targets: true,
    actions: ['status', 'renew', 'terminal', 'users'],
  },
  branding: {
    group: 'Core Workspace',
    summary: 'Read resolved branding config',
    targets: true,
    actions: ['get'],
  },
  workload: {
    group: 'Core Workspace',
    summary: 'Show engine workload memory budgets and their enforcement',
    targets: true,
    actions: ['status'],
  },
  feedback: {
    group: 'Core Workspace',
    summary: 'Manage message ratings and learned behavior state',
    targets: true,
    actions: [
      'rate',
      'delete',
      'unrate',
      'ratings',
      'guidelines',
      'analyze',
      'clear-analysis',
      'status',
      'test',
    ],
  },
  insights: {
    group: 'Core Workspace',
    summary: 'Read aggregated product insights',
    targets: true,
    actions: ['get', 'events'],
  },
  acp: {
    group: 'Core Workspace',
    summary: 'Manage ACP status, commands, and connections',
    targets: true,
    actions: ['setup', 'status', 'commands', 'command-options', 'connections'],
    usage: [
      'station acp setup',
      'station acp connections list',
      'station acp connections reconnect <id>',
      'station acp connections create --id=<id> --command=<cmd> [--args=<arg>]... [--name=<name>] [--cwd=<path>]',
      'station acp connections create --data=<json>',
      'station acp connections delete <id>',
    ],
    detail: [
      'The flag form builds the same body as --data and is validated by the',
      'same route schema; it exists so adding an engine does not require',
      'hand-writing JSON. Repeat --args once per argument — each occurrence',
      'becomes one argv entry, and no shell is involved.',
      'Passing create flags together with --data or --file is an error',
      'rather than a silent precedence rule. Piped stdin is not read when',
      'create flags are present.',
    ],
  },
  voice: {
    group: 'Core Workspace',
    summary: 'Manage voice session status and lifecycle',
    targets: true,
    actions: ['status', 'agent', 'create-session', 'delete-session'],
  },
  storage: {
    group: 'Lifecycle',
    summary: 'Report Station database sizes and growth as JSON',
    usage: ['station storage'],
    targets: true,
    detail: [
      'Requires operator access and the Database storage report preview.',
    ],
  },
  doctor: {
    group: 'Setup',
    summary: 'Check prerequisites and runtime readiness',
    usage: [
      'station doctor [--json] [--station=<name> | --api-base=<url>] [--credential=<value>]',
      'station doctor --migrate-playbooks [--dry-run] [--json]',
    ],
    detail: [
      'Also asks the selected Station whether a confined start would have a',
      'mechanism and a credential (warn rows; "Not checked" when no running',
      'Station answers or this CLI holds no credential for it).',
      '--migrate-playbooks folds a legacy prompts.json store from an older',
      'home into skills. It never deletes: the old store is archived as',
      'prompts.migrated-<timestamp>/. Add --dry-run to see the whole',
      'report — renames, agent bindings, dropped ids — without writing.',
      'Migrating agent.prompts into agent.skills ACTIVATES bindings that',
      'were previously inert; see',
      'docs/adr/0016-merge-playbooks-into-skills-behind-a-boot-flag.md.',
      "Available through the repo's ./station launcher only.",
    ],
  },
  checkpoints: {
    group: 'Setup',
    summary: 'Inspect and reclaim workspace-checkpoint disk usage',
    actions: ['status', 'prune', 'history', 'retention', 'restore'],
    usage: [
      'station checkpoints status [--json]',
      'station checkpoints prune --thread=<threadId> [--gc]',
      'station checkpoints prune --all [--gc]',
      'station checkpoints history --thread=<threadId> [--json]',
      'station checkpoints retention --thread=<threadId> [--json]',
      'station checkpoints restore --thread=<threadId> --turn=<turnId> [--phase=baseline|settle] [--station=<name>|--api-base=<url>] [--json]',
      'station checkpoints restore --thread=<threadId> --turn=<turnId> --confirm --preview-id=<id> --expected-current-tree-sha=<sha> [--station=<name>|--api-base=<url>] [--json]',
    ],
    detail: [
      'Workspace checkpoints (the workspaceCheckpoints setting) snapshot a',
      "project's working directory into hidden git refs at turn boundaries.",
      'git gc cannot reclaim them for gc.reflogExpire days (default 90), so',
      'this command reports per-thread disk usage across checkpointed',
      'repositories and prunes them. prune --gc also runs the git gc that',
      'actually frees the space.',
      'Restore uses the selected Station and its credential. Run without',
      '--confirm to review the paths. Confirm separately using the preview ID',
      'and current-tree hash from the same Station, thread and turn.',
    ],
  },
  link: {
    group: 'Setup',
    summary: "Add 'station' to PATH (~/.local/bin)",
    usage: ['station link'],
    detail: [
      'Not the same as the launcher flag `./station --link`, which npm-links',
      'the SDK and CLI packages for plugin development.',
    ],
  },
  shortcut: {
    group: 'Setup',
    summary: 'Create a macOS app in ~/Applications',
    usage: ['station shortcut'],
  },
  version: {
    group: 'Setup',
    summary: 'Print the CLI version and build provenance',
    usage: ['station --version'],
  },
};

const GROUP_ORDER: Group[] = [
  'Lifecycle',
  'Stations',
  'Configuration',
  'Plugins',
  'Core Workspace',
  'Setup',
];

/** Every verb the CLI dispatches, for did-you-mean suggestions. */
export function knownCommands(): string[] {
  return Object.keys(VERBS);
}

/** Valid actions for a verb, or `undefined` when it takes no action word. */
export function actionsFor(command: string): string[] | undefined {
  return VERBS[command]?.actions;
}

/** Levenshtein distance, bounded by the shorter input's length. */
function editDistance(a: string, b: string): number {
  const rows = a.length + 1;
  const cols = b.length + 1;
  let previous = Array.from({ length: cols }, (_, index) => index);
  for (let i = 1; i < rows; i++) {
    const current = [i];
    for (let j = 1; j < cols; j++) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[cols - 1];
}

/**
 * The closest candidate to `input`, or `undefined` when nothing is close
 * enough to be worth suggesting. A wrong suggestion is worse than none, so the
 * threshold scales with the input length and prefix matches win outright.
 */
export function suggest(
  input: string,
  candidates: string[],
): string | undefined {
  const needle = input.toLowerCase();
  if (needle.length === 0) return undefined;
  const prefixMatch = candidates.find((candidate) =>
    candidate.toLowerCase().startsWith(needle),
  );
  if (prefixMatch) return prefixMatch;

  const threshold = needle.length <= 4 ? 1 : needle.length <= 7 ? 2 : 3;
  let best: { candidate: string; distance: number } | undefined;
  for (const candidate of candidates) {
    const distance = editDistance(needle, candidate.toLowerCase());
    if (distance <= threshold && (!best || distance < best.distance)) {
      best = { candidate, distance };
    }
  }
  return best?.candidate;
}

/** `Did you mean 'agents'? ` — empty when nothing is close enough. */
export function didYouMean(input: string, candidates: string[]): string {
  const match = suggest(input, candidates);
  return match ? `Did you mean '${match}'? ` : '';
}

function wrapList(values: string[], indent: string, width = 72): string[] {
  const lines: string[] = [];
  let current = indent;
  values.forEach((value, index) => {
    const token = index === values.length - 1 ? value : `${value},`;
    const piece = current === indent ? token : ` ${token}`;
    if (current.length + piece.length > width && current !== indent) {
      lines.push(current);
      current = `${indent}${token}`;
      return;
    }
    current += piece;
  });
  if (current !== indent) lines.push(current);
  return lines;
}

/** Per-command help, or `undefined` for a verb we do not document. */
export function commandHelpText(command: string): string | undefined {
  const spec = VERBS[command];
  if (!spec) return undefined;

  const lines: string[] = [];
  lines.push(`station ${command} — ${spec.summary}`);
  lines.push('');
  lines.push('Usage:');
  for (const usage of spec.usage ?? [`station ${command} <action> [options]`]) {
    lines.push(`  ${usage}`);
  }
  if (spec.actions && spec.actions.length > 0) {
    lines.push('');
    lines.push('Actions:');
    lines.push(...wrapList(spec.actions, '  '));
  }
  if (spec.detail && spec.detail.length > 0) {
    lines.push('');
    lines.push(...spec.detail);
  }
  if (spec.targets) {
    lines.push('');
    lines.push(...TARGET_FLAGS);
  }
  lines.push('');
  lines.push('Run `station --help` for the full command list.');
  return `${lines.join('\n')}\n`;
}

/**
 * The top-level summary: one line per command, grouped, with a pointer to the
 * per-command help. It replaced a 156-line wall that reprinted every flag of
 * every command — unreadable at exactly the moment someone is lost.
 */
export function usageText(): string {
  const lines: string[] = [];
  lines.push('');
  lines.push('Station CLI (@kontourai/station-cli)');
  lines.push('');
  lines.push('Usage:');
  lines.push('  station <command> [action] [options]');
  lines.push('');
  lines.push('  station --help          This summary');
  lines.push('  station <command> --help');
  lines.push('                         Actions and flags for one command');
  lines.push('  station --version       CLI version and build provenance');

  const width = 28;
  for (const group of GROUP_ORDER) {
    lines.push('');
    lines.push(`${group}:`);
    for (const [command, spec] of Object.entries(VERBS)) {
      if (spec.group !== group || command === 'version') continue;
      const label = spec.actions
        ? `station ${command} <action>`
        : `station ${command}`;
      lines.push(`  ${label.padEnd(width)} ${spec.summary}`);
    }
  }

  // The same distribution authority that rejects unavailable commands supplies
  // this copy, so help cannot advertise a second, drifting capability set.
  if (isBundledDistribution()) {
    lines.push('');
    lines.push(...bundledAvailabilityNote());
  }

  lines.push('');
  lines.push(
    'Commands resolve their target in this order: --api-base=<origin>,',
  );
  lines.push(
    `--station=<name>, STATION_TARGET, the deliberate project Station selection, the default Station, the active local Station, ${runtimeHelp.loopbackApiBase}.`,
  );
  lines.push('');
  return `${lines.join('\n')}\n`;
}
