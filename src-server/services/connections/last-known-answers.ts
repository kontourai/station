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
  /** Differs once a saved change makes an earlier answer worthless. An answer has the version of the settings it was given for. */
  version(row: Row): string;
  /** Differs once an answer should be asked for again, though it still holds. */
  stand?(row: Row): string;
  /** Asks one provider or engine. It rejects when no answer came. */
  check(row: Row, signal: AbortSignal): Promise<Row>;
  /** A read would now differ. Called at most once a second. */
  changed(): void;
  /** After this long without an answer a row says so. */
  limitMs: number;
  /** The check itself goes on this long: an answer after `limitMs` counts. */
  attemptMs: number;
  /** An answer this old is asked for again when somebody reads it. */
  freshMs: number;
  /** When to ask a silent one again by itself; the last delay repeats. */
  retryDelaysMs: readonly number[];
}

interface Answer<Row> {
  version: string;
  stand: string | undefined;
  /** Of the check it came from: that one says it is silent only once. */
  order: number;
  at: number;
  /** The settings it was asked with. */
  saved: Row;
  /** Absent: the limit passed without one. */
  row?: Row;
  /** The same answer as before, as text, to tell a change from a repeat. */
  text: string;
  silentRounds: number;
}

interface Check<Row> {
  version: string;
  stand: string | undefined;
  saved: Row;
  order: number;
  stop: AbortController;
  /** An answer came, or the limit passed. The check may still be running. */
  settled: Promise<void>;
}

/** The same answer at another time is no change that a page must read. */
const TIMES = new Set(['checkedAt', 'fetchedAt', 'lastCheckedAt']);
const withoutTimes = (name: string, value: unknown) =>
  TIMES.has(name) ? undefined : value;

const FIRST_SIGNAL_MS = 250;
const NEXT_SIGNAL_MS = 1_000;

