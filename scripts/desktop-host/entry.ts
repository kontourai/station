import { CHANNEL_VERSION } from '../../packages/shared/src/release-manifest.mjs';
import { STATION_RELEASE_MANIFEST_KEYS } from '../../packages/shared/src/release-manifest-keys.generated.js';
import { activateHost } from './activation.js';
import {
  acquireHost,
  CompatibilityError,
  prepareHostUpdate,
} from './installer.js';

async function run() {
  const [channel, mode, offer, ...extra] = process.argv.slice(2);
  if (channel !== 'stable' && channel !== 'nightly')
    throw new Error('Invalid release channel.');
  const options: Parameters<typeof acquireHost>[0] = {
    root: process.cwd(),
    channel,
    platform: process.platform,
    arch: process.arch,
    keys: STATION_RELEASE_MANIFEST_KEYS,
    allowDownload: mode !== 'offline',
  };
  if (mode === 'recover' && offer && !extra.length)
    return JSON.stringify(
      await activateHost(options, offer, { action: 'recover' }),
    );
  if (
    (mode === 'begin' || mode === 'commit') &&
    offer &&
    extra.length === 1 &&
    extra[0]
  ) {
    const request: Parameters<typeof activateHost>[2] =
      mode === 'begin' ? { action: mode, offer } : { action: mode, id: offer };
    return JSON.stringify(await activateHost(options, extra[0], request));
  }
  if (
    mode === 'stage' &&
    offer &&
    /^[a-f0-9]{64}$/.test(offer) &&
    !extra.length
  )
    return JSON.stringify(
      await prepareHostUpdate(options, { action: 'stage', offer }),
    );
  // Developer host version (#6025): `pin <version> install|offline`. The
  // version must be one the channel can sign, and the pinned root holds no
  // other release.
  if (
    mode === 'pin' &&
    offer &&
    CHANNEL_VERSION[channel].test(offer) &&
    extra.length === 1 &&
    (extra[0] === 'install' || extra[0] === 'offline')
  ) {
    await acquireHost({
      ...options,
      allowDownload: extra[0] === 'install',
      version: offer,
    });
    return 'verified';
  }
  if (offer !== undefined) throw new Error('Unexpected installer arguments.');
  if (mode === 'check')
    return JSON.stringify(
      await prepareHostUpdate(options, { action: 'check' }),
    );
  if (mode !== 'install' && mode !== 'offline')
    throw new Error('Invalid installer operation.');
  await acquireHost(options);
  return 'verified';
}

run().then(
  (result) => process.stdout.write(result),
  (error: unknown) => {
    // Download diagnostics can include signed redirect URLs or private paths.
    process.exitCode =
      error instanceof CompatibilityError ? error.exitCode : 12;
  },
);
