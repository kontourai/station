import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { LastKnownAnswers } from '../last-known-answers.js';

interface Row {
  id: string;
  address: string;
  status: string;
}

const LIMIT_MS = 5_000;
const ATTEMPT_MS = 60_000;
const FRESH_MS = 30_000;
let rows: Row[];
/** How each row's next check ends; absent: only when it is stopped. */
let answers: Record<string, () => Promise<Row>>;
let asked: string[];
let signals: number;
let memory: LastKnownAnswers<Row>;

const saved = (id: string, address = 'one'): Row => ({
  id,
  address,
  status: 'saved',
});
const ready =
  (id: string, status = 'ready') =>
  async () => ({
    ...rows.find((row) => row.id === id)!,
    status,
  });
const read = async () =>
  (await memory.read()).map(({ row, readiness }) =>
    readiness ? `${row.id} ${readiness}` : `${row.id} ${row.status}`,
  );
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  rows = [saved('quick'), saved('silent')];
  answers = { quick: ready('quick') };
  asked = [];
  signals = 0;
  memory = new LastKnownAnswers<Row>({
    saved: async () => rows,
    version: ({ address }) => address,
    check: (row, signal) => {
      asked.push(row.id);
      return (
        answers[row.id]?.() ??
        new Promise((_, stopped) =>
          signal.addEventListener('abort', () => stopped(signal.reason)),
        )
      );
    },
    changed: () => {
      signals += 1;
    },
    limitMs: LIMIT_MS,
    attemptMs: ATTEMPT_MS,
    freshMs: FRESH_MS,
    retryDelaysMs: [15_000, 60_000],
  });
});
afterEach(() => {
  memory.dispose();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('what providers and engines last answered', () => {
  test('a read waits for nobody, and one silent row holds up only itself', async () => {
    expect(await read()).toEqual(['quick checking', 'silent checking']);
    await pass(300);
    expect(await read()).toEqual(['quick ready', 'silent checking']);
    expect(signals).toBe(1);

    await pass(LIMIT_MS);
    expect(await read()).toEqual(['quick ready', 'silent no-answer']);
    expect(signals).toBe(2);
    // Reading does not ask a running or fresh one again.
    expect(asked).toEqual(['quick', 'silent']);
  });

  test('an answer after the limit counts, without a second check beside it', async () => {
    let answerLate: (row: Row) => void = () => undefined;
    answers.silent = () => new Promise((done) => (answerLate = done));
    await read();
    await pass(20_000);
    expect(await read()).toEqual(['quick ready', 'silent no-answer']);
    expect(asked).toEqual(['quick', 'silent']);
    answerLate({ ...rows[1]!, status: 'ready' });
    await pass(300);
    expect(await read()).toEqual(['quick ready', 'silent ready']);
    expect(signals).toBe(3);
  });

  test('one that stays silent is asked again by itself', async () => {
    await read();
    await pass(ATTEMPT_MS);
    expect(asked).toEqual(['quick', 'silent']);
    answers.silent = ready('silent');
    await pass(60_000);
    expect(asked.filter((id) => id === 'silent')).toHaveLength(2);
    expect(await read()).toEqual(['quick ready', 'silent ready']);
  });

  test('one that ignores being stopped does not keep its place for good', async () => {
    answers.silent = () => new Promise(() => undefined);
    await read();
    await pass(ATTEMPT_MS + 15_000 + LIMIT_MS);
    expect(asked).toEqual(['quick', 'silent', 'silent']);
    expect(await read()).toEqual(['quick ready', 'silent no-answer']);
  });

  test('one missed check does not undo a confirmed answer, a second does', async () => {
    rows = [saved('quick')];
    await read();
    await pass(300);
    delete answers.quick;
    await pass(FRESH_MS);
    expect(await read()).toEqual(['quick ready']);
    await pass(LIMIT_MS);
    expect(await read()).toEqual(['quick ready']);
    await pass(ATTEMPT_MS + 15_000 + LIMIT_MS);
    expect(await read()).toEqual(['quick no-answer']);
  });

  test('a changed setting is checked anew, and the old answer never lands on it', async () => {
    let answerOld: (row: Row) => void = () => undefined;
    rows = [saved('quick')];
    answers.quick = () => new Promise((done) => (answerOld = done));
    await read();
    await pass(0);

    rows = [saved('quick', 'two')];
    answers.quick = ready('quick', 'ready at two');
    expect(await read()).toEqual(['quick checking']);
    await pass(300);
    expect(await read()).toEqual(['quick ready at two']);
    // Nor once the newer check has ended.
    answerOld({ ...saved('quick'), status: 'ready at one' });
    await pass(300);
    expect(await read()).toEqual(['quick ready at two']);
  });

  test('the same answer again is no news; many answers are one signal', async () => {
    rows = ['a', 'b', 'c', 'd'].map((id) => saved(id));
    answers = Object.fromEntries(rows.map(({ id }) => [id, ready(id)]));
    await read();
    await pass(300);
    expect(signals).toBe(1);
    await pass(FRESH_MS);
    await read();
    await pass(2_000);
    expect(asked).toHaveLength(8);
    expect(signals).toBe(1);
  });

  test('nobody reading means nobody is asked, once all have answered', async () => {
    rows = [saved('quick')];
    await read();
    await pass(300);
    await pass(60 * 60_000);
    expect(asked).toEqual(['quick']);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a caller that needs one row waits for that one alone', async () => {
    const settled = vi.fn();
    void memory.settled('quick').then(settled);
    await pass(0);
    expect(settled).toHaveBeenCalledWith({
      row: expect.objectContaining({ status: 'ready' }),
    });
    expect(asked).toEqual(['quick']);

    void memory.settled('silent').then(settled);
    await pass(LIMIT_MS);
    expect(settled).toHaveBeenLastCalledWith({
      row: saved('silent'),
      readiness: 'no-answer',
    });
    expect(await memory.settled('gone')).toBeUndefined();
  });

  test('asked again by a person, a row is being checked at once, by a new check', async () => {
    await read();
    await pass(LIMIT_MS + 300);
    await memory.askAgain('silent');
    expect(await read()).toEqual(['quick ready', 'silent checking']);
    await pass(LIMIT_MS);
    expect(await read()).toEqual(['quick ready', 'silent no-answer']);
    expect(asked).toEqual(['quick', 'silent', 'silent']);

    // Changed or removed by somebody: gone before the next read begins.
    memory.forget(({ id }) => id === 'quick');
    const now = read();
    expect(await now).toEqual(['quick checking', 'silent no-answer']);
    await pass(300);
    expect(await read()).toEqual(['quick ready', 'silent no-answer']);
  });

  test('a removed row is forgotten, with its timer', async () => {
    await read();
    await pass(LIMIT_MS + 1_300);
    rows = [saved('quick')];
    expect(await read()).toEqual(['quick ready']);
    expect(vi.getTimerCount()).toBe(0);
  });
});
