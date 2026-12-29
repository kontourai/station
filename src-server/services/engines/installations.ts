/**
 * Carries out what the record of installations says (`installation-record.ts`):
 * it begins a process where the record was accepted, ends it where somebody
 * stopped it, and notes what became of it.
 *
 * The record is kept in Station's home, so a restart finds again what runs. The
 * process itself is a terminal of the terminal service, which survives a
 * restart where its host does; whether it is still there is that service's
 * answer, asked anew and never remembered here.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { uptime } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import type {
  InstallationRecord,
  InstallationResult,
} from '@kontourai/station-contracts/acp';
import { z } from 'zod';
import type { TerminalSessionScope } from '../terminal/terminal-sessions.js';
import { type InstallationEvent, move } from './installation-record.js';

const FOLLOW_MS = 1_000;
/** Longer than the terminal service takes to end a process tree. */
const SETTLE_MS = 15_000;

/** What the terminal service has to answer and do for one installation. */
export interface InstallationTerminals {
  readonly isDisposed?: boolean;
  listInternal: (projectId: string) => Promise<
    readonly {
      projectId: string;
      bindingKey: string;
      terminalId: string;
      operationId?: string | undefined;
      status: string;
      exitCode?: number | null | undefined;
      /** Its process is there. */
      live: boolean;
      /** That, or something it started, or an ending that went wrong. */
      active: boolean;
    }[]
  >;
  closeInternal: (
    scope: TerminalSessionScope,
    terminalId: string,
  ) => Promise<unknown>;
  /** Looks for the process anew; false also where nobody can tell. */
  isGoneInternal: (
    scope: TerminalSessionScope,
    terminalId: string,
  ) => Promise<boolean>;
}

/** Begins the process: its terminal, or why there is none. */
export type Launch = (input: {
  /** The installation's own number, to name its terminal by. */
  number: string;
  /** Right before the process: throws when it isn't wanted any more. */
  assertWanted: () => void;
}) => Promise<{ terminalId: string } | { reason: string }>;

export interface InstallationsDeps {
  home: string;
  projectId: string;
  terminals: () => InstallationTerminals | undefined;
  /** What became of an ended one: its failure in words a page can say. */
  describe: (terminalId: string) => Promise<InstallationResult>;
  /** Test seams. */
  serverStart?: string;
  bootedAt?: () => number;
  followMs?: number;
  settleMs?: number;
}

class NotWanted extends Error {}

const stored = z.object({
  bootedAt: z.number(),
  /** The terminal's own name for it, which a restart doesn't change. */
  operation: z.string(),
  record: z.object({
    state: z.enum(['none', 'preparing', 'running', 'ending', 'ended']),
    number: z.string(),
    tool: z.object({ id: z.string(), name: z.string() }).optional(),
    terminalId: z.string().optional(),
    unclear: z.literal(true).optional(),
    download: z.literal(true).optional(),
    cannotStop: z.literal(true).optional(),
    result: z.looseObject({ exitCode: z.number().nullable() }).optional(),
    startedFrom: z.string().optional(),
  }),
});

/** Two readings of one start of the computer differ by the clock's drift. */
const SAME_BOOT_MS = 2 * 60_000;

export class Installations {
  private record: InstallationRecord;
  private operation = '';
  private restarting = false;
  /** Ends the download that runs. */
  private downloading: AbortController | undefined;
  private readonly file: string;
  private rebuilt: Promise<void> | undefined;
  private readonly bootedAt: () => number;

  constructor(private readonly deps: InstallationsDeps) {
    this.bootedAt = deps.bootedAt ?? (() => Date.now() - uptime() * 1_000);
    this.file = join(deps.home, 'installation.json');
    this.record = {
      state: 'none',
      number: `${deps.serverStart ?? randomUUID().slice(0, 8)}.1`,
    };
  }

  /** At the first question, when the terminal service is there to be asked. */
  private get ready(): Promise<void> {
    this.rebuilt ??= this.rebuild();
    return this.rebuilt;
  }

  async read(): Promise<InstallationRecord> {
    await this.ready;
    return this.record;
  }

  /** Whether something is being installed, once the record has been read. */
  isActive(): boolean {
    return this.record.state !== 'none' && this.record.state !== 'ended';
  }

  /**
   * Nothing begins until it is released, or null while something runs. What
   * nobody can tell about doesn't count: it may never be over, and a restart
   * takes nothing from it.
   */
  async reserveRestart(): Promise<{ release: () => void } | null> {
    await this.ready;
    if ((this.isActive() && !this.record.unclear) || this.restarting)
      return null;
    this.restarting = true;
    return {
      release: () => {
        this.restarting = false;
      },
    };
  }

