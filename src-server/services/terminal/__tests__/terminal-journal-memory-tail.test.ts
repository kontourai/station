import { describe, expect, it } from 'vitest';
import { TerminalJournal } from '../terminal-journal.js';

type Snapshot = Awaited<ReturnType<TerminalJournal['read']>>;

const text = (snapshot: Snapshot) =>
  snapshot.records.map((record) => record.data).join('');
const lines = (snapshot: Snapshot) =>
  text(snapshot).split('\n').filter(Boolean);

/** A terminal with history off, as `terminalHistoryEnabled: false` opens it. */
async function memoryOnly(
  options: ConstructorParameters<typeof TerminalJournal>[1] = {},
) {
  const journal = new TerminalJournal('/memory-only-journal', {
    ...options,
    persist: false,
  });
  await journal.resize(80, 24);
  return journal;
}

async function print(journal: TerminalJournal, from: number, to: number) {
  for (let index = from; index <= to; index++)
    await journal.append(`line ${index}\n`);
}

describe('memory-only terminal history', () => {
  it.each([5_001, 5_100, 10_010])(
    'keeps the newest 5,000 of %i lines',
    async (printed) => {
      const journal = await memoryOnly();
      await print(journal, 1, printed);
      const kept = lines(await journal.read());
      expect(kept).toHaveLength(5_000);
      expect(kept[0]).toBe(`line ${printed - 4_999}`);
      expect(kept.at(-1)).toBe(`line ${printed}`);
    },
  );

  it('keeps the newest lines when a program prints them in large bursts', async () => {
    const journal = await memoryOnly();
    let burst = '';
    for (let index = 1; index <= 20_000; index++) burst += `line ${index}\n`;
    for (let at = 0; at < burst.length; at += 65_536)
      await journal.append(burst.slice(at, at + 65_536));
    const kept = lines(await journal.read());
    // A burst is recorded in chunks of many lines, which go together.
    expect(kept.length).toBeGreaterThanOrEqual(5_000);
    expect(kept.length).toBeLessThanOrEqual(5_300);
    expect(kept.at(-1)).toBe('line 20000');
  });

  it('gives a reader who fell behind everything still kept, and says it was reset', async () => {
    const journal = await memoryOnly({ tailLines: 100 });
    await print(journal, 1, 50);
    const behind = journal.lastSeq;
    await print(journal, 51, 149);
    const inTime = await journal.read(behind);
    expect(inTime.reset).toBe(false);
    expect(lines(inTime)[0]).toBe('line 51');

    await print(journal, 150, 200);
    const late = await journal.read(behind);
    expect(late.reset).toBe(true);
    expect(lines(late)).toHaveLength(100);
    expect(lines(late)[0]).toBe('line 101');
  });

  it('keeps the last newline separately when the byte and line limits coincide', async () => {
    const journal = await memoryOnly({ tailBytes: 1024, tailLines: 128 });
    await Promise.all([
      journal.resize(100, 30),
      journal.append('\n'.repeat(128)),
      journal.resize(100, 30),
    ]);
    expect((await journal.read(1)).records).toEqual([
      { seq: 2, data: '', resize: { cols: 100, rows: 30 } },
      { seq: 3, data: '\n'.repeat(127) },
      { seq: 4, data: '\n' },
    ]);
  });

  it('never skips a dropped record without a reset', async () => {
    const journal = await memoryOnly({ tailLines: 10 });
    await print(journal, 1, 40);
    const { firstSeq, lastSeq } = await journal.read();
    for (let cursor = 0; cursor <= lastSeq; cursor++) {
      const page = await journal.read(cursor);
      const next = page.records.find((record) => record.data);
      // `line N` is record N + 1: the size is the first.
      const expected = page.reset ? 'line 31\n' : `line ${cursor}\n`;
      if (cursor < lastSeq) expect(next?.data).toBe(expected);
      expect(page.reset).toBe(cursor < firstSeq);
    }
  });

  it('replays what is kept at the size it was written for', async () => {
    const journal = await memoryOnly({ tailLines: 20 });
    await print(journal, 1, 30);
    await journal.resize(120, 40);
    await print(journal, 31, 45);
    for (const until of [45, 60]) {
      await print(journal, 46, until === 60 ? 60 : 45);
      const snapshot = await journal.read();
      let cols = 0;
      for (const record of snapshot.records) {
        if (record.resize) cols = record.resize.cols;
        else expect(cols).toBe(Number(record.data.slice(5)) <= 30 ? 80 : 120);
      }
      expect(lines(snapshot)).toHaveLength(20);
      expect(snapshot.records.map((record) => record.seq)).toEqual(
        Array.from(
          { length: snapshot.lastSeq - snapshot.firstSeq + 1 },
          (_, index) => snapshot.firstSeq + index,
        ),
      );
    }
  });

  it('keeps the last printed line through the prompt that follows, wherever the limit falls', async () => {
    const prompt = `\r\nC:\\Users\\runner\\AppData\\Local\\Temp\\project-${'x'.repeat(80)}>`;
    for (let extra = 0; extra < 1_024; extra += 16) {
      const journal = await memoryOnly({ tailBytes: 1024 });
      await journal.append('0'.repeat(4_096 + extra));
      await journal.append('reset-marker\r\n');
      await journal.append(prompt);
      expect(text(await journal.read())).toContain('reset-marker');
    }
  });
});
