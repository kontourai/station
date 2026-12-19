import type { AttachmentStageUploadTransport } from '@kontourai/station-sdk/client';
import { resolvedPlatformTarget } from '../PlatformProfileContext';
import { invokeTauri } from './tauriInvoke';

/** Only the desktop shell has the pinned upload command. */
const DESKTOP_TARGETS = new Set(['macos', 'windows', 'linux']);

/**
 * Uploads a staged attachment through the native shell when the Station is
 * connected through the pinned local listener (#6019): the shell sends the
 * stage grant over TLS pinned to the Station's identity key, which the
 * webview cannot trust. The shell refuses every other Station with
 * `upload_not_pinned`, and `fallback` (the webview's own upload) runs
 * unchanged. Progress is reported once a native upload has finished.
 */
export function pinnedOrWebviewUpload(
  fallback: AttachmentStageUploadTransport,
): AttachmentStageUploadTransport {
  return async (request) => {
    const { url, grant, dataUrl, signal, onProgress } = request;
    signal?.throwIfAborted();
    if (!DESKTOP_TARGETS.has(await resolvedPlatformTarget()))
      return fallback(request);
    let result: { status: number; body: string };
    try {
      result = await invokeTauri('station_native_attachment_upload', {
        url,
        grant,
        dataUrl,
      });
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'upload_not_pinned'
      )
        return fallback(request);
      throw error;
    }
    signal?.throwIfAborted();
    onProgress?.({ loaded: dataUrl.length, total: dataUrl.length });
    return new Response(result.body, {
      status: result.status,
      headers: { 'Content-Type': 'application/json' },
    });
  };
}
