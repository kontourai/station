const SUPERVISED_ORIGIN = /^http:\/\/127\.0\.0\.1:[1-9]\d*$/;
const PINNED_ORIGIN = /^https:\/\/127\.0\.0\.1:[1-9]\d*$/;

/**
 * Whether `apiBase` is the origin a host-enrolled Station on this computer
 * (#6019) was enrolled under. Only the desktop host can fetch from it: the
 * webview cannot trust its listener's key, and the credential stays native.
 */
export function isPinnedLocalPluginOrigin(apiBase: string): boolean {
  return PINNED_ORIGIN.test(apiBase);
}

/**
 * Only the desktop host can authenticate this deliberately narrow asset
 * protocol. With `pinned`, `apiBase` must be the `https://127.0.0.1:<port>`
 * origin of a host-enrolled Station, and the request says so, so the host
 * serves it only from that Station's pinned listener and never from a plain
 * local server that happens to have the same port. Without it, only the
 * supervised plain loopback origin is accepted.
 */
export async function desktopPluginBundleUrl(
  apiBase: string,
  name: string,
  asset: 'bundle.js' | 'bundle.css',
  { pinned = false }: { readonly pinned?: boolean } = {},
): Promise<string | undefined> {
  if (!(pinned ? PINNED_ORIGIN : SUPERVISED_ORIGIN).test(apiBase))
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
