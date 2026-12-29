import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

/**
 * Every button that reloads the page goes through `reloadStation`, which always
 * asks. A plain `location.reload()` asks nobody,
 * and in the Mac's and iPhone's web view not even the browser does.
 */
const SRC = join(import.meta.dirname, '..');
const MAY_RELOAD = [
  // The one way itself, and the start before any of the app is there.
  'lib/reload-station.ts',
  'boot.ts',
  // The page belongs to somebody else now, or to nobody: it must not stay.
  'components/AccessDoubtCheck.tsx',
  'components/AccountInTheWay.tsx',
  // Code that was withdrawn stops only with its document.
  'core/pluginTurnOff.ts',
  'core/remotePluginBundleConsent.ts',
  // The offline page, once the network is back and while nobody has used it.
  'components/OfflineReadingBoundary.tsx',
  // Puts the link's token back first; a shared answer has no field.
  'views/share/share-token.ts',
];

test('no other place reloads the page past the question', () => {
  const found = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => /\.tsx?$/.test(file) && !/__tests__|\.test\./.test(file))
    .filter((file) =>
      /\blocation\s*\.\s*reload\s*\(/.test(
        readFileSync(join(SRC, file), 'utf8'),
      ),
    );
  expect(found.sort()).toEqual([...MAY_RELOAD].sort());
});
