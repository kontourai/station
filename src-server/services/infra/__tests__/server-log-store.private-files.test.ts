/**
 * The daily log on a system without file modes: written only into a file that
 * is the user's alone. The system's own part is played here; the last tests
 * use the real one, on Windows.
 */
import { execFileSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  openWindowsPrivateFile,
  windowsPathAccess,
} from '@kontourai/station-shared/windows-file-security';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createServerLogReader } from '../server-log-reader.js';
import {
  installServerLogSink,
  resetServerLogSinkForTests,
} from '../server-log-store.js';

const makeTempDir = trackTempDirs();
const NOON = Date.parse('2026-12-27T12:00:00.000Z');
const TODAY = 'server-2026-12-27.ndjson';
const line = (msg: string) =>
  JSON.stringify({ level: 'info', timestamp: '2026-12-27T12:00:00.000Z', msg });

afterEach(() => resetServerLogSinkForTests());

function store() {
  const directory = join(makeTempDir('station-private-log-'), 'logs', 'server');
  let time = NOON;
  const files = {
    prepare: vi.fn((path: string) => void mkdirSync(path, { recursive: true })),
    close: vi.fn(),
    open: vi.fn((path: string) => {
      const fd = openSync(path, 'a');
      return {
        fd,
        close: () => {
          files.close(path);
          closeSync(fd);
        },
      };
    }),
  };
  const sink = installServerLogSink({
    directory,
    privateFiles: files,
    now: () => new Date(time),
  });
  const query = () => createServerLogReader({ directory }).query();
  return {
    directory,
    files,
    sink,
    query,
    pass: (ms: number) => {
      time += ms;
    },
  };
}
const refuse = () => {
  throw new Error('others can read it');
};

describe('the daily log on a system without file modes', () => {
  it('writes into the file it was given, and gives it back on the next day', async () => {
    const { directory, files, sink, query, pass } = store();
    sink.writeLine(line('today'));
    sink.flushSync();
    expect(readFileSync(join(directory, TODAY), 'utf8')).toContain('today');
    expect(await query()).not.toHaveProperty('notKept');
    pass(24 * 60 * 60_000);
    sink.writeLine(line('tomorrow'));
    expect(files.close).toHaveBeenCalledWith(join(directory, TODAY));
    expect(files.prepare).toHaveBeenCalledTimes(2);
  });

  it('keeps a line when writing fails once, and writes it into a file opened anew', () => {
    const { directory, files, sink } = store();
    sink.writeLine(line('first'));
    sink.flushSync();
    // The file is gone under the store's hands.
    closeSync(files.open.mock.results[0].value.fd);
    sink.writeLine(line('second'));
    sink.flushSync();
    expect(files.open).toHaveBeenCalledOnce();
    sink.flushSync();
    expect(files.open).toHaveBeenCalledTimes(2);
    expect(
      readFileSync(join(directory, TODAY), 'utf8')
        .trim()
        .split('\n')
        .map((entry) => JSON.parse(entry).msg),
    ).toEqual(['first', 'second']);
  });

  it('writes nothing that others could read, says so, and does not try at every line', async () => {
    const { directory, files, sink, query, pass } = store();
    files.prepare.mockImplementation(refuse);
    for (let i = 0; i < 50; i += 1) sink.writeLine(line('not for others'));
    expect(sink.unprotected).toBe(true);
    sink.writeLine(line('not for others either'));
    sink.flushSync();
    expect(existsSync(join(directory, TODAY))).toBe(false);
    expect(files.prepare).toHaveBeenCalledOnce();
    expect(files.open).not.toHaveBeenCalled();
    expect(await query()).toMatchObject({
      entries: [],
      notKept: 'unprotected',
    });

    // Tried again after a while.
    pass(60_000);
    sink.writeLine(line('still not'));
    expect(files.prepare).toHaveBeenCalledTimes(2);

    files.prepare.mockImplementation(
      (path) => void mkdirSync(path, { recursive: true }),
    );
    pass(60_000);
    sink.writeLine(line('private again'));
    expect((await query()).entries).toMatchObject([{ msg: 'private again' }]);
    expect(await query()).not.toHaveProperty('notKept');
  });

  it('deletes nothing by age in a folder that is not proven its own', () => {
    const { directory, files, sink } = store();
    mkdirSync(directory, { recursive: true });
    const old = join(directory, 'server-2020-01-01.ndjson');
    writeFileSync(old, 'somebody else’s, through a link');
    files.prepare.mockImplementation(refuse);
    sink.writeLine(line('a line'));
    sink.flushSync();
    expect(existsSync(old)).toBe(true);
  });

  it('writes nothing into a file that belongs to somebody else', async () => {
    const { directory, files, sink, query } = store();
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, TODAY), '');
    files.open.mockImplementation(refuse);
    sink.writeLine(line('not for others'));
    sink.flushSync();
    expect(readFileSync(join(directory, TODAY), 'utf8')).toBe('');
    expect(await query()).toMatchObject({ notKept: 'unprotected' });
  });
});

describe.runIf(process.platform === 'win32')('the daily log on Windows', () => {
  const EVERYONE = '*S-1-1-0';
  const today = () => `server-${new Date().toISOString().split('T')[0]}.ndjson`;
  // The file is opened alone, so the store has to have closed it.
  const expectPrivate = (directory: string) => {
    expect(windowsPathAccess(directory)).toMatchObject({
      others: false,
      ownList: true,
    });
    openWindowsPrivateFile(join(directory, today()), 'read').close();
  };
  const install = (directory: string) => installServerLogSink({ directory });

  it('makes a new folder and file the user’s alone', () => {
    const directory = join(makeTempDir('station-log-win-'), 'logs', 'server');
    const sink = install(directory);
    sink.writeLine(line('private'));
    sink.flushSync();
    expect(sink.unprotected).toBe(false);
    expect(readFileSync(join(directory, today()), 'utf8')).toContain('private');
    sink.close();
    expectPrivate(directory);
  });

  it('takes others out of a folder and files from before', () => {
    const directory = join(makeTempDir('station-log-win-'), 'logs', 'server');
    mkdirSync(directory, { recursive: true });
    const file = join(directory, today());
    writeFileSync(file, '');
    for (const path of [directory, file])
      execFileSync('icacls', [path, '/grant', `${EVERYONE}:(F)`], {
        windowsHide: true,
      });
    execFileSync('icacls', [file, '/setowner', process.env.USERNAME ?? ''], {
      windowsHide: true,
    });
    writeFileSync(file, `${line('before')}\n`);
    const sink = install(directory);
    try {
      sink.writeLine(line('private'));
      sink.flushSync();
      const now = readFileSync(file, 'utf8');
      expect(now).toContain('before');
      expect(now).toContain('private');
      expect(readdirSync(directory)).toEqual([today()]);
    } finally {
      sink.close();
    }
    expectPrivate(directory);
  });
});
