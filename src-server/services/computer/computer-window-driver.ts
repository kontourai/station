import type {
  ComputerAgentAction,
  ComputerAgentRefusalCode,
} from '@kontourai/station-contracts/computer-access';
import { jpegSize } from '../live-surface/jpeg-size.js';
import type { CuaDriverRuntime, CuaToolResult } from './cua-driver-runtime.js';

/** A refusal with a code an Agent or viewer can act on. */
export class ComputerAccessError extends Error {
  /** Actions of a batch that completed before this refusal, when known. */
  completed?: number;

  /**
   * `detail` is Station-authored guidance safe to show the caller; it never
   * carries driver output.
   */
  constructor(
    readonly code: ComputerAgentRefusalCode,
    readonly detail?: string,
  ) {
    super(detail ?? code);
    this.name = 'ComputerAccessError';
  }
}

export interface ComputerCapture {
  image: Buffer;
  mimeType: 'image/png' | 'image/jpeg';
  width: number;
  height: number;
  capturedAt: number;
  /** The accessibility tree text the driver returned, bounded. */
  tree: string;
  /** The driver snapshot its element rows belong to, when it reported one. */
  snapshotId?: string;
}

export interface ComputerActionOutcome {
  /** The driver's own read of the effect; never proof the UI changed. */
  effect: 'confirmed' | 'unverifiable' | 'suspected_noop' | 'unknown';
}

const TREE_MAX_CHARS = 16_000;

function pngSize(bytes: Buffer) {
  if (
    bytes.length < 24 ||
    bytes.readUInt32BE(0) !== 0x89504e47 ||
    bytes.toString('ascii', 12, 16) !== 'IHDR'
  )
    return undefined;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function positive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
    ? value
    : undefined;
}

/** Map a driver error code to the refusal Station reports. */
export function refusalForDriverResult(
  result: CuaToolResult,
): ComputerAgentRefusalCode {
  switch (result.errorCode) {
    case 'window_target_not_found':
    case 'ambiguous_window_target':
      return 'window-gone';
    case 'screen_locked':
      return 'screen-locked';
    case 'security_prompt_protected':
      return 'security-prompt-protected';
    case 'background_unavailable':
      return 'background-unavailable';
    case 'user_busy':
      return 'user-busy';
    case 'target_focus_unconfirmed':
      return 'element-not-editable';
    case 'stale_element_token':
    case 'stale_revision':
      return 'stale-element';
    default:
      return 'driver-failed';
  }
}

function lockedCapture(structured?: Record<string, unknown>): boolean {
  if (!structured) return false;
  const background = structured.background_input as
    | Record<string, unknown>
    | undefined;
  const exact = background?.exact_window as Record<string, unknown> | undefined;
  return (
    exact?.status === 'screen_locked' ||
    (structured.degraded === true &&
      structured.degraded_reason === 'screen_locked')
  );
}

/**
 * Station's only way to reach one approved window through a bounded
 * runtime. It builds every driver call itself, always names the same
 * `{pid, window_id}`, uses window scope and background delivery, and never
 * passes `locked_input` or a desktop scope.
 */
export class ComputerWindowDriver {
  private last: { width: number; height: number } | null = null;

  /**
   * `session` labels every call. The live view and the Agent use different
   * labels on one runtime, so a viewer frame never replaces the snapshot an
   * Agent's element rows belong to.
   */
  constructor(
    private readonly runtime: CuaDriverRuntime,
    readonly pid: number,
    readonly windowId: number,
    readonly session: 'agent' | 'watcher' = 'agent',
  ) {}

  get closed() {
    return this.runtime.closed;
  }

  /** Size of the latest capture; input coordinates address it. */
  lastCaptureSize() {
    return this.last;
  }

