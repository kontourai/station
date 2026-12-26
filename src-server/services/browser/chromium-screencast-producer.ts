/**
 * A live-surface producer over one Chromium page target (#90): the page's
 * CDP screencast is the frame stream, and CDP `Input.*` is the input channel.
 *
 * It speaks only through the host's GUARDED `cdp()` channel, so it can reach
 * nothing the page-session allowlist does not already permit. It meets the
 * producer contract in `../live-surface/producer.ts`:
 *
 * - JavaScript dialogs never wedge input. A page whose click handler calls
 *   `alert()` leaves `Input.dispatchMouseEvent` pending until the dialog
 *   closes. A dialog is answered here the moment it opens (dismissed;
 *   `beforeunload` accepted) UNLESS `holdDialog` says a person is in control:
 *   then an `alert`/`confirm`/`prompt` is held for that person to answer
 *   (`answerDialog`), the input that opened it settles at once instead of
 *   waiting on the dialog, and further activating input is refused until it
 *   is answered. A held dialog nobody answers is answered automatically after
 *   `dialogHoldMs`. Each automatic answer is reported (`onDialog`) so the
 *   session's action history keeps it discoverable (D6); a person's answer is
 *   recorded by whoever called `answerDialog`.
 * - Every dispatch is bounded by its own timeout, so a stuck CDP call can
 *   wedge the surface for at most that long, never forever.
 * - Held input is cancelled in the modality it was pressed in: a touch as a
 *   `touchCancel` (no tap), a mouse button by moving off the page first and
 *   releasing there (no click on the pressed element), keys by their `up`.
 *
 * Stopping the stream never closes the page, and `dispatch` works whether or
 * not the stream is running (an agent may drive a page nobody watches).
 */
import type {
  LiveSurfaceFrameHeader,
  LiveSurfaceInput,
  LiveSurfaceModifiers,
  LiveSurfacePointerButton,
  LiveSurfaceStreamParams,
} from '@kontourai/station-contracts/live-surface';
import {
  LIVE_SURFACE_DEVICE_SCALE_FACTOR_MAX,
  LIVE_SURFACE_DEVICE_SCALE_FACTOR_MIN,
  LIVE_SURFACE_SAVING_QUALITY,
} from '@kontourai/station-contracts/live-surface';
import { jpegSize } from '../live-surface/jpeg-size.js';
import {
  type LiveSurfaceHeldInput,
  LiveSurfaceInputRefusal,
  type LiveSurfaceProducer,
} from '../live-surface/producer.js';
import type { CdpTransport } from './browser-host.js';
import { CdpProtocolError } from './cdp-pipe-transport.js';

/** One JavaScript dialog the producer answered on the page's behalf. */
export interface HandledJavaScriptDialog {
  type: string;
  /** The dialog's text, bounded. */
  message: string;
  url?: string;
  /** Whether it was accepted (only `beforeunload`) or dismissed. */
  accepted: boolean;
  /** Held for a person, and answered automatically because nobody did. */
  unanswered?: true;
  /**
   * Held for a person, and dismissed automatically because their control
   * ended (released or lapsed) before they answered.
   */
  controlEnded?: true;
}

/** The dialog types a person can be asked to answer. */
export type HeldJavaScriptDialogType = 'alert' | 'confirm' | 'prompt';

/** A dialog held open for a person to answer (see `holdDialog`). */
export interface PendingJavaScriptDialog {
  /** Names this one dialog; an answer for any other is refused. */
  dialogId: string;
  type: HeldJavaScriptDialogType;
  /** The dialog's text, bounded. */
  message: string;
  /** A prompt's pre-filled answer, bounded. */
  defaultPrompt?: string;
  /** When it opened (`now()`, ms). */
  openedAt: number;
}

export type AnswerDialogResult =
  | { ok: true; dialog: PendingJavaScriptDialog }
  | { ok: false; code: 'no-dialog' | 'page-busy' | 'browser-error' };

/**
 * Input refused because a held dialog is waiting for a person. A
 * `LiveSurfaceInputRefusal`, so the viewer is told `page-dialog-open`
 * rather than a generic dispatch failure.
 */
export class ChromiumScreencastDialogPendingError extends LiveSurfaceInputRefusal {
  constructor() {
    super(
      'page-dialog-open',
      'The page is showing a dialog that is waiting for an answer.',
    );
    this.name = 'ChromiumScreencastDialogPendingError';
  }
}

