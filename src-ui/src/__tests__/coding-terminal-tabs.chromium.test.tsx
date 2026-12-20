/**
 * @vitest-environment jsdom
 *
 * #3047, the terminal strip in a real engine: an inactive tab is its icon
 * (its name is its tip and its accessible name) and the active one shows its
 * label; one terminal draws no strip, only a header naming it with its own
 * controls (Rename among them), shown at rest. Rendered by the component (jsdom), laid out by Chromium with the
 * cascade-resolved stylesheets at phone and desktop widths in both themes.
 */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { cleanup, render } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';

vi.mock('../components/acp-connections/ACPChatPanel', () => ({
  ACPChatPanel: () => <div>Agent chat</div>,
}));
vi.mock('../components/coding-layout/TerminalPanel', () => ({
  TerminalPanel: () => <div>Terminal output</div>,
}));

import { CodingTerminalPanel } from '../components/coding-layout/CodingTerminalPanel';

const REPO_ROOT = resolve(import.meta.dirname, '../../../');
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);
// A run that requires a browser must fail without one, never skip to green.
if (chromiumRequired() && !chromiumAvailable)
  throw new Error('Chromium is required for this run and is not installed');

const CSS = [
  '../index.css',
  '../components/StatusChip.css',
  '../components/coding-layout/CodingLayout.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');

type Tabs = ComponentProps<typeof CodingTerminalPanel>['tabs'];

function markup(tabs: Tabs): string {
  const { container } = render(
    <CodingTerminalPanel
      presentation="pane"
      terminalOpen
      tabs={tabs}
      activeTabId={tabs[0]!.id}
      editingTabId={null}
      onSelectTab={vi.fn()}
      onStartRename={vi.fn()}
      onFinishRename={vi.fn()}
      onCancelRename={vi.fn()}
      onCloseTab={vi.fn()}
      onToggleTabMode={vi.fn()}
      canTogglePTY={() => false}
      onOpenNewTerminal={vi.fn()}
      projectSlug="demo"
      workingDir="/workspace"
    />,
  );
  const html = container.innerHTML;
  cleanup();
  return html;
}

const TWO: Tabs = [
  { id: 'one', type: 'shell', label: 'Shell 1' },
  { id: 'two', type: 'shell', label: 'Shell 2' },
];
const ONE: Tabs = [
  { id: 'lint', type: 'script', label: 'lint', status: 'exited', exitCode: 0 },
];

describe.skipIf(!chromiumAvailable)('the terminal strip, measured', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  beforeAll(async () => {
    assertNoImportsSurvive(CSS);
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  for (const theme of ['light', 'dark'] as const) {
    for (const width of [390, 1440]) {
      test(`inactive tabs are icons, the active shows its label, and one terminal draws no strip (${theme}, ${width}px)`, async () => {
        const page = await browser.newPage({
          viewport: { width, height: 700 },
        });
        try {
          await page.setContent(
            `<!doctype html><html data-theme="${theme}"><head><style>${CSS}</style></head><body>
            <div id="two">${markup(TWO)}</div><div id="one">${markup(ONE)}</div></body></html>`,
          );
          const m = await page.evaluate(() => {
            const tab = (name: string) =>
              document.querySelector<HTMLElement>(
                `#two [role="tab"][aria-label="${name}"]`,
              )!;
            const label = (element: HTMLElement) =>
              element.querySelector<HTMLElement>(
                '.coding-layout__terminal-tab-label',
              )!;
            const single = document.querySelector<HTMLElement>(
              '#one .coding-layout__terminal-single',
            )!;
            const close = single.querySelector<HTMLElement>(
              '.coding-layout__terminal-tab-close',
            )!;
            const closeBox = close.getBoundingClientRect();
            const name = single.querySelector<HTMLElement>(
              '.coding-layout__terminal-single-name',
            )!;
            const rename = single.querySelector<HTMLElement>(
              '[aria-label="Rename lint"]',
            )!;
            const renameBox = rename.getBoundingClientRect();
            return {
              activeLabel: label(tab('Shell 1')).getBoundingClientRect().width,
              inactiveLabel: getComputedStyle(label(tab('Shell 2'))).display,
              inactiveTip: tab('Shell 2').getAttribute('title'),
              inactiveWidth: tab('Shell 2').getBoundingClientRect().width,
              activeWidth: tab('Shell 1').getBoundingClientRect().width,
              singleTabs: document.querySelectorAll(
                '#one [role="tab"], #one [role="tablist"]',
              ).length,
              singleStatus: single.textContent,
              closeShown: Number(getComputedStyle(close).opacity) > 0,
              name: name.textContent,
              nameWidth: name.getBoundingClientRect().width,
              renameOnScreen:
                renameBox.width > 0 && renameBox.right <= window.innerWidth,
              closeOnScreen:
                closeBox.width > 0 && closeBox.right <= window.innerWidth,
            };
          });
          expect(m.activeLabel).toBeGreaterThan(0);
          expect(m.inactiveLabel).toBe('none');
          expect(m.inactiveTip).toBe('Shell 2');
          expect(m.inactiveWidth).toBeLessThan(m.activeWidth);
          expect(m.singleTabs).toBe(0);
          expect(m.singleStatus).toContain('Exit 0');
          expect(m.closeShown).toBe(true);
          // The header names the one terminal, and offers its Rename.
          expect(m.name).toBe('lint');
          expect(m.nameWidth).toBeGreaterThan(0);
          expect(m.renameOnScreen).toBe(true);
          expect(m.closeOnScreen).toBe(true);
        } finally {
          await page.close();
        }
      }, 60_000);
    }
  }
});
