// Sourced from contracts (a declared, published dependency) rather than from
// `@kontourai/station-connect`, which is not published — an SDK tarball that
// imports connect is unresolvable for every external plugin author.
import { HEALTH_PROBE_TIMEOUT_MS } from '@kontourai/station-contracts/http';
import type {
  ServerUpdateRunningTurns,
  ServerUpdateState,
  ServiceUpdateProgress,
  SystemIdentityResponse,
} from '@kontourai/station-contracts/system-status';
import { _getApiBase } from '../api';
import { parseRestartExpectation } from '../core-update-restart-expectation';
import { signalInit } from '../system-request-helpers';
import {
  parseServerUpdateRunningTurns,
  parseServerUpdateState,
  parseServiceUpdateProgress,
  parseSystemIdentityResponse,
  parseSystemUpdateStatus,
} from '../system-update-status-parser';
import type {
  AuthStatusData,
  BrandingData,
  CoreUpdateRestartExpectation,
  CoreUpdateStatus,
  ServerCapabilities,
  SystemStatus,
} from './systemRuntime';

async function resolveApiBase(apiBaseOverride?: string): Promise<string> {
  return apiBaseOverride ?? (await _getApiBase());
}

export async function fetchAuthStatus(
  signal?: AbortSignal,
): Promise<AuthStatusData> {
  const apiBase = await resolveApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/api/auth/status`,
    ...signalInit(signal),
  );
  if (!response.ok) {
    throw new Error('Failed to fetch auth status');
  }
  return (await response.json()) as AuthStatusData;
}

export async function renewAuth(): Promise<{
  success: boolean;
  error?: string;
}> {
  const apiBase = await resolveApiBase();
  const response = await authenticatedFetch(`${apiBase}/api/auth/renew`, {
    method: 'POST',
  });
  if (!response.ok) {
    throw new Error('Failed to renew auth');
  }
  return (await response.json()) as { success: boolean; error?: string };
}

export async function verifyManagedRuntimeConnection(
  region?: string,
): Promise<{ verified: boolean; error?: string }> {
  const apiBase = await resolveApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/api/system/verify-managed-runtime`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(region ? { region } : {}),
    },
  );
  return (await response.json()) as { verified: boolean; error?: string };
}

export async function verifyBedrockConnection(
  region?: string,
): Promise<{ verified: boolean; error?: string }> {
  return verifyManagedRuntimeConnection(region);
}

export async function requestSystemStatus(
  apiBaseOverride?: string,
  callerSignal?: AbortSignal,
): Promise<SystemStatus> {
  const apiBase = await resolveApiBase(apiBaseOverride);
  // Bound the readiness/setup probe so a wedged host cannot hang the gate; the
  // deadline is the same constant the browser reachability probe uses.
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), HEALTH_PROBE_TIMEOUT_MS);
  // Honour the caller's signal too — react-query passes one per attempt. Without
  // this, cancelling a query only makes query-core stop listening: the fetch it
  // walked away from keeps running against the host until the timeout above
  // fires, so every "Retry" left an orphaned request in flight.
  const abortFromCaller = () => controller.abort();
  callerSignal?.addEventListener('abort', abortFromCaller, { once: true });
  if (callerSignal?.aborted) controller.abort();
  try {
    const response = await authenticatedFetch(`${apiBase}/api/system/status`, {
      signal: controller.signal,
    });
    if (!response.ok) {
      // A non-2xx status is what `resolveSystemStatusRefetchInterval` and
      // `shouldRetrySystemStatus` (station#3444) read to stop polling/retrying
      // a credential failure (401/403) that cannot clear by asking again,
      // instead of hammering the origin forever — preserved regardless of
      // body shape, same as `fetchMonitoringStats` below.
      throw new StationHttpError(
        response.status,
        `Failed to fetch system status: ${response.status}`,
      );
    }
    return (await response.json()) as SystemStatus;
  } finally {
    clearTimeout(timeout);
    callerSignal?.removeEventListener('abort', abortFromCaller);
  }
}

