import { GALLERY_SCREEN_ENTRIES } from '../tests/gallery-screen-sources.mjs';
import { classifyGalleryChangedPaths } from './classify-ci-change.mjs';
import { changedPathsSince } from './lib/change-scope.mjs';
import {
  galleryCoverage,
  isGalleryUiPath,
} from './lib/gallery-screen-coverage.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';

// A missing path must not silently disappear from a mixed selection. Reuse
// only the exclusions the PR workflow already accepts for whole changes.
/** @param {{moduleGraph?: any}} [options] a UI module graph to reuse */
export function selectGalleryScreens(paths, { moduleGraph } = {}) {
  const inputs = paths.filter(
    (path) => classifyGalleryChangedPaths([path]).relevant,
  );
  const options = { includeHelpers: true };
  if (!inputs.length || !inputs.every((path) => isGalleryUiPath(path, options)))
    return null;
  const coverage = galleryCoverage({
    changedPaths: inputs,
    ...(moduleGraph && { moduleGraph }),
    ...options,
  });
  if (
    !coverage ||
    coverage.screens === 'all' ||
    coverage.paths.some(({ scope }) => scope !== 'screens') ||
    !coverage.screens.length ||
    coverage.screens.length >= Object.keys(GALLERY_SCREEN_ENTRIES).length
  )
    return null;
  return coverage.screens;
}

if (invokedDirectly(import.meta.url)) {
  const base = process.argv[2];
  if (!/^[0-9a-f]{40}$/.test(base))
    throw new Error('Expected the composed base SHA');
  const screens = selectGalleryScreens(changedPathsSince(base));
  // The workflow captures nothing for `defer`: Nightly covers it, or the
  // full-checks label asks for every screen. A crash prints neither, and the
  // workflow then captures everything.
  console.log(screens ? screens.join(',') : 'defer');
  if (!screens)
    console.error(
      'The changed inputs do not map to a strict screen subset, so this pull request defers its Gallery to Nightly.',
    );
}
