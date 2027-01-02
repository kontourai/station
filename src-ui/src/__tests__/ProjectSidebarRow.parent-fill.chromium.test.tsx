/**
 * @vitest-environment jsdom
 *
 * The expanded sidebar fills the current destination under its Project. The
 * collapsed sidebar fills the Project icon while any of its destinations is
 * current. Render the actual row in jsdom and measure it in Chromium.
 */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { act, render } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import type { ProjectMetadata } from '../contexts/ProjectsContext';

const { route } = vi.hoisted(() => ({ route: { pathname: '/' } }));

vi.mock('@kontourai/station-sdk', () => ({
  useProjectLayoutsQuery: () => ({
    data: [{ id: 'l1', slug: 'code', name: 'Code', type: 'tasks' }],
  }),
  useBoardAvailabilityQuery: () => ({ data: { hasBuilderRun: false } }),
}));
vi.mock('../contexts/NavigationContext', () => {
  const navigation = () => ({
    navigate: vi.fn(),
    setProject: vi.fn(),
    setLayout: vi.fn(),
    pathname: route.pathname,
  });
  return {
    useNavigation: (
      selector?: (state: ReturnType<typeof navigation>) => unknown,
    ) => (selector ? selector(navigation()) : navigation()),
    useNavigationActions: navigation,
  };
});

import { ProjectSidebarRow } from '../components/project-sidebar/ProjectSidebarRow';

const REPO_ROOT = resolve(import.meta.dirname, '../../../');
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);
if (chromiumRequired() && !chromiumAvailable)
  throw new Error('Chromium is required for this run and is not installed');

const CSS = ['../index.css', '../components/project-sidebar/ProjectSidebar.css']
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');

const project: ProjectMetadata = {
  id: 'proj-1',
  slug: 'demo',
  name: 'Demo Project',
  hasWorkingDirectory: true,
  layoutCount: 1,
  hasKnowledge: false,
};

async function rowMarkup(options: {
  collapsed: boolean;
  activeLayout: string | null;
}): Promise<string> {
  route.pathname = options.activeLayout
    ? `/projects/demo/layouts/${options.activeLayout}`
    : '/projects/demo';
  const { container, unmount } = render(
    <div className={`sidebar${options.collapsed ? ' sidebar--collapsed' : ''}`}>
      <ProjectSidebarRow
        project={project}
        isActive
        activeLayout={options.activeLayout}
        collapsed={options.collapsed}
      />
    </div>,
  );
  await act(async () => vi.dynamicImportSettled());
  const html = container.innerHTML;
  unmount();
  return html;
}

describe.skipIf(!chromiumAvailable)(
  'the current Project destination in a real engine',
  () => {
    beforeEach(() => {
      route.pathname = '/';
    });

    test.each([
      ['expanded', false],
      ['collapsed', true],
    ] as const)(
      'fills the visible current destination on Overview and a child view (%s rail)',
      async (_name, collapsed) => {
        assertNoImportsSurvive(CSS);
        const child = await rowMarkup({ collapsed, activeLayout: 'code' });
        const own = await rowMarkup({ collapsed, activeLayout: null });
        const browser = await chromium.launch();
        try {
          const page = await (
            await browser.newContext({ viewport: { width: 800, height: 600 } })
          ).newPage();
          const measure = async (html: string) => {
            await page.setContent(
              `<!doctype html><html data-theme="light"><head><style>${CSS}</style></head><body><span id="faint" style="color: var(--st-text-faint)">f</span><div id="h">${html}</div></body></html>`,
            );
            return page.evaluate(() => {
              const button = document.querySelector(
                '.sidebar__project-btn',
              ) as HTMLElement;
              const disclosure = document.querySelector(
                '.sidebar__project-disclosure',
              ) as HTMLElement | null;
              const icon = disclosure?.querySelector('svg');
              const current = [
                ...document.querySelectorAll('[aria-current="page"]'),
              ];
              return {
                current: current.map((row) =>
                  row === button ? 'Project' : row.textContent?.trim(),
                ),
                // The wide panel fills the row, the narrow one its button.
                background: getComputedStyle(
                  (button.closest('.sidebar--collapsed')
                    ? button
                    : button.parentElement) as Element,
                ).backgroundColor,
                disclosureText: disclosure?.textContent?.trim() ?? null,
                iconWidth: icon?.getBoundingClientRect().width ?? null,
                iconColour: icon ? getComputedStyle(icon).color : null,
                faint: getComputedStyle(
                  document.querySelector('#faint') as Element,
                ).color,
                // The icon sits on the row's centre line.
                iconCentre: icon
                  ? icon.getBoundingClientRect().top +
                    icon.getBoundingClientRect().height / 2
                  : null,
                rowCentre:
                  button.getBoundingClientRect().top +
                  button.getBoundingClientRect().height / 2,
              };
            });
          };
          const nested = await measure(child);
          const self = await measure(own);
          expect(nested.current).toEqual([collapsed ? 'Project' : 'Code']);
          expect(self.current).toEqual([collapsed ? 'Project' : 'Overview']);
          expect(nested.background).toBe(self.background);
          if (collapsed) {
            expect(self.background).not.toBe('rgba(0, 0, 0, 0)');
          } else {
            expect(self.background).toBe('rgba(0, 0, 0, 0)');
          }
          // The expanded rail's disclosure is an icon, not a text character:
          // 14px, the faint ink, centred on the row.
          if (!collapsed) {
            expect(nested.disclosureText).toBe('');
            expect(nested.iconWidth).toBe(14);
            expect(nested.iconColour).toBe(nested.faint);
            expect(
              Math.abs((nested.iconCentre ?? 0) - nested.rowCentre),
            ).toBeLessThanOrEqual(2);
          }
        } finally {
          await browser.close();
        }
      },
      60_000,
    );
  },
);