export interface ChromiumScreencastProducerOptions {
  surfaceId: string;
  /** The host's guarded channel. */
  cdp: CdpTransport;
  /** The page target's CDP session. */
  cdpSessionId: string;
  /**
   * Screen pixels per page pixel, as the page is emulated now. The live
   * pictures have one whatever this says; above one, a still is sharper.
   */
  pixelRatio?: () => number;
  /** Test seam for `STILL_AFTER_MS`. */
  stillAfterMs?: number;
  /** Keeps the page drawing while it is watched; returns the release. */
  keepAwake?: () => Promise<() => void>;
  /** Bound on each CDP input call. */
  dispatchTimeoutMs?: number;
  onDialog?: (dialog: HandledJavaScriptDialog) => void;
  /**
   * Whether a person should answer this dialog: asked when it opens. False
   * (the default) answers it automatically, which is what an agent's input
   * and an unwatched page get. Only `alert`, `confirm` and `prompt` are ever
   * held: `beforeunload` is always accepted (someone asked to navigate).
   */
  holdDialog?: (dialog: { type: HeldJavaScriptDialogType }) => boolean;
  /** How long a held dialog waits for a person before its automatic answer. */
  dialogHoldMs?: number;
  /** A held dialog opened or closed (answered, timed out, navigated away). */
  onPendingDialogChange?: (dialog: PendingJavaScriptDialog | null) => void;
  /** Called for every input dispatched into the page (not held-input cancels). */
  onInput?: (input: LiveSurfaceInput) => void;
  onError?: (message: string, error: unknown) => void;
  now?: () => number;
}

type OnFrame = Parameters<LiveSurfaceProducer['start']>[1];

/**
 * How long nothing moves before the page is drawn once more, sharp. Chromium
 * fades the scrollbar out about 575 ms after scrolling: a still before that
 * would turn soft again at once.
 */
const STILL_AFTER_MS = 700;
/** A page that keeps moving by itself is left alone for up to this long. */
const STILL_AFTER_MAX_MS = 30_000;
/** A still that was on screen for this long was worth taking. */
const STILL_WORTH_MS = 5_000;
/** Over this a still is taken again in lower quality, or not sent at all. */
export const STILL_MAX_BYTES = 160 * 1024;
const STILL_QUALITIES = [70, 50];
/** How long after a still Chromium's echo of it may still arrive. */
const STILL_ECHO_MS = 1_000;

interface ScreencastFrameEvent {
  data: string;
  sessionId: number;
  metadata: {
    deviceWidth?: number;
    deviceHeight?: number;
    pageScaleFactor?: number;
    timestamp?: number;
  };
}

interface DialogOpeningEvent {
  type?: string;
  message?: string;
  url?: string;
  defaultPrompt?: string;
}

const DEFAULT_DISPATCH_TIMEOUT_MS = 5_000;
/** Bound on a dialog's text in the history (and the automatic report). */
const DIALOG_MESSAGE_MAX = 300;
/** Bound on a held dialog's text and default answer shown to a person. */
export const PENDING_DIALOG_TEXT_MAX = 2_000;
/** A held dialog nobody answers is answered automatically after this. */
const DEFAULT_DIALOG_HOLD_MS = 120_000;
const HELD_DIALOG_TYPES: ReadonlySet<string> = new Set([
  'alert',
  'confirm',
  'prompt',
]);
/** Off every viewport: a release here completes no click. */
const OFF_PAGE = { x: -1, y: -1 } as const;

const BUTTON_BITS: Record<LiveSurfacePointerButton, number> = {
  left: 1,
  right: 2,
  middle: 4,
};

/**
 * Windows virtual key codes for the non-printable keys a viewer sends as
 * `key` events. Without one, Chromium does not run the key's default action
 * (Enter does not submit, Backspace does not delete).
 */
const VIRTUAL_KEY_CODES: Readonly<Record<string, number>> = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  Shift: 16,
  Control: 17,
  Alt: 18,
  Pause: 19,
  CapsLock: 20,
  Escape: 27,
  ' ': 32,
  PageUp: 33,
  PageDown: 34,
  End: 35,
  Home: 36,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Insert: 45,
  Delete: 46,
  Meta: 91,
  ContextMenu: 93,
  F1: 112,
  F2: 113,
  F3: 114,
  F4: 115,
  F5: 116,
  F6: 117,
  F7: 118,
  F8: 119,
  F9: 120,
  F10: 121,
  F11: 122,
  F12: 123,
};

function virtualKeyCode(key: string, code: string): number | undefined {
  const known = VIRTUAL_KEY_CODES[key];
  if (known !== undefined) return known;
  // The key the layout produced, not the physical position: on AZERTY the
  // physical KeyQ types "a", and a shortcut means the letter it typed.
  if (/^[A-Za-z0-9]$/.test(key)) return key.toUpperCase().charCodeAt(0);
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1]!.charCodeAt(0);
  const digit = /^Digit([0-9])$/.exec(code);
  if (digit) return digit[1]!.charCodeAt(0);
  return undefined;
}

/** CDP modifier bit field: Alt=1, Ctrl=2, Meta=4, Shift=8. */
function modifierBits(modifiers: LiveSurfaceModifiers | undefined): number {
  if (!modifiers) return 0;
  return (
    (modifiers.alt ? 1 : 0) |
    (modifiers.ctrl ? 2 : 0) |
    (modifiers.meta ? 4 : 0) |
    (modifiers.shift ? 8 : 0)
  );
}

