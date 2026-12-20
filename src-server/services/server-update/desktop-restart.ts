import type { Readable, Writable } from 'node:stream';
import {
  type ManagedPolicyUpdatesLimit,
  managedUpdatesRefusal,
} from '@kontourai/station-contracts/managed-policy';

type Pipes = { input: Readable; output: Writable };
type ReserveReview = () => Promise<{ turns: number; release?: () => void }>;
type Intent = {
  id: number;
  review?: ReserveReview;
  expires?: number;
  release?: () => void;
  turns?: number;
};

/**
 * One private pipe pair per desktop child. The parent owns the signed offer
 * and policy. Only the server can close admission. A reservation alone never
 * stops a server, and a drain can only follow that reservation on this pipe.
 */
export class DesktopRestart {
  private intent?: Intent;
  private last = 0;
  private closed = false;
  private draining = false;
  private deadline?: ReturnType<typeof setTimeout>;
  private line = '';

  static connect(
    env: NodeJS.ProcessEnv,
    updates: ManagedPolicyUpdatesLimit | null | undefined,
    evaluate: () => void,
    drain: () => void,
    pipes?: Pipes,
    reserveReview?: ReserveReview,
  ): DesktopRestart | undefined {
    const channel =
      env.STATION_DESKTOP_CHANNEL === 'dev'
        ? 'nightly'
        : env.STATION_DESKTOP_CHANNEL;
    const boot = env.STATION_BOOT_ID;
    if (
      (channel !== 'stable' && channel !== 'nightly') ||
      env.STATION_STDOUT_HANDSHAKE !== '1' ||
      env.STATION_SUPERVISOR_PID !== String(process.ppid) ||
      !env.STATION_SUPERVISOR_BIRTH ||
      !boot ||
      env.STATION_DESKTOP_UPDATE_BOOT !== boot ||
      !/^[0-9a-f-]{36}$/.test(boot) ||
      updates?.feedUrl !== undefined ||
      managedUpdatesRefusal(updates, channel)
    )
      return;
    const streams = pipes ?? { input: process.stdin, output: process.stdout };
    if (!pipes && process.stdin.isTTY) return;
    return new DesktopRestart(streams, boot, evaluate, drain, reserveReview);
  }

  private constructor(
    private readonly pipes: Pipes,
    private readonly boot: string,
    private readonly evaluate: () => void,
    private readonly drain: () => void,
    private readonly reserveReview?: ReserveReview,
  ) {
    pipes.input.once('end', this.close);
    pipes.input.once('close', this.close);
    pipes.input.once('error', this.close);
    pipes.input.on('data', this.consume);
    this.reply(0, 'connected');
  }

  get pending() {
    return !!this.intent && !this.intent.release;
  }

  private reply(
    id: number,
    state:
      | 'connected'
      | 'waiting'
      | 'reserved'
      | 'reviewing'
      | 'declined'
      | 'cancelled'
      | 'draining',
    turns?: number,
  ) {
    if (this.closed) return;
    try {
      this.pipes.output.write(
        `${JSON.stringify({
          event: 'desktop-restart',
          boot: this.boot,
          id,
          state,
          ...(state === 'connected' && this.reserveReview
            ? { review: true }
            : {}),
          turns,
        })}\n`,
      );
    } catch {
      this.close();
    }
  }

  // Bound partial frames too. A malformed line disables the channel instead
  // of interpreting a suffix of that line as another command.
  private consume = (chunk: Buffer) => {
    for (const byte of chunk) {
      if (this.closed || this.draining) return;
      if (byte === 10) {
        const frame = this.line;
        this.line = '';
        this.command(frame);
      } else if (byte < 32 || byte > 126 || this.line.length >= 48) {
        this.close();
      } else {
        this.line += String.fromCharCode(byte);
      }
    }
  };

  private command(frame: string) {
    const match =
      /^(reserve|review|cancel|drain|confirm) ([1-9][0-9]{0,14})$/.exec(frame);
    if (!match) return this.close();
    const id = Number(match[2]);
    const review = match[1] === 'review';
    if (match[1] === 'reserve' || review) {
      if (id <= this.last) return;
      this.last = id;
      if (this.intent || (review && !this.reserveReview))
        return this.reply(id, 'declined');
      this.intent = { id, review: review ? this.reserveReview : undefined };
      this.evaluate();
      return;
    }
    const current = this.intent;
    if (current?.id !== id) return;
    if (match[1] === 'cancel') {
      clearTimeout(this.deadline);
      this.intent = undefined;
      current.release?.();
      this.reply(id, 'cancelled');
    } else if (
      current.release &&
      match[1] === (current.review ? 'confirm' : 'drain')
    ) {
      // A suspended process can read queued input before its timer runs.
      if (current.expires === undefined || Date.now() >= current.expires)
        return this.expire(current);
      clearTimeout(this.deadline);
      this.draining = true;
      this.reply(id, 'draining');
      this.drain();
    }
  }

  private expire(current: Intent) {
    if (this.intent !== current || this.draining) return;
    clearTimeout(this.deadline);
    this.intent = undefined;
    current.release?.();
    this.reply(current.id, 'declined');
  }

  async check(
    reserve: () => Promise<{ turns: number } | { release: () => void }>,
    retry: () => void,
  ) {
    const current = this.intent;
    if (!current || current.release) return;
    let result: { turns?: number; release?: () => void };
    try {
      result = await (current.review ?? reserve)();
    } catch {
      if (this.intent === current) {
        this.intent = undefined;
        this.reply(current.id, 'declined');
      }
      return;
    }
    if (this.intent !== current) {
      result.release?.();
      return;
    }
    if (result.release) {
      current.release = result.release;
      // A suspended or unresponsive desktop must not leave a healthy
      // server permanently closed to turns. Late drains are ignored.
      current.expires = Date.now() + 30_000;
      this.deadline = setTimeout(() => this.expire(current), 30_000);
      this.deadline.unref();
      if (current.review) this.reply(current.id, 'reviewing', result.turns);
      else this.reply(current.id, 'reserved');
      return;
    }
    // A person asked to see what would stop now. Never leave a delayed
    // interruption request behind a dispatch still being prepared.
    if (current.review) {
      this.intent = undefined;
      this.reply(current.id, 'declined');
      return;
    }
    // Preparing work can settle without an orchestration event.
    if (!result.turns) retry();
    if (current.turns === result.turns) return;
    current.turns = result.turns;
    this.reply(current.id, 'waiting', result.turns);
  }

  close = () => {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.deadline);
    this.pipes.input.off('data', this.consume);
    this.pipes.input.off('end', this.close);
    this.pipes.input.off('close', this.close);
    this.pipes.input.off('error', this.close);
    // Once the parent has committed to stopping, admission stays closed
    // until exit, including while the runtime disposes its listeners.
    if (!this.draining) this.intent?.release?.();
    this.intent = undefined;
  };
}
