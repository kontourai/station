import * as fs from 'node:fs/promises';
import { mkdir, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { TerminalJournal } from '../terminal-journal.js';

vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof fs>();
  return { ...actual, unlink: vi.fn(actual.unlink) };
});

const temp = trackTempDirs();
afterEach(async () => {
  const actual = await vi.importActual<typeof fs>('node:fs/promises');
  vi.mocked(unlink).mockImplementation(actual.unlink);
});

type Options = ConstructorParameters<typeof TerminalJournal>[1];

async function open(directory: string, options: Options = {}) {
  const journal = new TerminalJournal(directory, options);
  await journal.load();
  return journal;
}

async function saved(options: Options = {}) {
  const directory = join(temp('terminal-saved-tail-'), 'journal');
  const journal = await open(directory, options);
  await journal.resize(80, 24);
  return { directory, journal };
}

/** `line N`, padded so each line has `width` characters. */
const lineOf = (index: number, width = 0) =>
  `${`line ${index}`.padEnd(width, ' .')}\n`;

async function print(
  journal: TerminalJournal,
  from: number,
  to: number,
  width = 0,
) {
  let output = '';
  for (let index = from; index <= to; index++) {
    output += lineOf(index, width);
    if (output.length < 4_096 && index < to) continue;
    await journal.append(output);
    output = '';
  }
}

type Snapshot = Awaited<ReturnType<TerminalJournal['read']>>;
const textOf = (snapshot: Snapshot) =>
  snapshot.records.map((record) => record.data).join('');
/** Line numbers in order. Any line that is not whole reads as NaN. */
const numbersIn = (text: string) =>
  text
    .split('\n')
    .filter(Boolean)
    .map((line) => Number(/^line (\d+)/.exec(line)?.[1]));
/**
 * As above, but the oldest kept record may begin partway through a line, so the
 * first line alone may be cut. It is named from the line after it.
 */
const numbers = (snapshot: Snapshot) => {
  const found = numbersIn(textOf(snapshot));
  if (Number.isNaN(found[0])) found[0] = found[1]! - 1;
  return found;
};
const range = (first: number, last: number) =>
  Array.from({ length: last - first + 1 }, (_, index) => first + index);
const files = async (directory: string) => (await readdir(directory)).sort();