/**
 * Image pixels per surface pixel, where a surface pixel is a CSS pixel of the
 * page's LAYOUT viewport — the unit `Input.dispatchMouseEvent` and
 * `Input.dispatchTouchEvent` take.
 *
 * The screencast draws the visual viewport: `deviceWidth` device-independent
 * pixels scaled into `imageWidth` image pixels. The page's own zoom
 * (`pageScaleFactor`) sits between those and CSS pixels: a mobile page with
 * no `<meta name=viewport>` lays out at 980 CSS px and is shown zoomed out
 * to ~0.4, so one DIP is 1/0.4 CSS px. Leaving it out sends every tap on such
 * a page to the wrong place. Undefined when it cannot be derived or falls
 * outside the wire bounds.
 */
export function screencastDeviceScaleFactor(
  imageWidth: number,
  deviceWidth: number | undefined,
  pageScaleFactor = 1,
): number | undefined {
  if (
    typeof deviceWidth !== 'number' ||
    !Number.isFinite(deviceWidth) ||
    deviceWidth <= 0 ||
    imageWidth <= 0 ||
    !Number.isFinite(pageScaleFactor) ||
    pageScaleFactor <= 0
  )
    return undefined;
  const ratio = (imageWidth / deviceWidth) * pageScaleFactor;
  if (
    ratio < LIVE_SURFACE_DEVICE_SCALE_FACTOR_MIN ||
    ratio > LIVE_SURFACE_DEVICE_SCALE_FACTOR_MAX
  )
    return undefined;
  return ratio;
}

export class ChromiumScreencastDispatchTimeoutError extends Error {
  constructor(readonly method: string) {
    super(`${method} did not settle in time`);
    this.name = 'ChromiumScreencastDispatchTimeoutError';
  }
}

export class ChromiumScreencastProducer implements LiveSurfaceProducer {
  readonly surfaceId: string;
  readonly capabilities = {
    codecs: ['jpeg'] as const,
    input: ['pointer', 'key', 'text'] as const,
  };
  private readonly cdp: CdpTransport;
  private readonly session: string;
  private readonly dispatchTimeoutMs: number;
  private readonly now: () => number;
  private readonly offDialog: () => void;
  private readonly offDialogClosed: () => void;
  private readonly dialogHoldMs: number;
  private pending: PendingJavaScriptDialog | null = null;
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;
  private dialogSeq = 0;
  /** The person's answer in flight, and whether the page closed it meanwhile. */
  private answering: {
    dialogId: string;
    closed: boolean;
    released: boolean;
  } | null = null;
  /** Input calls waiting on CDP; a held dialog opening settles them. */
  private readonly dialogWaiters = new Set<() => void>();
  private offFrame: (() => void) | null = null;
  private onFrame: OnFrame | null = null;
  private letSleep: (() => void) | null = null;
  private seq = 0;
  /** seq → the screencast frame's own ack id. */
  private readonly pendingAcks = new Map<number, number>();
  private params: LiveSurfaceStreamParams | null = null;
  /** The live picture on screen, and whether its sharp still was sent. */
  private shown: {
    header: LiveSurfaceFrameHeader;
    body: Uint8Array;
    sharp: boolean;
    pageWidth: number | undefined;
  } | null = null;
  private stillTimer: ReturnType<typeof setTimeout> | null = null;
  /** How long the page rests before its next still. */
  private restMs: number;
  /** A still is being taken, or is on screen, and nobody touched the page since. */
  private untouched = false;
  /** When the last still was taken. */
  private stillAt = 0;
  /** Until when Chromium may still send its echo of a still. */
  private echoUntil = 0;
  /** Changes with every picture and input; a still from before is dropped. */
  private moved = 0;
  /** Mouse buttons currently held, as a CDP `buttons` bit field. */
  private heldButtons = 0;
  private touchActive = false;
  private disposed = false;

  constructor(private readonly options: ChromiumScreencastProducerOptions) {
    this.surfaceId = options.surfaceId;
    this.cdp = options.cdp;
    this.session = options.cdpSessionId;
    this.dispatchTimeoutMs =
      options.dispatchTimeoutMs ?? DEFAULT_DISPATCH_TIMEOUT_MS;
    this.now = options.now ?? Date.now;
    this.restMs = options.stillAfterMs ?? STILL_AFTER_MS;
    // Subscribed for the producer's whole life, not only while streaming: an
    // agent's input can open a dialog with no viewer attached.
    this.dialogHoldMs = options.dialogHoldMs ?? DEFAULT_DIALOG_HOLD_MS;
    this.offDialog = this.cdp.on(
      'Page.javascriptDialogOpening',
      (params, sessionId) => {
        if (sessionId !== this.session) return;
        this.onDialogOpening((params ?? {}) as DialogOpeningEvent);
      },
    );
    // Closed by anyone (our answer, or the page navigating away): a held
    // dialog that is gone must not stay on anyone's screen.
    this.offDialogClosed = this.cdp.on(
      'Page.javascriptDialogClosed',
      (_params, sessionId) => {
        if (sessionId !== this.session) return;
        // An answer in flight must not restore a dialog that is gone.
        if (this.answering) this.answering.closed = true;
        if (!this.pending) return;
        this.clearPending();
      },
    );
  }

