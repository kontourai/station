import type {
  LiveSurfaceFrameHeader,
  LiveSurfaceInput,
  LiveSurfacePointerButton,
  LiveSurfaceProducerStatus,
  LiveSurfaceStreamParams,
} from '@kontourai/station-contracts/live-surface';
import type {
  LiveSurfaceDispatchContext,
  LiveSurfaceHeldInput,
  LiveSurfaceProducer,
} from '../live-surface/producer.js';
import {
  ComputerAccessError,
  type ComputerWindowDriver,
} from './computer-window-driver.js';

/** A window is a still picture most of the time; two frames a second is plenty. */
const MAX_FPS = 2;
/** Give up waiting for a viewer's ack after this long and capture again. */
const ACK_WAIT_MS = 3000;

/**
 * The live surface for one approved window. Frames are polled window
 * captures from the bounded runtime; a person's pointer input becomes the
 * same driver actions an Agent uses (click on release, wheel as scroll).
 * Keyboard and text are not offered: untargeted background keystrokes can
 * reach another window of the same process. Drags are not forwarded.
 */
export class ComputerLiveSurfaceProducer implements LiveSurfaceProducer {
  readonly capabilities = {
    codecs: ['png', 'jpeg'] as const,
    input: ['pointer'] as const,
  };
  private running = false;
  private generation = 0;
  private seq = 0;
  private acked = 0;
  private ackWaiter: (() => void) | null = null;
  private minIntervalMs = 1000 / MAX_FPS;
  private pressed = new Map<
    LiveSurfacePointerButton,
    { x: number; y: number; count: number }
  >();
  private inputState: LiveSurfaceProducerStatus['inputChannel'] = 'connected';
  private readonly statusListeners = new Set<() => void>();

  /**
   * `viewer` and `actor` share the binding's runtime under the `watcher`
   * session label, apart from the Agent's `agent` label: polling never
   * replaces the snapshot an Agent's element rows belong to.
   */
  constructor(
    readonly surfaceId: string,
    private readonly viewer: ComputerWindowDriver,
    private readonly actor: ComputerWindowDriver,
    private readonly controlAllowed: () => boolean,
    /** Called with a refusal that ends the binding (window gone, driver down). */
    private readonly onFatal: (code: ComputerAccessError['code']) => void,
    /** Re-checked before each click or scroll is sent; throws to refuse. */
    private readonly beforeInput: () => Promise<void> = async () => {},
  ) {}

  inputViewport() {
    return this.viewer.lastCaptureSize();
  }

  status(): LiveSurfaceProducerStatus {
    return { inputChannel: this.inputState, videoMode: 'snapshot-poll' };
  }

  onStatusChange(listener: () => void) {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  private setInputState(next: LiveSurfaceProducerStatus['inputChannel']) {
    if (next === this.inputState) return;
    this.inputState = next;
    for (const listener of this.statusListeners) listener();
  }

  async start(
    params: LiveSurfaceStreamParams,
    onFrame: (header: LiveSurfaceFrameHeader, body: Uint8Array) => void,
  ): Promise<void> {
    this.minIntervalMs = 1000 / Math.min(MAX_FPS, Math.max(1, params.maxFps));
    this.running = true;
    const generation = ++this.generation;
    void this.loop(generation, onFrame);
  }

  async updateParams(params: LiveSurfaceStreamParams) {
    this.minIntervalMs = 1000 / Math.min(MAX_FPS, Math.max(1, params.maxFps));
  }

  private async loop(
    generation: number,
    onFrame: (header: LiveSurfaceFrameHeader, body: Uint8Array) => void,
  ) {
    while (this.running && generation === this.generation) {
      const started = Date.now();
      try {
        const capture = await this.viewer.capture();
        if (!this.running || generation !== this.generation) return;
        this.setInputState(this.controlAllowed() ? 'connected' : 'down');
        const seq = ++this.seq;
        onFrame(
          {
            surfaceId: this.surfaceId,
            seq,
            epoch: 0,
            codec: capture.mimeType === 'image/png' ? 'png' : 'jpeg',
            width: capture.width,
            height: capture.height,
            deviceScaleFactor: 1,
            capturedAt: capture.capturedAt,
          },
          new Uint8Array(capture.image),
        );
        await this.waitForAck(seq);
      } catch (error) {
        const code =
          error instanceof ComputerAccessError ? error.code : 'driver-failed';
        if (code === 'window-gone' || this.viewer.closed) {
          this.running = false;
          this.onFatal(code === 'window-gone' ? code : 'driver-failed');
          return;
        }
        // A locked screen or a transient failure shows no frame; keep trying.
        this.setInputState('reconnecting');
      }
      const wait = this.minIntervalMs - (Date.now() - started);
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }

  private waitForAck(seq: number) {
    if (this.acked >= seq) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const timer = setTimeout(done, ACK_WAIT_MS);
      function done() {
        clearTimeout(timer);
        resolve();
      }
      this.ackWaiter = done;
    });
  }

  ack(seq: number) {
    if (seq > this.acked) this.acked = seq;
    const waiter = this.ackWaiter;
    this.ackWaiter = null;
    waiter?.();
  }

  async stop() {
    this.running = false;
    this.generation += 1;
    this.ackWaiter?.();
  }

  async cancelHeldInput(_held: LiveSurfaceHeldInput) {
    // Nothing is held at the driver: a click is sent only on release, so a
    // takeover drops the pending press instead of completing it.
    this.pressed.clear();
  }

  async dispatch(
    input: LiveSurfaceInput,
    context?: LiveSurfaceDispatchContext,
  ): Promise<void> {
    if (!this.controlAllowed())
      throw new ComputerAccessError('control-not-granted');
    if (context && !context.isCurrent()) return;
    if (input.kind === 'pointer') {
      const button = input.button ?? 'left';
      if (input.type === 'down') {
        this.pressed.set(button, {
          x: input.x,
          y: input.y,
          count: input.clickCount === 2 ? 2 : 1,
        });
        return;
      }
      if (input.type === 'up') {
        const down = this.pressed.get(button);
        this.pressed.delete(button);
        if (!down) return;
        await this.beforeInput();
        if (context && !context.isCurrent()) return;
        await this.actor.act(
          {
            kind: 'click',
            x: Math.round(down.x),
            y: Math.round(down.y),
            button,
            count: down.count as 1 | 2,
          },
          undefined,
          this.viewer.lastCaptureSize(),
        );
        return;
      }
      if (input.type === 'wheel') {
        const dx = input.deltaX ?? 0;
        const dy = input.deltaY ?? 0;
        const vertical = Math.abs(dy) >= Math.abs(dx);
        const delta = vertical ? dy : dx;
        if (delta === 0) return;
        await this.beforeInput();
        if (context && !context.isCurrent()) return;
        await this.actor.act(
          {
            kind: 'scroll',
            x: Math.round(input.x),
            y: Math.round(input.y),
            direction: vertical
              ? delta > 0
                ? 'down'
                : 'up'
              : delta > 0
                ? 'right'
                : 'left',
            amount: Math.min(
              10,
              Math.max(1, Math.round(Math.abs(delta) / 100)),
            ),
          },
          undefined,
          this.viewer.lastCaptureSize(),
        );
      }
      return;
    }
  }
}
