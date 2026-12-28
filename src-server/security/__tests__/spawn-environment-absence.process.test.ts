// @vitest-environment node
/**
 * #6019 S3 (`docs/design/local-host-trust.md`, evidence plan): no Station
 * credential reaches an agent or adapter child.
 *
 * Each case plants canaries (`plantSpawnCanaries`): every name the server
 * reserves for its credentials carries one in this process's environment,
 * and a synthetic, disposable Station home holds one in place of the host
 * identity key, a pending enrollment request, the operator credential and
 * the local grant. The case then drives a production spawn site so that it
 * starts a real child, an executable that records its whole environment and
 * argv, and asserts that the site started it and that no canary and no
 * reserved name reached it. A runtime tracer (`traceChildLaunches`) records
 * every other launch the site made (sync variants, forks, SDK spawns and
 * worker threads) and holds them to the same rule.
 *
 * The first case is the positive control: a child that inherits this
 * process's environment carries the canaries, and both the dump check and
 * the tracer report them.
 *
 * POSIX only: the dumper is a script with an interpreter line. On Windows
 * the suite skips with its reason on stderr; that platform's spawn sites
 * are NOT verified here.
 */
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  execFileChildWorkload,
  spawnChildWorkload,
} from '@kontourai/station-shared/child-workload';
import { connectMCP } from '@kontourai/station-shared/mcp';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  testProcessLimit,
  waitForTestChild,
} from '../../../scripts/__tests__/helpers/test-process.js';
import {
  canaryLeaks,
  plantSpawnCanaries,
  type SpawnCanaries,
  type TracedLaunch,
  traceChildLaunches,
} from '../../__test-utils__/spawn-canaries.js';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { NodePtyAdapter } from '../../adapters/node-pty-adapter.js';
import { createClaudeEngineProcess } from '../../providers/adapters/claude-code-spawn.js';
import { createCodexProcess } from '../../providers/adapters/codex-adapter-transport.js';
import { augmentedSpawnEnv } from '../../providers/auth/cli-auth.js';
import {
  createBuiltinVendedTool,
  createBuiltinVendedToolDef,
} from '../../runtime/tools/vended-tool-compat.js';
import { VeritasReadinessService } from '../../services/evidence/veritas-readiness-service.js';
import { buildPluginDraftInChildProcess } from '../../services/plugins/plugin-draft-build-process.js';
import { InProcessShellHost } from '../../services/terminal/shell-host.js';
import { execGit } from '../../utils/git-exec.js';

const posix = process.platform !== 'win32';
if (!posix)
  process.stderr.write(
    '\n[spawn-environment-absence.process] SKIPPED: the dumper child is a POSIX script; Windows spawn sites are not verified here\n',
  );

