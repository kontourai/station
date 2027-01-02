const SUPERVISED_ORIGIN = /^http:\/\/127\.0\.0\.1:[1-9]\d*$/;
const PINNED_ORIGIN = /^https:\/\/127\.0\.0\.1:[1-9]\d*$/;

/**
 * Whether `apiBase` can name a host-enrolled Station on this computer
 * (#6019): the origin a Station enrolled under, or the plain origin of the
 * channel's own local Station, which keeps its endpoint when the local-host
 * cutover gives it a host-enrolled credential. Only the desktop host can
 * fetch its bundles: the credential stays native and the bytes come from the
 * pinned listener its keychain binding names.
 */
export function isPinnedLocalPluginOrigin(apiBase: string): boolean {
  return isEnrolledPinnedOrigin(apiBase) || SUPERVISED_ORIGIN.test(apiBase);
}

/** The `https://127.0.0.1:<port>` origin a Station enrolled under. */
export function isEnrolledPinnedOrigin(apiBase: string): boolean {
  return PINNED_ORIGIN.test(apiBase);
}

/**
 * Only the desktop host can authenticate this deliberately narrow asset
 * protocol. With `pinned`, `apiBase` must name a host-enrolled Station on
 * this computer ({@link isPinnedLocalPluginOrigin}), and the request says so,
 * so the host serves it only from that Station's pinned listener and never
 * from a plain local server that happens to have the same port. Without it,
 * only the supervised plain loopback origin is accepted.
 */
export async function desktopPluginBundleUrl(
  apiBase: string,
  name: string,
  asset: 'bundle.js' | 'bundle.css',
  { pinned = false }: { readonly pinned?: boolean } = {},
): Promise<string | undefined> {
  if (
    !(pinned
      ? isPinnedLocalPluginOrigin(apiBase)
      : SUPERVISED_ORIGIN.test(apiBase))
  )
    return undefined;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(name)) return undefined;
  const origin = new URL(apiBase);
  if (!origin.port || Number(origin.port) > 65535) return undefined;
  const capability: unknown = (
    window as Window & {
      __STATION_PLUGIN_CAPABILITY__?: unknown;
    }
  ).__STATION_PLUGIN_CAPABILITY__;
  if (typeof capability !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(capability))
    return undefined;
  const { convertFileSrc } = await import('@tauri-apps/api/core');
  const url = new URL(
    `/api/plugins/${name}/${asset}`,
    convertFileSrc('', 'station-plugin'),
  );
  url.searchParams.set('port', origin.port);
  if (pinned) url.searchParams.set('transport', 'pinned');
  url.searchParams.set('capability', capability);
  return url.href;
}
