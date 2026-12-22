/**
 * Computer access: an operator-attended, opt-in way for one bound Agent
 * session to observe, and optionally control, ONE exact native window the
 * operator selected on the Station host. A user-installed Cua Driver does the
 * capture and input; Station only ever names that one window to it.
 *
 * Shapes here cross the HTTP boundary between the Settings UI, the operator
 * routes, the agent route and the station-control tools. Helpers are pure.
 */

/** Where the operator turns Computer access on and approves requests. */
export const COMPUTER_ACCESS_SETTINGS_PATH =
  '/settings?view=advanced&highlight=computer-access';

/** The oldest Cua Driver whose bounded window manifest Station relies on. */
export const COMPUTER_DRIVER_MIN_VERSION = '0.79.3';

/** How long an Agent's unanswered request stays open. */
export const COMPUTER_ACCESS_REQUEST_TTL_MS = 10 * 60 * 1000;

/** How long an approved binding lasts before it must be approved again. */
export const COMPUTER_ACCESS_BINDING_TTL_MS = 60 * 60 * 1000;

export const COMPUTER_REASON_MAX_CHARS = 280;
export const COMPUTER_TEXT_MAX_CHARS = 2000;

/** Why this host cannot offer Computer access, each with a next step. */
export type ComputerHostBlocker =
  /** Not macOS, Windows or Linux. */
  | 'unsupported-platform'
  /** A Linux Wayland session: Station does not drive Wayland windows. */
  | 'wayland-unsupported'
  /** Linux with no X11 display to reach. */
  | 'no-display'
  /** Station runs as a service or over SSH, with no signed-in desktop. */
  | 'not-interactive'
  /** A hosted tenant runtime: the host is not the operator's computer. */
  | 'hosted-runtime'
  /** No usable `cua-driver` was found. */
  | 'driver-missing'
  /** The driver path is not an absolute, executable, local file. */
  | 'driver-path-invalid'
  /** The driver file or its folder can be changed by other users. */
  | 'driver-path-unsafe'
  /** The driver reported an older version, or none. */
  | 'driver-version-unsupported'
  /** macOS Accessibility or Screen Recording is not granted. */
  | 'os-permission-missing';

export type ComputerPermissionState = 'granted' | 'missing' | 'unknown';

export interface ComputerHostStatus {
  /** `darwin`, `win32`, `linux` or another Node platform string. */
  platform: string;
  /** Empty when the host can offer Computer access. */
  blockers: ComputerHostBlocker[];
  driver: {
    /**
     * Where it was found: `STATION_CUA_DRIVER_PATH` in the Station process
     * environment, or the first `cua-driver` on PATH. Never set over HTTP.
     */
    source: 'configured' | 'path' | 'none';
    /** Absolute path; operator reads only. */
    path?: string;
    version?: string;
  };
  /** macOS TCC grants as the driver reports them; `unknown` elsewhere. */
  permissions: {
    accessibility: ComputerPermissionState;
    screenRecording: ComputerPermissionState;
  };
}

export interface ComputerAccessStatus {
  /** The operator's opt-in. Off by default; off revokes every binding. */
  enabled: boolean;
  host: ComputerHostStatus;
  requests: ComputerAccessRequest[];
  bindings: ComputerBinding[];
}

/** One running native window, as the operator sees it in the picker. */
export interface ComputerWindow {
  pid: number;
  /** Driver window id; a decimal string so large ids keep their precision. */
  windowId: string;
  title: string;
  app: string;
}

/** What the operator lets the bound session do with the window. */
export interface ComputerRights {
  observe: true;
  control: boolean;
}

/** Who asked: copied from the verified caller, never from tool input. */
export interface ComputerAgentIdentity {
  sessionId: string;
  conversationId: string;
  projectId: string;
  /** Display only. */
  projectSlug?: string;
}

export interface ComputerAccessRequest {
  requestId: string;
  agent: ComputerAgentIdentity;
  /** The right the Agent asked for; the operator may grant less. */
  wantsControl: boolean;
  reason?: string;
  createdAt: number;
  expiresAt: number;
  state: 'pending' | 'approved' | 'declined' | 'expired';
  /** Set once approved. */
  bindingId?: string;
}

export type ComputerBindingEndReason =
  | 'revoked'
  | 'disabled'
  | 'expired'
  | 'window-gone'
  | 'driver-failed'
  | 'host-blocked'
  | 'restart';

export interface ComputerBinding {
  bindingId: string;
  /** The live surface viewers watch and take control through. */
  surfaceId: string;
  agent: ComputerAgentIdentity;
  window: ComputerWindow;
  rights: ComputerRights;
  createdAt: number;
  expiresAt: number;
  state: 'active' | 'ended';
  endReason?: ComputerBindingEndReason;
}