  /**
   * The person the dialog was held for no longer holds control: dismiss it
   * now (reported as `controlEnded`), so the page is not left modal with
   * nobody answering and an agent blocked behind it.
   */
  releaseHeldDialog(): void {
    // An answer in flight must not bring the dialog back as held for
    // someone who no longer holds control.
    if (this.answering) this.answering.released = true;
    const dialog = this.pending;
    if (!dialog) return;
    this.clearPending();
    this.answerAutomatically(
      { type: dialog.type, message: dialog.message },
      'control-ended',
    );
  }

  /** The dialog held for a person right now, if any (a copy). */
  pendingDialog(): PendingJavaScriptDialog | null {
    return this.pending ? { ...this.pending } : null;
  }

  /**
   * A person's answer to the held dialog `dialogId`. Refused (`no-dialog`)
   * when that dialog is no longer the one held: answered already, timed out,
   * or replaced. `promptText` is used only for a prompt.
   */
  async answerDialog(
    dialogId: string,
    answer: { accept: boolean; promptText?: string },
  ): Promise<AnswerDialogResult> {
    const dialog = this.pending;
    if (!dialog || dialog.dialogId !== dialogId)
      return { ok: false, code: 'no-dialog' };
    // While the answer is in flight the dialog is nobody's to auto-answer:
    // its hold timer stops (a fresh one is armed if the answer fails).
    if (this.pendingTimer) clearTimeout(this.pendingTimer);
    this.pendingTimer = null;
    this.pending = null;
    const answering = { dialogId, closed: false, released: false };
    this.answering = answering;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const sent = this.cdp.send(
      'Page.handleJavaScriptDialog',
      {
        accept: answer.accept,
        ...(dialog.type === 'prompt' && answer.accept
          ? { promptText: answer.promptText ?? '' }
          : {}),
      },
      this.session,
    );
    try {
      const outcome = await Promise.race([
        sent.then(
          () => ({ kind: 'answered' as const }),
          (error: unknown) => ({ kind: 'refused' as const, error }),
        ),
        new Promise<{ kind: 'timeout' }>((resolve) => {
          deadline = setTimeout(
            () => resolve({ kind: 'timeout' }),
            this.dispatchTimeoutMs,
          );
        }),
      ]);
      if (outcome.kind === 'answered') {
        this.reportPending(null);
        return { ok: true, dialog };
      }
      // The browser says there is no such dialog (the page navigated away,
      // or it closed): nothing is left to answer.
      if (outcome.kind === 'refused' && isNoDialogShowing(outcome.error)) {
        this.reportPending(null);
        return { ok: false, code: 'no-dialog' };
      }
      // No answer in time, or the channel itself failed: the dialog may
      // still be showing, so it stays held (with a FRESH hold timer) unless
      // the page closed it while the answer was in flight.
      // If the person's control ended meanwhile (or nobody person holds it
      // now), it is dismissed as their control ending would have done.
      const stillTheirs =
        !answering.released && this.personStillHolds(dialog.type);
      if (!answering.closed && !this.pending && !this.disposed && stillTheirs) {
        this.pending = dialog;
        this.armHoldTimer(dialog);
      } else {
        this.reportPending(null);
        if (!answering.closed && !this.disposed && !stillTheirs)
          this.answerAutomatically(
            { type: dialog.type, message: dialog.message },
            'control-ended',
          );
      }
      return {
        ok: false,
        code: outcome.kind === 'timeout' ? 'page-busy' : 'browser-error',
      };
    } finally {
      if (deadline) clearTimeout(deadline);
      if (this.answering === answering) this.answering = null;
      sent.catch(() => {});
    }
  }

  async start(
    params: LiveSurfaceStreamParams,
    onFrame: OnFrame,
  ): Promise<void> {
    this.offFrame?.();
    this.pendingAcks.clear();
    this.offFrame = this.cdp.on('Page.screencastFrame', (raw, sessionId) => {
      if (sessionId !== this.session) return;
      this.onScreencastFrame(raw as ScreencastFrameEvent, onFrame);
    });
    this.onFrame = onFrame;
    this.params = { ...params };
    try {
      const release = await this.options.keepAwake?.();
      this.letSleep?.();
      this.letSleep = release ?? null;
      if (this.disposed) this.endWatch();
      await this.cdp.send(
        'Page.startScreencast',
        screencastParams(params),
        this.session,
      );
    } catch (error) {
      this.offFrame?.();
      this.offFrame = null;
      this.params = null;
      this.endWatch();
      throw error;
    }
  }

