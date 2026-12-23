import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
// The real (unmocked) implementation — this file's other tests mock
// '../commands/environment.js' only inside `loadCli()`'s per-test module
// registry, which does not affect this static top-level import.
import { runEnvironmentCommand } from '../commands/environment.js';
import { runStationsCommand } from '../commands/profile-command.js';
import { ENVIRONMENT_ACCESS_ACTIONS } from '../environment-access-actions.js';
import {
  actionsFor,
  commandHelpText,
  didYouMean,
  knownCommands,
  suggest,
  usageText,
} from '../help.js';

let originalStationHome: string | undefined;
let originalExitCode: typeof process.exitCode;

beforeEach(() => {
  originalStationHome = process.env.STATION_HOME;
  originalExitCode = process.exitCode;
  delete process.env.STATION_HOME;
  process.exitCode = undefined;
  vi.resetModules();
  vi.restoreAllMocks();
});

afterEach(() => {
  if (originalStationHome === undefined) delete process.env.STATION_HOME;
  else process.env.STATION_HOME = originalStationHome;
  process.exitCode = originalExitCode;
  vi.resetModules();
  vi.restoreAllMocks();
});

/**
 * The CLI dispatcher with every side-effecting command module stubbed, so a
 * help/version/unknown-input assertion can never reach a real build, HTTP
 * request, or filesystem mutation.
 */
async function loadCli() {
  vi.doMock('../commands/build.js', () => ({ build: vi.fn() }));
  vi.doMock('../commands/config.js', () => ({
    configGet: vi.fn(),
    configSet: vi.fn(),
  }));
  vi.doMock('../commands/core.js', () => ({ runCoreCommand: vi.fn() }));
  vi.doMock('../commands/environment.js', () => ({
    runEnvironmentCommand: vi.fn(),
  }));
  vi.doMock('../commands/export.js', () => ({ exportConfig: vi.fn() }));
  vi.doMock('../commands/profile-command.js', () => ({
    runStationsCommand: vi.fn(),
  }));
  vi.doMock('../commands/import.js', () => ({ importConfig: vi.fn() }));
  vi.doMock('../commands/init.js', () => ({
    createPlugin: vi.fn(),
    init: vi.fn(),
  }));
  vi.doMock('../commands/install.js', () => ({
    info: vi.fn(),
    install: vi.fn(),
    installRegistryPlugin: vi.fn(),
    list: vi.fn(),
    preview: vi.fn(),
    registry: vi.fn(),
    remove: vi.fn(),
    update: vi.fn(),
  }));
  vi.doMock('../commands/lifecycle.js', () => ({
    buildApplication: vi.fn(),
    clean: vi.fn(),
    doctor: vi.fn(),
    doctorJson: vi.fn(),
    link: vi.fn(),
    readBuildManifest: vi.fn(() => null),
    shortcut: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
    upgrade: vi.fn(),
    validateLifecyclePorts: vi.fn(),
  }));
  vi.doMock('../commands/service.js', () => ({ runServiceCommand: vi.fn() }));
  vi.doMock('../commands/surfaces.js', () => ({
    runRegistryCatalogCommand: vi.fn(),
    runSurfaceCommand: vi.fn(),
  }));
  vi.doMock('../dev/server.js', () => ({ startDevServer: vi.fn() }));

  const { runCli } = await import('../cli.js');
  const stdout = vi.spyOn(console, 'log').mockImplementation(() => {});
  const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
  const printed = () => stdout.mock.calls.map((call) => call[0]).join('\n');
  const errored = () => stderr.mock.calls.map((call) => call[0]).join('\n');
  return { runCli, stdout, stderr, printed, errored };
}

describe('--version', () => {
  test.each(['--version', '-v', 'version'])(
    '%s prints the CLI version and exits 0',
    async (flag) => {
      const { runCli, printed } = await loadCli();

      await runCli([flag]);

      expect(printed()).toMatch(/^station \d+\.\d+\.\d+/);
      expect(process.exitCode).toBeUndefined();
    },
  );

  test('labels a source checkout as development, with provenance on its own lines, without reading a backend manifest', async () => {
    const { versionText } = await import('../commands/version.js');

    expect(versionText()).toContain('development source checkout');
    expect(versionText()).toContain('immutable build timestamp unavailable');
    expect(versionText().trim().split('\n')).toHaveLength(3);
  });
});

