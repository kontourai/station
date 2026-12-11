import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { brotliCompressSync, constants } from 'node:zlib';
import {
  collectBuiltContentHashes,
  normalizeViteContentHashEntropy,
} from '../ui-bundle-budget.mjs';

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

interface NormalizedAsset {
  identity: string;
  normalizedBytes: number;
}

export function loadFirstPaintAssetSizes(directory: string) {
  const hashes = collectBuiltContentHashes(directory);
  const manifest: Record<string, { file: string }> = JSON.parse(
    readFileSync(join(directory, '.vite/manifest.json'), 'utf8'),
  );
  const identities = new Map(
    Object.entries(manifest).map(([key, { file }]) => [
      file,
      normalizeViteContentHashEntropy(key, hashes),
    ]),
  );
  const sizes = new Map<string, NormalizedAsset>();
  const extensions = new Map([
    ['br', '.br'],
    ['gzip', '.gz'],
    ['identity', ''],
  ]);
  return ({
    path,
    encoding,
    encodedBytes,
  }: FirstPaintSample['assets'][number]) => {
    const pathname = new URL(path, 'http://localhost').pathname.slice(1);
    const filename = join(directory, pathname);
    const extension = extensions.get(encoding);
    if (
      extension === undefined ||
      statSync(filename + extension).size !== encodedBytes
    ) {
      throw new Error(
        `Cold Home response length does not match the build asset: ${path}`,
      );
    }
    const cached = sizes.get(pathname);
    if (cached) return cached;
    const normalized = normalizeViteContentHashEntropy(
      readFileSync(filename, 'utf8'),
      hashes,
    );
    const asset = {
      identity:
        identities.get(pathname) ??
        normalizeViteContentHashEntropy(pathname, hashes),
      normalizedBytes: brotliCompressSync(Buffer.from(normalized), {
        params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
      }).length,
    };
    sizes.set(pathname, asset);
    return asset;
  };
}

function measureMajority(
  samples: readonly FirstPaintSample[],
  sizeOf: ReturnType<typeof loadFirstPaintAssetSizes>,
) {
  const frequencies = new Map<
    string,
    NormalizedAsset & { starts: number; occurrence: number }
  >();
  for (const sample of samples) {
    const occurrences = new Map<string, number>();
    for (const request of sample.assets) {
      const asset = sizeOf(request);
      const { identity } = asset;
      const index = occurrences.get(identity) ?? 0;
      occurrences.set(identity, index + 1);
      const key = `${identity}\0${index}`;
      const entry = frequencies.get(key) ?? {
        ...asset,
        starts: 0,
        occurrence: index + 1,
      };
      entry.starts++;
      frequencies.set(key, entry);
    }
  }
  const assets = [...frequencies.values()];
  const threshold = Math.floor(samples.length / 2) + 1;
  const majority = assets.filter(({ starts }) => starts >= threshold);
  return {
    requests: majority.length,
    encodedBytes: majority.reduce(
      (total, { normalizedBytes }) => total + normalizedBytes,
      0,
    ),
    assets,
    frequencies,
  };
}

export function compareFirstPaint(
  pairs: readonly FirstPaintPair[],
  baseSizeOf: ReturnType<typeof loadFirstPaintAssetSizes>,
  candidateSizeOf: ReturnType<typeof loadFirstPaintAssetSizes>,
) {
  if (!pairs.length)
    throw new Error('First-paint comparison requires complete pairs');
  const { frequencies: baseAssets, ...base } = measureMajority(
    pairs.map(({ base }) => base),
    baseSizeOf,
  );
  const { frequencies: candidateAssets, ...candidate } = measureMajority(
    pairs.map(({ candidate }) => candidate),
    candidateSizeOf,
  );
  const delta = {
    requests: candidate.requests - base.requests,
    encodedBytes: candidate.encodedBytes - base.encodedBytes,
  };
  const threshold = Math.floor(pairs.length / 2) + 1;
  const assets = [];
  for (const key of new Set([
    ...baseAssets.keys(),
    ...candidateAssets.keys(),
  ])) {
    const baseAsset = baseAssets.get(key);
    const candidateAsset = candidateAssets.get(key);
    const baseBytes =
      baseAsset && baseAsset.starts >= threshold
        ? baseAsset.normalizedBytes
        : 0;
    const candidateBytes =
      candidateAsset && candidateAsset.starts >= threshold
        ? candidateAsset.normalizedBytes
        : 0;
    if (baseBytes === candidateBytes) continue;
    const { identity, occurrence } = (baseAsset ?? candidateAsset)!;
    assets.push({
      identity,
      occurrence,
      baseStarts: baseAsset?.starts ?? 0,
      candidateStarts: candidateAsset?.starts ?? 0,
      baseBytes,
      candidateBytes,
    });
  }
  return {
    base,
    candidate,
    delta,
    assets,
    threshold,
    ok: delta.requests <= 0 && delta.encodedBytes <= 0,
  };
}
