/**
 * What providers and engines last answered, so that nothing waits for them.
 *
 * Opening Station once asked every enabled provider and engine first, and one
 * that never answers held up everything for its whole limit. A read here
 * returns at once: a row that has answered is as it answered, any other says
 * that it is being checked, or that no answer came. The checks run beside it,
 * each row for itself, and `changed` says when a read would now differ.
 *
 * In memory only. After a restart every row is checked anew, because an answer
 * from yesterday says nothing about today.
 */
export type UnconfirmedReadiness = 'checking' | 'no-answer';

export type KnownRow<Row> =
  | { row: Row; readiness?: undefined }
  /** `row` is what is saved; nothing in it comes from the provider. */
  | { row: Row; readiness: UnconfirmedReadiness };

export interface LastKnownAnswersDeps<Row extends { id: string }> {
  /** Every row from the saved settings, asking nobody. */
  saved(): Promise<readonly Row[]>;
  /** Differs once a saved change makes an earlier answer worthless. */
  version(row: Row): string;
  /** Asks one provider or engine. It may ignore `signal` and answer late. */
  check(row: Row, signal: AbortSignal): Promise<Row>;
  /** A read would now differ. Called at most once a second. */
  changed(): void;
  /** After this long without an answer a row says so. */
  limitMs: number;
  /** An answer this old is asked for again when somebody reads it. */
  freshMs: number;
  /** When to ask a silent one again by itself; the last delay repeats. */
  retryDelaysMs: readonly number[];
}

interface Answer<Row> {
  version: string;
  /** Of the check it came from; an earlier check never overwrites it. */
  order: number;
  at: number;
  /** Absent: the limit passed without one. */
  row?: Row;
  /** The same answer as before, as text, to tell a change from a repeat. */
  text: string;
  silentRounds: number;
}

interface Check {
  version: string;
  order: number;
  settled: Promise<void>;
}

const FIRST_SIGNAL_MS = 250;
const NEXT_SIGNAL_MS = 1_000;

