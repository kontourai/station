// @vitest-environment node
/**
 * Terminals as supervisor workloads, with real PTYs (ConPTY on Windows): the
 * production workload host and `SupervisorShellHost` joined by a channel that
 * serializes every message as the IPC channel does. A core is a
 * `TerminalSessions` instance; disposing one and creating the next on the
 * same home is a core restart.
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  WorkloadEventMessage,
  WorkloadInfo,
  WorkloadRequest,
} from '@kontourai/station-supervisor/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { NodePtyAdapter } from '../../../adapters/node-pty-adapter.js';
import type { IPtyAdapter, IPtyProcess } from '../../../domain/pty-adapter.js';
import { createACPBridgeClient } from '../../acp/acp-bridge-client.js';
import { AcpSessionTerminals } from '../../acp/acp-session-terminals.js';
import { ApprovalRegistry } from '../../approvals/approval-registry.js';
import { Installations } from '../../engines/installations.js';
import { PtyWorkloadHost, WorkloadFailure } from '../pty-workload-host.js';
import { InProcessShellHost } from '../shell-host.js';
import {
  SupervisorShellHost,
  type WorkloadChannel,
} from '../supervisor-shell-host.js';
import { TerminalJournal } from '../terminal-journal.js';
import { TerminalSessions } from '../terminal-sessions.js';

const makeTempDir = trackTempDirs();
const scope = { projectId: 'project-a', bindingKey: 'project' };
const agentScope = { projectId: 'project-a', bindingKey: 'thread:agent' };
const WAIT = { timeout: 30_000, interval: 50 };
const windows = process.platform === 'win32';
const SHELL = windows ? (process.env.COMSPEC ?? 'cmd.exe') : '/bin/sh';
const ENTER = windows ? '\r' : '\n';
/**
 * Markers the shell expands from a variable, so the echo of the typed command
 * never contains them: each appears in the journal exactly once per print.
 */
const SET_MARK = windows ? 'set M=mark\r' : 'M=mark\n';
const mark = (prefix: string) =>
  `echo ${prefix}-${windows ? '%M%' : '$M'}${ENTER}`;

/** The supervisor's relay, in one process: JSON both ways, events a turn later. */
function connect(
  host: PtyWorkloadHost,
  events: Set<(event: WorkloadEventMessage) => void>,
) {
  const listeners = new Set<(event: WorkloadEventMessage) => void>();
  const forward = (event: WorkloadEventMessage) => {
    const copy = JSON.parse(JSON.stringify(event)) as WorkloadEventMessage;
    setImmediate(() => {
      for (const listener of [...listeners]) listener(copy);
    });
  };
  events.add(forward);
  const channel: WorkloadChannel & { close(): void } = {
    async requestWorkload(request: WorkloadRequest) {
      try {
        const result = await host.handle(
          JSON.parse(JSON.stringify(request)) as WorkloadRequest,
        );
        return result === undefined
          ? undefined
          : (JSON.parse(JSON.stringify(result)) as unknown);
      } catch (error) {
        throw Object.assign(new Error(String(error)), {
          code: error instanceof WorkloadFailure ? error.code : 'failed',
        });
      }
    },
    onWorkloadEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      events.delete(forward);
      listeners.clear();
    },
  };
  return channel;
}

const hosts: PtyWorkloadHost[] = [];
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.stopAll()));
});

function startHost() {
  const routes = new Set<(event: WorkloadEventMessage) => void>();
  const host = new PtyWorkloadHost({
    pty: new NodePtyAdapter(),
    emit: (event) => {
      for (const route of routes) route(event);
    },
  });
  hosts.push(host);
  return { host, routes };
}

function core(home: string, root: string, channel: WorkloadChannel) {
  return new TerminalSessions<string>(
    home,
    new SupervisorShellHost(channel, () => SHELL),
    {
      authorize: () => true,
      resolveRoot: async () => root,
      authorizeAgentCommand: async () => {},
    },
  );
}