  /** Accepts at once or not at all; the rest happens after the answer. */
  async start(
    number: string,
    {
      tool,
      startedFrom,
      launch,
      allowed,
    }: {
      tool: { id: string; name: string };
      startedFrom?: string | undefined;
      launch: Launch;
      /** Asked right before the record changes. */
      allowed: () => boolean;
    },
  ): Promise<boolean> {
    await this.ready;
    if (
      this.restarting ||
      !allowed() ||
      !this.apply({
        kind: 'start',
        number,
        tool,
        ...(startedFrom ? { startedFrom } : {}),
      })
    )
      return false;
    void this.begin(this.record.number, launch);
    return true;
  }

  /**
   * A download of Station's own, without a process: `run` begins it at once
   * and says how it ended. It has the same place as every other installation,
   * and Stop aborts its signal, unless it `cannotStop`.
   */
  async download(
    number: string,
    {
      tool,
      run,
      allowed,
      startedFrom,
      cannotStop,
    }: {
      tool: { id: string; name: string };
      run: (signal: AbortSignal) => Promise<InstallationResult>;
      allowed: () => boolean;
      startedFrom?: string | undefined;
      cannotStop?: true;
    },
  ): Promise<boolean> {
    await this.ready;
    if (
      this.restarting ||
      !allowed() ||
      !this.apply({
        kind: 'start',
        number,
        tool,
        download: true,
        ...(startedFrom ? { startedFrom } : {}),
        ...(cannotStop ? { cannotStop } : {}),
      })
    )
      return false;
    const { number: own } = this.record;
    this.apply({ kind: 'begun', number: own });
    const stopped = new AbortController();
    this.downloading = stopped;
    void run(stopped.signal)
      .catch((): InstallationResult => ({ exitCode: null }))
      .then((result) => this.apply({ kind: 'gone', number: own, result }));
    return true;
  }

  async stop(number: string, allowed = () => true): Promise<boolean> {
    await this.ready;
    if (!allowed() || !this.apply({ kind: 'stop', number })) return false;
    if (this.record.state !== 'ending') return true;
    if (this.record.download) this.downloading?.abort();
    else if (this.record.terminalId) void this.end(number);
    return true;
  }

  /** Station couldn't tell: it looks again. */
  async checkAgain(number: string): Promise<boolean> {
    await this.ready;
    const { terminalId, unclear } = this.record;
    if (number !== this.record.number || !unclear || !terminalId) return false;
    const scope = await this.scopeOf(terminalId);
    const gone =
      scope &&
      (await this.deps
        .terminals()
        ?.isGoneInternal(scope, terminalId)
        .catch(() => false));
    if (gone) await this.gone(number, terminalId);
    return true;
  }

  /** A person says that it's over. */
  async clear(number: string, allowed = () => true): Promise<boolean> {
    await this.ready;
    return allowed() && this.apply({ kind: 'clear', number });
  }

  private apply(event: InstallationEvent): boolean {
    const next = move(this.record, event);
    if (!next) return false;
    return this.set(next);
  }

  private set(record: InstallationRecord): boolean {
    // A pending exit report can resolve after the next core has taken over.
    if (this.deps.terminals()?.isDisposed) return false;
    if (record.state === 'preparing') this.operation = record.number;
    this.record = record;
    mkdirSync(this.deps.home, { recursive: true, mode: 0o700 });
    const next = `${this.file}.${randomUUID().slice(0, 8)}`;
    writeFileSync(
      next,
      JSON.stringify({
        bootedAt: this.bootedAt(),
        operation: this.operation,
        record,
      }),
      { mode: 0o600 },
    );
    renameSync(next, this.file);
    return true;
  }

  private async begin(number: string, launch: Launch): Promise<void> {
    const outcome = await launch({
      number,
      assertWanted: () => {
        if (this.record.number !== number || this.record.state !== 'preparing')
          throw new NotWanted();
      },
    }).catch((error: unknown) => ({
      reason:
        error instanceof Error && !(error instanceof NotWanted)
          ? error.message
          : '',
    }));
    if ('reason' in outcome) {
      this.apply({ kind: 'not-begun', number, reason: outcome.reason });
      return;
    }
    const { terminalId } = outcome;
    this.apply({ kind: 'begun', number, terminalId });
    // Stopped while it began: there is something to end now.
    if (this.record.state === 'ending') await this.end(number);
    else await this.follow(number, terminalId);
  }

  private async find(terminalId: string) {
    const all = await this.deps.terminals()?.listInternal(this.deps.projectId);
    return all?.find((one) => one.terminalId === terminalId);
  }

  private async scopeOf(
    terminalId: string,
  ): Promise<TerminalSessionScope | undefined> {
    const found = await this.find(terminalId).catch(() => undefined);
    return (
      found && { projectId: found.projectId, bindingKey: found.bindingKey }
    );
  }

