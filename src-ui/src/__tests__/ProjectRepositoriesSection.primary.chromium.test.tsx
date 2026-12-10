/**
 * @vitest-environment jsdom
 *
 * The project Overview has one primary. "Add repository" is a button-sized
 * control (a button's height and type, not the inherited body size); on the
 * Overview (`onManageSources`) it is secondary, beside "New Task", and on the
 * Sources page it stays the page's one primary. The real
 * `ProjectRepositoriesSection` is rendered in jsdom and measured in Chromium
 * with the shipped stylesheets, next to a real `Button`.
 */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { render } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';

vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({ host: 'test', apiBase: '' }),
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
vi.mock('../hooks/useActiveStationName', () => ({
  useActiveStationName: () => 'This computer',
  useCachedStationStatus: () => undefined,
}));
// The section's other children are not what this measures.
vi.mock('../views/learning-review/LearningReviewPanel', () => ({
  LearningReviewPanel: () => null,
}));
vi.mock('../views/project-settings/ProjectKnowledgeSources', () => ({
  ProjectKnowledgeSources: () => null,
}));
vi.mock('../views/project-settings/ProjectOperatorSetup', () => ({
  ProjectOperatorSetup: () => null,
}));
vi.mock('../views/project-settings/ProjectRepositoryAttachment', () => ({
  ProjectRepositoryAttachment: () => null,
}));
vi.mock('../views/project-settings/ProjectRepositorySources', () => ({
  ProjectRepositorySources: () => null,
}));
vi.mock('../views/project-settings/ProjectS3Sources', () => ({
  ProjectS3Sources: () => null,
}));
vi.mock('../views/project-settings/ProjectWorkingConfiguration', () => ({
  ProjectWorkingConfiguration: () => null,
}));
vi.mock('../views/project-settings/ProjectWorkspaceSelection', () => ({
  ProjectWorkspaceSelection: () => null,
}));
vi.mock('../views/project-settings/ResourcesSection', () => ({
  ResourcesSection: () => null,
}));

import { Button } from '../components/Button';
import { ProjectRepositoriesSection } from '../views/project-settings/ProjectSourcesSection';

const REPO_ROOT = resolve(import.meta.dirname, '../../../');
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);
if (chromiumRequired() && !chromiumAvailable)
  throw new Error('Chromium is required for this run and is not installed');

const CSS = [
  '../index.css',
  '../views/project-settings/ProjectSourcesSection.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');

function markup(onManageSources: boolean): string {
  const { container, unmount } = render(
    <>
      <ProjectRepositoriesSection
        slug="demo"
        projectId="p1"
        onManageSources={onManageSources ? () => {} : undefined}
      />
      <Button variant="primary">Reference</Button>
    </>,
  );
  const html = container.innerHTML;
  unmount();
  return html;
}

describe.skipIf(!chromiumAvailable)(
  'the Add repository summary in a real engine',
  () => {
    test.each(['light', 'dark'] as const)(
      'is a button-sized control, secondary on the Overview and the one primary on Sources (%s)',
      async (theme) => {
        assertNoImportsSurvive(CSS);
        const overview = markup(true);
        const sources = markup(false);
        const browser = await chromium.launch();
        try {
          const page = await (
            await browser.newContext({ viewport: { width: 900, height: 600 } })
          ).newPage();
          const measure = async (html: string) => {
            await page.setContent(
              `<!doctype html><html data-theme="${theme}"><head><style>${CSS}</style></head><body><span id="accent" style="background: var(--st-accent)">a</span>${html}</body></html>`,
            );
            return page.evaluate(() => {
              const summary = document.querySelector(
                '.project-sources__repo-add > summary',
              ) as HTMLElement;
              const reference = document.querySelector(
                'button.button--primary',
              ) as HTMLElement;
              const s = getComputedStyle(summary);
              const b = getComputedStyle(reference);
              return {
                label: summary.textContent?.trim(),
                background: s.backgroundColor,
                accent: getComputedStyle(
                  document.querySelector('#accent') as Element,
                ).backgroundColor,
                fontSize: s.fontSize,
                fontWeight: s.fontWeight,
                fontFamily: s.fontFamily,
                buttonFontSize: b.fontSize,
                buttonFontWeight: b.fontWeight,
                buttonFontFamily: b.fontFamily,
                height: summary.getBoundingClientRect().height,
                controlHeight: Number.parseFloat(
                  getComputedStyle(document.documentElement).getPropertyValue(
                    '--st-control-h',
                  ),
                ),
              };
            });
          };
          const onOverview = await measure(overview);
          const onSources = await measure(sources);
          // The words differ by page; the control does not.
          expect(onOverview.label).toBe('Add repository');
          expect(onSources.label).toBe('Add a repository');
          for (const m of [onOverview, onSources]) {
            expect(m.fontSize).toBe(m.buttonFontSize);
            expect(m.fontWeight).toBe(m.buttonFontWeight);
            expect(m.fontFamily).toBe(m.buttonFontFamily);
            expect(m.height).toBeGreaterThanOrEqual(m.controlHeight);
          }
          // One fill: none on the Overview, the accent on Sources.
          expect(onOverview.background).not.toBe(onOverview.accent);
          expect(onSources.background).toBe(onSources.accent);
        } finally {
          await browser.close();
        }
      },
      60_000,
    );
  },
);

describe.skipIf(!chromiumAvailable)(
  'Manage sources under a custom accent in a real engine',
  () => {
    test.each(['light', 'dark'] as const)(
      'follows the device accent at rest and on hover, like Add repository (%s)',
      async (theme) => {
        const html = markup(true);
        const browser = await chromium.launch();
        try {
          const page = await (
            await browser.newContext({ viewport: { width: 900, height: 600 } })
          ).newPage();
          // What `applyAccentColor` writes for a custom accent.
          await page.setContent(
            `<!doctype html><html data-theme="${theme}" style="--st-accent:#ff4fa3;--st-on-accent:#000000"><head><style>${CSS}</style></head><body>${html}</body></html>`,
          );
          const link = page.getByRole('button', { name: 'Manage sources' });
          const color = () =>
            link.evaluate((element) => getComputedStyle(element).color);
          const pink = 'rgb(255, 79, 163)';
          expect(await color(), 'at rest').toBe(pink);
          await link.hover();
          expect(await color(), 'on hover').toBe(pink);
        } finally {
          await browser.close();
        }
      },
      60_000,
    );
  },
);