async function text(
  sessions: TerminalSessions<string>,
  id: string,
  fromSeq = 0,
) {
  const snapshot = await sessions.read('operator', scope, id, fromSeq);
  return snapshot.journal.records.map((record) => record.data).join('');
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe.each(['in-process', 'supervisor'])(
  '%s terminal credentials',
  (owner) => {
    it.each(['overlay', 'replace'] as const)(
      'removes Station credentials from %s commands and PTYs',
      async (environment) => {
        const home = makeTempDir('workload-env-');
        const root = await realpath(makeTempDir('workload-env-root-'));
        const { host, routes } = startHost();
        const channel = connect(host, routes);
        const sessions =
          owner === 'supervisor'
            ? core(home, root, channel)
            : new TerminalSessions<string>(
                home,
                new InProcessShellHost(new NodePtyAdapter()),
                {
                  authorize: () => true,
                  resolveRoot: async () => root,
                },
              );
        vi.stubEnv('STATION_PRODUCT_TELEMETRY_KEY', 'private-pty-canary-a');
        try {
          for (const command of [false, true]) {
            const { terminalId, exited } = await sessions.openInternal(scope, {
              cwd: root,
              cols: 100,
              rows: 24,
              ...(command ? { kind: 'command' as const } : {}),
              launch: {
                file: process.execPath,
                environment,
                args: [
                  '-e',
                  `
                const clean = ![...Object.values(process.env), ...process.argv].some(v => v?.includes('private-pty-canary'));
                console.log(clean && process.env.TEST_ENGINE_KEY === 'engine-only' ? 'clean-child' : 'bad-child');
              `,
                ],
                env: {
                  ...(windows ? { SystemRoot: process.env.SystemRoot! } : {}),
                  TEST_ENGINE_KEY: 'engine-only',
                  STATION_UI_BOOTSTRAP_TOKEN: 'private-pty-canary-b',
                  STATION_INTERNAL_API_TOKEN: 'private-pty-canary-c',
                  Station_Internal_Tenant: 'private-pty-canary-d',
                },
              },
            });
            expect((await exited).exitCode).toBe(0);
            expect(await text(sessions, terminalId)).toContain('clean-child');
          }
        } finally {
          vi.unstubAllEnvs();
          await sessions.dispose();
          channel.close();
        }
      },
      30_000,
    );
  },
);

describe('terminals as supervisor workloads (real PTYs)', () => {
  // The lifetime must outlast open, the first read and the disconnect on a
  // slow runner: if it ends first, the read has no pid and the test no longer
  // shows the host ending the command after the core has gone (#6701).
  const BOUNDED_LIFETIME_MS = 5_000;
  it('ends a bounded setup command while no core is attached and keeps that outcome after restart', async () => {
    const home = makeTempDir('bounded-workload-');
    const root = await realpath(makeTempDir('bounded-root-'));
    const { host, routes } = startHost();
    const first = connect(host, routes);
    const before = core(home, root, first);
    const opened = await before.openInternal(scope, {
      cwd: root,
      cols: 80,
      rows: 24,
      maxRuntimeMs: BOUNDED_LIFETIME_MS,
      operationId: 'bounded-setup',
      launch: {
        file: process.execPath,
        args: ['-e', 'setInterval(()=>{},1000)'],
      },
    });
    const running = await before.read('operator', scope, opened.terminalId);
    expect(running).toMatchObject({ status: 'running' });
    const pid = running.pid;
    expect(pid).toEqual(expect.any(Number));
    await before.dispose();
    first.close();
    await vi.waitFor(
      async () =>
        expect(
          await host.handle({ op: 'attach', workloadId: opened.terminalId }),
        ).toMatchObject({ state: 'exited' }),
      { timeout: BOUNDED_LIFETIME_MS + 10_000, interval: 50 },
    );
    expect(pidAlive(pid!)).toBe(false);
    const next = connect(host, routes);
    const after = core(home, root, next);
    expect(
      await after.read('operator', scope, opened.terminalId),
    ).toMatchObject({ status: 'exited' });
    expect(await host.handle({ op: 'list' })).toHaveLength(1);
    await after.dispose();
    next.close();
  }, 30_000);

  it('refuses a bounded launch before spawn when the workload host cannot enforce its lifetime', async () => {
    const calls: WorkloadRequest[] = [];
    const host = new SupervisorShellHost({
      requestWorkload: async (request) => {
        calls.push(request);
        throw new Error('unknown operation');
      },
      onWorkloadEvent: () => () => {},
    });
    await expect(
      host.spawn({
        terminalId: 'bounded',
        cwd: makeTempDir('bounded-refusal-'),
        cols: 80,
        rows: 24,
        journal: { directory: makeTempDir('bounded-journal-'), options: {} },
        maxRuntimeMs: 1000,
        launch: { file: process.execPath, args: [] },
      }),
    ).rejects.toThrow('Update the Station host');
    expect(calls).toEqual([{ op: 'capabilities' }]);
  });

  it('rechecks authorization after a suspended lifetime negotiation before spawning', async () => {
    const calls: WorkloadRequest[] = [];
    let negotiating!: () => void;
    const negotiationStarted = new Promise<void>((resolve) => {
      negotiating = resolve;
    });
    let resume!: () => void;
    const negotiated = new Promise<void>((resolve) => {
      resume = resolve;
    });
    let authorized = true;
    const host = new SupervisorShellHost({
      requestWorkload: async (request) => {
        calls.push(request);
        if (request.op === 'capabilities') {
          negotiating();
          await negotiated;
          return { maxRuntimeMs: true };
        }
        throw new Error(`Unexpected workload request: ${request.op}`);
      },
      onWorkloadEvent: () => () => {},
    });
    const result = host
      .spawn({
        terminalId: 'revoked',
        cwd: makeTempDir('bounded-revoked-'),
        cols: 80,
        rows: 24,
        journal: {
          directory: makeTempDir('bounded-revoked-journal-'),
          options: {},
        },
        maxRuntimeMs: 1000,
        launch: { file: process.execPath, args: [] },
        authorize: async () => {
          if (!authorized) throw new Error('Owner authorization withdrawn');
        },
      })
      .then(
        () => null,
        (error: unknown) => error,
      );
    await negotiationStarted;
    authorized = false;
    resume();
    const error = await result;
    expect(calls).toEqual([{ op: 'capabilities' }]);
    expect(error).toBeInstanceOf(Error);
    expect(error).toHaveProperty('message', 'Owner authorization withdrawn');
  });

  it('keeps a shell running across a core restart: same pid, every record once, in order', async () => {
    const home = makeTempDir('workload-sessions-');
    const root = await realpath(makeTempDir('workload-root-'));
    const { host, routes } = startHost();

    const first = connect(host, routes);
    const before = core(home, root, first);
    const opened = await before.open('operator', scope, { cols: 80, rows: 24 });
    const id = opened.terminalId;
    const pid = opened.pid;
    expect(pid).toEqual(expect.any(Number));
    await before.write('operator', scope, id, SET_MARK + mark('first'));
    await vi.waitFor(
      async () => expect(count(await text(before, id), 'first-mark')).toBe(1),
      WAIT,
    );

    // The core stops (a handoff drains it): it detaches, the shell lives on.
    await before.dispose();
    first.close();
    expect(pidAlive(pid as number)).toBe(true);
    // Output while no core is attached is journaled by the host.
    await host.handle({
      op: 'write',
      workloadId: id,
      data: mark('detached'),
    });
    await vi.waitFor(async () => {
      const read = (await host.handle({
        op: 'read',
        workloadId: id,
        fromSeq: 0,
        maxBytes: 1024 * 1024,
      })) as { records: { data: string }[] };
      expect(
        count(read.records.map((r) => r.data).join(''), 'detached-mark'),
      ).toBe(1);
    }, WAIT);

    // The next core reattaches the same process and reads everything.
    const after = core(home, root, connect(host, routes));
    const [listed] = await after.list('operator', scope);
    expect(listed).toMatchObject({ terminalId: id, status: 'running' });
    const snapshot = await after.read('operator', scope, id);
    expect(snapshot.pid).toBe(pid);
    const seqs = snapshot.journal.records.map((record) => record.seq);
    expect(seqs).toEqual(seqs.map((_, index) => index + 1));
    const replay = snapshot.journal.records.map((r) => r.data).join('');
    expect(count(replay, 'first-mark')).toBe(1);
    expect(count(replay, 'detached-mark')).toBe(1);

    // It operates the reattached shell, and hears new output.
    const changed = vi.fn();
    after.onChange(changed);
    const resumeFrom = seqs.at(-1) ?? 0;
    await after.write('operator', scope, id, mark('after'));
    await vi.waitFor(async () => {
      const tail = await text(after, id, resumeFrom);
      expect(count(tail, 'after-mark')).toBe(1);
      expect(tail).not.toContain('first-mark');
    }, WAIT);
    expect(changed).toHaveBeenCalledWith(id);

    // Closing ends it, and its journal stays readable from disk.
    await after.close('operator', scope, id);
    expect(pidAlive(pid as number)).toBe(false);
    const closed = await after.read('operator', scope, id);
    expect(closed.status).toBe('exited');
    expect(
      count(closed.journal.records.map((r) => r.data).join(''), 'after-mark'),
    ).toBe(1);
    await after.dispose();
  });

  it('an installation goes on through a core restart: found by its process, under a new number, and really ended by Stop', async () => {
    const home = makeTempDir('workload-installation-');
    const root = await realpath(makeTempDir('workload-installation-root-'));
    const { host, routes } = startHost();
    const start = (serverStart: string) => {
      const channel = connect(host, routes);
      const sessions = core(home, root, channel);
      const installations = new Installations({
        home,
        projectId: scope.projectId,
        terminals: () => sessions,
        describe: async () => ({ exitCode: null }),
        serverStart,
        followMs: 50,
      });
      return { channel, sessions, installations };
    };
    const before = start('before');
    const { number } = await before.installations.read();
    await before.installations.start(number, {
      tool: { id: 'fixture', name: 'Fixture' },
      allowed: () => true,
      launch: async ({ number: operationId }) =>
        before.sessions.openInternal(scope, {
          cwd: root,
          cols: 80,
          rows: 24,
          operationId,
          maxRuntimeMs: 60_000,
          launch: {
            file: process.execPath,
            args: ['-e', 'setInterval(()=>{},1000)'],
          },
        }),
    });
    await vi.waitFor(async () => {
      expect((await before.installations.read()).state).toBe('running');
    }, WAIT);
    const { terminalId } = await before.installations.read();
    const { pid } = await before.sessions.read(
      'operator',
      scope,
      terminalId as string,
    );
    // Force the old observer to take a census just after detach. The
    // supervisor still owns the process even though this core lost sight of it.
    const census = before.sessions.listInternal.bind(before.sessions);
    let release = () => {};
    const detached = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = vi
      .spyOn(before.sessions, 'listInternal')
      .mockImplementationOnce(async (projectId) => {
        await detached;
        return census(projectId);
      });
    await vi.waitFor(() => expect(pending).toHaveBeenCalled(), WAIT);
    await before.sessions.dispose();
    before.channel.close();

    release();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(pidAlive(pid as number)).toBe(true);
    expect((await before.installations.read()).state).toBe('running');

    const after = start('after');
    expect(await after.installations.read()).toMatchObject({
      state: 'running',
      number: 'after.1',
      terminalId,
    });
    expect(pidAlive(pid as number)).toBe(true);
    // What was sent before the restart is old.
    expect(await after.installations.stop('before.2')).toBe(false);
    expect(await after.installations.stop('after.1')).toBe(true);
    await vi.waitFor(async () => {
      expect(await after.installations.read()).toMatchObject({
        state: 'ended',
        result: { stopped: true },
      });
    }, WAIT);
    expect(pidAlive(pid as number)).toBe(false);
    await after.sessions.dispose();
    after.channel.close();
  }, 60_000);

  it('says that nothing is left only when the host has ended it', async () => {
    let answer: () => unknown = () => {
      throw new Error('census refused');
    };
    const hosted = new SupervisorShellHost({
      requestWorkload: async ({ op }) =>
        op === 'attach'
          ? { workloadId: 'left', pid: 1, state: 'running' }
          : answer(),
      onWorkloadEvent: () => () => {},
    });
    const left = await hosted.attach('left', {
      directory: makeTempDir('workload-left-'),
      options: {},
    });
    if (!left || left === 'ended') throw new Error('expected a process');
    expect(await left.isGone?.()).toBe(false);
    answer = () => ({ state: 'exited' });
    expect(await left.isGone?.()).toBe(true);
    // A host that began again since has ended everything of the last one.
    answer = () => {
      throw Object.assign(new Error('none'), { code: 'not-found' });
    };
    expect(await left.isGone?.()).toBe(true);
  });

  it('marks a shell that ended while no core was attached exited, with its output', async () => {
    const home = makeTempDir('workload-ended-');
    const root = await realpath(makeTempDir('workload-ended-root-'));
    const { host, routes } = startHost();
    const first = connect(host, routes);
    const before = core(home, root, first);
    const { terminalId: id } = await before.open('operator', scope, {
      cols: 80,
      rows: 24,
    });
    await before.dispose();
    first.close();
    await host.handle({
      op: 'write',
      workloadId: id,
      data: `echo last-words${ENTER}exit${ENTER}`,
    });
    await vi.waitFor(async () => {
      const info = (await host.handle({
        op: 'attach',
        workloadId: id,
      })) as WorkloadInfo;
      expect(info.state).toBe('exited');
    }, WAIT);

    const after = core(home, root, connect(host, routes));
    const [listed] = await after.list('operator', scope);
    expect(listed?.status).toBe('exited');
    expect(count(await text(after, id), 'last-words')).toBeGreaterThanOrEqual(
      1,
    );
    await after.dispose();
  });

  it('ends a command and every process it started, escalating past a process that ignores SIGTERM', async () => {
    const dir = makeTempDir('workload-kill-');
    const pidFile = join(dir, 'grandchild.pid');
    const stubborn = "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)";
    const parent = [
      "const {spawn}=require('node:child_process');",
      "const {writeFileSync}=require('node:fs');",
      `const c=spawn(process.execPath,['-e',${JSON.stringify(stubborn)}],{stdio:'ignore'});`,
      `writeFileSync(${JSON.stringify(pidFile)},String(c.pid));`,
      "process.on('SIGTERM',()=>{});console.log('ready');setInterval(()=>{},1000)",
    ].join('');
    const { host } = startHost();
    const info = (await host.handle({
      op: 'spawn',
      workloadId: 'stubborn',
      kind: 'command',
      candidates: [{ command: process.execPath, args: ['-e', parent] }],
      cwd: dir,
      env: { ...process.env } as Record<string, string>,
      cols: 80,
      rows: 24,
      journal: { directory: join(dir, 'journal') },
    })) as WorkloadInfo;
    let grandchild = 0;
    await vi.waitFor(async () => {
      const read = (await host.handle({
        op: 'read',
        workloadId: 'stubborn',
        fromSeq: 0,
        maxBytes: 4096,
      })) as { records: { data: string }[] };
      expect(read.records.map((r) => r.data).join('')).toContain('ready');
      grandchild = Number(readFileSync(pidFile, 'utf8'));
      expect(grandchild).toBeGreaterThan(0);
    }, WAIT);
    expect(pidAlive(info.pid)).toBe(true);
    expect(pidAlive(grandchild)).toBe(true);

    const ended = (await host.handle({
      op: 'terminate',
      workloadId: 'stubborn',
    })) as WorkloadInfo;
    expect(ended.state).toBe('exited');
    expect(pidAlive(info.pid)).toBe(false);
    await vi.waitFor(() => expect(pidAlive(grandchild)).toBe(false), WAIT);
  }, 60_000);

  it.skipIf(!windows)(
    'ends a shell with taskkill and never kills it through node-pty while its exit is late',
    async () => {
      // A real process stands in for the shell so taskkill really ends it;
      // the PTY's exit event arrives 3.5 s later, past the old 3 s grace, as
      // on a loaded host. node-pty's kill() then would signal the old pid
      // five seconds on, when Windows may have reused it (#3994).
      const dir = makeTempDir('workload-late-exit-');
      const shell = spawn(
        process.execPath,
        ['-e', 'setInterval(()=>{},1000)'],
        { stdio: 'ignore', windowsHide: true },
      );
      await new Promise((resolve) => shell.once('spawn', resolve));
      const exits = new Set<
        (event: { exitCode: number; signal: null }) => void
      >();
      shell.once('exit', () =>
        setTimeout(() => {
          for (const listener of [...exits])
            listener({ exitCode: 1, signal: null });
        }, 3_500),
      );
      const kill = vi.fn();
      const proc: IPtyProcess = {
        pid: shell.pid!,
        onData: () => () => {},
        onExit: (listener) => {
          exits.add(listener);
          return () => exits.delete(listener);
        },
        write: () => {},
        resize: () => {},
        kill,
      };
      const pty: IPtyAdapter = { spawn: async () => proc };
      const host = new PtyWorkloadHost({ pty, emit: () => {} });
      hosts.push(host);
      try {
        await host.handle({
          op: 'spawn',
          workloadId: 'late-exit',
          kind: 'interactive',
          candidates: [{ command: SHELL, args: [] }],
          cwd: dir,
          env: { ...process.env } as Record<string, string>,
          cols: 80,
          rows: 24,
          journal: { directory: join(dir, 'journal') },
        });
        const ended = (await host.handle({
          op: 'terminate',
          workloadId: 'late-exit',
        })) as WorkloadInfo;
        expect(ended.state).toBe('exited');
        expect(shell.exitCode !== null || shell.signalCode !== null).toBe(true);
        expect(kill).not.toHaveBeenCalled();
      } finally {
        if (shell.exitCode === null && shell.signalCode === null) shell.kill();
      }
    },
    30_000,
  );

  it('ends a command at its output cap and journals no more than the cap', async () => {
    const dir = makeTempDir('workload-cap-');
    const { host } = startHost();
    await host.handle({
      op: 'spawn',
      workloadId: 'chatty',
      kind: 'command',
      candidates: [
        {
          command: process.execPath,
          args: [
            '-e',
            "const line='x'.repeat(1023)+'\\n';setInterval(()=>process.stdout.write(line.repeat(16)),5)",
          ],
        },
      ],
      cwd: dir,
      env: { ...process.env } as Record<string, string>,
      cols: 80,
      rows: 24,
      journal: { directory: join(dir, 'journal') },
      outputCapBytes: 64 * 1024,
    });
    await vi.waitFor(async () => {
      const info = (await host.handle({
        op: 'attach',
        workloadId: 'chatty',
      })) as WorkloadInfo;
      expect(info.state).toBe('exited');
    }, WAIT);
    // The journal is closed; read it from disk as a core does.
    const journal = new TerminalJournal(join(dir, 'journal'));
    await journal.load();
    const read = await journal.read(0, 1024 * 1024);
    const bytes = read.records.reduce(
      (sum, record) => sum + Buffer.byteLength(record.data),
      0,
    );
    expect(bytes).toBeGreaterThan(0);
    expect(bytes).toBeLessThanOrEqual(64 * 1024);
  }, 60_000);

  it('runs an agent ACP terminal as a command workload that survives a core restart', async () => {
    const home = makeTempDir('workload-acp-');
    const root = await realpath(makeTempDir('workload-acp-root-'));
    const { host, routes } = startHost();
    const first = connect(host, routes);
    const before = core(home, root, first);
    const client = createACPBridgeClient({
      cwd: root,
      terminals: new Map(),
      sessionTerminals: new AcpSessionTerminals(
        before,
        agentScope,
        root,
        () => ({
          threadId: 'agent',
          confinement: 'host',
        }),
      ),
      terminalConfinement: () => 'host',
      approvalRegistry: new ApprovalRegistry({
        info() {},
        warn() {},
        error() {},
        debug() {},
      } as never),
      getActiveWriter: () => null,
      nextTerminalId: () => 'acp-term-1',
      onSessionUpdate: async () => {},
      onExtNotification: () => {},
      onExtMethod: async () => ({}),
    });
    const { terminalId } = (await client.createTerminal({
      sessionId: 's',
      command: process.execPath,
      args: [
        '-e',
        "console.log('ready');process.stdin.on('data',d=>{console.log('got-'+String(d).trim());process.exit(4)})",
      ],
    })) as { terminalId: string };
    await vi.waitFor(async () => {
      const out = await client.terminalOutput({ sessionId: 's', terminalId });
      expect(out.output).toContain('ready');
      expect(out.exitStatus).toBeNull();
    }, WAIT);
    const [opened] = await before.listObservable('operator');
    expect(opened).toMatchObject({ kind: 'command', status: 'running' });
    const workload = (await host.handle({
      op: 'attach',
      workloadId: opened!.terminalId,
    })) as WorkloadInfo;
    expect(workload).toMatchObject({ kind: 'command', state: 'running' });

    // The core hands off: the command lives on in the workload host.
    await before.dispose();
    first.close();
    expect(pidAlive(workload.pid)).toBe(true);

    // The next core reattaches it; the operator can watch and take it over.
    const after = core(home, root, connect(host, routes));
    const [listed] = await after.listObservable('operator');
    expect(listed).toMatchObject({
      terminalId: opened!.terminalId,
      kind: 'command',
      status: 'running',
      pid: workload.pid,
    });
    await after.write('operator', agentScope, opened!.terminalId, 'go\n');
    await vi.waitFor(async () => {
      const [record] = await after.listObservable('operator');
      expect(record).toMatchObject({ status: 'exited', exitCode: 4 });
    }, WAIT);
    const replay = (
      await after.read('operator', agentScope, opened!.terminalId)
    ).journal.records
      .map((record) => record.data)
      .join('');
    expect(count(replay, 'ready')).toBe(1);
    expect(count(replay, 'got-go')).toBe(1);
    await after.dispose();
  }, 60_000);

  it('reports a command workload ended at its output cap through the core', async () => {
    const home = makeTempDir('workload-command-cap-');
    const root = await realpath(makeTempDir('workload-command-cap-root-'));
    const { host, routes } = startHost();
    const sessions = core(home, root, connect(host, routes));
    const { terminalId, exited } = await sessions.openInternal(scope, {
      cwd: root,
      cols: 80,
      rows: 24,
      kind: 'command',
      outputCapBytes: 64 * 1024,
      launch: {
        file: process.execPath,
        args: [
          '-e',
          "const line='x'.repeat(1023)+'\\n';setInterval(()=>process.stdout.write(line.repeat(16)),5)",
        ],
      },
    });
    expect((await exited).outputCapped).toBe(true);
    const output = (
      await sessions.readInternal(scope, terminalId)
    ).journal.records
      .map((record) => record.data)
      .join('');
    expect(Buffer.byteLength(output)).toBeGreaterThan(0);
    expect(Buffer.byteLength(output)).toBeLessThanOrEqual(64 * 1024);
    await sessions.dispose();
  }, 60_000);

  it('restarts a workload shell under the same id, continuing its journal in a new segment', async () => {
    const home = makeTempDir('workload-restart-');
    const root = await realpath(makeTempDir('workload-restart-root-'));
    await mkdir(join(root, 'sub'));
    const { host, routes } = startHost();
    const sessions = core(home, root, connect(host, routes));
    const opened = await sessions.open('operator', scope, {
      cols: 80,
      rows: 24,
    });
    const id = opened.terminalId;
    await sessions.write('operator', scope, id, SET_MARK + mark('first'));
    await vi.waitFor(
      async () => expect(count(await text(sessions, id), 'first-mark')).toBe(1),
      WAIT,
    );
    await expect(
      sessions.restart('operator', scope, id, { subdirectory: '..' }),
    ).rejects.toThrow('outside its binding');

    const restarted = await sessions.restart('operator', scope, id, {
      subdirectory: 'sub',
    });
    expect(restarted).toMatchObject({
      terminalId: id,
      status: 'running',
      cwd: join(root, 'sub'),
    });
    expect(restarted.pid).not.toBe(opened.pid);
    expect(pidAlive(opened.pid as number)).toBe(false);
    const afterSeq = restarted.restart!.afterSeq;
    await sessions.write('operator', scope, id, SET_MARK + mark('second'));
    await vi.waitFor(async () => {
      const tail = await text(sessions, id, afterSeq);
      expect(count(tail, 'second-mark')).toBe(1);
      expect(tail).not.toContain('first-mark');
    }, WAIT);
    const all = await sessions.read('operator', scope, id);
    const seqs = all.journal.records.map((record) => record.seq);
    expect(seqs).toEqual(seqs.map((_, index) => index + 1));
    expect(
      count(all.journal.records.map((r) => r.data).join(''), 'first-mark'),
    ).toBe(1);
    await sessions.close('operator', scope, id);
    const segments = (
      await readdir(join(home, 'terminal-journals', id))
    ).filter((name) => name.endsWith('.jsonl'));
    expect(segments.length).toBeGreaterThanOrEqual(2);
    await sessions.dispose();
  }, 60_000);
});
