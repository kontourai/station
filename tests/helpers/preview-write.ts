import type { APIResponse } from '@playwright/test';

// Enabling and restoring every offered preview consumes most of a shared
// Station's 300 writes per minute. Only the pre-handler budget refusal proves
// that a write did not run. Surface a second refusal or an ambiguous failure.
export async function writePreviewFixture<
  T extends Pick<APIResponse, 'status' | 'headers' | 'json'>,
>(write: () => Promise<T>): Promise<T> {
  const response = await write();
  if (response.status() !== 429) return response;
  const delay = response.headers()['retry-after'];
  const seconds = Number(delay);
  if (!/^\d+$/.test(delay ?? '') || seconds < 1 || seconds > 60)
    return response;
  const body = await response.json();
  if (body?.error?.code !== 'rate_limited') return response;
  await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
  return write();
}