test('plugin recovery-backups sends the selected credential and prints the inventory', async () => {
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(
      JSON.stringify({
        success: true,
        data: {
          backups: [{ id: 'plugin-install-abc123' }],
          instructions: ['Review backup'],
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ),
  );
  const { runCli, printed } = await loadCli();
  await runCli([
    'plugin',
    'recovery-backups',
    '--api-base=http://127.0.0.1:14386',
    '--credential=test',
  ]);
  expect(fetchMock).toHaveBeenCalled();
  expect(String(fetchMock.mock.calls[0][0])).toContain(
    '/api/plugins/recovery-backups',
  );
  expect(
    new Headers(fetchMock.mock.calls[0][1]?.headers).get('authorization'),
  ).toBe('Bearer test');
  expect(printed()).toContain('plugin-install-abc123');
  expect(printed()).toContain('Review backup');
});

describe('commands that reach a Station by name refuse the local instance selectors', () => {
  test.each([
    [
      'target',
      ['--instance=lane-a'],
      /station target doesn't take --instance\. Use --station=<name> or --api-base=http:\/\/127\.0\.0\.1:<port>\./,
    ],
    [
      'stations',
      ['list', '--home=/tmp/lane-home'],
      // `stations list` takes no --api-base: it says what it lists and names
      // the separate command for a running instance.
      /station stations doesn't take --home\. It lists the Stations saved on this device\. To check a running instance, run station target --api-base=http:\/\/127\.0\.0\.1:<port>\.$/,
    ],
    [
      'telemetry',
      ['status', '--instance=lane-a', '--home=/tmp/lane-home'],
      /station telemetry doesn't take --instance or --home\. Use --station=<name> or --api-base=/,
    ],
  ])(
    'station %s says what works, before any request',
    async (command, args, message) => {
      const fetchMock = vi.spyOn(globalThis, 'fetch');
      const { runCli } = await loadCli();

      await expect(runCli([command, ...args])).rejects.toThrow(message);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  // Every command that talks to a Station picks it in one place, so these
  // stand for all of them: a list, a write, and the space-separated form.
  test.each([
    [['agents', 'list', '--instance=lane-a'], '--instance'],
    [['notifications', 'list', '--home=/tmp/lane-home'], '--home'],
    [['config', 'set', 'theme', 'dark', '--base=/tmp/lane-home'], '--base'],
    [['environment', 'access', 'list', '--home=/tmp/lane-home'], '--home'],
    [['storage', '--instance', '--home=/tmp/x'], '--home or --instance'],
  ])('station %j asks no Station it was not told to', async (argv, given) => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    const { runCli } = await loadCli();

    await expect(runCli(argv)).rejects.toThrow(
      `This command doesn't take ${given}. To choose the Station it talks to, use --station=<name>`,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test.each([
    [['config', 'get', 'theme', '--offline', '--home=/tmp/lane-home']],
    [['config', 'set', 'theme', 'dark', '--offline', '--home=/tmp/lane-home']],
    [['export', '--format=agents-md', '--home=/tmp/lane-home']],
    [['environment', 'show', '--home=/tmp/lane-home']],
    [['environment', 'reset', '--force', '--home=/tmp/lane-home']],
    [['doctor', '--home=/tmp/lane-home']],
  ])('station %j touches no other home', async (argv) => {
    const { runCli } = await loadCli();

    await expect(runCli(argv)).rejects.toThrow(
      "This command doesn't take --home. It works on the files of one Station home. To choose another, set STATION_HOME=<directory>",
    );
  });

  test('never recommends --api-base for a command that rejects it', async () => {
    const { runCli } = await loadCli();

    const refusal = await runCli(['stations', 'list', '--instance=a']).then(
      () => '',
      (error: Error) => error.message,
    );
    // `--api-base` appears only inside the separate `station target` command.
    expect(refusal.replace('station target --api-base=', '')).not.toContain(
      '--api-base',
    );
    // Following that advice for the saved list would fail: the real `stations
    // list` takes no --api-base (it only reads this device's saved list).
    await expect(
      runStationsCommand(['list', '--api-base=http://127.0.0.1:1']),
    ).rejects.toThrow(/Unknown option --api-base/);
  });
});

describe('top-level help', () => {
  test('is a grouped one-line-per-command summary, not a flag wall', async () => {
    const text = usageText();

    // One line per verb plus group headers and a fixed preamble: a bound on
    // the summary's shape, not on the number of verbs, so a new verb never
    // trips it but a verb that grows a second summary line (a flag wall) does.
    // At 59 verbs the summary was 85 lines: 26 for the preamble, group
    // headers and footer, with a little headroom for a new group.
    const verbs = knownCommands().length;
    expect(verbs).toBeGreaterThan(50);
    expect(text.split('\n').length).toBeLessThanOrEqual(verbs + 30);
    for (const group of [
      'Lifecycle:',
      'Stations:',
      'Configuration:',
      'Plugins:',
      'Core Workspace:',
      'Setup:',
    ]) {
      expect(text).toContain(group);
    }
    expect(text).toContain('station <command> --help');
    expect(text).toContain('station --version');
    // The per-command flag detail moved into per-command help.
    expect(text).not.toContain('--allow-default-home-clean');
  });

  test('every documented command still appears', async () => {
    const text = usageText();
    for (const command of knownCommands()) {
      if (command === 'version') continue;
      expect(text).toContain(`station ${command}`);
    }
  });
});

describe('lifecycle runtime defaults', () => {
  test('uses the shared stable channel contract and never presents the root as a runtime home', () => {
    const start = commandHelpText('start');
    const service = commandHelpText('service');
    const home = commandHelpText('home');
    const fresh = commandHelpText('fresh');

    for (const text of [start, service, home, fresh]) {
      expect(text).toContain('<STATION_ROOT>/instances/stable');
      expect(text).not.toContain('default: ~/.station');
    }
    for (const text of [start, service]) {
      expect(text).toContain('resolved default: 18141');
      expect(text).toContain('resolved default: 18000');
      expect(text).not.toContain('Server port (default: 3141)');
      expect(text).not.toContain('UI port (default: 3000)');
    }
    expect(commandHelpText('dev')).toContain(
      '<STATION_ROOT>/instances/dev/<worktree-id>',
    );
    expect(commandHelpText('dev')).not.toContain('~/.station-dev');
    expect(fresh).toContain('selected channel default home');
  });

  test('names the channel server port, not 3141, as the last-resort target', () => {
    expect(commandHelpText('agents')).toContain(
      'the active local Station, then http://127.0.0.1:18141.',
    );
    expect(usageText()).toContain(
      'the active local Station, http://127.0.0.1:18141.',
    );
    for (const text of [commandHelpText('agents'), usageText()])
      expect(text).not.toContain('127.0.0.1:3141');
  });
});

describe('tasks help inventory', () => {
  test('keeps the complete protected-reference command surface exact', () => {
    const summary =
      'List, get, create, set status (mark done), attach exact answers, inputs, or tool results, support them, and keep immutable task outputs';
    expect(usageText()).toContain(`station tasks <action>       ${summary}`);
    expect(commandHelpText('tasks')).toContain(`station tasks — ${summary}`);
    expect(actionsFor('tasks')).toEqual([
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
    ]);
    for (const usage of [
      'station tasks list|get|create [options]',
      'station tasks set-status <taskId> <status>',
      'station tasks attach-turn <taskId> --session=<sessionId> --turn=<turnId>',
      'station tasks show-turn <taskId>',
      'station tasks attach-input <taskId> --session=<sessionId> --event=<eventId>',
      'station tasks show-inputs <taskId> [--json]',
      'station tasks attach-result <taskId> --session=<sessionId> --event=<eventId>',
      'station tasks show-results <taskId> [--json]',
      'station tasks basis <taskId> [--answer-reference=<referenceId>] [--format=summary|json] [--json]',
      'station tasks show-support <taskId>',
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
    ]) {
      expect(commandHelpText('tasks')).toContain(usage);
    }
  });
});

describe('per-command help', () => {
  test.each([
    ['agents', 'station agents <action> [options]'],
    ['chat', 'station chat <agent> <message...>'],
    ['plugin', 'station plugin install <source>'],
    ['runs', 'station runs read <run-id>'],
    ['config', 'station config get <key>'],
    ['delegate', 'station delegate status <task-id>'],
  ])('station %s --help describes the command', async (command, expected) => {
    const { runCli, printed, stderr } = await loadCli();

    await runCli([command, '--help']);

    expect(printed()).toContain(expected);
    expect(stderr).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  test('-h is intercepted at any depth, not read as a positional', async () => {
    const { runCli, printed } = await loadCli();

    await runCli(['agents', 'get', 'my-agent', '-h']);

    expect(printed()).toContain('station agents —');
  });

  test('station help <verb> is the same help', async () => {
    const { runCli, printed } = await loadCli();

    await runCli(['help', 'knowledge']);

    expect(printed()).toContain('station knowledge —');
  });

  test('documents the manual-first credential recovery workflow', () => {
    const help = commandHelpText('connections');

    expect(help).toContain('station connections recovery <connection-id>');
    expect(help).toContain('station connections profiles <connection-id>');
    expect(help).toContain('profile-enroll');
    expect(help).toContain('recovery-policy');
    expect(help).toContain('--include-credentials');
    expect(help).toContain('profile-apply');
    expect(help).toContain('--confirm');
    expect(help).toContain('manual-first');
  });

  test('every action-bearing command documents its actions', () => {
    for (const command of knownCommands()) {
      const help = commandHelpText(command);
      expect(help, `missing help for ${command}`).toBeDefined();
      for (const action of actionsFor(command) ?? []) {
        expect(help, `${command} help omits ${action}`).toContain(action);
      }
    }
  });

  test('help for an unknown verb fails loudly rather than printing nothing', async () => {
    const { runCli, errored } = await loadCli();

    await runCli(['help', 'nonsense']);

    expect(process.exitCode).toBe(1);
    expect(errored()).toContain('Unknown command: nonsense');
  });
});

/**
 * station#4515 review M5: the usage-honesty audit in `environment.test.ts`
 * only reads `environment.ts`'s OWN thrown USAGE text — it cannot see
 * `help.ts`'s separate, hand-maintained `environment` entry (`station
 * environment --help` / `station help environment`), which is a second,
 * independent place the same "advertised flag the verb actually rejects (or
 * a flag the verb accepts that nothing advertises)" defect can live. This
 * closes that structural blind spot for the access family specifically —
 * the exact verbs station#4515 was filed about.
 */
describe('environment access family: help.ts and environment.ts agree (station#4515 review M5)', () => {
  const FAMILY_LINE_PATTERN =
    /station environment access ((?:[a-z]+\|)*[a-z]+)\b(.*)/;
  // Every verb `environment access` accepts, written out here on purpose: the
  // help and the usage error build from one list, so a list that quietly lost a
  // verb would otherwise take both with it.
  const FAMILY_VERBS = [
    'request',
    'list',
    'approve',
    'deny',
    'devices',
    'scope',
    'scopes',
    'revoke',
    'remove',
  ];

  function extractFamilyFlags(text: string): Record<string, Set<string>> {
    const result: Record<string, Set<string>> = {};
    for (const rawLine of text.split('\n')) {
      const line = rawLine.trim();
      const match = FAMILY_LINE_PATTERN.exec(line);
      if (!match) continue;
      const verbs = match[1]!.split('|');
      const flags = new Set(
        Array.from(line.matchAll(/--([a-z][a-z0-9-]*)/g), (m) => m[1]!),
      );
      for (const verb of verbs) {
        if (!FAMILY_VERBS.includes(verb)) continue;
        result[verb] = flags;
      }
    }
    return result;
  }

  /** `environment.ts`'s own thrown USAGE text — the ground truth for what actually parses. */
  async function environmentUsageText(): Promise<string> {
    try {
      await runEnvironmentCommand(['not-a-real-verb'], {
        projectHome: '/tmp/station-home',
        stdout: () => {},
        stderr: () => {},
        isInteractive: false,
      });
    } catch (error) {
      return (error as Error).message;
    }
    throw new Error('Expected the unknown-verb invocation to reject.');
  }

  test('help.ts advertises exactly the flags environment.ts actually parses for every access verb', async () => {
    const envUsage = await environmentUsageText();
    const helpUsage = commandHelpText('environment');
    expect(helpUsage).toBeDefined();

    const fromEnvironmentTs = extractFamilyFlags(envUsage);
    const fromHelpTs = extractFamilyFlags(helpUsage!);

    // Guards the parity check itself: fails loudly rather than silently
    // comparing two empty sets if either source's line shape ever changes
    // (e.g. a reformat that stops matching FAMILY_LINE_PATTERN).
    for (const verb of FAMILY_VERBS) {
      expect(
        fromEnvironmentTs[verb],
        `environment.ts USAGE names no "access ${verb}" line`,
      ).toBeDefined();
      expect(
        fromHelpTs[verb],
        `help.ts usage names no "access ${verb}" line`,
      ).toBeDefined();
      expect(
        [...fromHelpTs[verb]!].sort(),
        `help.ts advertises different flags than environment.ts parses for access ${verb}`,
      ).toEqual([...fromEnvironmentTs[verb]!].sort());
    }
  });

  const quiet = {
    projectHome: '/tmp/station-home',
    stdout: () => {},
    stderr: () => {},
    isInteractive: false,
  };

  test('the parser dispatches every verb through the shared list, `request` included', async () => {
    // `request` reaches its own handler (which asks for --api-base), not the
    // generic usage error.
    await expect(
      runEnvironmentCommand(['access', 'request'], quiet),
    ).rejects.toThrow(/requires --api-base=<host-url>/);
    // A local verb reaches its handler: `scopes` needs no Station.
    const lines: string[] = [];
    await runEnvironmentCommand(['access', 'scopes'], {
      ...quiet,
      stdout: (line: string) => void lines.push(line),
    });
    expect(lines.join('\n').length).toBeGreaterThan(0);
    // A verb the list does not name reaches no handler.
    await expect(
      runEnvironmentCommand(['access', 'frobnicate'], quiet),
    ).rejects.toThrow(/Usage:/);
  });

  test('a verb dropped from the shared list is refused by the parser, not still accepted', async () => {
    const index = ENVIRONMENT_ACCESS_ACTIONS.findIndex(
      (entry) => entry.action === 'request',
    );
    const [removed] = (
      ENVIRONMENT_ACCESS_ACTIONS as Array<
        (typeof ENVIRONMENT_ACCESS_ACTIONS)[number]
      >
    ).splice(index, 1);
    try {
      await expect(
        runEnvironmentCommand(['access', 'request'], quiet),
      ).rejects.toThrow(/Usage:/);
      await expect(
        runEnvironmentCommand(['access', 'request'], quiet),
      ).rejects.not.toThrow(/requires --api-base/);
    } finally {
      (
        ENVIRONMENT_ACCESS_ACTIONS as Array<
          (typeof ENVIRONMENT_ACCESS_ACTIONS)[number]
        >
      ).splice(index, 0, removed!);
    }
  });

  test('`station environment --help` names the device verbs the parser accepts', () => {
    const helpUsage = commandHelpText('environment')!;
    for (const verb of FAMILY_VERBS) {
      expect(helpUsage, `help names no "access ${verb}"`).toContain(
        `station environment access ${verb} `,
      );
    }
  });
});

/**
 * #765 D3: `peers` was implemented, dispatched, and documented in
 * docs/reference/cli.md, yet absent from help.ts's `environment` entry — so
 * `station environment --help` disowned the exact command the Computers page
 * tells users to copy (`station environment peers add`, see
 * src-ui/src/views/connections-hub/peer-credential-command.ts and its parity
 * test). Same structural blind spot station#4515 review M5 closed for the
 * access family above: nothing compared help.ts's hand-maintained entry to
 * environment.ts's own USAGE.
 */
describe('environment peers family: help.ts and environment.ts agree (#765 D3)', () => {
  const PEERS_LINE_PATTERN = /station environment peers ([a-z]+)\b(.*)/;
  const PEERS_VERBS = ['list', 'add', 'remove'];

  function extractPeersFlags(text: string): Record<string, Set<string>> {
    const result: Record<string, Set<string>> = {};
    for (const rawLine of text.split('\n')) {
      const line = rawLine.trim();
      const match = PEERS_LINE_PATTERN.exec(line);
      if (!match) continue;
      result[match[1]!] = new Set(
        Array.from(line.matchAll(/--([a-z][a-z0-9-]*)/g), (m) => m[1]!),
      );
    }
    return result;
  }

  /** `environment.ts`'s own thrown USAGE text — the ground truth for what actually parses. */
  async function environmentUsageText(): Promise<string> {
    try {
      await runEnvironmentCommand(['not-a-real-verb'], {
        projectHome: '/tmp/station-home',
        stdout: () => {},
        stderr: () => {},
        isInteractive: false,
      });
    } catch (error) {
      return (error as Error).message;
    }
    throw new Error('Expected the unknown-verb invocation to reject.');
  }

  test('help.ts advertises exactly the flags environment.ts actually parses for peers list/add/remove', async () => {
    const fromEnvironmentTs = extractPeersFlags(await environmentUsageText());
    const fromHelpTs = extractPeersFlags(commandHelpText('environment')!);

    for (const verb of PEERS_VERBS) {
      expect(
        fromEnvironmentTs[verb],
        `environment.ts USAGE names no "peers ${verb}" line`,
      ).toBeDefined();
      expect(
        fromHelpTs[verb],
        `help.ts usage names no "peers ${verb}" line`,
      ).toBeDefined();
      expect(
        [...fromHelpTs[verb]!].sort(),
        `help.ts advertises different flags than environment.ts parses for peers ${verb}`,
      ).toEqual([...fromEnvironmentTs[verb]!].sort());
    }
  });

  test('the actions vocabulary owns peers, so help and unknown-action suggestions agree', () => {
    expect(actionsFor('environment')).toContain('peers');
  });
});

describe('unknown input', () => {
  test('suggests the nearest command instead of dumping the manual', async () => {
    const { runCli, errored } = await loadCli();

    await runCli(['agnts']);

    expect(process.exitCode).toBe(1);
    expect(errored()).toContain('Unknown command: agnts');
    expect(errored()).toContain("Did you mean 'agents'?");
    expect(errored()).toContain('Run `station --help`');
    // The old behavior reprinted the whole usage text on stderr.
    expect(errored()).not.toContain('Core Workspace:');
  });

  test('an unknown plugin action names the valid ones', async () => {
    const { runCli, errored } = await loadCli();

    await runCli(['plugin', 'bogus']);

    expect(process.exitCode).toBe(1);
    expect(errored()).toContain('Unknown command: plugin bogus');
    expect(errored()).toContain('Valid plugin actions:');
    expect(errored()).toContain('install');
  });

  test('an unknown plugin action close to a real one suggests it', async () => {
    const { runCli, errored } = await loadCli();

    await runCli(['plugin', 'instal']);

    expect(errored()).toContain("Did you mean 'install'?");
  });

  test('an unknown config action names get/set', async () => {
    const { runCli, errored } = await loadCli();

    await runCli(['config', 'sett', 'key', 'value']);

    expect(process.exitCode).toBe(1);
    expect(errored()).toContain('Unknown command: config sett');
    expect(errored()).toContain('Valid config actions: get, set');
    expect(errored()).toContain("Did you mean 'set'?");
  });
});

describe('did-you-mean', () => {
  test('matches a prefix outright', () => {
    expect(suggest('conn', knownCommands())).toBe('connections');
  });

  test('tolerates a typo proportional to the word length', () => {
    expect(suggest('agnts', ['agents', 'auth'])).toBe('agents');
    expect(suggest('notificatons', ['notifications'])).toBe('notifications');
  });

  test('stays silent rather than guessing wildly', () => {
    expect(suggest('zzzzzzzz', knownCommands())).toBeUndefined();
    expect(didYouMean('zzzzzzzz', knownCommands())).toBe('');
  });
});
