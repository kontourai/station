/**
 * @vitest-environment jsdom
 *
 * The quiet sidebar's New chat row shows its words and the dock shortcut
 * (`New chat  Ctrl+T`), so its accessible name must carry both: WCAG 2.5.3 Label
 * in Name, which axe judges as `label-content-name-mismatch`. The Gallery found
 * 158 of these on the row, since a bare `aria-label="New chat"` leaves the
 * visible shortcut out of the name.
 *
 * jsdom draws nothing, and axe reads what is on screen, so this renders the
 * real part, puts its markup into Chromium with the cascade-resolved
 * stylesheets, and runs axe-core's own rule on the row, expanded and as the
 * rail's icon-only row.
 */

import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';

vi.mock('../contexts/NavigationContext', () => ({
  useNavigationActions: () => ({ setDockState: () => {} }),
}));

import QuietSidebarPart from '../components/project-sidebar/QuietSidebar';
import { KeyboardShortcutsProvider } from '../contexts/KeyboardShortcutsContext';
import { useKeyboardShortcut } from '../hooks/useKeyboardShortcut';

const REPO_ROOT = resolve(import.meta.dirname, '../../../');
const AXE_PATH = resolve(REPO_ROOT, 'node_modules/axe-core/axe.min.js');
const css = [
  '../index.css',
  '../components/project-sidebar/ProjectSidebar.css',
  '../components/project-sidebar/QuietSidebar.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');
assertNoImportsSurvive(css);

/** Registers the dock's New chat shortcut the way the dock does. */
function DockShortcut() {
  useKeyboardShortcut('dock.newChat', 't', ['cmd'], 'New chat', () => {});
  return null;
}

/** The New chat row as the sidebar renders it, on the rail or expanded. */
async function newChatMarkup(collapsed: boolean): Promise<string> {
  const queryClient = new QueryClient();
  const { container, unmount } = render(
    <QueryClientProvider client={queryClient}>
      <KeyboardShortcutsProvider>
        <DockShortcut />
        <QuietSidebarPart
          part="new-chat"
          collapsed={collapsed}
          isMobile={false}
          navigate={() => {}}
          activePath="/"
        />
      </KeyboardShortcutsProvider>
    </QueryClientProvider>,
  );
  const row = await screen.findByRole('button', { name: /^New chat/ });
  if (!collapsed)
    await waitFor(() =>
      expect(row.querySelector('.sidebar__quiet-hint')?.textContent).toMatch(
        /T$/,
      ),
    );
  const html = container.innerHTML;
  unmount();
  return html;
}

const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);

describe.skipIf(!chromiumAvailable)(
  'the New chat row, named in a real engine',
  () => {
    let browser: Awaited<ReturnType<typeof chromium.launch>>;
    beforeAll(async () => {
      browser = await chromium.launch();
    });
    afterAll(async () => {
      await browser?.close();
    });
    afterEach(cleanup);

    test.each([
      { collapsed: false, shows: true },
      { collapsed: true, shows: false },
    ])(
      'its name contains everything it shows (rail=$collapsed)',
      async ({ collapsed, shows }) => {
        const markup = await newChatMarkup(collapsed);
        const context = await browser.newContext({
          viewport: { width: 1440, height: 900 },
        });
        try {
          const page = await context.newPage();
          await page.setContent(
            `<style>${css}</style><nav class="sidebar ${
              collapsed ? 'sidebar--collapsed' : 'sidebar--expanded'
            }"><div class="sidebar__body">${markup}</div></nav>`,
          );
          const row = page.locator('.sidebar__quiet-new-chat');
          // The anti-inert guard: the shortcut hint is drawn on the expanded
          // row, so the rule below has a visible shortcut to match.
          expect(await row.locator('.sidebar__quiet-hint').count()).toBe(
            shows ? 1 : 0,
          );
          await page.addScriptTag({ path: AXE_PATH });
          const result = await page.evaluate(async () => {
            const axe = (
              window as unknown as {
                axe: {
                  run(
                    context: unknown,
                    options: unknown,
                  ): Promise<{
                    violations: { id: string; nodes: { target: string[] }[] }[];
                    passes: { id: string }[];
                  }>;
                };
              }
            ).axe;
            const run = await axe.run(
              { include: [['.sidebar__quiet-new-chat']] },
              {
                runOnly: {
                  type: 'rule',
                  values: ['label-content-name-mismatch', 'button-name'],
                },
              },
            );
            return {
              violations: run.violations.map(
                (violation) =>
                  `${violation.id}:${violation.nodes
                    .map((node) => node.target.join(' '))
                    .join(',')}`,
              ),
              passed: run.passes.map((pass) => pass.id),
            };
          });
          expect(result.violations).toEqual([]);
          // The rule judged a name against visible words: it did not skip.
          expect(result.passed).toContain('button-name');
          if (shows) {
            const name = await row.getAttribute('aria-label');
            expect(name).toMatch(/^New chat .*T$/);
            expect(result.passed).toContain('label-content-name-mismatch');
          }
        } finally {
          await context.close();
        }
      },
      120_000,
    );
  },
);
