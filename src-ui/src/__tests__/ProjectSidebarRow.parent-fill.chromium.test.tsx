/**
 * @vitest-environment jsdom
 *
 * A project row is filled only when it is itself the current page. While one of
 * its views is current (a real child selection), the parent is not filled, in
 * the expanded rail and in the collapsed one. The real `ProjectSidebarRow`
 * markup is rendered in jsdom and measured in Chromium with the shipped
 * stylesheets.
 */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { render } from '@testing-library/react';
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
    data: [{ id: 'l1', slug: 'code', name: 'Code', type: 'code' }],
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

function rowMarkup(options: {
  collapsed: boolean;
  activeLayout: string | null;
}): string {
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
  const html = container.innerHTML;
  unmount();
  return html;
}

describe.skipIf(!chromiumAvailable)(
  'the parent project row in a real engine',
  () => {
    beforeEach(() => {
      route.pathname = '/';
    });

    test.each([
      ['expanded', false],
      ['collapsed', true],
    ] as const)(
      'while a child view is current the parent is not filled, and on its own page it is (%s rail)',
      async (_name, collapsed) => {
        assertNoImportsSurvive(CSS);
        const child = rowMarkup({ collapsed, activeLayout: 'code' });
        const own = rowMarkup({ collapsed, activeLayout: null });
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
              return {
                current: button.getAttribute('aria-current'),
                background: getComputedStyle(button).backgroundColor,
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
          // A real child selection: the row is not the current page and is not filled.
          expect(nested.current).toBeNull();
          expect(nested.background).toBe('rgba(0, 0, 0, 0)');
          // Its own page: current, and filled.
          expect(self.current).toBe('page');
          expect(self.background).not.toBe('rgba(0, 0, 0, 0)');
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