  ack(seq: number): void {
    const frameSession = this.pendingAcks.get(seq);
    if (frameSession === undefined) return;
    this.pendingAcks.delete(seq);
    this.cdp
      .send(
        'Page.screencastFrameAck',
        { sessionId: frameSession },
        this.session,
      )
      .catch((error: unknown) =>
        this.options.onError?.('screencast frame ack failed', error),
      );
  }

  async stop(): Promise<void> {
    this.offFrame?.();
    this.offFrame = null;
    this.pendingAcks.clear();
    this.params = null;
    this.forgetStill();
    this.endWatch();
    await this.cdp
      .send('Page.stopScreencast', {}, this.session)
      .catch((error: unknown) =>
        this.options.onError?.('screencast stop failed', error),
      );
  }

  /** No still of what is on screen now: it is about to change, or is gone. */
  private cancelStill(): void {
    this.moved += 1;
    if (this.stillTimer) clearTimeout(this.stillTimer);
    this.stillTimer = null;
  }

  /** What comes next is somebody's doing, not a page that never rests. */
  private restAnew(): void {
    this.untouched = false;
    this.restMs = this.options.stillAfterMs ?? STILL_AFTER_MS;
  }

  private forgetStill(): void {
    this.cancelStill();
    this.restAnew();
    this.shown = null;
    this.onFrame = null;
  }

  /**
   * Chromium draws the live pictures with one pixel per page pixel, whatever
   * the screen. Once nothing has moved for a moment the page is drawn one more
   * time as fine as the screen. The header stays the live picture's, so it is
   * drawn into the same box, and input counts in the same pixels.
   */
  private armStill(): void {
    this.cancelStill();
    if (!this.shown || this.shown.sharp || this.pending) return;
    if ((this.options.pixelRatio?.() ?? 1) <= 1) return;
    this.stillTimer = setTimeout(() => {
      this.stillTimer = null;
      void this.takeStill().catch((error: unknown) =>
        this.options.onError?.('sharp still failed', error),
      );
    }, this.restMs);
    this.stillTimer.unref?.();
  }

  private async takeStill(): Promise<void> {
    const { shown, moved, onFrame } = this;
    if (!shown || !onFrame || this.heldButtons || this.touchActive) return;
    // Nobody asked for more pixels than they have, or everybody saves data.
    if (
      !this.params ||
      this.params.maxWidth <= shown.header.width ||
      this.params.quality <= LIVE_SURFACE_SAVING_QUALITY
    )
      return;
    this.untouched = true;
    this.stillAt = this.now();
    for (const quality of STILL_QUALITIES) {
      this.echoUntil = Number.POSITIVE_INFINITY;
      const { data } = await this.cdp
        .send<{ data?: unknown }>(
          'Page.captureScreenshot',
          { format: 'jpeg', quality },
          this.session,
        )
        .finally(() => {
          this.echoUntil = this.now() + STILL_ECHO_MS;
        });
      if (moved !== this.moved || shown !== this.shown) return;
      if (typeof data !== 'string') return;
      const body = new Uint8Array(Buffer.from(data, 'base64'));
      const size = jpegSize(body);
      // Taken once for this picture, whatever comes of it.
      shown.sharp = true;
      if (!size || size.width <= shown.header.width) return;
      if (body.byteLength > STILL_MAX_BYTES) continue;
      this.seq += 1;
      onFrame(
        { ...shown.header, seq: this.seq, capturedAt: this.now() },
        body,
        true,
      );
      return;
    }
  }

  private endWatch(): void {
    this.letSleep?.();
    this.letSleep = null;
  }

  async updateParams(params: LiveSurfaceStreamParams): Promise<void> {
    if (!this.params) return;
    const current = this.params;
    this.params = { ...params };
    // fps is enforced by the hub; only a size or quality change restarts.
    if (
      current.quality === params.quality &&
      current.maxWidth === params.maxWidth &&
      current.maxHeight === params.maxHeight
    )
      return;
    // The next picture has another size, whatever moved.
    this.cancelStill();
    this.restAnew();
    this.shown = null;
    await this.cdp.send('Page.stopScreencast', {}, this.session);
    this.pendingAcks.clear();
    await this.cdp.send(
      'Page.startScreencast',
      screencastParams(params),
      this.session,
    );
  }

