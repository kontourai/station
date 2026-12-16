import { STATION_RELEASE_MANIFEST_KEYS } from '../../packages/shared/src/release-manifest-keys.generated.js';
import { acquireHost, CompatibilityError } from './installer.js';

const [channel, mode] = process.argv.slice(2);
if (channel !== 'stable' && channel !== 'nightly')
  throw new Error('Invalid release channel.');
acquireHost({
  root: process.cwd(),
  channel,
  platform: process.platform,
  arch: process.arch,
  keys: STATION_RELEASE_MANIFEST_KEYS,
  allowDownload: mode === 'install',
}).then(
  () => process.stdout.write('verified'),
  (error: unknown) => {
    // Download diagnostics can include signed redirect URLs or private paths.
    process.exitCode =
      error instanceof CompatibilityError ? error.exitCode : 12;
  },
);
