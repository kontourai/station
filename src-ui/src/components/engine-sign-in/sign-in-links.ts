/**
 * Which sign-in links Station opens or offers to open.
 *
 * The link comes from an engine's own output on the host, so it is data from a
 * process Station does not control. Station opens it (by itself, or from a
 * button) only when it is an HTTPS address on one of the providers' own sign-in
 * origins (scheme, host and port all exact) and at one of that origin's known
 * sign-in entry paths. Anything else is not opened and not offered.
 *
 * Only this initial address is checked. A provider's page may redirect, and
 * nothing here constrains where the browser goes after it; the check keeps
 * Station from handing an arbitrary address to the browser, no more.
 */

/** Exact origin → the paths a sign-in starts at on it. */
const SIGN_IN_ENTRY_PATHS: Readonly<Record<string, readonly string[]>> = {
  'https://claude.com': ['/cai/oauth/authorize', '/oauth/authorize'],
  'https://claude.ai': ['/oauth/authorize'],
  'https://platform.claude.com': ['/oauth/authorize'],
  'https://console.anthropic.com': ['/oauth/authorize'],
  'https://auth.openai.com': ['/codex/device', '/oauth/authorize'],
};

/** The link as a URL when it is a provider's sign-in entry, otherwise `undefined`. */
export function providerSignInLink(
  link: string | undefined,
): string | undefined {
  if (!link) return undefined;
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' || url.username || url.password)
    return undefined;
  const paths = Object.hasOwn(SIGN_IN_ENTRY_PATHS, url.origin)
    ? SIGN_IN_ENTRY_PATHS[url.origin]
    : undefined;
  if (!paths) return undefined;
  const path = url.pathname.replace(/\/$/, '') || '/';
  return paths.includes(path) ? url.href : undefined;
}