/** Codes an Agent tool call can be refused with. */
export type ComputerAgentRefusalCode =
  | 'computer-access-disabled'
  | 'host-blocked'
  | 'caller-required'
  | 'caller-not-bound'
  | 'principal-unverified'
  | 'project-unverified'
  | 'operator-only'
  | 'computer-network-restricted'
  | 'not-approved'
  | 'request-pending'
  | 'control-not-granted'
  | 'binding-ended'
  | 'window-gone'
  /** The screen is locked; Station neither shows nor acts on the window. */
  | 'screen-locked'
  /** Input would land on an OS security or consent prompt. */
  | 'security-prompt-protected'
  /** The driver could not deliver without bringing the window forward. */
  | 'background-unavailable'
  /** The person is typing or pointing; nothing was sent. */
  | 'user-busy'
  /** The process has more than one window, so input could reach another. */
  | 'multi-window-process'
  /** Sent, but the driver could not confirm the effect. Do not repeat it. */
  | 'outcome-unverified'
  /** The element row needs a fresh snapshot: take a new screenshot. */
  | 'stale-element'
  /** The row is not an editable field; nothing was sent. */
  | 'element-not-editable'
  | 'human-in-control'
  | 'interrupted'
  | 'driver-failed'
  | 'outcome-unknown'
  | 'invalid-request';

/**
 * One Agent action on the bound window. Coordinates address the pixels of
 * the most recent `computer_screenshot` (window-relative), never the screen.
 *
 * No raw keyboard: the driver's background keystrokes go to the PROCESS's
 * focused element, and real-driver tests showed typed text landing in a
 * different window of the same process. Typing is offered only into an
 * element row of the Agent's own latest snapshot of the approved window
 * (`type.element`), which the driver resolves inside that window.
 */
export type ComputerAgentAction =
  | {
      kind: 'click';
      x: number;
      y: number;
      button?: 'left' | 'right' | 'middle';
      count?: 1 | 2;
    }
  | {
      kind: 'type';
      /** Row number `[n]` in the latest `computer_screenshot` tree. */
      element: number;
      text: string;
    }
  | {
      kind: 'scroll';
      x: number;
      y: number;
      direction: 'up' | 'down' | 'left' | 'right';
      amount?: number;
    };

/** A screenshot coordinate: a finite, non-negative pixel within a sane box. */
function isCoordinate(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 16384
  );
}

function onlyKeys(record: Record<string, unknown>, keys: readonly string[]) {
  return Object.keys(record).every((key) => keys.includes(key));
}

/** Parse one Agent action strictly; anything unexpected is refused whole. */
export function parseComputerAgentAction(
  value: unknown,
): ComputerAgentAction | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  switch (record.kind) {
    case 'click': {
      if (!onlyKeys(record, ['kind', 'x', 'y', 'button', 'count'])) return null;
      if (!isCoordinate(record.x) || !isCoordinate(record.y)) return null;
      if (
        record.button !== undefined &&
        record.button !== 'left' &&
        record.button !== 'right' &&
        record.button !== 'middle'
      )
        return null;
      if (
        record.count !== undefined &&
        record.count !== 1 &&
        record.count !== 2
      )
        return null;
      return {
        kind: 'click',
        x: record.x,
        y: record.y,
        ...(record.button ? { button: record.button } : {}),
        ...(record.count ? { count: record.count } : {}),
      };
    }
    case 'type': {
      if (!onlyKeys(record, ['kind', 'element', 'text'])) return null;
      if (
        !Number.isInteger(record.element) ||
        (record.element as number) < 0 ||
        (record.element as number) > 100_000
      )
        return null;
      if (
        typeof record.text !== 'string' ||
        record.text.length === 0 ||
        record.text.length > COMPUTER_TEXT_MAX_CHARS
      )
        return null;
      return {
        kind: 'type',
        element: record.element as number,
        text: record.text,
      };
    }
    case 'scroll': {
      if (!onlyKeys(record, ['kind', 'x', 'y', 'direction', 'amount']))
        return null;
      if (!isCoordinate(record.x) || !isCoordinate(record.y)) return null;
      if (
        record.direction !== 'up' &&
        record.direction !== 'down' &&
        record.direction !== 'left' &&
        record.direction !== 'right'
      )
        return null;
      if (
        record.amount !== undefined &&
        (!Number.isInteger(record.amount) ||
          (record.amount as number) < 1 ||
          (record.amount as number) > 20)
      )
        return null;
      return {
        kind: 'scroll',
        x: record.x,
        y: record.y,
        direction: record.direction,
        ...(record.amount !== undefined
          ? { amount: record.amount as number }
          : {}),
      };
    }
    default:
      return null;
  }
}

/** A driver window id: a positive decimal integer string. */
export function isComputerWindowId(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value);
}

export function isComputerPid(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= 0x7fffffff
  );
}

/** Compare dotted numeric versions; a missing part counts as 0. */
export function compareComputerDriverVersions(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .replace(/^v/, '')
      .split(/[.+-]/)
      .slice(0, 3)
      .map((part) => Number.parseInt(part, 10) || 0);
  const left = parse(a);
  const right = parse(b);
  for (let index = 0; index < 3; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}
