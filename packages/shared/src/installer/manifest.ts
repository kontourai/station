/**
 * Manifest verification for the Windows installer core (#2675 slice W). The
 * checks are the shared verifier's own functions (release-manifest.mjs, which
 * the signer and the service supervisor use), composed in
 * verifyReleaseManifest's order with two installer policies on top:
 *
 * - under the test-only flag, artifact URLs may be http: or file: (as in
 *   install.sh), and a test-only key may replace a pinned key's BYTES; the
 *   envelope's keyId must still be pinned and authorized for the channel;
 * - each refusal carries install.sh's exit code, so the two installers report
 *   the same failure the same way.
 */
import { createPublicKey, type KeyObject } from 'node:crypto';
import {
  assertEnvelopeShape,
  assertEnvelopeSignature,
  isHttpsArtifactUrl,
  isPlainCanonicalUrl,
  parseKeyTable,
  pinnedKeyFor,
  type ReleaseManifestPayload,
  validateHostManifestPayload,
} from '../release-manifest.mjs';

/**
 * install.sh's verifier exit codes: 2 unknown keyId, 3 key not authorized
 * for the payload channel, 4 signature did not verify, 5 artifact URL not a
 * plain canonical URL, 6 no archive for this host, 7 launcher protocol not
 * supported, 8 signed channel is not the requested one, 1 anything else.
 */
export class ManifestRefusal extends Error {
  constructor(
    message: string,
    readonly code: number,
  ) {
    super(message);
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function refusal(error: unknown, code = 1): ManifestRefusal {
  return new ManifestRefusal(
    error instanceof Error ? error.message : String(error),
    code,
  );
}

export type VerifyInstallManifestOptions = {
  /** The release ring the caller installs (stable, preview or nightly). */
  expectedChannel: string;
  /** STATION_INSTALL_ALLOW_INSECURE_TEST_URLS=1. */
  allowTestUrls: boolean;
  /** A test-only public key standing in for the pinned key's bytes. */
  testKeyPem?: string;
};

const REPOSITORY_URL = 'https://github.com/kontourai/station';
export const RELEASES_PAGE = `${REPOSITORY_URL}/releases`;
const INSTALL_GUIDE_URL = `${REPOSITORY_URL}#one-command-server-install`;

/** Verifies a parsed manifest envelope against `keys`, or throws a ManifestRefusal. */
export function verifyInstallManifest(
  envelope: unknown,
  keys: unknown,
  options: VerifyInstallManifestOptions,
): ReleaseManifestPayload {
  try {
    assertEnvelopeShape(envelope);
  } catch (error) {
    throw refusal(error);
  }
  const shaped = envelope as { keyId: string; payload: unknown };
  const table = parseKeyTable(keys);
  const channel = isObject(shaped.payload) ? shaped.payload.channel : undefined;
  let key: KeyObject;
  try {
    key = pinnedKeyFor(table, shaped.keyId, channel);
  } catch (error) {
    if (!table.has(shaped.keyId)) throw refusal(error, 2);
    throw refusal(error, typeof channel === 'string' ? 3 : 1);
  }
  if (options.testKeyPem !== undefined) {
    if (!options.allowTestUrls)
      throw new ManifestRefusal('a test-only key needs the test-only flag', 1);
    key = createPublicKey(options.testKeyPem);
  }
  try {
    assertEnvelopeSignature(
      envelope as Parameters<typeof assertEnvelopeSignature>[0],
      key,
    );
  } catch (error) {
    throw refusal(error, 4);
  }
  const payload = shaped.payload;
  if (!isObject(payload))
    throw new ManifestRefusal('manifest payload has an unexpected shape', 1);
  let verified: ReleaseManifestPayload;
  try {
    verified = validateHostManifestPayload(payload, {
      isAllowedArtifactUrl: options.allowTestUrls
        ? (url) => isPlainCanonicalUrl(url, ['https:', 'http:', 'file:'])
        : isHttpsArtifactUrl,
    });
  } catch (error) {
    throw refusal(
      error,
      /url is not a canonical HTTPS URL$/.test((error as Error).message)
        ? 5
        : 1,
    );
  }
  if (verified.channel !== options.expectedChannel)
    throw new ManifestRefusal(
      `manifest channel ${verified.channel} does not match the expected channel ${options.expectedChannel}`,
      8,
    );
  return verified;
}

/** install.sh's one-line summary of each verifier exit code. */
export function manifestFailureSummary(
  code: number,
  target: string,
  channel: string,
): string {
  const again = `run this command again, and report it at ${REPOSITORY_URL}`;
  switch (code) {
    case 2:
      return `this release is signed with a key this installer does not know, so nothing was installed; get the current installer with the command at ${INSTALL_GUIDE_URL}`;
    case 3:
    case 4:
      return `the release's signature is not valid, so nothing was installed; ${again}/security if it repeats`;
    case 6:
      return `this release has no download for this computer (${target}), so nothing was installed; ${RELEASES_PAGE} lists what each release offers`;
    case 7:
      return `this release needs a newer installer, so nothing was installed; get it with the command at ${INSTALL_GUIDE_URL}`;
    case 8:
      return `the release offered is not a ${channel} release, so nothing was installed; ${again}/issues if it repeats`;
    default:
      return `the release's signed manifest is damaged, so nothing was installed; ${again}/issues if it repeats`;
  }
}
