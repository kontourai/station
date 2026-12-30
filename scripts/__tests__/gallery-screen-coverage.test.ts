import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import {
  assertGalleryScreenSourcesCover,
  GALLERY_SCREEN_ENTRIES,
  GALLERY_SHELL_ENTRIES,
} from '../../tests/gallery-screen-sources.mjs';
import {
  MAX_PR_GALLERY_SCREENS,
  selectGalleryScreens,
} from '../gallery-pr-selection.mjs';
import {
  formatGalleryCoverage,
  galleryCoverage,
  isGalleryUiPath,
} from '../lib/gallery-screen-coverage.mjs';
import { createUiModuleGraph } from '../lib/ui-module-graph.mjs';

// The graph fixture is built once at collection and shared by its describe.
const makeTempDir = trackTempDirs({ lifetime: 'file' });

function fixtureRoot(files: Record<string, string>) {
  const root = makeTempDir('ui-module-graph-');
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

describe('ui module graph', () => {
  const root = fixtureRoot({
    'src-ui/tsconfig.json': JSON.stringify({
      compilerOptions: {
        module: 'ESNext',
        moduleResolution: 'bundler',
        jsx: 'react-jsx',
        allowImportingTsExtensions: true,
        noEmit: true,
        paths: { '@/*': ['./src/*'] },
      },
    }),
    'src-ui/index.html':
      '<link rel="stylesheet" href="/src/splash.css" /><script type="module" src="/src/boot.ts"></script>',
    'src-ui/src/splash.css': '@import url("./theme.css");',
    'src-ui/src/theme.css': ':root {}',
    'src-ui/src/boot.ts': "void import('./main');",
    'src-ui/src/main.tsx': [
      "import type { Shape } from './types';",
      "import { Button } from '@/Button';",
      "import './main.css';",
      "export { helper } from './helper';",
      "export type { Other } from './other';",
      "const View = () => import('./View');",
    ].join('\n'),
    'src-ui/src/types.ts': 'export type Shape = 1;',
    'src-ui/src/other.ts': 'export type Other = 1;',
    'src-ui/src/Button.tsx': 'export const Button = 1;',
    'src-ui/src/main.css': '',
    'src-ui/src/helper.ts': 'export const helper = 1;',
    'src-ui/src/View.tsx':
      "import './View.css'; import styles from './Inline.css?inline';",
    'src-ui/src/Inline.css': '',
    'src-ui/src/View.css': '',
  });
  const graph = createUiModuleGraph(root);

  it('follows value, side-effect, re-export, alias, CSS and HTML edges, not type-only ones', () => {
    expect(graph.edges('src-ui/src/main.tsx')).toEqual({
      static: [
        'src-ui/src/Button.tsx',
        'src-ui/src/main.css',
        'src-ui/src/helper.ts',
      ],
      dynamic: ['src-ui/src/View.tsx'],
    });
    expect(graph.edges('src-ui/index.html').static.sort()).toEqual([
      'src-ui/src/boot.ts',
      'src-ui/src/splash.css',
    ]);
    expect(graph.edges('src-ui/src/splash.css').static).toEqual([
      'src-ui/src/theme.css',
    ]);
  });

  it('separates the eager closure from what lazy boundaries load', () => {
    const eager = graph.closure(['src-ui/src/main.tsx'], {
      followDynamic: false,
    });
    expect(eager.has('src-ui/src/Button.tsx')).toBe(true);
    expect(eager.has('src-ui/src/View.css')).toBe(false);
    const all = graph.closure(['src-ui/index.html'], { followDynamic: true });
    expect(all.has('src-ui/src/View.css')).toBe(true);
    expect(all.has('src-ui/src/Inline.css')).toBe(true);
    expect(all.has('src-ui/src/types.ts')).toBe(false);
  });

  it('refuses an entry that does not exist', () => {
    expect(() =>
      graph.closure(['src-ui/src/Gone.tsx'], { followDynamic: false }),
    ).toThrow(/Gone\.tsx does not exist/);
  });
});

describe('gallery screen sources', () => {
  it('captures the UI part of a mixed PR and defers shell, deleted and unmapped UI paths', () => {
    const paths = [
      'src-ui/src/views/schedule/automation-page.css',
      'src-ui/src/components/monitoring/event-entry/utils.ts',
      'scripts/verification-policy-gate.mjs',
      'docs/guides/testing.md',
    ];
    const moduleGraph = createUiModuleGraph(process.cwd());
    const selection = selectGalleryScreens(paths, { moduleGraph });
    expect(selection).toContain('schedule');
    expect(selection).toContain('developer-telemetry');
    expect(selection).not.toContain('home');
    for (const path of [
      'src-ui/src/main.tsx',
      'src-ui/src/Deleted.tsx',
      'src-ui/src/Deleted.ts',
    ]) {
      expect(
        selectGalleryScreens([...paths, path], { moduleGraph }),
        path,
      ).toBeNull();
    }
    // Other Gallery inputs are left to Nightly without dropping the UI part.
    const other = [
      'packages/contracts/src/index.ts',
      // Types only, so it renders nothing itself.
      'src-ui/src/views/schedule/automationRow.d.ts',
      'package.json',
      'tests/screenshots.spec.ts',
    ];
    expect(selectGalleryScreens([...paths, ...other], { moduleGraph })).toEqual(
      selection,
    );
    expect(selectGalleryScreens(other, { moduleGraph })).toBeNull();
  }, 60000);

  it('defers a selection too large for the PR job', () => {
    const path = 'src-ui/src/Shared.tsx';
    const loadedBy = (count: number) => {
      // Screens can share an entry list, and a closure depends only on what
      // the list names, so whole groups are loaded until `count` is reached.
      const sizes = new Map<string, number>();
      for (const entries of Object.values(GALLERY_SCREEN_ENTRIES)) {
        const key = entries.join('\0');
        sizes.set(key, (sizes.get(key) ?? 0) + 1);
      }
      const loaded = new Set<string>();
      let left = count;
      for (const [key, size] of [...sizes].sort(([, x], [, y]) => y - x)) {
        if (size > left) continue;
        loaded.add(key);
        left -= size;
      }
      expect(left).toBe(0);
      return {
        closure: (from: readonly string[]) =>
          new Set(loaded.has(from.join('\0')) ? [path] : []),
      };
    };
    const select = (count: number) =>
      selectGalleryScreens([path], { moduleGraph: loadedBy(count) });
    expect(Object.keys(GALLERY_SCREEN_ENTRIES).length).toBeGreaterThan(
      MAX_PR_GALLERY_SCREENS + 1,
    );
    expect(select(MAX_PR_GALLERY_SCREENS)).toHaveLength(MAX_PR_GALLERY_SCREENS);
    expect(select(MAX_PR_GALLERY_SCREENS + 1)).toBeNull();
  });

  it('names entries the app actually loads from its HTML entry', () => {
    const graph = createUiModuleGraph(process.cwd());
    const reachable = graph.closure(['src-ui/index.html'], {
      followDynamic: true,
    });
    const entries = [
      ...GALLERY_SHELL_ENTRIES.filter((path) => path !== 'src-ui/index.html'),
      ...Object.values(GALLERY_SCREEN_ENTRIES).flat(),
    ];
    expect(entries.filter((path) => !reachable.has(path))).toEqual([]);
  });

  it('refuses a screen list it does not describe exactly', () => {
    const names = Object.keys(GALLERY_SCREEN_ENTRIES);
    expect(() => assertGalleryScreenSourcesCover(names)).not.toThrow();
    expect(() =>
      assertGalleryScreenSourcesCover([...names, 'new-screen']),
    ).toThrow(/Missing: new-screen/);
    expect(() => assertGalleryScreenSourcesCover(names.slice(1))).toThrow(
      new RegExp(`Unknown: ${names[0]}`),
    );
  });

  it('covers Station key revocation and its button styles at both widths in each theme', () => {
    const graph = createUiModuleGraph(process.cwd());
    for (const theme of ['light', 'dark']) {
      for (const device of ['desktop', 'mobile']) {
        const name = `station-key-revoke-${theme}-${device}`;
        const loaded = graph.closure(GALLERY_SCREEN_ENTRIES[name] ?? [], {
          followDynamic: true,
        });
        for (const file of [
          'RelayRouteKeyApproval.tsx',
          'ComputersSection.css',
        ]) {
          expect(loaded, name).toContain(
            `src-ui/src/views/connections-hub/${file}`,
          );
        }
      }
    }
  });

  it('keeps every room conversation scene, each loading the shared room list and composer', () => {
    // Pinned independently of the map (#4791): 21 scenes at 390 and
    // 1440 in both themes; `room-channels` is the channel switcher (#4792);
    // reactions, edits, deletes and channel files follow (#4796, #4797,
    // #4812), then the live stream's mention, Agent working and Agent
    // outcome scenes (#4798, #4799, #4800). Dropping one, or pointing it at a
    // surface that no longer loads the shared room components, fails here.
    const scenes = [
      'room-empty',
      'room-short',
      'room-long',
      'room-new-messages',
      'room-failed-send',
      'room-mention',
      'room-agent-pending',
      'room-agent-abandon',
      'room-keyboard',
      'room-channels',
      'room-reactions',
      'room-reaction-picker',
      'room-edited',
      'room-deleted',
      'room-attachment',
      'room-live-mention',
      'room-agent-working',
      'room-agent-outcome',
      'room-task-thread',
      'room-task-working',
      'room-coordinator',
    ];
    const names = scenes.flatMap((scene) =>
      ['dark', 'light'].flatMap((theme) =>
        ['desktop', 'mobile'].map((width) => `${scene}-${theme}-${width}`),
      ),
    );
    expect(names).toHaveLength(84);
    const declared = Object.keys(GALLERY_SCREEN_ENTRIES).filter((name) =>
      name.startsWith('room-'),
    );
    expect(declared.sort()).toEqual([...names].sort());
    const graph = createUiModuleGraph(process.cwd());
    for (const name of names) {
      const closure = graph.closure(GALLERY_SCREEN_ENTRIES[name] ?? [], {
        followDynamic: true,
      });
      expect(
        [
          'src-ui/src/components/room/RoomConversation.tsx',
          'src-ui/src/components/room/RoomComposer.tsx',
        ].filter((path) => !closure.has(path)),
        name,
      ).toEqual([]);
    }
  });

  it('routes UI source by import closure', () => {
    expect(
      isGalleryUiPath('src-ui/src/views/schedule/automation-page.css'),
    ).toBe(true);
    expect(
      isGalleryUiPath('packages/basis-pane/src/SessionInventory.tsx'),
    ).toBe(true);
    expect(isGalleryUiPath('src-ui/src/__tests__/App.test.tsx')).toBe(false);
    expect(isGalleryUiPath('src-ui/src/lib/queryPersistence.ts')).toBe(false);
    const coverage = galleryCoverage({
      changedPaths: [
        'src-ui/src/views/schedule/automation-page.css',
        'docs/guides/testing.md',
      ],
    });
    expect(coverage?.paths).toEqual([
      {
        path: 'src-ui/src/views/schedule/automation-page.css',
        scope: 'screens',
        screens: expect.arrayContaining(['schedule', 'overlay-add-job-modal']),
      },
    ]);
    expect(coverage?.screens).not.toContain('home');
    expect(
      galleryCoverage({ changedPaths: ['docs/guides/testing.md'] }),
    ).toBeNull();
  });

  it.each(['', "can't", 'two,names', 'two names'])(
    'refuses a screen ID that cannot be passed as one shell argument: %j',
    async (id) => {
      const path = 'src-ui/src/View.tsx';
      vi.resetModules();
      vi.doMock('../../tests/gallery-screen-sources.mjs', () => ({
        GALLERY_SHELL_ENTRIES: [],
        GALLERY_SCREEN_ENTRIES: { [id]: [path] },
      }));
      try {
        const { galleryCoverage } = await import(
          '../lib/gallery-screen-coverage.mjs'
        );
        expect(() =>
          galleryCoverage({
            changedPaths: [path],
            moduleGraph: {
              edges: () => ({ static: [], dynamic: [] }),
              closure: (entries: readonly string[]) => new Set(entries),
            },
          }),
        ).toThrow(/Invalid Gallery screen ID/);
      } finally {
        vi.doUnmock('../../tests/gallery-screen-sources.mjs');
        vi.resetModules();
      }
    },
  );

  it('prints the screen union once and keeps all three expanded commands in the plan', () => {
    const paths = ['src-ui/src/Shared.tsx', 'src-ui/src/Shared.css'];
    const coverage = galleryCoverage({
      changedPaths: [...paths, ...paths],
      moduleGraph: {
        edges: () => ({ static: [], dynamic: [] }),
        closure: (
          _entries: readonly string[],
          { followDynamic }: { followDynamic: boolean },
        ) => new Set(followDynamic ? paths : []),
      },
    });
    const ids = Object.keys(GALLERY_SCREEN_ENTRIES).sort().join(',');
    const lines = formatGalleryCoverage(coverage);
    expect(lines.filter((line) => line.includes(ids))).toEqual([
      `  gallery_screens='${ids}'`,
    ]);
    expect(
      lines.filter((line) => line.startsWith('    Screens:')),
    ).toHaveLength(2);
    const commands = lines
      .filter((line) => line.includes('--screens='))
      .map((line) => line.trim().replace(`"\${gallery_screens:?}"`, ids));
    expect(commands).toEqual([
      `npm run test:e2e:screenshot -- --screens=${ids}`,
      `npm run screenshot:diff -- --screens=${ids}`,
      `node scripts/gallery-ui-findings.mjs --screens=${ids}`,
    ]);
    expect(commands).toEqual(coverage?.commands);
    const detail = formatGalleryCoverage(coverage, { detail: true });
    for (const command of commands) expect(detail).toContain(`  ${command}`);
  });

  it('skips screen closures for shell-only changes and deduplicates shared screen entry lists', () => {
    const base = createUiModuleGraph(process.cwd());
    const closureCalls: Array<{
      entries: readonly string[];
      followDynamic: boolean;
    }> = [];
    const countingGraph = {
      edges: base.edges,
      closure(entries: readonly string[], options: { followDynamic: boolean }) {
        closureCalls.push({ entries, followDynamic: options.followDynamic });
        return base.closure(entries, options);
      },
    };
    const shellOnly = galleryCoverage({
      changedPaths: ['src-ui/src/App.tsx'],
      moduleGraph: countingGraph,
    });
    expect(shellOnly?.screens).toBe('all');
    const lines = formatGalleryCoverage(shellOnly);
    expect(lines).toContain('  npm run test:e2e:screenshot');
    expect(lines.join('\n')).not.toContain('--screens=');
    expect(closureCalls).toHaveLength(1);
    expect(closureCalls[0].followDynamic).toBe(false);

    closureCalls.length = 0;
    const screenOnly = galleryCoverage({
      changedPaths: ['src-ui/src/views/ScheduleView.tsx'],
      moduleGraph: countingGraph,
    });
    expect(screenOnly?.screens).toContain('schedule');
    const uniqueEntryTuples = new Set(
      Object.values(GALLERY_SCREEN_ENTRIES).map((entries) =>
        entries.join('\0'),
      ),
    );
    expect(closureCalls).toHaveLength(1 + uniqueEntryTuples.size);
    expect(uniqueEntryTuples.size).toBeLessThan(
      Object.keys(GALLERY_SCREEN_ENTRIES).length,
    );
  });
});

function gateFor(paths: string[]) {
  const run = spawnSync('node', ['scripts/gate-for.mjs', ...paths], {
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 120_000,
  });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

// Each child runs the Veritas plan and builds the UI module graph: seconds,
// not milliseconds, on a loaded host.
describe('gate:for gallery routing (child process)', {
  timeout: 150_000,
}, () => {
  it('expands per-path IDs and standalone commands with --detail', () => {
    const run = gateFor([
      '--detail',
      'src-ui/src/views/ScheduleView.tsx',
      'src-ui/src/views/home/useHomeViewModel.ts',
    ]);
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain(
      'src-ui/src/views/HomeView.tsx → src-ui/src/views/home/useHomeViewModel.ts',
    );
    expect(run.stdout).not.toContain('→ src-ui/src/views/ScheduleView.tsx');
    expect(run.stdout).toContain('npm run ui:first-paint');
    expect(run.stdout).toContain('Gallery screens covering changed UI source:');
    expect(run.stdout).toMatch(
      /src-ui\/src\/views\/ScheduleView\.tsx\n {4}[^\n]*\bschedule\b/,
    );
    expect(run.stdout).toMatch(
      /npm run test:e2e:screenshot -- --screens=[^\n]*\bschedule\b/,
    );
    expect(run.stdout).toContain(
      'UI PRs attach the before/after PNGs they inspected',
    );
  });

  it('keeps uncovered paths visible beside the shared screen selection', () => {
    const run = gateFor([
      'src-ui/src/views/ScheduleView.tsx',
      'src-ui/src/views/project-page/ProjectConversationsSection.tsx',
    ]);
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain('no gallery screen covers this path, add one');
    expect(run.stdout).toMatch(/gallery_screens='[^']*\bschedule\b/);
    expect(run.stdout).toContain('--detail');
    expect(run.stdout).toContain('UI PRs attach the before/after PNGs');
  });

  it('prints no gallery section for a non-UI path', () => {
    const run = gateFor(['docs/guides/testing.md']);
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).not.toContain('Gallery screens');
    expect(run.stdout).not.toContain('npm run ui:first-paint');
    expect(run.stdout).not.toContain('before/after PNGs');
  });
});