describe('saved terminal history', () => {
  it.each([0, 12, 60, 200])(
    'keeps at least the newest 5,000 lines of %i characters',
    async (width) => {
      const { directory, journal } = await saved();
      let printed = 0;
      for (const until of [5_000, 5_001, 5_100, 6_000, 10_010]) {
        await print(journal, printed + 1, until, width);
        printed = until;
        const kept = numbers(await journal.read());
        expect(kept.length).toBeGreaterThanOrEqual(5_000);
        // One file past the limit at most, and nothing missing in between.
        expect(kept.length).toBeLessThanOrEqual(5_700);
        expect(kept).toEqual(range(until - kept.length + 1, until));
      }
      expect(numbers(await (await open(directory)).read())).toEqual(
        numbers(await journal.read()),
      );
    },
  );

  it('lets the size limit win when lines are long', async () => {
    const { directory, journal } = await saved({
      maxBytes: 256 * 1024,
      segmentBytes: 16 * 1024,
    });
    await print(journal, 1, 6_000, 400);
    const kept = numbers(await journal.read());
    expect(kept.length).toBeLessThan(1_000);
    expect(kept.at(-1)).toBe(6_000);
    const sizes = await Promise.all(
      (await files(directory)).map(
        async (name) => (await stat(join(directory, name))).size,
      ),
    );
    expect(sizes.reduce((sum, size) => sum + size, 0)).toBeLessThanOrEqual(
      256 * 1024,
    );
  });

  it('keeps an older file that holds every line until 5,000 newer ones exist', async () => {
    const directory = join(temp('terminal-old-journal-'), 'journal');
    await mkdir(directory, { recursive: true });
    // As written before this change: all 4,999 lines in one file.
    const old = '0000000000000001.jsonl';
    let text = `${JSON.stringify({ seq: 1, data: '', resize: { cols: 80, rows: 24 } })}\n`;
    for (let index = 0; index < 4_999; index += 100)
      text += `${JSON.stringify({
        seq: 2 + index / 100,
        data: range(index + 1, Math.min(index + 100, 4_999))
          .map((line) => lineOf(line))
          .join(''),
      })}\n`;
    await writeFile(join(directory, old), text);

    const journal = await open(directory);
    expect(numbers(await journal.read())).toEqual(range(1, 4_999));
    await print(journal, 5_000, 9_900);
    expect(await files(directory)).toContain(old);
    expect(numbers(await journal.read())).toEqual(range(1, 9_900));

    await print(journal, 9_901, 10_600);
    expect(await files(directory)).not.toContain(old);
    const kept = numbers(await journal.read());
    expect(kept.length).toBeGreaterThanOrEqual(5_000);
    expect(kept).toEqual(range(10_600 - kept.length + 1, 10_600));
  });

  it('gives a reader every line once, in order, as files change under it', async () => {
    const { directory, journal } = await saved();
    await print(journal, 1, 4_000);
    let seen = '';
    let cursor = 0;
    let printed = 4_000;
    const names = new Set<string>();
    while (cursor < journal.lastSeq || printed < 8_000) {
      const page = await journal.read(cursor, 8 * 1024);
      expect(page.reset).toBe(false);
      seen += textOf(page);
      cursor = page.records.at(-1)?.seq ?? cursor;
      for (const name of await files(directory)) names.add(name);
      if (printed < 8_000) {
        await print(journal, printed + 1, printed + 100);
        printed += 100;
      }
    }
    expect(numbersIn(seen)).toEqual(range(1, 8_000));
    expect(names.size).toBeGreaterThan((await files(directory)).length);
  });

  it('resumes bounded pages from disk into the memory tail after reopening', async () => {
    const { directory, journal } = await saved();
    for (let index = 1; index <= 8; index++)
      await journal.append(lineOf(index, 1023));

    const reopened = await open(directory, { tailLines: 4 });
    // The initial size is sequence 1. Only lines 5 through 8 fit in memory.
    for (const cursor of [3, 5, 7]) {
      const page = await reopened.read(cursor, 2048);
      expect(page.reset).toBe(false);
      expect(page.records).toEqual([
        { seq: cursor + 1, data: lineOf(cursor, 1023) },
        { seq: cursor + 2, data: lineOf(cursor + 1, 1023) },
      ]);
    }
    expect((await reopened.read(9)).records).toEqual([]);
    await expect(reopened.read(10)).rejects.toThrow(
      'sequence is in the future',
    );

    await reopened.append('new output');
    expect((await reopened.read(9)).records).toEqual([
      { seq: 10, data: '', resize: { cols: 80, rows: 24 } },
      { seq: 11, data: 'new output' },
    ]);
  });

  it('refuses a sequence gap between saved segments before serving the tail', async () => {
    const { directory, journal } = await saved();
    await journal.append('first');
    await writeFile(
      join(directory, '0000000000000004.jsonl'),
      `${JSON.stringify({ seq: 4, data: 'after gap' })}\n`,
    );
    await expect(open(directory)).rejects.toThrow(
      'Terminal journal sequence gap',
    );
  });

  it('keeps the terminal and its output when an old file cannot be deleted', async () => {
    const { directory, journal } = await saved();
    await print(journal, 1, 5_300);
    const before = await files(directory);
    let refused = 0;
    vi.mocked(unlink).mockImplementation(() => {
      refused++;
      return Promise.reject(
        Object.assign(new Error('busy'), { code: 'EBUSY' }),
      );
    });
    await print(journal, 5_301, 6_500);
    expect(refused).toBeGreaterThan(0);
    const kept = numbers(await journal.read());
    expect(kept).toEqual(range(kept[0]!, 6_500));
    expect(await files(directory)).toEqual(expect.arrayContaining(before));

    const actual = await vi.importActual<typeof fs>('node:fs/promises');
    vi.mocked(unlink).mockImplementation(actual.unlink);
    await print(journal, 6_501, 6_600);
    const trimmed = numbers(await journal.read());
    expect(trimmed.length).toBeLessThanOrEqual(5_700);
    expect(trimmed).toEqual(range(6_600 - trimmed.length + 1, 6_600));
  });

  it.runIf(process.platform === 'win32')(
    'keeps going while Windows refuses to delete a file another program has open',
    async () => {
      const { directory, journal } = await saved();
      await print(journal, 1, 5_300);
      const oldest = join(directory, (await files(directory))[0]!);
      // libuv's UV_FS_O_EXLOCK: no other handle may read, write or delete it.
      const held = await fs.open(oldest, 0x10000000);
      try {
        await expect(unlink(oldest)).rejects.toMatchObject({ code: 'EBUSY' });
        await print(journal, 5_301, 6_500);
        expect(await files(directory)).toContain(basename(oldest));
      } finally {
        await held.close();
      }
      await print(journal, 6_501, 6_600);
      expect(await files(directory)).not.toContain(basename(oldest));
      const kept = numbers(await journal.read());
      expect(kept.length).toBeGreaterThanOrEqual(5_000);
      expect(kept).toEqual(range(6_600 - kept.length + 1, 6_600));
    },
  );

  it('opens without a gap after a trim was cut short, and never drops the newest file', async () => {
    const { directory, journal } = await saved({ maxLines: 160 });
    await print(journal, 1, 400);
    // The process ended after deleting one of several files.
    const [oldest, ...rest] = await files(directory);
    await unlink(join(directory, oldest!));
    const reopened = await open(directory, { maxLines: 2 });
    const kept = numbers(await reopened.read());
    expect(kept).toEqual(range(400 - kept.length + 1, 400));
    expect((await files(directory)).at(-1)).toBe(rest.at(-1));
  });
});
