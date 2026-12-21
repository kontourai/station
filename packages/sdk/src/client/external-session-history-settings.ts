import type {
  ExternalSessionHistorySettings,
  ExternalSessionHistorySettingsUpdate,
} from '@kontourai/station-contracts/orchestration';
import { envelopeError } from './api-error-message';
import {
  type ClientRequestOptions,
  getJson,
  mutateJson,
  readJsonBody,
} from './http';

// Its own module, apart from the history browser's client: Settings and
// History load separately, and a module both import becomes one more chunk in
// the preload list Home downloads before first paint.
const path = '/api/orchestration/external-history/settings';

async function settingsData(
  response: Response,
): Promise<ExternalSessionHistorySettings> {
  const result = (await readJsonBody(response)) as
    | { success?: boolean; data?: ExternalSessionHistorySettings }
    | undefined;
  if (!response.ok || !result?.success || result.data === undefined)
    throw envelopeError(response, result, 'Third-party history is unavailable');
  return result.data;
}

/**
 * The third-party history setting and its per-provider consents. Only the
 * Station owner can read or change it. A host from before the setting has no
 * such route; gate on the `external-session-history` catalog entry being
 * `graduated: true` before calling.
 */
export async function fetchExternalSessionHistorySettings(
  apiBase: string,
  opts: ClientRequestOptions,
): Promise<ExternalSessionHistorySettings> {
  return settingsData(await getJson(`${apiBase}${path}`, opts));
}

export async function updateExternalSessionHistorySettings(
  apiBase: string,
  update: ExternalSessionHistorySettingsUpdate,
  opts: ClientRequestOptions,
): Promise<ExternalSessionHistorySettings> {
  return settingsData(
    await mutateJson(`${apiBase}${path}`, 'PUT', opts, update),
  );
}