  async capture(): Promise<ComputerCapture> {
    let result: CuaToolResult;
    try {
      result = await this.runtime.call('get_window_state', {
        session: this.session,
        pid: this.pid,
        window_id: this.windowId,
        include_screenshot: true,
      });
    } catch {
      throw new ComputerAccessError('driver-failed');
    }
    if (result.isError)
      throw new ComputerAccessError(refusalForDriverResult(result));
    const structured = result.structured;
    if (lockedCapture(structured))
      throw new ComputerAccessError('screen-locked');
    if (
      structured &&
      ((structured.pid !== undefined && structured.pid !== this.pid) ||
        (structured.window_id !== undefined &&
          Number(structured.window_id) !== this.windowId))
    )
      throw new ComputerAccessError('window-gone');
    const image = result.images[0];
    if (!image) throw new ComputerAccessError('driver-failed');
    const decoded =
      image.mimeType === 'image/png'
        ? pngSize(image.data)
        : jpegSize(new Uint8Array(image.data));
    const width = positive(structured?.screenshot_width) ?? decoded?.width;
    const height = positive(structured?.screenshot_height) ?? decoded?.height;
    if (!width || !height) throw new ComputerAccessError('driver-failed');
    this.last = { width, height };
    const snapshotId =
      typeof structured?.snapshot_id === 'string' &&
      /^[A-Za-z0-9_-]{1,64}$/.test(structured.snapshot_id)
        ? structured.snapshot_id
        : undefined;
    return {
      ...(snapshotId ? { snapshotId } : {}),
      image: image.data,
      mimeType: image.mimeType as 'image/png' | 'image/jpeg',
      width,
      height,
      capturedAt: Date.now(),
      tree: result.text.slice(0, TREE_MAX_CHARS),
    };
  }

  /**
   * Arguments for one action. Typing names an element token Station builds
   * from a snapshot of THIS window (`snapshotId`) and the Agent's row; the
   * Agent never supplies a token, a pid or a window.
   */
  argsFor(
    action: ComputerAgentAction,
    snapshotId?: string,
  ): {
    tool: string;
    args: Record<string, unknown>;
  } {
    const target = {
      session: this.session,
      pid: this.pid,
      window_id: this.windowId,
    };
    switch (action.kind) {
      case 'type':
        if (!snapshotId) throw new ComputerAccessError('stale-element');
        return {
          tool: 'type_text',
          args: {
            ...target,
            scope: 'window',
            delivery_mode: 'background',
            element_token: `${snapshotId}:${action.element}`,
            text: action.text,
          },
        };
      case 'click':
        return {
          tool: 'click',
          args: {
            ...target,
            scope: 'window',
            delivery_mode: 'background',
            x: action.x,
            y: action.y,
            button: action.button ?? 'left',
            count: action.count ?? 1,
          },
        };
      case 'scroll':
        return {
          tool: 'scroll',
          args: {
            ...target,
            scope: 'window',
            delivery_mode: 'background',
            x: action.x,
            y: action.y,
            direction: action.direction,
            amount: action.amount ?? 3,
          },
        };
    }
  }

  /**
   * `bounds` is the capture the coordinates were read from when it came from
   * another runtime (the live view); otherwise this runtime's own last one.
   */
  async act(
    action: ComputerAgentAction,
    snapshotId?: string,
    bounds?: { width: number; height: number } | null,
  ): Promise<ComputerActionOutcome> {
    if (action.kind !== 'type') {
      const size = bounds ?? this.last;
      if (!size)
        throw new ComputerAccessError(
          'invalid-request',
          'Take a screenshot first; coordinates address its pixels.',
        );
      if (action.x >= size.width || action.y >= size.height)
        throw new ComputerAccessError(
          'invalid-request',
          `The point is outside the ${size.width}×${size.height} screenshot.`,
        );
    }
    const { tool, args } = this.argsFor(action, snapshotId);
    let result: CuaToolResult;
    try {
      result = await this.runtime.call(tool, args);
    } catch {
      // The call may have reached the OS before it failed. Never replay it.
      throw new ComputerAccessError('outcome-unknown');
    }
    if (result.isError)
      throw new ComputerAccessError(refusalForDriverResult(result));
    const reported =
      (result.structured?.effect as unknown) ??
      ((result.structured?.action as Record<string, unknown> | undefined)
        ?.effect as unknown);
    return {
      effect:
        reported === 'confirmed' ||
        reported === 'unverifiable' ||
        reported === 'suspected_noop'
          ? reported
          : 'unknown',
    };
  }

  close() {
    return this.runtime.close();
  }
}
