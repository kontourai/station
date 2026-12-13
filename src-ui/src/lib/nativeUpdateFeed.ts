import { compare, valid } from 'semver';
import { StationUiError } from '../utils/StationUiError';

export interface NativeUpdateFeed {
  channel: string;
  version: string;
  releaseUrl: string;
}

function immutableVersion(value: unknown, label: string) {
  if (typeof value !== 'string' || valid(value) === null) {
    throw new Error(`invalid immutable ${label} version`);
  }
  return value;
}

function compareVersions(left: string, right: string) {
  return compare(
    immutableVersion(left, 'installed'),
    immutableVersion(right, 'latest'),
  );
}

function normalizedOrigin(value: string) {
  const url = new URL(value);
  if (
    url.protocol !== 'https:' ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error('invalid update provider origin');
  }
  return url.origin;
}

function validateNativeUpdateFeed(
  value: unknown,
  channel = 'stable',
): NativeUpdateFeed {
  if (!value || typeof value !== 'object')
    throw new Error('invalid update feed');
  const {
    version,
    releaseUrl,
    channel: actualChannel,
  } = value as Record<string, unknown>;
  if (actualChannel !== channel)
    throw new Error('update feed channel mismatch');
  immutableVersion(version, 'latest');
  if (typeof releaseUrl !== 'string')
    throw new Error('invalid update release URL');
  const parsed = new URL(releaseUrl);
  if (parsed.protocol !== 'https:')
    throw new Error('update release URL must use HTTPS');
  return { channel, version: version as string, releaseUrl };
}

export async function checkNativeUpdateFeed({
  feedUrl,
  providerOrigin,
  installedVersion,
  channel,
  signal,
}: {
  feedUrl: string;
  providerOrigin: string;
  installedVersion: string;
  channel: string;
  signal: AbortSignal;
}): Promise<NativeUpdateFeed | null> {
  const feed = new URL(feedUrl);
  const trustedOrigin = normalizedOrigin(providerOrigin);
  immutableVersion(installedVersion, 'installed');
  if (feed.protocol !== 'https:' || feed.origin !== trustedOrigin) {
    throw new StationUiError(
      'Native app update feed has untrusted provenance.',
    );
  }
  const response = await fetch(feed, {
    signal,
    cache: 'no-store',
    redirect: 'error',
  });
  if (!response.ok || new URL(response.url).origin !== trustedOrigin)
    throw new Error('update provider response was not trusted');
  const result = validateNativeUpdateFeed(await response.json(), channel);
  return compareVersions(installedVersion, result.version) < 0 ? result : null;
}