export async function fetchBranding(
  signal?: AbortSignal,
): Promise<BrandingData> {
  const apiBase = await resolveApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/api/branding`,
    ...signalInit(signal),
  );
  const result = (await response
    .json()
    .catch(unlessDeadline(() => undefined))) as
    | {
        success: boolean;
        data?: {
          name?: string;
          logo?: { src: string; alt?: string } | null;
          theme?: unknown;
          welcomeMessage?: string | null;
        };
        error?: string;
      }
    | undefined;
  // An error answer must not read as "this Station has no branding": callers
  // such as Station's white-label theme would clear a cached theme on it.
  // Rejecting keeps the query's previous data (or none) instead.
  if (!response.ok) {
    throw new StationHttpError(
      response.status,
      apiErrorMessage(
        result ?? {},
        `Branding request rejected with HTTP ${response.status}`,
      ),
    );
  }
  if (!result?.success) {
    throw new Error(
      apiErrorMessage(result ?? {}, 'Branding request was not successful'),
    );
  }
  const data = result.data ?? {};
  return {
    appName: data.name || 'Station',
    logo: data.logo ?? null,
    theme: data.theme ?? null,
    welcomeMessage: data.welcomeMessage ?? null,
  };
}

export async function requestCoreUpdateStatus(
  apiBaseOverride?: string,
  signal?: AbortSignal,
): Promise<CoreUpdateStatus> {
  const apiBase = await resolveApiBase(apiBaseOverride);
  // `staged=1`: this SDK reads the #3851 `staged` progress state; servers
  // older than it ignore the parameter.
  const response = await authenticatedFetch(
    `${apiBase}/api/system/core-update?staged=1`,
    { signal },
  );
  // HTTP status is checked BEFORE the body can read as success: a 503/401
  // whose body happens to parse must not be normalized into a status object
  // (the status is preserved for the same terminal/transient classification
  // the other system fetchers feed).
  if (!response.ok) {
    throw new StationHttpError(
      response.status,
      `Failed to fetch core update status: ${response.status}`,
    );
  }
  const parsed = parseSystemUpdateStatus(await response.json());
  if (parsed.error) {
    throw new Error(parsed.error);
  }
  return parsed;
}

/**
 * Read the answering server's identity triple. The 503 `identity_unavailable`
 * branch is a non-ok response, so it throws a `StationHttpError` with the
 * status preserved rather than parsing the body as an identity.
 */
export async function requestSystemIdentity(
  apiBase: string,
  signal?: AbortSignal,
): Promise<SystemIdentityResponse> {
  const response = await authenticatedFetch(`${apiBase}/api/system/identity`, {
    signal,
  });
  if (!response.ok) {
    throw new StationHttpError(
      response.status,
      `Failed to fetch system identity: ${response.status}`,
    );
  }
  return parseSystemIdentityResponse(await response.json());
}

/**
 * Read a launcher-run archive's update progress (`GET
 * /api/system/core-update/service-update`). A non-ok status throws; a body
 * this SDK cannot read as a progress state reads as `unavailable`.
 */
export async function requestServiceUpdateProgress(
  apiBase: string,
  signal?: AbortSignal,
): Promise<ServiceUpdateProgress> {
  const response = await authenticatedFetch(
    `${apiBase}/api/system/core-update/service-update?staged=1`,
    { signal },
  );
  if (!response.ok) {
    throw new StationHttpError(
      response.status,
      `Failed to fetch service update progress: ${response.status}`,
    );
  }
  return parseServiceUpdateProgress(await response.json());
}

export async function applyCoreUpdate(apiBase: string): Promise<{
  success: boolean;
  error?: string;
  /** Git-based self-update accepted; the app rebuilds and restarts (#1624). */
  updating?: boolean;
  restarting?: boolean;
  restart?: CoreUpdateRestartExpectation;
  /**
   * A launcher-run archive queued the update (#2675): follow it with
   * `requestServiceUpdateProgress`, correlating by `requestId`.
   */
  serviceUpdate?: { requestId: string };
  logPath?: string;
  message?: string;
}> {
  const response = await authenticatedFetch(
    `${apiBase}/api/system/core-update`,
    {
      method: 'POST',
    },
  );
  const result = (await response.json()) as {
    success: boolean;
    error?: string;
    updating?: boolean;
    restarting?: boolean;
    restart?: unknown;
    serviceUpdate?: unknown;
    logPath?: string;
    message?: string;
  };
  if (!result.success) {
    throw new Error(apiErrorMessage(result, 'Failed to apply core update'));
  }
  const {
    restart: rawRestart,
    serviceUpdate: rawServiceUpdate,
    ...responsePayload
  } = result;
  if (rawServiceUpdate !== undefined) {
    const requestId = (rawServiceUpdate as { requestId?: unknown } | null)
      ?.requestId;
    if (typeof requestId !== 'string' || requestId.length === 0) {
      throw new Error('Service update request could not be followed');
    }
    return { ...responsePayload, serviceUpdate: { requestId } };
  }
  if (result.restarting) {
    const restart = parseRestartExpectation(rawRestart);
    if (!restart) {
      throw new Error('Core update restart could not be verified');
    }
    return { ...responsePayload, restart };
  }
  return responsePayload;
}

/**
 * `signal` is react-query's per-attempt signal (station#2327): without it a
 * cancelled query stopped listening while its request kept its place in the
 * desktop broker's queue, so a stalled Station accumulated orphans.
 */
export async function fetchServerCapabilities(
  signal?: AbortSignal,
): Promise<ServerCapabilities> {
  const apiBase = await resolveApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/api/system/capabilities`,
    ...signalInit(signal),
  );
  if (!response.ok) {
    throw new Error('Failed to fetch server capabilities');
  }
  return (await response.json()) as ServerCapabilities;
}

