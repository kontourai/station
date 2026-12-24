import { existsSync } from 'node:fs';
import * as fileSystem from 'node:fs/promises';
import {
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { z } from 'zod/v3';
import { scaleLivenessMs } from '../../../../scripts/lib/liveness-scale.mjs';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileTerminalHistoryStore } from '../../../adapters/file-terminal-history-store.js';
import { NodePtyAdapter } from '../../../adapters/node-pty-adapter.js';
import { createTerminalSessionRoutes } from '../../../routes/projects/terminal-session-routes.js';
import { InProcessShellHost } from '../shell-host.js';
import {
  TerminalJournal,
  type TerminalJournalOptions,
} from '../terminal-journal.js';
import { TerminalSessions } from '../terminal-sessions.js';
import {
  cat,
  line,
  nodeProgram,
  print,
  printCwd,
  SHELL,
  shown,
  windows,
} from './fixtures/real-shell.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, appendFile: vi.fn(actual.appendFile) };
});

const makeTempDir = trackTempDirs();
const scope = { projectId: 'project-a', bindingKey: 'project' };
const dimensions = { cols: 80, rows: 24 };

// Real shells: /bin/sh on POSIX, cmd.exe on ConPTY on Windows. Cases that
// depend on POSIX job control (fork, setsid, HUP, `ps`) are POSIX-only.
describe('durable terminal sessions with real node-pty', () => {
  let home: string;
  let root: string;
  let sessions: TerminalSessions<Request>;
  let routes: ReturnType<typeof createTerminalSessionRoutes>;
  const grants = new Map<string, 'operate' | 'observe'>();
  const projectGrants = new Map<string, readonly string[]>();
  const request = (principal = 'operator') =>
    new Request('http://localhost:43994', {
      headers: { 'x-test-principal': principal },
    });
  const principalOf = (req: Request) =>
    req.headers.get('x-test-principal') ?? '';

  function create(
    options: Partial<TerminalJournalOptions> = {},
    limits: {
      maxSessions?: number;
      maxDiskBytes?: number;
      maxTailBytes?: number;
    } = {},
    shell: string | (() => string) = SHELL,
  ) {
    sessions = new TerminalSessions(
      home,
      new InProcessShellHost(new NodePtyAdapter(), () =>
        typeof shell === 'string' ? shell : shell(),
      ),
      {
        authorize: (principal, target, operation) => {
          const grant = grants.get(principalOf(principal));
          return (
            ['project-a', 'project-b'].includes(target.projectId) &&
            (projectGrants
              .get(principalOf(principal))
              ?.includes(target.projectId) ??
              true) &&
            ['project', 'thread:one'].includes(target.bindingKey) &&
            (grant === 'operate' ||
              (grant === 'observe' && operation === 'observe'))
          );
        },
        resolveRoot: async (_principal, target) =>
          target.projectId === 'project-a' ? root : join(home, 'b'),
      },
      options,
      limits,
    );
    routes = createTerminalSessionRoutes(
      sessions,
      (slug) => (slug === 'alpha' ? 'project-a' : 'project-b'),
      (req) => grants.has(principalOf(req)),
    );
  }

  async function call(
    path: string,
    method = 'GET',
    body?: unknown,
    principal = 'operator',
  ) {
    return routes.request(
      `http://localhost:43994/alpha/terminal-sessions${path}`,
      {
        method,
        headers: {
          'content-type': 'application/json',
          'x-test-principal': principal,
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      },
    );
  }

  async function output(id: string, marker: string) {
    await expect
      .poll(
        async () => {
          const snapshot = await sessions.read(request(), scope, id);
          return shown(
            snapshot.journal.records.map((record) => record.data).join(''),
          );
        },
        { timeout: 10_000 },
      )
      .toContain(marker);
    return sessions.read(request(), scope, id);
  }

  async function exited(id: string, targetScope = scope) {
    await expect
      .poll(
        async () =>
          (await sessions.list(request(), targetScope)).find(
            (record) => record.terminalId === id,
          )?.status,
        { timeout: 10000 },
      )
      .toBe('exited');
  }

  beforeEach(async () => {
    home = makeTempDir('station-terminal-3994-');
    root = join(home, 'a');
    await mkdir(root);
    await mkdir(join(home, 'b'));
    grants.clear();
    projectGrants.clear();
    grants.set('operator', 'operate');
    grants.set('observer', 'observe');
    create();
  });

  afterEach(async () => {
    await sessions.dispose();
    vi.mocked(fileSystem.appendFile).mockReset();
    vi.restoreAllMocks();
  });

  test('reconnect resumes a live PTY and a new service reads its durable identity and output without re-running it', async () => {
    const first = await sessions.open(request(), scope, dimensions);
    expect(first.terminalId).toMatch(/^[0-9a-f-]{36}$/);
    await sessions.write(
      request(),
      scope,
      first.terminalId,
      line(print('proof:', 'first')),
    );
    const before = await output(first.terminalId, 'proof:first');
    const reconnect = await call(
      `/${first.terminalId}?fromSeq=${before.journal.lastSeq}`,
    );
    expect(reconnect.status).toBe(200);
    await sessions.write(
      request(),
      scope,
      first.terminalId,
      line(print('proof:', 'second')),
    );
    await output(first.terminalId, 'proof:second');
    const resumed = await sessions.read(
      request(),
      scope,
      first.terminalId,
      before.journal.lastSeq,
    );
    expect(resumed.pid).toBe(first.pid);
    expect(
      resumed.journal.records.every(
        (record) => record.seq > before.journal.lastSeq,
      ),
    ).toBe(true);
    expect(
      resumed.journal.records.map((record) => record.data).join(''),
    ).not.toContain('proof:first');
    await sessions.dispose();
    create();
    const restored = await sessions.read(request(), scope, first.terminalId);
    expect(restored.status).toBe('exited');
    expect(restored.pid).toBeNull();
    expect(
      shown(restored.journal.records.map((record) => record.data).join('')),
    ).toContain('proof:second');
    await expect(
      sessions.write(
        request(),
        scope,
        first.terminalId,
        'echo should-not-run\r',
      ),
    ).rejects.toThrow('ended');
  });

  test("deleting a Project ends its shells in every binding and no other Project's", async () => {
    const otherScope = { projectId: 'project-b', bindingKey: 'project' };
    const threadScope = { projectId: 'project-a', bindingKey: 'thread:one' };
    const deleted = await sessions.open(request(), scope, dimensions);
    const deletedThread = await sessions.open(
      request(),
      threadScope,
      dimensions,
    );
    const kept = await sessions.open(request(), otherScope, dimensions);
    expect(await sessions.endProject('project-a')).toBe(2);
    for (const [id, target] of [
      [deleted.terminalId, scope],
      [deletedThread.terminalId, threadScope],
    ] as const) {
      const record = (await sessions.list(request(), target)).find(
        (item) => item.terminalId === id,
      );
      expect(record?.status).toBe('exited');
      await expect(
        sessions.write(request(), target, id, 'echo late\r'),
      ).rejects.toThrow('ended');
    }
    await sessions.write(
      request(),
      otherScope,
      kept.terminalId,
      line(print('still:', 'alive')),
    );
    await expect
      .poll(
        async () =>
          shown(
            (
              await sessions.read(request(), otherScope, kept.terminalId)
            ).journal.records
              .map((record) => record.data)
              .join(''),
          ),
        { timeout: 10_000 },
      )
      .toContain('still:alive');
    expect(await sessions.endProject('project-a')).toBe(0);
  });

  test('cwd traversal and symlink escapes are refused before a real shell starts', async () => {
    // A junction needs no symlink privilege on Windows.
    await symlink(
      join(home, 'b'),
      join(root, 'escape'),
      windows ? 'junction' : 'dir',
    );
    for (const subdirectory of ['../b', 'escape', join(home, 'b')]) {
      const response = await call('', 'POST', {
        ...dimensions,
        subdirectory,
      });
      expect(response.status).toBe(403);
    }
    expect(await sessions.list(request(), scope)).toEqual([]);
    await mkdir(join(root, 'inside'));
    const allowed = await sessions.open(request(), scope, {
      ...dimensions,
      subdirectory: 'inside',
    });
    await sessions.write(
      request(),
      scope,
      allowed.terminalId,
      windows ? line(printCwd('cwd:')) : 'printf \'cwd:%s\\n\' "$PWD"\r',
    );
    const canonical = await realpath(join(root, 'inside'));
    const snapshot = await output(allowed.terminalId, `cwd:${canonical}`);
    expect(snapshot.cwd).toBe(canonical);
  });

  test('a principal granted both Projects and bindings cannot name a terminal through another scope', async () => {
    const opened = await sessions.open(request(), scope, dimensions);
    const otherProject = await routes.request(
      `http://localhost:43994/beta/terminal-sessions/${opened.terminalId}`,
      { headers: { 'x-test-principal': 'operator' } },
    );
    expect(otherProject.status).toBe(403);
    const otherBinding = await call(
      `/${opened.terminalId}?bindingKey=thread:one`,
    );
    expect(otherBinding.status).toBe(403);
    for (const target of [
      { projectId: 'project-b', bindingKey: 'project' },
      { projectId: 'project-a', bindingKey: 'thread:one' },
    ]) {
      await expect(
        sessions.write(request(), target, opened.terminalId, 'echo escaped\r'),
      ).rejects.toThrow('not found');
      await expect(
        sessions.resize(request(), target, opened.terminalId, 90, 30),
      ).rejects.toThrow('not found');
      await expect(
        sessions.close(request(), target, opened.terminalId),
      ).rejects.toThrow('not found');
    }
    await sessions.write(
      request(),
      scope,
      opened.terminalId,
      line(print('scope:', 'alive')),
    );
    await output(opened.terminalId, 'scope:alive');
  });

  test('observers can read but cannot create, type, resize or close; revoked principals cannot read', async () => {
    const opened = await sessions.open(request(), scope, dimensions);
    expect(
      (await call(`/${opened.terminalId}`, 'GET', undefined, 'observer'))
        .status,
    ).toBe(200);
    expect((await call('', 'POST', dimensions, 'observer')).status).toBe(403);
    expect(
      (
        await call(
          `/${opened.terminalId}/input`,
          'POST',
          { data: line(print('observer:', 'wrote')) },
          'observer',
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await call(
          `/${opened.terminalId}/resize`,
          'POST',
          dimensions,
          'observer',
        )
      ).status,
    ).toBe(403);
    expect(
      (await call(`/${opened.terminalId}`, 'DELETE', undefined, 'observer'))
        .status,
    ).toBe(403);
    grants.delete('operator');
    await expect(
      sessions.read(request(), scope, opened.terminalId),
    ).rejects.toThrow('refused');
    grants.set('operator', 'operate');
    await sessions.write(
      request(),
      scope,
      opened.terminalId,
      line(print('operator:', 'wrote')),
    );
    const snapshot = await output(opened.terminalId, 'operator:wrote');
    expect(
      snapshot.journal.records.map((record) => record.data).join(''),
    ).not.toContain('observer:wrote');
  });

  test('disk and memory journals bound lines and UTF-8 bytes and signal a lost resume window', async () => {
    await sessions.dispose();
    create({
      maxBytes: 4096,
      maxLines: 12,
      tailBytes: 1024,
      tailLines: 4,
      segmentBytes: 1024,
    });
    const opened = await sessions.open(request(), scope, dimensions);
    await sessions.write(
      request(),
      scope,
      opened.terminalId,
      windows
        ? line(
            await nodeProgram(
              root,
              'lines.js',
              "process.stdout.write('界🙂0123456789\\n'.repeat(160)+'bounds:'+'done')",
            ),
            'exit',
          )
        : "i=0; while [ $i -lt 160 ]; do printf '界🙂0123456789\\n'; i=$((i+1)); done; printf '%s%s' 'bounds:' 'done'; exit\r",
    );
    const snapshot = await output(opened.terminalId, 'bounds:done');
    await exited(opened.terminalId);
    const text = snapshot.journal.records.map((record) => record.data).join('');
    expect(snapshot.journal.reset).toBe(true);
    // The line limit is what stays; one more record can be waiting to go.
    expect(text.split('\n').length).toBeLessThanOrEqual(12 + 4 + 1);
    expect(text).not.toContain('\ufffd');
    const directory = join(home, 'terminal-journals', opened.terminalId);
    const files = (await readdir(directory)).filter((name) =>
      name.endsWith('.jsonl'),
    );
    const sizes = await Promise.all(
      files.map(async (name) => (await stat(join(directory, name))).size),
    );
    expect(sizes.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(4096);
    // The ended shell's final record: ConPTY resets the window title after
    // the marker, so the marker's snapshot need not hold the last record.
    const last = (
      await sessions.read(request(), scope, opened.terminalId)
    ).journal.records.at(-1)!;
    expect(
      (await sessions.read(request(), scope, opened.terminalId, last.seq))
        .journal.records,
    ).toEqual([]);
    await sessions.dispose();
    create({ persist: false, tailBytes: 1024, tailLines: 4 });
    const memory = await sessions.open(request(), scope, dimensions);
    await sessions.write(
      request(),
      scope,
      memory.terminalId,
      windows
        ? line(
            await nodeProgram(
              root,
              'lines.js',
              "process.stdout.write('界🙂0123456789\\n'.repeat(160)+'memory:'+'done')",
            ),
            'exit',
          )
        : "i=0; while [ $i -lt 160 ]; do printf '界🙂0123456789\\n'; i=$((i+1)); done; printf '%s%s' 'memory:' 'done'; exit\r",
    );
    const memoryText = (
      await output(memory.terminalId, 'memory:done')
    ).journal.records
      .map((record) => record.data)
      .join('');
    await exited(memory.terminalId);
    expect(Buffer.byteLength(memoryText)).toBeLessThanOrEqual(1024);
    expect(memoryText.split('\n').length).toBeLessThanOrEqual(4 + 4 + 1);
    expect(memoryText).not.toContain('\ufffd');
    expect(await readdir(join(home, 'terminal-journals'))).not.toContain(
      memory.terminalId,
    );
  });

  test.each([
    { storage: 'disk', persist: true, cap: 4096 },
    { storage: 'memory', persist: false, cap: 1024 },
  ])(
    'newline-free Unicode output hits the byte cap independently of the line cap ($storage)',
    async ({ persist, cap }) => {
      await sessions.dispose();
      create({
        persist,
        maxBytes: 4096,
        maxLines: 100000,
        tailBytes: 1024,
        tailLines: 100000,
        segmentBytes: 1024,
      });
      const opened = await sessions.open(request(), scope, dimensions);
      await sessions.write(
        request(),
        scope,
        opened.terminalId,
        windows
          ? line(
              await nodeProgram(
                root,
                'bytes.js',
                "process.stdout.write('界🙂'.repeat(4096)+'bytes:'+'done')",
              ),
              'exit',
            )
          : "i=0; while [ $i -lt 4096 ]; do printf '界🙂'; i=$((i+1)); done; printf '%s%s' 'bytes:' 'done'; exit\r",
      );
      const snapshot = await output(opened.terminalId, 'bytes:done');
      await exited(opened.terminalId);
      const text = snapshot.journal.records
        .map((record) => record.data)
        .join('');
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(cap);
      for (const record of snapshot.journal.records)
        expect(Buffer.from(record.data).toString('utf8')).toBe(record.data);
      expect(text).not.toContain('\ufffd');
      expect(snapshot.journal.reset).toBe(true);
      const directory = join(home, 'terminal-journals', opened.terminalId);
      if (persist) {
        const sizes = await Promise.all(
          (await readdir(directory)).map(
            async (name) => (await stat(join(directory, name))).size,
          ),
        );
        expect(sizes.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(4096);
      } else
        await expect(stat(directory)).rejects.toMatchObject({
          code: 'ENOENT',
        });
    },
  );

  test('each persisted output record contains complete UTF-8 code points at a chunk boundary', async () => {
    const directory = join(home, 'code-points');
    const journal = new TerminalJournal(directory, { segmentBytes: 1024 });
    await journal.load();
    const text = `${'x'.repeat(125)}🙂`;
    await journal.append(text);
    const restored = new TerminalJournal(directory, { segmentBytes: 1024 });
    await restored.load();
    const records = (await restored.read()).records;
    expect(records.map((record) => record.data).join('')).toBe(text);
    for (const record of records)
      expect(Buffer.from(record.data).toString('utf8')).toBe(record.data);
  });

  test('queries split across callbacks and surrogate pairs are sanitized before numbering and persistence', async () => {
    const journal = new TerminalJournal(join(home, 'filter'));
    await journal.load();
    await journal.append('visible\x1b[');
    await journal.append('\x006n\x1b]0');
    await journal.append(
      '10;?\x07\x1b]0011;?\x1b\\\x1b]00012;?\x07\x1bP0$qm\x1b\\\x1bP01+q544e\x1b\\\x1b[',
    );
    await journal.append('6n\x1b[?1u\x1b[>0q\x1b[?1$p\x1b]10;');
    await journal.append('?\x07\x1b[\x006n\x1b\x1b[');
    await journal.append(
      '6n\x1b\x00[6n\x1bP$\x00qm\x1b\\\x1b]0;unfinished\x1b]10;?\x07\x1b]10;',
    );
    await journal.append('?\x07\x1b]11;rgb:ff/ff/ff\x1b');
    await journal.append('\\\x1bP>|version\x1b\\\x1b[31mred\x1b[0m\ud83d');
    await journal.append('\ude42done');
    const replay = await journal.read();
    expect(replay.records.map((record) => record.data).join('')).toBe(
      'visible\x1b[31mred\x1b[0m🙂done',
    );
    expect(replay.records.map((record) => record.seq)).toEqual([1, 2, 3]);
    const restored = new TerminalJournal(join(home, 'filter'));
    await restored.load();
    expect((await restored.read()).records).toEqual(replay.records);
  });

  test.each([
    ['nested C1 CSI', '\x1b[\x9b6n'],
    ['OSC interrupted by C1 CSI', '\x1b]0;discard\x9b6n'],
    ['DCS interrupted by C1 CSI', '\x1bPdiscard\x9b6n'],
    ['CSI interrupted by C1 OSC', '\x1b[\x9d010;?\x07'],
    ['palette query', '\x1b]4;1;?\x07'],
    ['clipboard query', '\x1b]52;c;?\x07'],
    ['modifier-key query', '\x1b[?4m'],
    ['graphics query', '\x1b[?1;1;0S'],
    ['window-size query', '\x1b[18t'],
    ['legacy device attributes', '\x1bZ'],
    ['answerback', '\x05'],
    ['parameterized status string', '\x1bP0$qm\x1b\\'],
    ['nested C1 DCS', '\x1b[\x90$qm\x9c'],
    ['mode query with subparameters', '\x1b[?1:2$p'],
    ['DCS interrupted by C1 OSC', '\x1bPdiscard\x9d0012;?\x9c'],
    ['application string interrupted by C1 CSI', '\x1b_\x9b6n'],
  ])(
    'reply-producing %s is omitted whole and split across persisted callbacks',
    async (_name, query) => {
      for (const [index, chunks] of [[query], [...query]].entries()) {
        const directory = join(home, `query-${index}`);
        const journal = new TerminalJournal(directory);
        await journal.load();
        await journal.append('left');
        for (const chunk of chunks) await journal.append(chunk);
        await journal.append('right');
        expect(
          (await journal.read()).records.map((record) => record.data).join(''),
        ).toBe('leftright');
        const restored = new TerminalJournal(directory);
        await restored.load();
        expect(
          (await restored.read()).records.map((record) => record.data).join(''),
        ).toBe('leftright');
      }
    },
  );

  test('replay retains supported rendering controls, titles and hyperlinks while omitting unsupported controls', async () => {
    const directory = join(home, 'rendering');
    const journal = new TerminalJournal(directory);
    await journal.load();
    const rendering =
      '\x1b7\x1b[2J\x1b[31mred\x1b[0m\x1b[?2004h\x1b[3 q\x1b]0;title\x07\x1b]8;;https://example.com\x1b\\label\x1b]8;;\x1b\\\x1b(B\x1b8';
    await journal.append(rendering);
    await journal.append('\x1b%@\x1bP1;2qgraphics\x1b\\');
    const restored = new TerminalJournal(directory);
    await restored.load();
    expect(
      (await restored.read()).records.map((record) => record.data).join(''),
    ).toBe(rendering);
  });

  test('tail line accounting treats partial callback records as one continuous line', async () => {
    const journal = new TerminalJournal(join(home, 'tail'), {
      persist: false,
      tailBytes: 1024,
      tailLines: 2,
    });
    await journal.load();
    for (const part of ['kept', ' as', ' one', ' line'])
      await journal.append(part);
    expect(
      (await journal.read()).records.map((record) => record.data).join(''),
    ).toBe('kept as one line');
    await journal.append('\nnew');
    expect(
      (await journal.read()).records.map((record) => record.data).join(''),
    ).toBe('kept as one line\nnew');
  });

  test('migrates the current history filename once into the first sanitized journal segment', async () => {
    const history = new FileTerminalHistoryStore(
      join(home, 'terminal-history'),
    );
    await history.save(
      'alpha:old_terminal',
      'legacy🙂\n\x1b[6n\x1b]10;?\x07safe\n',
      'project-a',
    );
    const opened = await sessions.open(request(), scope, {
      ...dimensions,
      legacy: { projectSlug: 'alpha', terminalId: 'old_terminal' },
    });
    expect(opened.journal.records[0]?.data).toBe('legacy🙂\nsafe\n');
    await sessions.write(request(), scope, opened.terminalId, 'exit\r');
    await exited(opened.terminalId);
    await sessions.dispose();
    await history.save('alpha:old_terminal', 'must not import twice\n');
    create();
    const mapped = await sessions.open(request(), scope, {
      ...dimensions,
      legacy: { projectSlug: 'alpha', terminalId: 'old_terminal' },
    });
    expect(mapped.terminalId).toBe(opened.terminalId);
    const replay = mapped.journal.records.map((record) => record.data).join('');
    expect(replay.match(/legacy🙂/g)).toHaveLength(1);
    expect(replay).not.toContain('must not import twice');
    const metadata = JSON.parse(
      await readFile(join(home, 'terminal-sessions.json'), 'utf8'),
    );
    expect(metadata).toHaveLength(1);
    await expect(
      sessions.open(
        request(),
        { projectId: 'project-b', bindingKey: 'project' },
        {
          ...dimensions,
          legacy: { projectSlug: 'alpha', terminalId: 'old_terminal' },
        },
      ),
    ).rejects.toThrow('Ambiguous');
  });

  test('oversized unowned legacy history can be rewritten without inventing provenance', async () => {
    const directory = join(home, 'terminal-history');
    await mkdir(directory);
    const path = join(directory, 'alpha-big.txt');
    await writeFile(path, 'x'.repeat(2 * 1024 * 1024 + 1));
    const history = new FileTerminalHistoryStore(directory);
    await expect(
      history.loadForProject('alpha:big', 'project-a'),
    ).rejects.toThrow('import bound');
    await history.save('alpha:big', 'bounded tail\n', 'project-a');
    expect(await readFile(path, 'utf8')).toBe('bounded tail\n');
    expect((await history.loadForProject('alpha:big', 'project-a')).state).toBe(
      'unavailable',
    );
  });

  test('a wrong first claimant, an unowned raw history and changed history bytes cannot be imported', async () => {
    const history = new FileTerminalHistoryStore(
      join(home, 'terminal-history'),
    );
    await history.save(
      'alpha-beta:default',
      'other Project secret\n',
      'project-b',
    );
    await expect(
      sessions.open(request(), scope, {
        ...dimensions,
        legacy: { projectSlug: 'alpha', terminalId: 'beta-default' },
      }),
    ).rejects.toThrow('ownership unavailable');
    await writeFile(
      join(home, 'terminal-history', 'alpha-raw.txt'),
      'unowned old history\n',
    );
    await expect(
      sessions.open(request(), scope, {
        ...dimensions,
        legacy: { projectSlug: 'alpha', terminalId: 'raw' },
      }),
    ).rejects.toThrow('ownership unavailable');
    await history.save('alpha:raw', 'rewritten old history\n', 'project-a');
    await expect(
      sessions.open(request(), scope, {
        ...dimensions,
        legacy: { projectSlug: 'alpha', terminalId: 'raw' },
      }),
    ).rejects.toThrow('ownership unavailable');
    await history.save('alpha:changed', 'original\n', 'project-a');
    await writeFile(
      join(home, 'terminal-history', 'alpha-changed.txt'),
      'changed behind receipt\n',
    );
    await expect(
      sessions.open(request(), scope, {
        ...dimensions,
        legacy: { projectSlug: 'alpha', terminalId: 'changed' },
      }),
    ).rejects.toThrow('ownership unavailable');
    expect(await sessions.list(request(), scope)).toEqual([]);
  });

  // fork, setsid and the controlling-tty census are POSIX; the Windows
  // process-tree case follows.
  test.skipIf(windows).each(['reparented tty', 'detached session'])(
    'close accounts for a %s job on a real PTY',
    async (kind) => {
      const opened = await sessions.open(request(), scope, dimensions);
      const detached = kind === 'detached session';
      await writeFile(
        join(root, 'orphan.py'),
        [
          'import os,time',
          'if os.fork(): os._exit(0)',
          ...(detached ? ['os.setsid()'] : []),
          "open('orphan.pid','w').write(str(os.getpid()))",
          'time.sleep(60)',
        ].join('\n'),
      );
      let child = 0;
      const alive = () => {
        try {
          process.kill(child, 0);
          return true;
        } catch (error) {
          if (
            error instanceof Error &&
            'code' in error &&
            error.code === 'ESRCH'
          )
            return false;
          throw error;
        }
      };
      try {
        await sessions.write(
          request(),
          scope,
          opened.terminalId,
          'python3 orphan.py; printf orphan-ready > orphan.ready\r',
        );
        await expect
          .poll(() => existsSync(join(root, 'orphan.ready')), {
            timeout: 10000,
          })
          .toBe(true);
        await expect
          .poll(
            async () => {
              if (!existsSync(join(root, 'orphan.pid'))) return 0;
              child = Number(await readFile(join(root, 'orphan.pid'), 'utf8'));
              return child;
            },
            { timeout: 10000 },
          )
          .toBeGreaterThan(1);
        expect(child).toBeGreaterThan(1);
        expect(alive()).toBe(true);
        await sessions.close(request(), scope, opened.terminalId);
        if (detached) {
          // setsid has relinquished the controlling tty and ancestry. This
          // explicitly unqualified daemon is cleaned up by its fixture.
          expect(alive()).toBe(true);
        } else await expect.poll(alive, { timeout: 5000 }).toBe(false);
      } finally {
        if (child && alive()) process.kill(child, 'SIGKILL');
      }
    },
  );

  test('HTTP replay filters active links while preserving safe links and text', async () => {
    const opened = await sessions.open(request(), scope, dimensions);
    await writeFile(
      join(root, 'http-links.txt'),
      '\x1b]8;;file:///tmp/private\x07unsafe\x1b]8;;\x07 \x1b]8;;https://example.com\x07safe\x1b]8;;\x07 http-links:done',
    );
    await sessions.write(
      request(),
      scope,
      opened.terminalId,
      line(cat('http-links.txt')),
    );
    await output(opened.terminalId, 'http-links:done');
    const response = await call(`/${opened.terminalId}`);
    expect(response.status).toBe(200);
    const body = z
      .object({
        data: z.object({
          journal: z.object({
            records: z.array(z.object({ data: z.string() })),
          }),
        }),
      })
      .parse(await response.json());
    const records = body.data.journal.records;
    const text = records.map((record) => record.data).join('');
    // The visible text survives; the safe link's target stays in its OSC 8
    // control and the unsafe one is gone from the bytes.
    expect(shown(text)).toContain('unsafe');
    expect(text).toContain('https://example.com');
    expect(text).not.toContain('file:///tmp/private');
  });

  test('HTTP replay refuses an incomplete page below the byte bound', async () => {
    const opened = await sessions.open(request(), scope, dimensions);
    await sessions.write(request(), scope, opened.terminalId, 'exit\r');
    await exited(opened.terminalId);
    await sessions.dispose();
    const directory = join(home, 'terminal-journals', opened.terminalId);
    await rm(directory, { recursive: true });
    await mkdir(directory);
    const records = [
      { seq: 1, data: 'a'.repeat(40 * 1024) },
      { seq: 2, data: 'b'.repeat(40 * 1024) },
    ];
    await writeFile(
      join(directory, '0000000000000001.jsonl'),
      records.map((record) => JSON.stringify(record)).join('\n') + '\n',
    );
    create();
    const page = await sessions.read(
      request(),
      scope,
      opened.terminalId,
      0,
      64 * 1024 + 2048,
    );
    expect(page.journal.records).toEqual([records[0]]);
    expect(page.journal.lastSeq).toBe(2);
    const response = await call(`/${opened.terminalId}`);
    expect(response.status).toBe(413);
    expect(await response.json()).not.toHaveProperty('data');
  });

  test('HTTP replay returns an empty retention reset instead of 413', async () => {
    const opened = await sessions.open(request(), scope, dimensions);
    vi.spyOn(sessions, 'read').mockResolvedValue({
      ...opened,
      journal: { firstSeq: 3, lastSeq: 2, reset: true, records: [] },
    });
    const response = await call(`/${opened.terminalId}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: { journal: { reset: true, records: [] } },
    });
  });

  test('HTTP replay refuses an over-bound journal instead of silently truncating it', async () => {
    const opened = await sessions.open(request(), scope, dimensions);
    await writeFile(
      join(root, 'http-large.txt'),
      'x'.repeat(80 * 1024) + 'http-large:done',
    );
    await sessions.write(
      request(),
      scope,
      opened.terminalId,
      line(cat('http-large.txt')),
    );
    await output(opened.terminalId, 'http-large:done');
    const response = await call(`/${opened.terminalId}`);
    expect(response.status).toBe(413);
    expect(await response.json()).not.toHaveProperty('data');
  });

  // nohup and HUP are POSIX job control.
  test.skipIf(windows).each(['nohup', 'trapped HUP'])(
    'close terminates a %s child process group',
    async (kind) => {
      const opened = await sessions.open(request(), scope, dimensions);
      await writeFile(
        join(root, 'child.sh'),
        `${kind === 'trapped HUP' ? "trap '' HUP\n" : ''}echo $$ > child.started\nsleep 20\n`,
      );
      let child = 0;
      const alive = () => {
        try {
          process.kill(child, 0);
          return true;
        } catch (error) {
          if (
            error instanceof Error &&
            'code' in error &&
            error.code === 'ESRCH'
          )
            return false;
          throw error;
        }
      };
      const cleanupChild = () => {
        if (child) {
          try {
            process.kill(-child, 'SIGKILL');
          } catch (error) {
            if (
              !(
                error instanceof Error &&
                'code' in error &&
                error.code === 'ESRCH'
              )
            )
              throw error;
            try {
              process.kill(child, 'SIGKILL');
            } catch (failure) {
              if (
                !(
                  failure instanceof Error &&
                  'code' in failure &&
                  failure.code === 'ESRCH'
                )
              )
                throw failure;
            }
          }
        }
      };
      try {
        await sessions.write(
          request(),
          scope,
          opened.terminalId,
          `${kind === 'nohup' ? 'nohup ' : ''}/bin/sh child.sh > child.out 2>&1 & echo $! > child.pid\r`,
        );
        await expect
          .poll(() => existsSync(join(root, 'child.started')), {
            timeout: 5000,
          })
          .toBe(true);
        child = Number(
          (await readFile(join(root, 'child.started'), 'utf8')).trim(),
        );
        expect(child).toBeGreaterThan(1);
        expect(child).not.toBe(opened.pid);
        expect(
          Number((await readFile(join(root, 'child.pid'), 'utf8')).trim()),
        ).toBe(child);
        expect(alive()).toBe(true);
        await sessions.close(request(), scope, opened.terminalId);
        await expect.poll(alive, { timeout: 5000 }).toBe(false);
        expect(
          (await sessions.read(request(), scope, opened.terminalId)).status,
        ).toBe('exited');
      } finally {
        cleanupChild();
      }
    },
  );

  test.skipIf(!windows).each(['close', 'core stop'] as const)(
    '%s on ConPTY ends the processes a shell started, including one outside its console',
    async (ending) => {
      const opened = await sessions.open(request(), scope, dimensions);
      // Processes the shell started: one attached to its console, one
      // started with `windowsHide` (as execa and esbuild start theirs) and
      // one detached from every console, which ConPTY's close never reaches.
      const program = await nodeProgram(
        root,
        'tree.js',
        [
          "const {spawn}=require('node:child_process');",
          "const {writeFileSync}=require('node:fs');",
          "const idle=['-e','setInterval(()=>{},1000)'];",
          "const attached=spawn(process.execPath,idle,{stdio:'ignore'});",
          "const hidden=spawn(process.execPath,idle,{stdio:'ignore',windowsHide:true});",
          "const detached=spawn(process.execPath,idle,{stdio:'ignore',detached:true});",
          "writeFileSync('tree.pids',JSON.stringify([process.pid,attached.pid,hidden.pid,detached.pid]));",
          'setInterval(()=>{},1000);',
        ].join(''),
      );
      const alive = (pid: number) => {
        try {
          process.kill(pid, 0);
          return true;
        } catch (error) {
          if (
            error instanceof Error &&
            'code' in error &&
            error.code === 'ESRCH'
          )
            return false;
          throw error;
        }
      };
      let pids: number[] = [];
      try {
        await sessions.write(
          request(),
          scope,
          opened.terminalId,
          line(program),
        );
        await expect
          .poll(() => existsSync(join(root, 'tree.pids')), {
            timeout: 10000,
          })
          .toBe(true);
        pids = JSON.parse(
          await readFile(join(root, 'tree.pids'), 'utf8'),
        ) as number[];
        expect(pids).toHaveLength(4);
        expect(pids.filter(alive)).toEqual(pids);
        if (ending === 'close')
          await sessions.close(request(), scope, opened.terminalId);
        else {
          await sessions.dispose();
          create();
        }
        expect(alive(opened.pid!)).toBe(false);
        await expect
          .poll(() => pids.filter(alive), { timeout: 10000 })
          .toEqual([]);
      } finally {
        for (const pid of pids.filter(alive)) process.kill(pid);
      }
    },
  );

  test('global quotas evict ended and failed records without evicting a live session', async () => {
    await sessions.dispose();
    const options = { maxBytes: 4096, tailBytes: 1024, segmentBytes: 1024 };
    const limits = { maxSessions: 2, maxDiskBytes: 8192, maxTailBytes: 2048 };
    create(options, limits);
    const first = await sessions.open(request(), scope, dimensions);
    const second = await sessions.open(request(), scope, dimensions);
    await expect(sessions.open(request(), scope, dimensions)).rejects.toThrow(
      'capacity',
    );
    await sessions.write(request(), scope, first.terminalId, 'exit\r');
    await exited(first.terminalId);
    const third = await sessions.open(request(), scope, dimensions);
    expect(
      (await sessions.list(request(), scope)).map(
        (record) => record.terminalId,
      ),
    ).toEqual([second.terminalId, third.terminalId]);
    await expect(
      sessions.read(request(), scope, first.terminalId),
    ).rejects.toThrow('not found');
    const live = await sessions.read(request(), scope, second.terminalId);
    expect(live.status).toBe('running');
    expect(live.pid).toBe(second.pid);
    await sessions.write(request(), scope, second.terminalId, 'exit\r');
    await exited(second.terminalId);
    await sessions.write(request(), scope, third.terminalId, 'exit\r');
    await exited(third.terminalId);
    await sessions.dispose();
    create(options, limits, () => {
      throw new Error('shell settings unavailable');
    });
    for (let i = 0; i < 4; i++)
      await expect(sessions.open(request(), scope, dimensions)).rejects.toThrow(
        'shell settings unavailable',
      );
    expect((await sessions.list(request(), scope)).length).toBeLessThanOrEqual(
      2,
    );
    expect(
      (await sessions.list(request(), scope)).every(
        (record) => record.status === 'failed',
      ),
    ).toBe(true);
    await sessions.dispose();
    create(options, limits);
    const replacement = await sessions.open(request(), scope, dimensions);
    expect(replacement.status).toBe('running');
    await sessions.write(request(), scope, replacement.terminalId, 'exit\r');
    await exited(replacement.terminalId);
  });

  test('quota eviction cannot delete an ended session outside the caller Project grant', async () => {
    await sessions.dispose();
    create(
      { maxBytes: 4096, tailBytes: 1024, segmentBytes: 1024 },
      { maxSessions: 1, maxDiskBytes: 8192, maxTailBytes: 2048 },
    );
    const beta = { ...scope, projectId: 'project-b' };
    const record = await sessions.open(request(), beta, dimensions);
    await sessions.write(request(), beta, record.terminalId, 'exit\r');
    await exited(record.terminalId, beta);
    grants.set('alpha-only', 'operate');
    projectGrants.set('alpha-only', ['project-a']);
    await expect(
      sessions.open(request('alpha-only'), scope, dimensions),
    ).rejects.toThrow('capacity');
    expect(
      (await sessions.read(request(), beta, record.terminalId)).status,
    ).toBe('exited');
    const replacement = await sessions.open(request(), scope, dimensions);
    expect(replacement.status).toBe('running');
    await sessions.write(request(), scope, replacement.terminalId, 'exit\r');
    await exited(replacement.terminalId);
  });

  test('aggregate journal payload and disk retention stay bounded across recreation', async () => {
    await sessions.dispose();
    const options = { maxBytes: 4096, tailBytes: 1024, segmentBytes: 1024 };
    const limits = { maxSessions: 8, maxDiskBytes: 8192, maxTailBytes: 2048 };
    create(options, limits);
    const diskBytes = async () => {
      const directories = await readdir(join(home, 'terminal-journals'));
      const sizes = await Promise.all(
        directories.flatMap((directory) =>
          readdir(join(home, 'terminal-journals', directory)).then((files) =>
            Promise.all(
              files.map(
                async (file) =>
                  (await stat(join(home, 'terminal-journals', directory, file)))
                    .size,
              ),
            ),
          ),
        ),
      );
      return sizes.flat().reduce((sum, size) => sum + size, 0);
    };
    for (let i = 0; i < 5; i++) {
      const record = await sessions.open(request(), scope, dimensions);
      await sessions.write(
        request(),
        scope,
        record.terminalId,
        windows
          ? line(
              await nodeProgram(
                root,
                'quota.js',
                "process.stdout.write('0'.repeat(6000)+'\\n')",
              ),
              print('quota:', 'done'),
            )
          : "printf '%06000d\\n' 0; printf '%s%s\\n' 'quota:' 'done'\r",
      );
      await output(record.terminalId, 'quota:done');
      await sessions.close(request(), scope, record.terminalId);
      expect(await diskBytes()).toBeLessThanOrEqual(8192);
      expect(
        (await sessions.list(request(), scope)).length,
      ).toBeLessThanOrEqual(2);
    }
    await sessions.dispose();
    create(options, limits);
    const retained = await sessions.list(request(), scope);
    expect(retained.length).toBeLessThanOrEqual(2);
    for (const record of retained)
      expect(
        shown(
          (
            await sessions.read(request(), scope, record.terminalId)
          ).journal.records
            .map((row) => row.data)
            .join(''),
        ),
      ).toContain('quota:done');
    expect(await diskBytes()).toBeLessThanOrEqual(8192);
  });

  test('coalesced journal appends preserve intervening read barriers', async () => {
    const journal = new TerminalJournal(join(home, 'read-barrier'));
    await journal.load();
    const before = journal.append('before');
    const read = journal.read();
    const after = journal.append('after');
    expect((await read).records.map((record) => record.data).join('')).toBe(
      'before',
    );
    await Promise.all([before, after]);
    expect(
      (await journal.read()).records.map((record) => record.data).join(''),
    ).toBe('beforeafter');
    await journal.flush();
  });

  test('a final batch releases backpressure before its append promises settle', async () => {
    const journal = new TerminalJournal(join(home, 'final-batch'));
    await journal.load();
    const last = journal.append('x'.repeat(512 * 1024));
    expect(journal.backpressured).toBe(true);
    // The PTY's completion callback has no later output to wake it up.
    await last.then(() => expect(journal.drained).toBe(true));
  });

  // ConPTY renders output into its screen buffer, so a paused reader never
  // blocks the writer: the shell finishes and exits by itself before a
  // kill can land. Only the natural exit is a Windows case.
  test.each([false, true].filter((natural) => natural || !windows))(
    'slow storage plus paused shell exit records unavailable output (natural=%s)',
    async (natural) => {
      const spawn = NodePtyAdapter.prototype.spawn;
      let paused = false;
      let resumed = false;
      vi.spyOn(NodePtyAdapter.prototype, 'spawn').mockImplementation(
        async function (this: NodePtyAdapter, input) {
          const proc = await spawn.call(this, input);
          const pause = proc.pause!.bind(proc);
          proc.pause = () => {
            paused = true;
            pause();
          };
          const resume = proc.resume!.bind(proc);
          proc.resume = () => {
            resumed = true;
            resume();
          };
          return proc;
        },
      );
      const opened = await sessions.open(request(), scope, dimensions);
      const append = (
        await vi.importActual<typeof import('node:fs/promises')>(
          'node:fs/promises',
        )
      ).appendFile;
      let release!: () => void;
      const disk = new Promise<void>((resolve) => {
        release = resolve;
      });
      vi.mocked(fileSystem.appendFile).mockImplementation(async (...args) => {
        await disk;
        return append(...args);
      });
      try {
        await sessions.write(
          request(),
          scope,
          opened.terminalId,
          windows
            ? line(
                await nodeProgram(
                  root,
                  'fill.js',
                  natural
                    ? "process.stdout.write('x'.repeat(524288))"
                    : "process.stdout.write('x'.repeat(600000)+'TAIL'+'MARK')",
                ),
                'exit',
              )
            : natural
              ? "printf '%524288s' x; exit\r"
              : "printf '%600000s' x; printf TAIL%s MARK; exit\r",
        );
        await expect.poll(() => paused, { timeout: 10000 }).toBe(true);
        expect(fileSystem.appendFile).toHaveBeenCalled();
        if (!natural) process.kill(opened.pid!, 'SIGKILL');
        // Keep I/O held beyond node-pty's 200 ms post-exit teardown. Its
        // public close may itself wait until the read socket is resumed.
        await new Promise((resolve) => setTimeout(resolve, 400));
        if (!natural)
          await expect.poll(() => resumed, { timeout: 10000 }).toBe(true);
        else
          await expect
            .poll(
              async () => (await sessions.list(request(), scope))[0]?.status,
              { timeout: 10000 },
            )
            .toBe('failed');
      } finally {
        release();
      }
      await expect
        .poll(async () => (await sessions.list(request(), scope))[0]?.status, {
          timeout: 10000,
        })
        .not.toBe('running');
      expect((await sessions.list(request(), scope))[0]?.status).toBe('failed');
      expect(
        (await sessions.list(request(), scope))[0]?.journalUnavailable,
      ).toBe(true);
      await expect(
        sessions.read(request(), scope, opened.terminalId),
      ).rejects.toThrow('journal unavailable');
    },
    20000,
  );

  // The paused-exit watch runs `ps`, which exists only on POSIX.
  test.skipIf(windows).each(['transient', 'persistent'] as const)(
    '%s ps failure preserves session pressure and clean exit',
    async (failure) => {
      const bin = join(home, 'bin');
      await mkdir(bin);
      const shim = join(bin, 'ps');
      await writeFile(
        shim,
        `#!/bin/sh
printf x >> "$0.calls"
${failure === 'persistent' ? 'exit 2' : 'if [ ! -f "$0.failed" ]; then : > "$0.failed"; exit 2; fi'}
exec /bin/ps "$@"
`,
        { mode: 0o755 },
      );
      const originalPath = process.env.PATH;
      process.env.PATH = `${bin}:${originalPath}`;
      const spawn = NodePtyAdapter.prototype.spawn;
      let paused = false;
      let resumed = false;
      let received = 0;
      vi.spyOn(NodePtyAdapter.prototype, 'spawn').mockImplementation(
        async function (this: NodePtyAdapter, input) {
          const proc = await spawn.call(this, input);
          proc.onData((data) => {
            received += Buffer.byteLength(data);
          });
          const pause = proc.pause!.bind(proc),
            resume = proc.resume!.bind(proc);
          proc.pause = () => {
            paused = true;
            pause();
          };
          proc.resume = () => {
            resumed = true;
            resume();
          };
          return proc;
        },
      );
      const opened = await sessions.open(request(), scope, dimensions);
      let release!: () => void;
      const disk = new Promise<void>((resolve) => {
        release = resolve;
      });
      const { appendFile } =
        await vi.importActual<typeof import('node:fs/promises')>(
          'node:fs/promises',
        );
      vi.mocked(fileSystem.appendFile).mockImplementation(async (...args) => {
        await disk;
        return appendFile(...args);
      });
      try {
        await sessions.write(
          request(),
          scope,
          opened.terminalId,
          "head -c 2000000 /dev/zero | tr '\\0' x; printf TAIL%s MARK; sleep 1; exit\r",
        );
        await expect.poll(() => paused, { timeout: 10000 }).toBe(true);
        await new Promise((resolve) => setTimeout(resolve, 1550));
        expect(
          (await readFile(`${shim}.calls`, 'utf8')).length,
        ).toBeGreaterThan(1);
        expect(resumed).toBe(false);
        expect(received).toBeLessThanOrEqual(512 * 1024 + 64 * 1024);
        expect((await sessions.list(request(), scope))[0]?.status).toBe(
          'running',
        );
        release();
        await output(opened.terminalId, 'TAILMARK');
        await expect
          .poll(
            async () => (await sessions.list(request(), scope))[0]?.status,
            { timeout: 10000 },
          )
          .toBe('exited');
        expect(
          (await sessions.read(request(), scope, opened.terminalId))
            .journalUnavailable,
        ).not.toBe(true);
      } finally {
        release();
        if (originalPath === undefined) delete process.env.PATH;
        else process.env.PATH = originalPath;
      }
    },
    20000,
  );

  test.each([true, false])(
    'an 8 MiB PTY burst remains live and readable; memory mode need not pause (persist=%s)',
    async (persist) => {
      await sessions.dispose();
      create({ persist });
      await writeFile(join(root, 'burst.txt'), 'x'.repeat(8 * 1024 * 1024));
      const opened = await sessions.open(request(), scope, dimensions);
      await sessions.write(
        request(),
        scope,
        opened.terminalId,
        windows
          ? line(
              cat('burst.txt'),
              'echo done>burst.done',
              print('burst:', 'done'),
            )
          : "cat burst.txt; printf done > burst.done; printf '%s%s\\n' 'burst:' 'done'\r",
      );
      await expect
        .poll(
          async () => {
            const current = (await sessions.list(request(), scope)).find(
              (record) => record.terminalId === opened.terminalId,
            );
            return (
              current?.status !== 'running' ||
              existsSync(join(root, 'burst.done'))
            );
          },
          // ConPTY renders the burst through its screen buffer: ~12 s on an
          // idle 2026 desktop, several times a POSIX PTY.
          { timeout: scaleLivenessMs(windows ? 90_000 : 30_000) },
        )
        .toBe(true);
      expect(
        (await sessions.list(request(), scope)).find(
          (record) => record.terminalId === opened.terminalId,
        )?.status,
      ).toBe('running');
      const snapshot = await output(opened.terminalId, 'burst:done');
      expect(snapshot.pid).toBe(opened.pid);
      const bytes = snapshot.journal.records.reduce(
        (sum, record) => sum + Buffer.byteLength(record.data),
        0,
      );
      if (persist) {
        if (windows) {
          // ConPTY renders the newline-free 8 MiB as ~105k screen rows,
          // each ending in a line break, so the 5000-line retention keeps
          // only the newest rows: that many, and less than two segments over.
          expect(snapshot.journal.reset).toBe(true);
          const rows = snapshot.journal.records
            .map((record) => record.data)
            .join('')
            .split('\n').length;
          expect(rows).toBeGreaterThanOrEqual(5_000);
          expect(rows).toBeLessThanOrEqual(5_700);
          expect(bytes).toBeGreaterThan(256 * 1024);
        } else expect(bytes).toBeGreaterThanOrEqual(8 * 1024 * 1024);
        const directory = join(home, 'terminal-journals', opened.terminalId);
        const sizes = await Promise.all(
          (await readdir(directory)).map(
            async (name) => (await stat(join(directory, name))).size,
          ),
        );
        expect(sizes.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(
          16 * 1024 * 1024,
        );
        await expect(sessions.dispose()).resolves.toBeUndefined();
        create();
        const restored = await sessions.read(
          request(),
          scope,
          opened.terminalId,
        );
        expect(restored.status).toBe('exited');
        expect(
          shown(restored.journal.records.map((record) => record.data).join('')),
        ).toContain('burst:done');
      } else {
        expect(snapshot.journal.reset).toBe(true);
        expect(bytes).toBeLessThanOrEqual(2 * 1024 * 1024);
      }
    },
  );

  test('journal overload latches unavailable output and kills a real shell that ignores HUP', async () => {
    await sessions.dispose();
    create({ maxPendingBytes: 1024 });
    const opened = await sessions.open(request(), scope, dimensions);
    await sessions.write(
      request(),
      scope,
      opened.terminalId,
      windows
        ? line(
            await nodeProgram(
              root,
              'overload.js',
              "const x='x'.repeat(8192);(function w(){process.stdout.write(x,w)})()",
            ),
          )
        : "trap '' HUP; while :; do printf '%8192s' x; done\r",
    );
    await expect
      .poll(async () => (await sessions.list(request(), scope))[0]?.status, {
        timeout: 10000,
      })
      .toBe('failed');
    await expect(
      sessions.read(request(), scope, opened.terminalId),
    ).rejects.toThrow('journal unavailable');
    await expect
      .poll(
        () => {
          try {
            process.kill(opened.pid!, 0);
            return true;
          } catch (error) {
            if (
              error instanceof Error &&
              'code' in error &&
              error.code === 'ESRCH'
            )
              return false;
            throw error;
          }
        },
        { timeout: 10000 },
      )
      .toBe(false);
    await expect(sessions.dispose()).rejects.toThrow('overloaded');
    create();
    await expect(
      sessions.read(request(), scope, opened.terminalId),
    ).rejects.toThrow('journal unavailable');
  });
});
