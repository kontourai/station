// Routes changed UI source to the gallery screens that load it, for
// `gate:for`. A screen covers a path when the path is in the import closure of
// the screen's entry modules (tests/gallery-screen-sources.json); a path in the
// shell's eager closure is loaded by every screen. "Loads" is what this can
// compute: a loaded module may still render nothing on that screen, so the
// list is where to look, not proof the change is visible there.
import {
  GALLERY_SCREEN_ENTRIES,
  GALLERY_SHELL_ENTRIES,
} from '../../tests/gallery-screen-sources.mjs';
import { createUiModuleGraph } from './ui-module-graph.mjs';

const UI_SOURCE =
  /^(?:src-ui\/src|packages\/[^/]+-pane\/src)\/.+\.(?:tsx?|css)$/;
const TEST_SOURCE = /(?:^|\/)__tests__\/|\.(?:test|spec)\.tsx?$|\.d\.ts$/;

/** Rendered UI source: `.tsx`/`.css` under src-ui/src or a pane package's src. */
export function isGalleryUiPath(path, { includeHelpers = false } = {}) {
  return (
    UI_SOURCE.test(path) &&
    !TEST_SOURCE.test(path) &&
    (includeHelpers || !path.endsWith('.ts'))
  );
}

const GALLERY_EVIDENCE_REMINDER =
  'UI PRs attach the before/after PNGs they inspected (gallery/<screen>.png from a capture on the base and on the change).';

function captureCommands(screens) {
  const flag = screens ? ` --screens=${screens}` : '';
  const npmFlag = flag ? ` --${flag}` : '';
  return [
    `npm run test:e2e:screenshot${npmFlag}`,
    `npm run screenshot:diff${npmFlag}`,
    `node scripts/gallery-ui-findings.mjs${flag}`,
  ];
}

/**
 * @param {{
 *   changedPaths: readonly string[],
 *   rootDir?: string,
 *   moduleGraph?: ReturnType<typeof createUiModuleGraph>,
 *   includeHelpers?: boolean,
 * }} options
 * @returns {null | {
 *   paths: { path: string, scope: 'shell' | 'screens' | 'none', screens: string[] }[],
 *   screens: string[] | 'all',
 *   commands: string[],
 * }}
 */
export function galleryCoverage({
  changedPaths,
  rootDir = process.cwd(),
  moduleGraph = undefined,
  includeHelpers = false,
}) {
  // Gate hints stay limited to rendered source. The PR selector can also
  // prove coverage for a runtime helper in the same UI roots.
  const uiPaths = [...new Set(changedPaths)]
    .filter((path) => isGalleryUiPath(path, { includeHelpers }))
    .sort();
  if (uiPaths.length === 0) return null;
  const graph = moduleGraph ?? createUiModuleGraph(rootDir);
  const shell = graph.closure(GALLERY_SHELL_ENTRIES, { followDynamic: false });
  const needsScreenClosures = uiPaths.some((path) => !shell.has(path));
  const closuresByEntries = new Map();
  const closureFor = (entries) => {
    const key = entries.join('\0');
    let cached = closuresByEntries.get(key);
    if (!cached) {
      cached = graph.closure(entries, { followDynamic: true });
      closuresByEntries.set(key, cached);
    }
    return cached;
  };
  const closures = needsScreenClosures
    ? Object.entries(GALLERY_SCREEN_ENTRIES).map(([screen, entries]) => [
        screen,
        closureFor(entries),
      ])
    : [];
  const paths = uiPaths.map((path) => {
    if (shell.has(path)) return { path, scope: 'shell', screens: [] };
    const screens = closures
      .filter(([, closure]) => closure.has(path))
      .map(([screen]) => screen);
    return { path, scope: screens.length > 0 ? 'screens' : 'none', screens };
  });
  const coveredByAll = paths.some(({ scope }) => scope === 'shell');
  const screens = coveredByAll
    ? 'all'
    : [...new Set(paths.flatMap(({ screens: names }) => names))].sort();
  // These become both shell text and comma-separated arguments. An empty
  // name would turn a one-screen selection into an unrestricted command.
  if (
    screens !== 'all' &&
    screens.some((name) => !/^[a-z0-9][a-z0-9-]*$/.test(name))
  )
    throw new Error(
      'Invalid Gallery screen ID in tests/gallery-screen-sources.json',
    );
  const commands =
    screens === 'all'
      ? captureCommands(null)
      : screens.length > 0
        ? captureCommands(screens.join(','))
        : [];
  return { paths, screens, commands };
}

export function formatGalleryCoverage(coverage, { detail = false } = {}) {
  if (!coverage) return [];
  const total = Object.keys(GALLERY_SCREEN_ENTRIES).length;
  const lines = ['Gallery screens covering changed UI source:'];
  for (const { path, scope, screens } of coverage.paths) {
    if (scope === 'shell')
      lines.push(`  ${path}`, `    every screen (${total}): app shell module`);
    else if (scope === 'screens')
      lines.push(
        `  ${path}`,
        detail ? `    ${screens.join(', ')}` : `    Screens: ${screens.length}`,
      );
    else
      lines.push(
        `  ${path}`,
        '    no gallery screen covers this path, add one (tests/screenshots.spec.ts SCREENS + tests/gallery-screen-sources.json)',
      );
  }
  if (!detail && coverage.paths.some(({ scope }) => scope === 'screens'))
    lines.push('Rerun with --detail for per-path IDs and standalone commands.');
  if (!detail && Array.isArray(coverage.screens) && coverage.screens.length) {
    // Require the assignment so copying one command cannot select the full gallery.
    lines.push(
      `Selected screens: ${coverage.screens.length}. Run these lines in the same POSIX shell:`,
      `  gallery_screens='${coverage.screens.join(',')}'`,
      ...captureCommands(`"\${gallery_screens:?}"`).map(
        (command) => `  ${command}`,
      ),
    );
  } else if (coverage.commands.length > 0)
    lines.push(
      coverage.screens === 'all'
        ? 'Render, diff, and check the full gallery:'
        : 'Render, diff, and check just those screens:',
      ...coverage.commands.map((command) => `  ${command}`),
    );
  lines.push(
    GALLERY_EVIDENCE_REMINDER,
    '  gh pr edit --attach before.png --attach after.png',
    '  See docs/guides/testing.md#attach-pr-screenshots for alt text and placement.',
  );
  return lines;
}
