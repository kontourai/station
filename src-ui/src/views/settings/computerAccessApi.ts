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

/** What each host blocker means and the next step; `details` is for experts. */
export const COMPUTER_BLOCKER_COPY: Record<
  ComputerHostBlocker,
  { text: string; details?: string }
> = {
  'unsupported-platform': {
    text: 'This works on macOS, Windows and Linux (X11) only.',
  },
  'wayland-unsupported': {
    text: 'This Linux desktop uses Wayland. Sign in to an X11 (Xorg) session instead.',
  },
  'no-display': {
    text: 'Station can’t reach the screen. Start Station from your signed-in desktop session.',
    details: 'No X11 display answered.',
  },
  'not-interactive': {
    text: 'Station is running as a background service or over SSH. Start it from your signed-in desktop session.',
  },
  'hosted-runtime': { text: 'This is only available on a personal Station.' },
  'driver-missing': {
    text: 'A helper program is missing.',
    details:
      'Install cua-driver where Station finds it (on its PATH), then restart Station.',
  },
  'driver-path-invalid': {
    text: 'Station can’t start the helper program.',
    details:
      'The cua-driver path is not a local executable file. Check STATION_CUA_DRIVER_PATH or your PATH.',
  },
  'driver-path-unsafe': {
    text: 'Other users of this computer can change the helper program. Install it where only you or the system can write.',
    details: 'This is about cua-driver or its folder.',
  },
  'driver-version-unsupported': {
    text: 'The helper program is too old.',
    details:
      'cua-driver has to report version 0.79.3 or later. This one is older or reports none.',
  },
  'os-permission-missing': {
    text: 'In macOS privacy settings, allow accessibility and screen recording for the app that runs Station, then restart it.',
  },
};

export function describeComputerFailure(error: unknown): string {
  if (!(error instanceof ComputerAccessApiError))
    return 'Station could not be reached. Try again.';
  if (error.detail) return error.detail;
  switch (error.code) {
    case 'operator-only':
    case 'person-approval-required':
      return 'Only the Station operator can manage this.';
    case 'computer-access-disabled':
      return 'Turn on window access first.';
    case 'host-blocked':
      return 'The Station computer is not ready yet.';
    case 'window-gone':
      return 'That window closed or changed. Refresh the list and choose again.';
    case 'screen-locked':
      return 'The screen is locked. Unlock it and try again.';
    case 'not-approved':
      return 'This request is no longer waiting for a decision.';
    default:
      return 'The driver could not complete that. Try again.';
  }
}
