/**
 * An engine installer's terminal is the installer route's alone to run. Every
 * other caller may watch one and nothing more, whatever the host's authority
 * says: input, resize, close, restart, a new shell in its project, history
 * list, usage and delete are all refused or leave it out. Stop is the route's
 * own `closeInternal`. A fake shell host keeps this off any native backend.
 */
import { afterEach, describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import type { IPtyProcess } from '../../../domain/pty-adapter.js';
import type { ShellHost } from '../shell-host.js';
import {
  ENGINE_INSTALL_PROJECT_ID,
  TerminalSessions,
} from '../terminal-sessions.js';

const temp = trackTempDirs();
const installer = {
  projectId: ENGINE_INSTALL_PROJECT_ID,
  bindingKey: 'install:fixture',
};
const ordinary = { projectId: 'project-a', bindingKey: 'project' };
const OPERATION_ID = '00000000-0000-4000-8000-0000000000a1';

/** A shell that stays until it is killed. */
class StayingProcess implements IPtyProcess {
  pid = 5000 + Math.floor(Math.random() * 1000);
  private data = new Set<(data: string) => void>();
  private exits = new Set<
    (event: { exitCode: number; signal: number | null }) => void
  >();
  constructor() {
    setTimeout(() => {
      for (const listener of this.data) listener('installing…\r\n');
    }, 5);
  }
  write() {}
  resize() {}
  kill() {
    for (const exit of [...this.exits]) exit({ exitCode: 0, signal: null });
    this.exits.clear();
  }
  onData(cb: (data: string) => void) {
    this.data.add(cb);
    return () => this.data.delete(cb);
  }
  onExit(cb: (event: { exitCode: number; signal: number | null }) => void) {
    this.exits.add(cb);
    return () => this.exits.delete(cb);
  }
}

const opened: TerminalSessions<string>[] = [];
afterEach(async () => {
  for (const sessions of opened.splice(0)) await sessions.dispose();
});

async function setup() {
  const home = temp('terminal-installer-readonly-');
  const host: ShellHost = { spawn: async () => new StayingProcess() };
  // A host authority that allows everything: the reservation is the service's.
  const sessions = new TerminalSessions<string>(home, host, {
    authorize: () => true,
    resolveRoot: async () => home,
  });
  opened.push(sessions);
  const started = await sessions.openInternal(installer, {
    cwd: home,
    cols: 80,
    rows: 24,
    maxRuntimeMs: 60_000,
    operationId: OPERATION_ID,
    launch: { file: 'fixture', args: [] },
  });
  const ordinaryShell = await sessions.open('operator', ordinary, {
    cols: 80,
    rows: 24,
  });
  return { sessions, terminalId: started.terminalId, ordinaryShell };
}

describe('an engine installer terminal', () => {
  test('can be watched through the ordinary read', async () => {
    const { sessions, terminalId } = await setup();
    await new Promise((resolve) => setTimeout(resolve, 30));
    const read = await sessions.read('operator', installer, terminalId);
    expect(
      read.journal.records.map((record) => record.data).join(''),
    ).toContain('installing');
    // The view carries nothing only an operator gets (the working folder).
    expect(read).not.toHaveProperty('cwd');
  });

  test.each([
    [
      'input',
      (s: TerminalSessions<string>, id: string) =>
        s.write('operator', installer, id, 'x'),
    ],
    [
      'resize',
      (s: TerminalSessions<string>, id: string) =>
        s.resize('operator', installer, id, 100, 30),
    ],
    [
      'close',
      (s: TerminalSessions<string>, id: string) =>
        s.close('operator', installer, id),
    ],
    [
      'restart',
      (s: TerminalSessions<string>, id: string) =>
        s.restart('operator', installer, id),
    ],
    [
      'a new shell in its project',
      (s: TerminalSessions<string>) =>
        s.open('operator', installer, { cols: 80, rows: 24 }),
    ],
  ])('refuses %s, whatever the host authority says', async (_name, act) => {
    const { sessions, terminalId } = await setup();
    await expect(act(sessions, terminalId)).rejects.toThrow(/refused/i);
    // Still running: nothing above reached it.
    const list = await sessions.list('operator', installer);
    expect(list.map((entry) => entry.status)).toEqual(['running']);
  });

  test('is left out of the generic history, usage and delete', async () => {
    const { sessions, terminalId, ordinaryShell } = await setup();
    const observable = await sessions.listObservable('operator');
    expect(observable.map((entry) => entry.terminalId)).toEqual([
      ordinaryShell.terminalId,
    ]);
    const usage = await sessions.usage('operator');
    expect(usage.projects.map((entry) => entry.projectId)).toEqual([
      ordinary.projectId,
    ]);
    // End it, then try to delete its history the generic way.
    await sessions.closeInternal(installer, terminalId);
    const cleared = await sessions.clearHistory('operator');
    expect(cleared.cleared).toBe(0);
    const list = await sessions.list('operator', installer);
    expect(list).toHaveLength(1);
    expect(list[0]?.status).toBe('exited');
  });

  test('is ended by the installer route’s own close, for its own scope only', async () => {
    const { sessions, terminalId } = await setup();
    await expect(
      sessions.closeInternal(
        { projectId: ENGINE_INSTALL_PROJECT_ID, bindingKey: 'install:other' },
        terminalId,
      ),
    ).rejects.toThrow(/not found/i);
    await sessions.closeInternal(installer, terminalId);
    const list = await sessions.list('operator', installer);
    expect(list[0]?.status).toBe('exited');
  });

  test('the close re-checks its caller inside the service queue, after waiting behind other terminal work', async () => {
    const { sessions, terminalId } = await setup();
    // A second installer, closed first, whose own last look holds the queue.
    const other = {
      projectId: ENGINE_INSTALL_PROJECT_ID,
      bindingKey: 'install:other',
    };
    const second = await sessions.openInternal(other, {
      cwd: '.',
      cols: 80,
      rows: 24,
      maxRuntimeMs: 60_000,
      launch: { file: 'fixture', args: [] },
    });
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let allowed = true;
    const blocker = sessions.closeInternal(
      other,
      second.terminalId,
      () => held,
    );
    // Queued behind the blocker: the caller was admitted when it asked.
    const queued = sessions.closeInternal(installer, terminalId, () => {
      if (!allowed) throw new Error('credential changed');
    });
    const outcome = queued.then(
      () => 'closed',
      (error: Error) => error.message,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    // While it waits, the credential is withdrawn.
    allowed = false;
    release();
    await blocker;
    expect(await outcome).toBe('credential changed');
    // Nothing stopped it.
    const list = await sessions.list('operator', installer);
    expect(list.map((entry) => entry.status)).toEqual(['running']);
  });

  test('the close stops only the attempt the caller selected', async () => {
    const { sessions, terminalId } = await setup();
    await expect(
      sessions.closeInternal(installer, terminalId, undefined, {
        operationId: '00000000-0000-4000-8000-0000000000b2',
      }),
    ).rejects.toThrow(/not found/i);
    expect(
      (await sessions.list('operator', installer)).map((entry) => entry.status),
    ).toEqual(['running']);
    await sessions.closeInternal(installer, terminalId, undefined, {
      operationId: OPERATION_ID,
    });
    expect(
      (await sessions.list('operator', installer)).map((entry) => entry.status),
    ).toEqual(['exited']);
  });

  test('a launch is active while its process lives and not after it exits', async () => {
    const { sessions, terminalId } = await setup();
    const before = await sessions.listInternal(ENGINE_INSTALL_PROJECT_ID);
    expect(
      before.find((entry) => entry.terminalId === terminalId),
    ).toMatchObject({ status: 'running', active: true });
    await sessions.closeInternal(installer, terminalId);
    const after = await sessions.listInternal(ENGINE_INSTALL_PROJECT_ID);
    expect(
      after.find((entry) => entry.terminalId === terminalId),
    ).toMatchObject({ status: 'exited', active: false });
  });

  test('an ordinary terminal is unaffected', async () => {
    const { sessions, ordinaryShell } = await setup();
    await expect(
      sessions.write('operator', ordinary, ordinaryShell.terminalId, 'ls\r'),
    ).resolves.toBeUndefined();
  });
});