export class LastKnownAnswers<Row extends { id: string }> {
  private readonly answers = new Map<string, Answer<Row>>();
  private readonly checks = new Map<string, Check<Row>>();
  private readonly retries = new Map<string, NodeJS.Timeout>();
  private disposed = false;
  private signal: NodeJS.Timeout | undefined;
  private lastOrder = 0;
  private signalledAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly deps: LastKnownAnswersDeps<Row>) {}

  /** Every saved row, in its saved order, as far as it is known now. */
  async read(saved = this.deps.saved()): Promise<KnownRow<Row>[]> {
    const rows = await saved;
    this.forgetAllBut(rows);
    return rows.map((row) => {
      const known = this.known(row);
      const answer = this.answers.get(row.id);
      if (
        known.readiness === 'checking' ||
        (answer &&
          (Date.now() - answer.at >= this.deps.freshMs ||
            answer.stand !== this.deps.stand?.(row)))
      )
        this.ask(row);
      return known;
    });
  }

  /** A person asks for this one again: it is being checked from now on. */
  async askAgain(id: string): Promise<void> {
    const row = (await this.deps.saved()).find((saved) => saved.id === id);
    if (row) this.startOver(row);
  }

  /**
   * What was asked about has just been changed or removed. Gone when this
   * returns, so that no read can still show it; the next read asks anew.
   */
  forget(about: (row: Row) => boolean = () => true): void {
    const kept = [...this.answers, ...this.checks];
    for (const [id, { saved }] of kept)
      if (about(saved)) {
        this.answers.delete(id);
        this.stopCheck(id);
        this.stopRetry(id);
      }
    if (kept.length > 0) this.announce();
  }

  /** This one row once its check has settled, for a caller that needs it. */
  async settled(id: string): Promise<KnownRow<Row> | undefined> {
    const row = (await this.deps.saved()).find((saved) => saved.id === id);
    if (!row) return undefined;
    const { readiness } = this.known(row);
    if (readiness === 'no-answer') await this.startOver(row);
    else if (readiness) await this.ask(row);
    return this.known(row);
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.signal);
    const running = [...this.checks.values()];
    this.checks.clear();
    for (const { stop } of running) stop.abort();
    for (const id of [...this.retries.keys()]) this.stopRetry(id);
  }

  private known(row: Row): KnownRow<Row> {
    const answer = this.answers.get(row.id);
    if (!answer || answer.version !== this.deps.version(row))
      return { row, readiness: 'checking' };
    return answer.row ? { row: answer.row } : { row, readiness: 'no-answer' };
  }

  private startOver(row: Row): Promise<void> {
    this.stopCheck(row.id);
    if (this.answers.delete(row.id)) this.announce();
    return this.ask(row);
  }

  /** One check at a time for a row; whoever asks meanwhile joins it. */
  private ask(row: Row): Promise<void> {
    if (this.disposed) return Promise.resolve();
    const version = this.deps.version(row);
    const stand = this.deps.stand?.(row);
    const running = this.checks.get(row.id);
    if (running?.version === version && running.stand === stand)
      return running.settled;
    this.stopCheck(row.id);
    this.stopRetry(row.id);
    this.lastOrder += 1;
    const check: Check<Row> = {
      version,
      stand,
      saved: row,
      order: this.lastOrder,
      stop: new AbortController(),
      settled: Promise.resolve(),
    };
    this.checks.set(row.id, check);
    check.settled = this.run(row, check);
    return check.settled;
  }

  private run(row: Row, check: Check<Row>): Promise<void> {
    return new Promise((settled) => {
      const end = (answer?: Row) => {
        clearTimeout(limit);
        clearTimeout(attempt);
        // One that ignores being stopped must not keep its place for good.
        if (this.checks.get(row.id) === check) {
          if (answer) this.keepAnswer(row.id, check, answer);
          else {
            this.keepSilence(row.id, check);
            this.retryLater(row.id);
          }
          this.checks.delete(row.id);
        }
        settled();
      };
      const limit = setTimeout(() => {
        this.keepSilence(row.id, check);
        settled();
      }, this.deps.limitMs);
      const attempt = setTimeout(() => check.stop.abort(), this.deps.attemptMs);
      limit.unref?.();
      attempt.unref?.();
      check.stop.signal.addEventListener('abort', () => end(), { once: true });
      // Not started inside the read that asked for it: that one returns first.
      void Promise.resolve()
        .then(() => this.deps.check(row, check.stop.signal))
        .then(end, () => end());
    });
  }

  private keepAnswer(id: string, check: Check<Row>, row: Row): void {
    const before = this.answers.get(id);
    const text = JSON.stringify(row, withoutTimes);
    // The settings may have changed while it was asked: it answered for these.
    const version = this.deps.version(row);
    this.answers.set(id, {
      version,
      stand: check.stand,
      order: check.order,
      at: Date.now(),
      saved: check.saved,
      row,
      text,
      silentRounds: 0,
    });
    if (before?.version !== version || before.text !== text) this.announce();
  }

  private keepSilence(id: string, check: Check<Row>): void {
    if (this.checks.get(id) !== check) return;
    const before = this.answers.get(id);
    // The limit has said so already; now the check itself has given up.
    if (before?.order === check.order) return;
    const same = before?.version === check.version ? before : undefined;
    const silentRounds = (same?.silentRounds ?? 0) + 1;
    // One missed check does not undo what was confirmed before it.
    const row = silentRounds === 1 ? same?.row : undefined;
    const text = row ? same!.text : '';
    this.answers.set(id, {
      version: check.version,
      stand: check.stand,
      order: check.order,
      at: Date.now(),
      saved: check.saved,
      ...(row ? { row } : {}),
      text,
      silentRounds,
    });
    if (!same || same.text !== text) this.announce();
  }

  private retryLater(id: string): void {
    const delays = this.deps.retryDelaysMs;
    const rounds = this.answers.get(id)?.silentRounds ?? 1;
    const delay = delays[Math.min(rounds, delays.length) - 1];
    if (this.disposed || delay === undefined) return;
    this.stopRetry(id);
    const retry = setTimeout(() => {
      this.retries.delete(id);
      void this.deps.saved().then(
        (rows) => {
          const row = rows.find((saved) => saved.id === id);
          if (row) void this.ask(row);
        },
        () => this.retryLater(id),
      );
    }, delay);
    retry.unref?.();
    this.retries.set(id, retry);
  }

  /** Answers that arrive together are one signal; more follow at most each second. */
  private announce(): void {
    if (this.signal || this.disposed) return;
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
    for (const id of new Set([...this.answers.keys(), ...this.checks.keys()]))
      if (!saved.has(id)) {
        this.answers.delete(id);
        this.stopCheck(id);
        this.stopRetry(id);
      }
  }

  /** It leaves its place first, so that it has nothing more to say. */
  private stopCheck(id: string): void {
    const check = this.checks.get(id);
    this.checks.delete(id);
    check?.stop.abort();
  }

  private stopRetry(id: string): void {
    clearTimeout(this.retries.get(id));
    this.retries.delete(id);
  }
}