export class LastKnownAnswers<Row extends { id: string }> {
  private readonly answers = new Map<string, Answer<Row>>();
  private readonly checks = new Map<string, Check>();
  private readonly retries = new Map<string, NodeJS.Timeout>();
  private readonly ended = new AbortController();
  private signal: NodeJS.Timeout | undefined;
  private lastOrder = 0;
  private signalledAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly deps: LastKnownAnswersDeps<Row>) {}

  /** Every saved row, in its saved order, as far as it is known now. */
  async read(): Promise<KnownRow<Row>[]> {
    const rows = await this.deps.saved();
    this.forgetAllBut(rows);
    return rows.map((row) => {
      const known = this.known(row);
      const answer = this.answers.get(row.id);
      if (
        known.readiness === 'checking' ||
        (answer && Date.now() - answer.at >= this.deps.freshMs)
      )
        this.ask(row);
      return known;
    });
  }

  /** A person asks for this one again: it is being checked from now on. */
  async askAgain(id: string): Promise<void> {
    this.answers.delete(id);
    const row = (await this.deps.saved()).find((saved) => saved.id === id);
    if (row) this.ask(row);
    this.announce();
  }

  /** This one row once its check has ended, for a caller that needs it now. */
  async settled(id: string): Promise<KnownRow<Row> | undefined> {
    const row = (await this.deps.saved()).find((saved) => saved.id === id);
    if (!row) return undefined;
    if (this.known(row).readiness) await this.ask(row);
    return this.known(row);
  }

  dispose(): void {
    this.ended.abort();
    clearTimeout(this.signal);
    for (const retry of this.retries.values()) clearTimeout(retry);
    this.retries.clear();
  }

  private known(row: Row): KnownRow<Row> {
    const answer = this.answers.get(row.id);
    if (!answer || answer.version !== this.deps.version(row))
      return { row, readiness: 'checking' };
    return answer.row ? { row: answer.row } : { row, readiness: 'no-answer' };
  }

  /** One check at a time for a row; whoever asks meanwhile joins it. */
  private ask(row: Row): Promise<void> {
    const version = this.deps.version(row);
    const running = this.checks.get(row.id);
    if (running?.version === version) return running.settled;
    if (this.ended.signal.aborted) return Promise.resolve();
    clearTimeout(this.retries.get(row.id));
    this.retries.delete(row.id);
    this.lastOrder += 1;
    const check: Check = {
      version,
      order: this.lastOrder,
      settled: Promise.resolve(),
    };
    check.settled = this.run(row, check).finally(() => {
      if (this.checks.get(row.id) === check) this.checks.delete(row.id);
    });
    this.checks.set(row.id, check);
    return check.settled;
  }

  private async run(row: Row, check: Check): Promise<void> {
    const limit = AbortSignal.timeout(this.deps.limitMs);
    const signal = AbortSignal.any([limit, this.ended.signal]);
    let answered = false;
    // Not started inside the read that asked for it: that one returns first.
    const answer = Promise.resolve()
      .then(() => this.deps.check(row, signal))
      .then(
        // An answer after the limit still counts: it is what is true now.
        (now) => {
          answered = true;
          this.keepAnswer(row.id, check, now);
        },
        () => undefined,
      );
    await Promise.race([
      answer,
      new Promise<void>((done) =>
        signal.addEventListener('abort', () => done(), { once: true }),
      ),
    ]);
    if (!answered) this.keepSilence(row.id, check);
  }

  private keepAnswer(id: string, check: Check, row: Row): void {
    if (!this.isCurrent(id, check)) return;
    const before = this.answers.get(id);
    const text = JSON.stringify(row);
    this.answers.set(id, {
      version: check.version,
      order: check.order,
      at: Date.now(),
      row,
      text,
      silentRounds: 0,
    });
    if (before?.version !== check.version || before.text !== text)
      this.announce();
  }

  private keepSilence(id: string, check: Check): void {
    if (!this.isCurrent(id, check)) return;
    const before = this.answers.get(id);
    const same = before?.version === check.version ? before : undefined;
    const silentRounds = (same?.silentRounds ?? 0) + 1;
    // One missed check does not undo what was confirmed before it.
    const row = silentRounds === 1 ? same?.row : undefined;
    const text = row ? same!.text : '';
    this.answers.set(id, {
      version: check.version,
      order: check.order,
      at: Date.now(),
      ...(row ? { row } : {}),
      text,
      silentRounds,
    });
    this.retryLater(id, silentRounds);
    if (!same || same.text !== text) this.announce();
  }

  /** A late answer counts only while no later check has begun or ended. */
  private isCurrent(id: string, check: Check): boolean {
    const running = this.checks.get(id);
    return (
      !this.ended.signal.aborted &&
      check.order >= (this.answers.get(id)?.order ?? 0) &&
      (running === undefined || running === check)
    );
  }

  private retryLater(id: string, silentRounds: number): void {
    const delays = this.deps.retryDelaysMs;
    const delay = delays[Math.min(silentRounds, delays.length) - 1];
    if (delay === undefined) return;
    clearTimeout(this.retries.get(id));
    const retry = setTimeout(() => {
      this.retries.delete(id);
      void this.deps.saved().then(
        (rows) => {
          const row = rows.find((saved) => saved.id === id);
          if (row) void this.ask(row);
        },
        () => this.retryLater(id, silentRounds),
      );
    }, delay);
    retry.unref?.();
    this.retries.set(id, retry);
  }

  /** Answers that arrive together are one signal; more follow at most each second. */
  private announce(): void {
    if (this.signal || this.ended.signal.aborted) return;
    const wait = Math.max(
      FIRST_SIGNAL_MS,
      this.signalledAt + NEXT_SIGNAL_MS - Date.now(),
    );
    this.signal = setTimeout(() => {
      this.signal = undefined;
      this.signalledAt = Date.now();
      this.deps.changed();
    }, wait);
    this.signal.unref?.();
  }

  private forgetAllBut(rows: readonly Row[]): void {
    const saved = new Set(rows.map(({ id }) => id));
    for (const id of this.answers.keys())
      if (!saved.has(id)) {
        this.answers.delete(id);
        clearTimeout(this.retries.get(id));
        this.retries.delete(id);
      }
  }
}
