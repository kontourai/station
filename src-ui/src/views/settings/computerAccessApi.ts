import type {
  ComputerAccessStatus,
  ComputerBinding,
  ComputerHostBlocker,
  ComputerWindow,
} from '@kontourai/station-contracts/computer-access';
import { authenticatedFetch } from '@kontourai/station-sdk';

export type ComputerFetch = typeof authenticatedFetch;

export class ComputerAccessApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    readonly detail?: string,
  ) {
    super(detail ?? code ?? `HTTP ${status}`);
    this.name = 'ComputerAccessApiError';
  }
}

async function call<T>(
  fetcher: ComputerFetch,
  url: string,
  init?: { method?: string; body?: unknown; signal?: AbortSignal },
): Promise<T> {
  const response = await fetcher(url, {
    method: init?.method ?? 'GET',
    ...(init?.body !== undefined
      ? {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(init.body),
        }
      : {}),
    ...(init?.signal ? { signal: init.signal } : {}),
  });
  let payload: Record<string, unknown> = {};
  try {
    payload = (await response.json()) as Record<string, unknown>;
  } catch {
    // Not JSON: reported below.
  }
  if (!response.ok || payload.ok !== true)
    throw new ComputerAccessApiError(
      response.status,
      typeof payload.code === 'string' ? payload.code : undefined,
      typeof payload.message === 'string' ? payload.message : undefined,
    );
  return payload as T;
}

export function computerAccessApi(
  apiBase: string,
  fetcher = authenticatedFetch,
) {
  const base = `${apiBase}/api/computer-access`;
  return {
    status: (recheck: boolean, signal?: AbortSignal) =>
      call<{ status: ComputerAccessStatus }>(
        fetcher,
        `${base}/status${recheck ? '?recheck=1' : ''}`,
        { ...(signal ? { signal } : {}) },
      ).then((r) => r.status),
    setEnabled: (enabled: boolean) =>
      call<{ status: ComputerAccessStatus }>(fetcher, `${base}/settings`, {
        method: 'POST',
        body: { enabled },
      }).then((r) => r.status),
    windows: (signal?: AbortSignal) =>
      call<{ windows: ComputerWindow[] }>(fetcher, `${base}/windows`, {
        ...(signal ? { signal } : {}),
      }).then((r) => r.windows),
    approve: (
      requestId: string,
      choice: { pid: number; windowId: string; control: boolean },
    ) =>
      call<{ binding: ComputerBinding }>(
        fetcher,
        `${base}/requests/${encodeURIComponent(requestId)}/approve`,
        { method: 'POST', body: choice },
      ).then((r) => r.binding),
    decline: (requestId: string) =>
      call<{ ok: true }>(
        fetcher,
        `${base}/requests/${encodeURIComponent(requestId)}/decline`,
        { method: 'POST', body: {} },
      ),
    revoke: (bindingId: string) =>
      call<{ ok: true }>(
        fetcher,
        `${base}/bindings/${encodeURIComponent(bindingId)}/revoke`,
        { method: 'POST', body: {} },
      ),
  };
}

export const computerAccessKeys = {
  status: (apiBase: string) => ['computer-access', apiBase, 'status'] as const,
  windows: (apiBase: string) =>
    ['computer-access', apiBase, 'windows'] as const,
};

/** What each host blocker means and the next step, in plain words. */
export const COMPUTER_BLOCKER_COPY: Record<ComputerHostBlocker, string> = {
  'unsupported-platform':
    'Computer access works on macOS, Windows and Linux (X11) only.',
  'wayland-unsupported':
    'This Linux desktop uses Wayland. Sign in to an X11 (Xorg) session to use Computer access.',
  'no-display':
    'Station cannot reach an X11 display. Start Station from your signed-in desktop session.',
  'not-interactive':
    'Station is running as a background service or over SSH. Start it from your signed-in desktop session.',
  'hosted-runtime': 'Computer access is only available on a personal Station.',
  'driver-missing':
    'Install Cua Driver so `cua-driver` is on Station’s PATH, then restart Station. See cua.ai/docs/cua-driver.',
  'driver-path-invalid':
    'The Cua Driver path is not a local executable file. Check STATION_CUA_DRIVER_PATH or your PATH.',
  'driver-path-unsafe':
    'The Cua Driver file or its folder can be changed by other users. Install it somewhere only you (or the system) can write.',
  'driver-version-unsupported':
    'This Cua Driver is too old or did not report a version. Update it to 0.79.3 or later.',
  'os-permission-missing':
    'Allow Accessibility and Screen Recording for the app that runs Station in System Settings › Privacy & Security, then restart it.',
};

export function describeComputerFailure(error: unknown): string {
  if (!(error instanceof ComputerAccessApiError))
    return 'Station could not be reached. Try again.';
  if (error.detail) return error.detail;
  switch (error.code) {
    case 'operator-only':
    case 'person-approval-required':
      return 'Only the Station operator can manage Computer access.';
    case 'computer-access-disabled':
      return 'Turn on Computer access first.';
    case 'host-blocked':
      return 'This computer is not ready for Computer access yet.';
    case 'window-gone':
      return 'That window closed or changed. Refresh the list and choose again.';
    case 'screen-locked':
      return 'The screen is locked. Unlock it and try again.';
    case 'not-approved':
      return 'This request is no longer waiting for a decision.';
    default:
      return 'Cua Driver could not complete that. Try again.';
  }
}
