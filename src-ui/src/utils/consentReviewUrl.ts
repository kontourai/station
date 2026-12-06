/**
 * The address a passkey confirmation opens at, or `undefined` when it is not
 * safe to offer. A review page is where a passkey is presented, so it must be
 * the Station's own HTTPS consent origin: the same host as the Station the
 * person is using but on its own origin, never another host and never plain
 * http. Every surface that opens a "Confirm with passkey" link goes through
 * this one check.
 */
export function consentReviewUrl(
  apiBase: string,
  value: string | undefined,
): string | undefined {
  try {
    const url = new URL(value ?? '');
    const app = new URL(apiBase);
    return url.protocol === 'https:' &&
      url.hostname === app.hostname &&
      url.origin !== app.origin
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}
