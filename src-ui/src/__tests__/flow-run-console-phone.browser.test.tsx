import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { getBlockingAccessibilityViolations } from '../../../tests/helpers/accessibility';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

// The Project's Flow console route on a phone and a desktop: the real console
// inside the project detail page, with the run read answered empty or with
// enough runs that a phone has no room for the detail below them.
const fixture = (runId?: string) => `
  import { createRoot } from 'react-dom/client';
  import { NavigationProvider } from './src-ui/src/contexts/NavigationContext';
  import { ProjectFlowConsoleView } from './src-ui/src/views/ProjectFlowConsoleView';
  import './src-ui/src/views/ProjectPage.css';

  window.showConsole = () => createRoot(document.getElementById('root')).render(
    <NavigationProvider>
      <div style={{ display: 'flex', flexDirection: 'column', height: '100dvh' }}>
        <div className="project-page__layout project-detail">
          <ProjectFlowConsoleView projectSlug="billing" runId={${JSON.stringify(runId)}} />
        </div>
      </div>
    </NavigationProvider>
  );
`;

const RUNS = Array.from({ length: 12 }, (_, index) => ({
  run_id: `run-${index}`,
  definition_id: 'small-change',
  status: 'blocked',
  current_step: 'implement',
  updated_at: new Date(Date.UTC(2026, 11, 24, 12 - index)).toISOString(),
}));

const answered = (runs: typeof RUNS): Plugin => ({
  name: 'flow-console-runs',
  setup(build) {
    const modules: Record<string, string> = {
      '@kontourai/station-sdk': `
        export const useFlowRunsQuery = () => ({ data: ${JSON.stringify(runs)}, isLoading: false, error: null });
        export const useFlowDefinitionsQuery = () => ({ data: undefined });
        export const useFlowRunConsoleQuery = () => ({ data: undefined, isLoading: false, error: null });
        export const useTasksQuery = () => ({ data: [], isSuccess: true });
        export const isApiRequestScope = () => false;
      `,
      '../../hooks/useDeveloperFeatures':
        'export const useDeveloperFeatures = () => ({ flow: true });',
    };
    build.onResolve({ filter: /.*/ }, ({ path, importer }) => {
      if (
        /[/\\]flow[/\\]FlowRunConsole\.tsx$/.test(importer) &&
        Object.hasOwn(modules, path)
      )
        return { path, namespace: 'flow-console-reads' };
    });
    build.onLoad(
      { filter: /.*/, namespace: 'flow-console-reads' },
      ({ path }) => ({
        contents: modules[path],
        loader: 'tsx',
      }),
    );
  },
});

async function consoleAt(
  width: number,
  runs: typeof RUNS = [],
  runId?: string,
) {
  const fixture_ = await scrollBrowserFixture(
    fixture(runId),
    [answered(runs)],
    {
      viewport: { width, height: width < 600 ? 844 : 900 },
      hasTouch: width < 600,
    },
  );
  const base = await fixture_.page.addStyleTag({
    content: resolveCssImports(resolve('src-ui/src/index.css')),
  });
  await base.evaluate((style) => document.head.prepend(style));
  // Only now, as in the app: the page opens with its styles in place, and a
  // linked run is brought into view once, on opening.
  await fixture_.page.evaluate('window.showConsole()');
  await fixture_.page
    .getByText(runs.length ? /Small change/ : 'No Flow runs yet.')
    .first()
    .waitFor();
  return fixture_;
}

const boxes = (page: Awaited<ReturnType<typeof consoleAt>>['page']) =>
  page.evaluate(() => {
    const box = (selector: string) => {
      const element = document.querySelector(selector)!;
      const { left, right, top, bottom, width } =
        element.getBoundingClientRect();
      return {
        left,
        right,
        top,
        bottom,
        width,
        overflowX: element.scrollWidth - element.clientWidth,
      };
    };
    return {
      list: box('.flow-run-console__sidebar'),
      detail: box('.flow-run-console__detail'),
    };
  });

test('on a phone the Flow console stacks the empty run list above detail without a keyboard trap', async () => {
  const { browser, page, errors } = await consoleAt(390);
  try {
    for (const theme of ['light', 'dark']) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      const { list, detail } = await boxes(page);
      // Both take the phone's width, one above the other.
      expect(list.width).toBeGreaterThan(300);
      expect(detail.width).toBeGreaterThan(300);
      expect(detail.top).toBeGreaterThanOrEqual(list.bottom - 1);
      expect(list.overflowX).toBeLessThanOrEqual(0);
      expect(detail.overflowX).toBeLessThanOrEqual(0);
      // The Gallery's axe run: no scroll region a keyboard cannot reach.
      const violations = await getBlockingAccessibilityViolations(
        page,
        'flow-run-console-phone',
        '.flow-run-console',
      );
      expect(
        violations.map(({ id, nodes }) => ({
          id,
          targets: nodes.map((node) => node.target.join(' ')),
        })),
      ).toEqual([]);
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);

test('on a desktop the Flow console keeps its run list beside the run detail', async () => {
  const { browser, page, errors } = await consoleAt(1440);
  try {
    const { list, detail } = await boxes(page);
    expect(list.width).toBe(300);
    expect(detail.left).toBeGreaterThanOrEqual(list.right - 1);
    expect(detail.top).toBe(list.top);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);

// "See why" on a stopped run leads here: the run has to be in view, not twelve
// others.
test.each([
  [390, 'below the list'],
  [1440, 'beside the list'],
])(
  'at %i px a linked run is in view, %s',
  async (width) => {
    const { browser, page, errors } = await consoleAt(width, RUNS, 'run-9');
    try {
      const { list, detail } = await boxes(page);
      expect(detail.top).toBeGreaterThanOrEqual(-1);
      expect(detail.top).toBeLessThan(200);
      if (width < 600) expect(list.top).toBeLessThan(-500);
      else expect(list.top).toBe(detail.top);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  60_000,
);