/** Resolves once `ready()` holds, or rejects after `timeoutMs`. */
async function until(
  what: string,
  ready: () => boolean,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe.skipIf(!posix)('spawn-environment absence (#6019 S3)', () => {
  const makeTempDir = trackTempDirs();
  let canaries: SpawnCanaries;
  let trace: ReturnType<typeof traceChildLaunches>;
  let workspace: string;

  beforeEach(() => {
    canaries = plantSpawnCanaries(makeTempDir);
    workspace = makeTempDir('station-spawn-site-');
    trace = traceChildLaunches();
  });

  afterEach(() => {
    trace.stop();
    vi.unstubAllEnvs();
  });

  /** The site started the dumper, and its child received no canary. */
  async function expectCleanChild(label: string): Promise<void> {
    await until(
      `the ${label} child`,
      () => canaries.dumpsFor(label).length > 0,
    );
    for (const dump of canaries.dumpsFor(label))
      expect(canaryLeaks(canaries, dump), label).toEqual([]);
  }

  function tracedLeaks(launches: readonly TracedLaunch[]): string[] {
    return launches.flatMap((launch) =>
      canaryLeaks(canaries, launch).map(
        (leak) => `${launch.api} ${launch.file}: ${leak}`,
      ),
    );
  }

  /** Every launch the site made carried no canary, and there was one. */
  function expectCleanTrace(): void {
    expect(trace.launches.length).toBeGreaterThan(0);
    expect(tracedLeaks(trace.launches)).toEqual([]);
  }

  test('positive control: a child that inherits this environment carries the canaries, and both checks see them', async () => {
    const child = spawn(canaries.dumper, ['inherited'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    expect(await waitForTestChild(child, 'inherited dumper', 15_000)).toBe(0);
    const [dump] = canaries.dumpsFor('inherited');
    expect(dump).toBeDefined();
    const leaks = canaryLeaks(canaries, dump!);
    // Every reserved name, with its canary.
    expect(
      leaks.filter((leak) => leak.startsWith('reserved name')),
    ).toHaveLength(8);
    expect(leaks.length).toBeGreaterThanOrEqual(16);
    expect(tracedLeaks(trace.launches).length).toBeGreaterThan(0);
  });

  test('the child workload launcher, given no environment, still hands none over', async () => {
    const child = spawnChildWorkload(canaries.dumper, ['workload-spawn'], {
      stdio: 'ignore',
    });
    expect(await waitForTestChild(child, 'workload-spawn dumper', 15_000)).toBe(
      0,
    );
    await execFileChildWorkload(canaries.dumper, ['workload-execfile'], {
      encoding: 'utf8',
      ...testProcessLimit(15_000),
    });
    await expectCleanChild('workload-spawn');
    await expectCleanChild('workload-execfile');
    expectCleanTrace();
  });

  test('git: a command git runs for the repository (an alias here) gets none', async () => {
    const repo = join(workspace, 'repo');
    mkdirSync(repo);
    await execGit(['init', '-q'], { cwd: repo, timeout: 15_000 });
    await execGit(
      ['config', 'alias.dumpenv', `!"${canaries.dumper}" git-alias`],
      { cwd: repo, timeout: 15_000 },
    );
    await execGit(['dumpenv'], { cwd: repo, timeout: 15_000 });
    await expectCleanChild('git-alias');
    expectCleanTrace();
  });

  test('terminals in process: an interactive PTY and a command session get none', async () => {
    const host = new InProcessShellHost(new NodePtyAdapter());
    const journal = { directory: join(workspace, 'journal'), options: {} };
    const pty = await host.spawn({
      terminalId: 'canary-pty',
      cwd: workspace,
      cols: 80,
      rows: 24,
      journal,
      launch: { file: canaries.dumper, args: ['pty'] },
    });
    await expectCleanChild('pty');
    pty.kill();
    const command = await host.spawn({
      terminalId: 'canary-command',
      cwd: workspace,
      cols: 80,
      rows: 24,
      journal,
      kind: 'command',
      outputCapBytes: 64 * 1024,
      launch: { file: canaries.dumper, args: ['terminal-command'] },
    });
    await expectCleanChild('terminal-command');
    command.kill();
    expectCleanTrace();
  });

  test('the vended bash tool: its shell and what it runs get none', async () => {
    const toolDef = createBuiltinVendedToolDef('bash');
    const tool = toolDef && createBuiltinVendedTool('canary-agent', toolDef);
    if (!tool?.execute) throw new Error('bash tool missing');
    await tool.execute({
      mode: 'execute',
      command: `"${canaries.dumper}" bash-tool`,
      timeout: 15,
    });
    await expectCleanChild('bash-tool');
    // Disposes the shell this test started.
    await tool.execute({ mode: 'restart' });
    expectCleanTrace();
  });

  test('a stdio MCP tool server gets none', async () => {
    await expect(
      connectMCP({
        id: 'canary-tool-server',
        kind: 'mcp',
        transport: 'stdio',
        command: canaries.dumper,
        args: ['mcp-stdio'],
      } as never),
    ).rejects.toBeDefined();
    await expectCleanChild('mcp-stdio');
    expectCleanTrace();
  });

  test('the Claude engine spawn, with the engine environment Station builds, gets none', async () => {
    const engine = createClaudeEngineProcess();
    const env = await augmentedSpawnEnv();
    const child = engine.spawn({
      command: canaries.dumper,
      args: ['claude-engine'],
      cwd: workspace,
      env,
      signal: new AbortController().signal,
    });
    await expectCleanChild('claude-engine');
    child.kill('SIGKILL');
    await engine.terminate();
    expectCleanTrace();
  });

  test('the Codex app-server spawn gets none', async () => {
    const codex = createCodexProcess(
      undefined,
      {},
      [],
      undefined,
      canaries.dumper,
    );
    await expectCleanChild('app-server');
    codex.kill('SIGKILL');
    expectCleanTrace();
  });

  test("a Project's own Veritas CLI gets none", async () => {
    const project = join(workspace, 'project');
    mkdirSync(join(project, 'node_modules', '.bin'), { recursive: true });
    copyFileSync(
      canaries.dumper,
      join(project, 'node_modules', '.bin', 'veritas'),
    );
    await new VeritasReadinessService()
      .initWorkspace(project)
      .catch(() => undefined);
    await expectCleanChild('init');
    expectCleanTrace();
  });

  test('the plugin draft build worker is launched with none', async () => {
    const dir = join(workspace, 'draft');
    mkdirSync(dir);
    writeFileSync(join(dir, 'package.json'), '{}');
    await buildPluginDraftInChildProcess({
      pluginDir: dir,
      outdir: join(dir, 'out'),
      registrationKey: 'canary:1',
      manifest: {} as never,
    });
    const build = trace.launches.find(
      (launch) =>
        launch.file === process.execPath &&
        launch.args.some((arg) => arg.includes('plugin-draft-build-child')),
    );
    expect(
      build,
      JSON.stringify(trace.launches.map((l) => l.args)),
    ).toBeDefined();
    expect(existsSync(dir)).toBe(true);
    expectCleanTrace();
  });
});