import { apiErrorMessage } from '../api-core';
import { authenticatedFetch, StationHttpError } from '../client/http';
import { unlessDeadline } from '../client/request-deadline';

/** `GET /api/system/core-update/state` (#3851); see `ServerUpdateState`. */
export async function requestServerUpdateState(
  apiBase: string,
  signal?: AbortSignal,
): Promise<ServerUpdateState> {
  const response = await authenticatedFetch(
    `${apiBase}/api/system/core-update/state`,
    { signal },
  );
  // A server older than #3851 has no such route: unsupported, not an error.
  if (response.status === 404) return parseServerUpdateState(null);
  if (!response.ok) {
    throw new StationHttpError(
      response.status,
      `Failed to fetch the server update state: ${response.status}`,
    );
  }
  return parseServerUpdateState(await response.json());
}

/** The running turns a server restart would interrupt (#3851). */
export async function requestServerUpdateRunningTurns(
  apiBase: string,
  signal?: AbortSignal,
): Promise<ServerUpdateRunningTurns> {
  const response = await authenticatedFetch(
    `${apiBase}/api/system/core-update/running-turns`,
    { signal },
  );
  if (!response.ok) {
    throw new StationHttpError(
      response.status,
      `Failed to fetch the running turns: ${response.status}`,
    );
  }
  return parseServerUpdateRunningTurns(await response.json());
}

/**
 * One server update action (#3851): download (`stage`), restart into the
 * downloaded `version` (`apply`), or set or cancel applying it once no turn
 * runs. Resolves when the server accepted it; progress arrives as state.
 */
export type ServerUpdateAction =
  | { action: 'stage' }
  | { action: 'apply'; version: string }
  | { action: 'apply-when-idle'; version: string }
  | { action: 'cancel-apply-when-idle' };

export async function requestServerUpdateAction(
  apiBase: string,
  request: ServerUpdateAction,
): Promise<{ requestId: string | null }> {
  const url =
    request.action === 'apply-when-idle' ||
    request.action === 'cancel-apply-when-idle'
      ? `${apiBase}/api/system/core-update/apply-when-idle`
      : `${apiBase}/api/system/core-update`;
  const init: RequestInit =
    request.action === 'cancel-apply-when-idle'
      ? { method: 'DELETE' }
      : {
          method: request.action === 'apply-when-idle' ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            request.action === 'apply-when-idle'
              ? { version: request.version }
              : request,
          ),
        };
  const response = await authenticatedFetch(url, init);
  const result = (await response.json().catch(unlessDeadline(() => ({})))) as {
    success?: boolean;
    error?: string;
    serviceUpdate?: { requestId?: unknown };
  };
  if (!response.ok || result.success === false)
    throw new Error(
      apiErrorMessage(result, `The server refused the update request`),
    );
  const requestId = result.serviceUpdate?.requestId;
  return {
    requestId:
      typeof requestId === 'string' && requestId.length > 0 ? requestId : null,
  };
}

export {
  fetchFleetRoutingReceiptsForStation,
  fetchFleetServeReceiptsForStation,
  fetchMonitoringEvents,
  fetchMonitoringEventWindow,
  fetchMonitoringMetrics,
  fetchMonitoringStats,
  type MonitoringEventFilters,
} from '../client/monitoring';