  /** Until its process and what it started are gone, or it is stopped. */
  private async follow(number: string, terminalId: string): Promise<void> {
    let leftSince: number | undefined;
    for (;;) {
      await pause(this.deps.followMs ?? FOLLOW_MS, undefined, { ref: false });
      if (
        this.deps.terminals()?.isDisposed ||
        this.record.number !== number ||
        this.record.state !== 'running'
      )
        return;
      const found = await this.find(terminalId).catch(() => null);
      // A census that straddled detach is no longer authoritative.
      if (this.deps.terminals()?.isDisposed) return;
      // The service didn't answer: no news, so nothing is said to be over.
      if (found === null) continue;
      if (found?.live) continue;
      // Its shell has ended, and something of it hasn't.
      if (found?.active) {
        // Station may be ending it this moment, at its time limit.
        leftSince ??= Date.now();
        if (Date.now() - leftSince < (this.deps.settleMs ?? SETTLE_MS))
          continue;
        this.apply({ kind: 'unclear', number });
        return;
      }
      await this.gone(number, terminalId);
      return;
    }
  }

  private async end(number: string): Promise<void> {
    const { terminalId } = this.record;
    if (!terminalId) return;
    const scope = await this.scopeOf(terminalId);
    await this.deps
      .terminals()
      ?.closeInternal(
        scope ?? { projectId: this.deps.projectId, bindingKey: '' },
        terminalId,
      )
      .catch(() => undefined);
    const found = await this.find(terminalId).catch(() => null);
    if (found === null || found?.active)
      this.apply({ kind: 'unclear', number });
    else await this.gone(number, terminalId);
  }

  private async gone(number: string, terminalId: string): Promise<void> {
    const result = await this.deps
      .describe(terminalId)
      .catch((): InstallationResult => ({ exitCode: null }));
    this.apply({ kind: 'gone', number, result });
  }

  /** After a restart of Station: what was, and what of it is still there. */
  private async rebuild(): Promise<void> {
    let before: z.infer<typeof stored>;
    try {
      before = stored.parse(JSON.parse(readFileSync(this.file, 'utf8')));
    } catch {
      return;
    }
    const { number } = this.record;
    const record = { ...before.record, number } as InstallationRecord;
    this.operation = before.operation;
    if (record.state === 'none' || record.state === 'ended') {
      this.record = record;
      return;
    }
    const over = (result: InstallationResult) => {
      const {
        unclear: _known,
        download: _done,
        cannotStop: _over,
        ...rest
      } = record;
      this.set({ ...rest, state: 'ended', result });
    };
    // No process outlives the computer.
    if (Math.abs(this.bootedAt() - before.bootedAt) > SAME_BOOT_MS) {
      over({ exitCode: null });
      return;
    }
    const all = await this.deps
      .terminals()
      ?.listInternal(this.deps.projectId)
      .catch(() => undefined);
    if (!all && record.terminalId) {
      // Nobody to ask, so nobody can tell.
      this.set({ ...record, state: 'ending', unclear: true });
      return;
    }
    const found = all?.find(
      (one) =>
        one.terminalId === record.terminalId ||
        one.operationId === before.operation,
    );
    if (found?.active) {
      // It has a new number: whatever was sent before the restart is old.
      const { unclear, ...rest } = record;
      const { terminalId } = found;
      if (record.state === 'ending' && !unclear) {
        // Somebody stopped it, and the restart came between.
        this.set({ ...record, terminalId });
        void this.end(number);
        return;
      }
      this.set({ ...rest, state: 'running', terminalId });
      void this.follow(number, terminalId);
      return;
    }
    if (record.unclear) {
      this.set(record);
      return;
    }
    over(
      record.state === 'ending'
        ? { exitCode: null, stopped: true }
        : found
          ? await this.deps
              .describe(found.terminalId)
              .catch((): InstallationResult => ({ exitCode: null }))
          : record.state === 'preparing' || record.download
            ? {
                exitCode: null,
                reason: record.download
                  ? 'Station started again before it was done.'
                  : 'Station started again before it began.',
              }
            : { exitCode: null },
    );
  }
}

/**
 * A restart's own reservation, held together with one here: while something is
 * installed there is none, and while there is one nothing begins.
 */
export async function withoutInstallation<
  T extends { turns: number } | { release: () => void },
>(
  installations: Pick<Installations, 'reserveRestart'>,
  reserve: () => T,
): Promise<T | { turns: number }> {
  const ours = await installations.reserveRestart();
  if (!ours) return { turns: 0 };
  const theirs = reserve();
  if (!('release' in theirs)) {
    ours.release();
    return theirs;
  }
  return {
    ...theirs,
    release: () => {
      ours.release();
      theirs.release();
    },
  };
}
