import { AUTOPILOT_PREVIEW_ID } from '@kontourai/station-contracts/autopilot';
import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';

export const AUTOPILOT_GRANTS_PATH = '/config/autopilot-grants';

export async function readAutopilotPayload<T>(
  request: Promise<Response>,
): Promise<T> {
  const response = await request;
  const result = await response.json();
  if (!response.ok || !result.success) {
    throw new Error(result.error ?? 'Unable to read autopilot grants.');
  }
  return result as T;
}

export function useAutopilotPreviewEnabled(): boolean {
  const previews = useFeaturePreviewsQuery();
  return Boolean(
    previews.data?.some(
      ({ id, enabled }) => id === AUTOPILOT_PREVIEW_ID && enabled,
    ),
  );
}

export function formatAutopilotExpiry(expiresAt: number | null): string {
  if (expiresAt === null) return 'Until restart';
  return `Ends ${new Date(expiresAt).toLocaleTimeString()}`;
}
