/**
 * RD-10 across versions. A remote Station holding a delegation credential is
 * the non-human principal `station:<deviceId>`. A Station released before
 * that kind existed validates principals against its own closed kind list,
 * so a response naming `station:` would fail its parse. Such a peer read the
 * same caller as `human:device:<deviceId>` before, so that is what it still
 * receives, unless its request declares it understands the `station` kind
 * ({@link STATION_PRINCIPAL_KINDS_HEADER}).
 *
 * Only what reaches the peer changes: every authority decision here was
 * already made with the `station:` principal.
 */
import { STATION_PRINCIPAL_KINDS_HEADER } from '@kontourai/station-contracts/environment-security';

export { STATION_PRINCIPAL_KINDS_HEADER };

/** Largest JSON body this rewrites; anything larger passes unchanged. */
const MAX_TRANSLATED_BYTES = 8 * 1024 * 1024;

/** Whether a request declares it reads the `station` principal kind. */
export function peerUnderstandsStationPrincipals(
  header: string | null | undefined,
): boolean {
  return (
    header
      ?.split(',')
      .map((kind) => kind.trim().toLowerCase())
      .includes('station') === true
  );
}

function translate(
  value: unknown,
  stationId: string,
  legacyId: string,
): unknown {
  if (value === stationId) return legacyId;
  if (Array.isArray(value))
    return value.map((item) => translate(item, stationId, legacyId));
  if (typeof value !== 'object' || value === null) return value;
  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(record))
    out[key] = translate(item, stationId, legacyId);
  // A principal object naming a remote Station: the older human form.
  if (
    record.kind === 'station' &&
    typeof record.id === 'string' &&
    record.id.startsWith('station:')
  ) {
    out.kind = 'human';
    out.id = `human:device:${record.id.slice('station:'.length)}`;
  }
  return out;
}

/**
 * The response an older peer reads: JSON naming its own `station:` principal
 * rewritten to the `human:device:` form it knew. Anything else (a stream, a
 * non-JSON body, an oversized body) passes unchanged.
 */
export async function translateStationPrincipalsForOlderPeer(
  response: Response,
  deviceId: string,
): Promise<Response> {
  const type = response.headers.get('Content-Type') ?? '';
  if (!/^application\/(?:[\w.+-]+\+)?json\b/i.test(type) || !response.body)
    return response;
  const length = Number(response.headers.get('Content-Length') ?? '0');
  if (length > MAX_TRANSLATED_BYTES) return response;
  const text = await response.clone().text();
  if (text.length > MAX_TRANSLATED_BYTES || !text.includes('station')) {
    return response;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return response;
  }
  const headers = new Headers(response.headers);
  headers.delete('Content-Length');
  headers.delete('ETag');
  return new Response(
    JSON.stringify(
      translate(parsed, `station:${deviceId}`, `human:device:${deviceId}`),
    ),
    { status: response.status, statusText: response.statusText, headers },
  );
}
