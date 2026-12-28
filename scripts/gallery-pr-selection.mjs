import { GALLERY_SCREEN_ENTRIES } from '../tests/gallery-screen-sources.mjs';
import { classifyGalleryChangedPaths } from './classify-ci-change.mjs';
import { changedPathsSince } from './lib/change-scope.mjs';
import {
  galleryCoverage,
  isGalleryUiPath,
} from './lib/gallery-screen-coverage.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';

// The PR job stops at 90 minutes. 628 screens took 51 to 58 of them, and the
// comparison with main may take 15 more. A larger selection waits for Nightly
// instead of coming close to that limit.
export const MAX_PR_GALLERY_SCREENS = 500;

const options = { includeHelpers: true };

function galleryInputs(paths) {
  const inputs = paths.filter(
    (path) => classifyGalleryChangedPaths([path]).relevant,
  );
  const ui = inputs.filter((path) => isGalleryUiPath(path, options));
  return { ui, other: inputs.filter((path) => !ui.includes(path)) };
}

// A mixed change captures the screens its UI files load. Its other inputs,
// such as contracts or server code, can reach further screens; Nightly covers
// those. A UI path that maps to no screens must not silently disappear from
// the selection, so it still defers the whole change.
/** @param {{moduleGraph?: any}} [options] a UI module graph to reuse */
export function selectGalleryScreens(paths, { moduleGraph } = {}) {
  const { ui } = galleryInputs(paths);
  if (!ui.length) return null;
  const coverage = galleryCoverage({
    changedPaths: ui,
    ...(moduleGraph && { moduleGraph }),
    ...options,
  });
  if (
    !coverage ||
    coverage.screens === 'all' ||
    coverage.paths.some(({ scope }) => scope !== 'screens') ||
    !coverage.screens.length ||
    coverage.screens.length > MAX_PR_GALLERY_SCREENS ||
    coverage.screens.length >= Object.keys(GALLERY_SCREEN_ENTRIES).length
  )
    return null;
  return coverage.screens;
}

if (invokedDirectly(import.meta.url)) {
  const base = process.argv[2];
  if (!/^[0-9a-f]{40}$/.test(base))
    throw new Error('Expected the composed base SHA');
  const paths = changedPathsSince(base);
  const screens = selectGalleryScreens(paths);
  const { other } = galleryInputs(paths);
  // The workflow captures nothing for `defer`: Nightly covers it, or the
  // full-checks label asks for every screen. A crash prints neither, and the
  // workflow then captures everything.
  console.log(screens ? screens.join(',') : 'defer');
  if (!screens)
    console.error(
      `The changed UI files do not map to a strict subset of at most ${MAX_PR_GALLERY_SCREENS} screens, so this pull request defers its Gallery to Nightly.`,
    );
  else if (other.length)
    console.error(
      `::notice title=Gallery covers the UI files only::${other.length} other changed input(s) can affect more screens. Nightly captures every screen.`,
    );
}