  async dispatch(input: LiveSurfaceInput): Promise<void> {
    if (this.pending) {
      // The page is modal: CDP would hold this input until the dialog closes.
      // A hover or scroll is dropped; anything that would act is refused, so
      // the person sees it was not delivered and answers the dialog first.
      if (
        input.kind === 'pointer' &&
        (input.type === 'move' || input.type === 'wheel')
      )
        return;
      throw new ChromiumScreencastDialogPendingError();
    }
    // Typing, scrolling, a press: what is on screen may be about to change.
    // If it doesn't, the page is at rest again from now on.
    this.restAnew();
    this.armStill();
    try {
      this.options.onInput?.(input);
    } catch (error) {
      this.options.onError?.('input report failed', error);
    }
    if (input.kind === 'text') {
      await this.send('Input.insertText', { text: input.text });
      return;
    }
    if (input.kind === 'key') {
      await this.dispatchKey(
        input.type,
        input.key,
        input.code,
        input.modifiers,
      );
      return;
    }
    if (input.kind !== 'pointer') {
      // Narrowed explicitly: an input kind this producer does not declare in
      // `capabilities.input` is refused, never read as a pointer.
      throw new Error(
        `The browser surface does not take ${(input as { kind: string }).kind} input.`,
      );
    }
    if (input.type === 'wheel') {
      await this.send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: input.x,
        y: input.y,
        deltaX: input.deltaX ?? 0,
        deltaY: input.deltaY ?? 0,
        modifiers: modifierBits(input.modifiers),
        buttons: this.heldButtons,
      });
      return;
    }
    if (input.pointerType === 'touch') {
      await this.dispatchTouch(input.type, input.x, input.y, input.modifiers);
      return;
    }
    const button = input.button;
    // A press counts from when it is sent; a release only once delivered.
    if (input.type === 'down' && button)
      this.heldButtons |= BUTTON_BITS[button];
    const buttons =
      input.type === 'up' && button
        ? this.heldButtons & ~BUTTON_BITS[button]
        : this.heldButtons;
    await this.send('Input.dispatchMouseEvent', {
      type:
        input.type === 'down'
          ? 'mousePressed'
          : input.type === 'up'
            ? 'mouseReleased'
            : 'mouseMoved',
      x: input.x,
      y: input.y,
      // Chromium drags (a slider, a text selection, drag and drop) only when
      // the move names the held button; `buttons` alone is not enough.
      button: input.type === 'move' ? this.heldButton() : (button ?? 'left'),
      buttons,
      clickCount: input.type === 'move' ? 0 : (input.clickCount ?? 1),
      modifiers: modifierBits(input.modifiers),
      ...(input.pointerType === 'pen' ? { pointerType: 'pen' } : {}),
    });
    this.heldButtons = buttons;
  }

  private heldButton(): LiveSurfacePointerButton | 'none' {
    const held = (Object.keys(BUTTON_BITS) as LiveSurfacePointerButton[]).find(
      (name) => this.heldButtons & BUTTON_BITS[name],
    );
    return held ?? 'none';
  }

  async cancelHeldInput(held: LiveSurfaceHeldInput): Promise<void> {
    const touchButtons = held.buttons.filter(
      (button) =>
        (held.buttonPointerTypes[button] ?? held.pointerType) === 'touch',
    );
    const mouseButtons = held.buttons.filter(
      (button) => !touchButtons.includes(button),
    );
    const failures: unknown[] = [];
    const attempt = async (run: () => Promise<void>) => {
      try {
        await run();
      } catch (error) {
        failures.push(error);
      }
    };
    if (touchButtons.length > 0) {
      // Ends the gesture without a tap; still active until that is delivered.
      await attempt(async () => {
        await this.send('Input.dispatchTouchEvent', {
          type: 'touchCancel',
          touchPoints: [],
        });
        this.touchActive = false;
      });
    }
    if (mouseButtons.length > 0) {
      // Leave the page with the buttons still down, THEN release: a release
      // over the pressed element would complete the click being cancelled.
      await attempt(() =>
        this.send('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          ...OFF_PAGE,
          button: 'none',
          buttons: this.heldButtons,
        }),
      );
      for (const button of mouseButtons) {
        const buttons = this.heldButtons & ~BUTTON_BITS[button];
        await attempt(async () => {
          await this.send('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            ...OFF_PAGE,
            button,
            buttons,
            clickCount: 1,
          });
          this.heldButtons = buttons;
        });
      }
    }
    for (const { key, code } of held.keys)
      await attempt(() => this.dispatchKey('up', key, code, undefined));
    if (failures.length > 0) throw failures[0];
  }

  /** Stop listening for dialogs. The page itself is the host's to close. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.offDialog();
    this.offDialogClosed();
    if (this.pendingTimer) clearTimeout(this.pendingTimer);
    this.pendingTimer = null;
    this.pending = null;
    this.releaseDialogWaiters();
    this.offFrame?.();
    this.offFrame = null;
    this.forgetStill();
    this.endWatch();
    this.pendingAcks.clear();
  }

  private async dispatchKey(
    type: 'down' | 'up',
    key: string,
    code: string,
    modifiers: LiveSurfaceModifiers | undefined,
  ): Promise<void> {
    const keyCode = virtualKeyCode(key, code);
    const bits = modifierBits(modifiers);
    // Enter carries its text so a form submits; printable characters arrive
    // as `text` input instead. Never `commands`: the host refuses them.
    const text =
      type === 'down' && key === 'Enter' && (bits & (2 | 4)) === 0
        ? '\r'
        : undefined;
    await this.send('Input.dispatchKeyEvent', {
      type: type === 'up' ? 'keyUp' : text ? 'keyDown' : 'rawKeyDown',
      key,
      code,
      modifiers: bits,
      ...(keyCode !== undefined
        ? { windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode }
        : {}),
      ...(text ? { text, unmodifiedText: text } : {}),
    });
  }

  private async dispatchTouch(
    type: 'down' | 'up' | 'move',
    x: number,
    y: number,
    modifiers: LiveSurfaceModifiers | undefined,
  ): Promise<void> {
    // Only a down starts a touch. With none in progress there is nothing to
    // move or lift, and Chromium refuses a `touchEnd` ("Must send a
    // TouchStart first"). A viewer sends such a lift for a second finger,
    // or after its press was cancelled at a handoff; it is not a failure.
    if (type !== 'down' && !this.touchActive) return;
    if (type === 'down') this.touchActive = true;
    await this.send('Input.dispatchTouchEvent', {
      type:
        type === 'down'
          ? 'touchStart'
          : type === 'up'
            ? 'touchEnd'
            : 'touchMove',
      touchPoints: type === 'up' ? [] : [{ x, y, id: 0 }],
      modifiers: modifierBits(modifiers),
    });
    // A lift counts only once delivered: a failed one is cancelled later.
    if (type === 'up') this.touchActive = false;
  }

  /**
   * One CDP input call, bounded by the dispatch timeout. A dialog held for a
   * person while it is pending settles it: the input was delivered (it
   * opened the dialog), and CDP answers it only once the dialog closes.
   */
  private async send(method: string, params: object): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let waiter: (() => void) | undefined;
    const pending = this.cdp.send(method, params, this.session);
    try {
      await Promise.race([
        pending,
        new Promise<void>((resolve) => {
          waiter = resolve;
          this.dialogWaiters.add(resolve);
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new ChromiumScreencastDispatchTimeoutError(method)),
            this.dispatchTimeoutMs,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      if (waiter) this.dialogWaiters.delete(waiter);
      // A late settlement after the timeout must not surface as unhandled.
      pending.catch(() => {});
    }
  }

  private releaseDialogWaiters(): void {
    const waiters = [...this.dialogWaiters];
    this.dialogWaiters.clear();
    for (const resolve of waiters) resolve();
  }

  private clearPending(): void {
    if (this.pendingTimer) clearTimeout(this.pendingTimer);
    this.pendingTimer = null;
    if (!this.pending) return;
    this.pending = null;
    this.reportPending(null);
  }

  private reportPending(dialog: PendingJavaScriptDialog | null): void {
    try {
      this.options.onPendingDialogChange?.(dialog ? { ...dialog } : null);
    } catch (error) {
      this.options.onError?.('pending dialog report failed', error);
    }
  }

  /** Whether a dialog of `type` would be held for a person right now. */
  private personStillHolds(type: HeldJavaScriptDialogType): boolean {
    try {
      return this.options.holdDialog?.({ type }) === true;
    } catch {
      return false;
    }
  }

  /** The held dialog's automatic answer, `dialogHoldMs` from now. */
  private armHoldTimer(dialog: PendingJavaScriptDialog): void {
    if (this.pendingTimer) clearTimeout(this.pendingTimer);
    this.pendingTimer = setTimeout(() => {
      if (this.pending?.dialogId !== dialog.dialogId) return;
      this.pending = null;
      this.pendingTimer = null;
      this.reportPending(null);
      this.answerAutomatically(
        { type: dialog.type, message: dialog.message },
        'unanswered',
      );
    }, this.dialogHoldMs);
    this.pendingTimer.unref?.();
  }

  private onDialogOpening(event: DialogOpeningEvent): void {
    const type = typeof event.type === 'string' ? event.type : 'unknown';
    let hold = false;
    if (HELD_DIALOG_TYPES.has(type) && !this.disposed) {
      try {
        hold =
          this.options.holdDialog?.({
            type: type as HeldJavaScriptDialogType,
          }) === true;
      } catch (error) {
        this.options.onError?.('dialog hold decision failed', error);
      }
    }
    if (!hold) {
      this.answerAutomatically(event);
      return;
    }
    // One dialog at a time per page: a page cannot open a second while the
    // first is showing, so a stale record is simply replaced.
    if (this.pendingTimer) clearTimeout(this.pendingTimer);
    this.dialogSeq += 1;
    const dialog: PendingJavaScriptDialog = {
      dialogId: `d${this.dialogSeq}`,
      type: type as HeldJavaScriptDialogType,
      message:
        typeof event.message === 'string'
          ? event.message.slice(0, PENDING_DIALOG_TEXT_MAX)
          : '',
      ...(type === 'prompt' && typeof event.defaultPrompt === 'string'
        ? {
            defaultPrompt: event.defaultPrompt.slice(
              0,
              PENDING_DIALOG_TEXT_MAX,
            ),
          }
        : {}),
      openedAt: this.now(),
    };
    this.pending = dialog;
    this.armHoldTimer(dialog);
    this.reportPending(dialog);
    // The input that opened it was delivered; it must not wait on a person.
    this.releaseDialogWaiters();
  }

  private onScreencastFrame(
    event: ScreencastFrameEvent,
    onFrame: OnFrame,
  ): void {
    if (typeof event?.data !== 'string' || !Number.isInteger(event.sessionId))
      return;
    const body = new Uint8Array(Buffer.from(event.data, 'base64'));
    const size = jpegSize(body);
    const pageScale = event.metadata?.pageScaleFactor;
    const deviceScaleFactor = size
      ? screencastDeviceScaleFactor(
          size.width,
          event.metadata?.deviceWidth,
          typeof pageScale === 'number' ? pageScale : 1,
        )
      : undefined;
    if (!size || deviceScaleFactor === undefined) {
      // A frame we cannot place is dropped, but still acked: an unacked
      // frame stops the screencast for good.
      this.cdp
        .send(
          'Page.screencastFrameAck',
          { sessionId: event.sessionId },
          this.session,
        )
        .catch(() => {});
      this.options.onError?.('screencast frame dropped: unreadable size', {
        surfaceId: this.surfaceId,
      });
      return;
    }
    // Taking the still makes Chromium send the live picture again, before or
    // after the still itself: once as if the page had as many pixels of its own
    // as the screen, then as it was. Nothing moved, and drawn it would turn the
    // page soft again. If something did move meanwhile, the picture after these
    // shows it.
    const { shown } = this;
    const pageWidth = event.metadata?.deviceWidth;
    const samePage = shown?.pageWidth === pageWidth;
    if (
      shown &&
      ((this.now() < this.echoUntil &&
        (samePage
          ? size.width > shown.header.width
          : pageWidth ===
            Math.round(
              (shown.pageWidth ?? 0) * (this.options.pixelRatio?.() ?? 1),
            ))) ||
        (samePage &&
          (shown.sharp || this.untouched) &&
          shown.header.width === size.width &&
          Buffer.compare(shown.body, body) === 0))
    ) {
      this.cdp
        .send(
          'Page.screencastFrameAck',
          { sessionId: event.sessionId },
          this.session,
        )
        .catch(() => {});
      return;
    }
    this.seq += 1;
    const seq = this.seq;
    this.pendingAcks.set(seq, event.sessionId);
    const timestamp = event.metadata?.timestamp;
    const header: LiveSurfaceFrameHeader = {
      surfaceId: this.surfaceId,
      seq,
      // The hub overwrites the epoch from the lease.
      epoch: 0,
      codec: 'jpeg',
      width: size.width,
      height: size.height,
      deviceScaleFactor,
      capturedAt:
        typeof timestamp === 'number' && Number.isFinite(timestamp)
          ? Math.round(timestamp * 1000)
          : this.now(),
    };
    // The page changed by itself soon after a still: a clock, a blinking
    // cursor. It would turn sharp and soft in turn, so it gets longer to rest.
    // Not so a page that got another size, or had been still for a while.
    if (
      this.untouched &&
      samePage &&
      this.now() - this.stillAt < STILL_WORTH_MS
    ) {
      this.restMs = Math.min(this.restMs * 2, STILL_AFTER_MAX_MS);
      this.untouched = false;
    } else if (this.untouched) this.restAnew();
    this.shown = { header, body, sharp: false, pageWidth };
    this.armStill();
    onFrame(header, body);
  }

  private answerAutomatically(
    event: DialogOpeningEvent,
    heldEnded?: 'unanswered' | 'control-ended',
  ): void {
    // `beforeunload` is accepted: dismissing it would silently cancel the
    // navigation someone asked for. Every other dialog is dismissed.
    const accepted = event?.type === 'beforeunload';
    this.cdp
      .send('Page.handleJavaScriptDialog', { accept: accepted }, this.session)
      .catch((error: unknown) =>
        this.options.onError?.(
          'javascript dialog could not be answered',
          error,
        ),
      );
    try {
      this.options.onDialog?.({
        type: typeof event?.type === 'string' ? event.type : 'unknown',
        message:
          typeof event?.message === 'string'
            ? event.message.slice(0, DIALOG_MESSAGE_MAX)
            : '',
        ...(typeof event?.url === 'string' ? { url: event.url } : {}),
        accepted,
        ...(heldEnded === 'unanswered' ? { unanswered: true as const } : {}),
        ...(heldEnded === 'control-ended'
          ? { controlEnded: true as const }
          : {}),
      });
    } catch (error) {
      this.options.onError?.('dialog report failed', error);
    }
  }
}

/**
 * Chromium's own answer to handling a dialog that is not there ("No dialog
 * is showing"), as opposed to the channel failing.
 */
function isNoDialogShowing(error: unknown): boolean {
  return (
    error instanceof CdpProtocolError &&
    /no dialog is showing/i.test(error.protocolMessage)
  );
}

function screencastParams(params: LiveSurfaceStreamParams) {
  return {
    format: 'jpeg',
    quality: params.quality,
    maxWidth: params.maxWidth,
    maxHeight: params.maxHeight,
    everyNthFrame: 1,
  };
}
