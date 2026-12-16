import type { Readable, Writable } from 'node:stream';
import {
  type ManagedPolicyUpdatesLimit,
  managedUpdatesRefusal,
} from '@kontourai/station-contracts/managed-policy';

type Pipes = { input: Readable; output: Writable };
type Intent = { id: number; release?: () => void; turns?: number };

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
    return new DesktopRestart(streams, boot, evaluate, drain);
  }

  private constructor(
    private readonly pipes: Pipes,
    private readonly boot: string,
    private readonly evaluate: () => void,
    private readonly drain: () => void,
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
    const match = /^(reserve|cancel|drain) ([1-9][0-9]{0,14})$/.exec(frame);
    if (!match) return this.close();
    const id = Number(match[2]);
    if (match[1] === 'reserve') {
      if (id <= this.last) return;
      this.last = id;
      if (this.intent) return this.reply(id, 'declined');
      this.intent = { id };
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
    } else if (current.release) {
      clearTimeout(this.deadline);
      this.draining = true;
      this.reply(id, 'draining');
      this.drain();
    }
  }

  async check(
    reserve: () => Promise<{ turns: number } | { release: () => void }>,
    retry: () => void,
  ) {
    const current = this.intent;
    if (!current || current.release) return;
    let result: Awaited<ReturnType<typeof reserve>>;
    try {
      result = await reserve();
    } catch {
      if (this.intent === current) {
        this.intent = undefined;
        this.reply(current.id, 'declined');
      }
      return;
    }
    if (this.intent !== current) {
      if ('release' in result) result.release();
      return;
    }
    if ('release' in result) {
      current.release = result.release;
      // A suspended or unresponsive desktop must not leave a healthy
      // server permanently closed to turns. Late drains are ignored.
      this.deadline = setTimeout(() => {
        if (this.intent !== current || this.draining) return;
        this.intent = undefined;
        current.release?.();
        this.reply(current.id, 'declined');
      }, 30_000);
      this.deadline.unref();
      this.reply(current.id, 'reserved');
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
