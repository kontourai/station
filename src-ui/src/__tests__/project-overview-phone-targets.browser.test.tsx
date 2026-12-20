import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  HIT_TARGET_AUDIT,
  type HitTargetAudit,
} from '../../../tests/helpers/hit-target-audit';
import { scrollBrowserFixture } from './scroll-browser-fixture';

// The Gallery's phone audit (`HIT_TARGET_AUDIT`, 44px under 600px wide) over
// the real Project Overview: its chat rows and its Views card. The reads and
// the composer are stubbed; the rows, the card and their styles are real.
const overview = `
  import { createRoot } from 'react-dom/client';
  import { NavigationProvider } from './src-ui/src/contexts/NavigationContext';
  import { ProjectOverviewSection } from './src-ui/src/views/project-page/ProjectOverviewSection';

  const project = {
    id: 'p-billing', slug: 'billing', name: 'Billing platform',
    workingDirectory: '/work/billing', createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
  const layouts = [{ slug: 'tasks', name: 'Tasks', type: 'tasks', plugin: null }];
  createRoot(document.getElementById('root')).render(
    <NavigationProvider>
      <ProjectOverviewSection project={project} layouts={layouts} />
    </NavigationProvider>
  );
`;

const chat = (threadId: string, displayTitle: string) => ({
  threadId,
  displayTitle,
  projectSlug: 'billing',
  provider: 'claude',
  status: 'ready',
  controlMode: 'station-owned',
  answerability: { answerable: true },
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
});

const overviewReads: Plugin = {
  name: 'project-overview-reads',
  setup(build) {
    const modules: Record<string, string> = {
      '@kontourai/station-sdk': `
        export const useTasksQuery = () => ({ data: [], isSuccess: true });
        export const useOrchestrationSessionsQuery = () => ({
          data: ${JSON.stringify([
            chat('t-invoice', 'Invoice numbering'),
            chat('t-onboarding', 'Onboarding copy'),
          ])},
          isSuccess: true,
        });
      `,
      '../../contexts/AgentsContext': 'export const useAgents = () => [];',
      '../../contexts/useShowSurface':
        'export const useShowSurface = () => () => undefined;',
      './useTaskBoardModel': `export const useTaskBoardModel = () => ({
        status: 'ready', derivations: new Map(), presentations: new Map(),
      });`,
      './ProjectOverviewComposer': `export const ProjectOverviewComposer = ({ renderLayout }) =>
        renderLayout(null, undefined);`,
      './ProjectFolderCard': 'export const ProjectFolderCard = () => null;',
      './ProjectDefaultsCard': 'export const ProjectDefaultsCard = () => null;',
      './ProjectFrame': 'export const useAddProjectView = () => undefined;',
    };
    build.onResolve({ filter: /.*/ }, ({ path, importer }) => {
      if (
        /[/\\]project-page[/\\]Project(OverviewSection|ViewsCard)\.tsx$/.test(
          importer,
        ) &&
        Object.hasOwn(modules, path)
      )
        return { path, namespace: 'overview-reads' };
    });
    build.onLoad({ filter: /.*/, namespace: 'overview-reads' }, ({ path }) => ({
      contents: modules[path],
      loader: 'tsx',
    }));
  },
};

// The route's back link: an InlineLink as the direct child of the project
// detail page, styled by ProjectPage.css (WorkspaceProjectRoute's markup).
const backLink = `
  import { createRoot } from 'react-dom/client';
  import { InlineLink } from './src-ui/src/components/InlineLink';
  import { NavigationProvider } from './src-ui/src/contexts/NavigationContext';
  import './src-ui/src/views/ProjectPage.css';

  createRoot(document.getElementById('root')).render(
    <NavigationProvider>
      <div className="project-page__layout project-detail">
        <InlineLink to="/projects/billing">‹ Overview</InlineLink>
        <p>Flow runs</p>
      </div>
    </NavigationProvider>
  );
`;

async function phoneAudit(contents: string, plugins: Plugin[] = []) {
  const fixture = await scrollBrowserFixture(contents, plugins, {
    hasTouch: true,
    isMobile: true,
  });
  const base = await fixture.page.addStyleTag({
    content: resolveCssImports(resolve('src-ui/src/index.css')),
  });
  await base.evaluate((style) => document.head.prepend(style));
  return fixture;
}

test('a phone Overview gives each chat row and each view link a 44px target', async () => {
  const { browser, page, errors } = await phoneAudit(overview, [overviewReads]);
  try {
    await page.getByRole('button', { name: 'Invoice numbering' }).waitFor();
    for (const theme of ['light', 'dark']) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      const audit = (await page.evaluate(HIT_TARGET_AUDIT)) as HitTargetAudit;
      // The rows and the link are measured, not skipped.
      expect(audit.count).toBeGreaterThanOrEqual(3);
      expect(audit.smallTargets).toEqual([]);
      expect(audit.overlaps).toEqual([]);
    }
    // The views link still opens its view in place.
    await page.getByRole('link', { name: 'Tasks', exact: true }).tap();
    await page.waitForURL((url) => url.pathname.endsWith('/layouts/tasks'), {
      timeout: 3000,
    });
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);

test('a phone project detail page gives its back link a 44px target', async () => {
  const { browser, page, errors } = await phoneAudit(backLink);
  try {
    const link = page.getByRole('link', { name: '‹ Overview' });
    await link.waitFor();
    const audit = (await page.evaluate(HIT_TARGET_AUDIT)) as HitTargetAudit;
    expect(audit.count).toBe(1);
    expect(audit.smallTargets).toEqual([]);
    // The link keeps its own width at the start of the page, not the row's.
    const { width } = (await link.boundingBox())!;
    expect(width).toBeLessThan(200);
    await link.tap();
    await page.waitForURL((url) => url.pathname === '/projects/billing', {
      timeout: 3000,
    });
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);
