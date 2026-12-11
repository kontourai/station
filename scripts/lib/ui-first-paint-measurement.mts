export interface FirstPaintRequest {
  url: string;
  type?: string;
  startedMs: number;
  response?: {
    status: number;
    mimeType: string;
    headers: Record<string, unknown>;
  };
  failure?: string;
}

interface FirstPaintCost {
  requests: number;
  encodedBytes: number;
}

export interface FirstPaintSample extends FirstPaintCost {
  composerPaintMs: number;
  assets: {
    path: string;
    encodedBytes: number;
    encoding: string;
  }[];
}

export interface FirstPaintPair {
  base: FirstPaintSample;
  candidate: FirstPaintSample;
}

export function summarizeFirstPaintRequests(
  requests: readonly FirstPaintRequest[],
  origin: string,
  paintWallMs: number,
  composerPaintMs: number,
): FirstPaintSample {
  const assets: FirstPaintSample['assets'] = [];
  for (const request of requests) {
    if (request.startedMs >= paintWallMs) continue;
    const url = new URL(request.url);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
    if (url.origin !== origin) {
      throw new Error(`External request before Home paint: ${url.href}`);
    }
    const { response } = request;
    const javascript =
      request.type === 'Script' ||
      /\.m?js$/i.test(url.pathname) ||
      /\b(?:java|ecma)script\b/i.test(response?.mimeType ?? '');
    if (!javascript) continue;
    const headers = new Map(
      Object.entries(response?.headers ?? {}).map(([key, value]) => [
        key.toLowerCase(),
        String(value),
      ]),
    );
    const length = headers.get('content-length')?.trim() ?? '';
    const encodedBytes = Number(length);
    if (
      response?.status !== 200 ||
      !/^\d+$/.test(length) ||
      !Number.isSafeInteger(encodedBytes) ||
      encodedBytes <= 0
    ) {
      throw new Error(
        `Incomplete pre-paint JavaScript response: ${url.pathname} (${request.failure ?? response?.status ?? 'no headers'})`,
      );
    }
    assets.push({
      path: url.pathname + url.search,
      encodedBytes,
      encoding: headers.get('content-encoding') ?? 'identity',
    });
  }
  if (assets.length === 0)
    throw new Error('Home started no JavaScript requests before paint');
  return {
    requests: assets.length,
    encodedBytes: assets.reduce(
      (sum, { encodedBytes }) => sum + encodedBytes,
      0,
    ),
    composerPaintMs,
    assets,
  };
}

export function compareFirstPaint(pairs: readonly FirstPaintPair[]) {
  if (pairs.length === 0)
    throw new Error('First-paint comparison requires complete pairs');
  const base: FirstPaintCost = {
    requests: Math.max(...pairs.map(({ base }) => base.requests)),
    encodedBytes: Math.max(...pairs.map(({ base }) => base.encodedBytes)),
  };
  const candidate: FirstPaintCost = {
    requests: Math.max(...pairs.map(({ candidate }) => candidate.requests)),
    encodedBytes: Math.max(
      ...pairs.map(({ candidate }) => candidate.encodedBytes),
    ),
  };
  const delta = {
    requests: candidate.requests - base.requests,
    encodedBytes: candidate.encodedBytes - base.encodedBytes,
  };
  return {
    base,
    candidate,
    delta,
    ok: delta.requests <= 0 && delta.encodedBytes <= 0,
  };
}
