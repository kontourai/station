// @vitest-environment jsdom

/**
 * A child-work row's button shows its title, what ran it, what it is doing and
 * its status and time, so its accessible name has to carry every one of those
 * words (WCAG 2.5.3 Label in Name, axe `label-content-name-mismatch`). A name
 * that stopped at `Open <title>` was the Gallery's finding on the Agents list.
 *
 * jsdom draws nothing and axe reads what is on screen, so this renders the real
 * rows, puts their markup into Chromium with the cascade-resolved stylesheets,
 * and runs axe-core's own rules on every row button.
 */

import { resolve } from 'node:path';
import type { ChildWorkItem } from '@kontourai/station-contracts/child-work';
import { chromium } from '@playwright/test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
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
} from '../../../../../tests/helpers/css-cascade-fixture';

vi.mock('@kontourai/station-sdk', () => ({
  useOrchestrationSessionActivityQuery: () => ({ data: undefined }),
  useOrchestrationSessionQuery: () => ({ data: undefined }),
  useInterruptDelegatedTaskMutation: () => ({
    mutate: () => {},
    mutateAsync: async () => {},
    isPending: false,
    isSuccess: false,
    isError: false,
  }),
  useStopProviderTaskMutation: () => ({
    mutate: () => {},
    mutateAsync: async () => {},
    isPending: false,
    isSuccess: false,
    isError: false,
    data: undefined,
  }),
  useChildWorkTranscriptQuery: () => ({ data: undefined }),
  StationHttpError: class extends Error {},
}));

import { ChildWorkRow } from '../ChildWorkRow';
import type { ChildWorkRowModel } from '../childWorkSelectors';

const REPO_ROOT = resolve(import.meta.dirname, '../../../../../');
const AXE_PATH = resolve(REPO_ROOT, 'node_modules/axe-core/axe.min.js');
const css = [
  '../../../index.css',
  '../ChildWorkRow.css',
  '../../../components/chat-dock/BackgroundTasksSheet.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');
assertNoImportsSurvive(css);

function model(
  title: string,
  item: Partial<ChildWorkItem>,
  extra: Partial<ChildWorkRowModel> = {},
): ChildWorkRowModel {
  return {
    key: title,
    title,
    provenance: { kind: 'none' },
    level: 0,
    ...extra,
    item: {
      producer: 'station-delegate',
      reporterThreadId: 'parent',
      childId: title,
      status: 'running',
      ...item,
    } as ChildWorkItem,
  };
}

/** The rows the Agents list shows: running and finished, one a command. */
const ROWS: ChildWorkRowModel[] = [
  model('Slice 1.7 Found on Home (implement)', {
    startedAt: new Date(100_000 - 4_620_000).toISOString(),
    latestTool: 'Bash',
  } as Partial<ChildWorkItem>),
  model('Design review of 1.3', {
    producer: 'engine-subagent',
    startedAt: new Date(100_000 - 1_740_000).toISOString(),
  }),
  model('Slice 1.2 Inbox rows (review)', {
    status: 'completed',
    usage: { totalTokens: 184_220 },
    startedAt: new Date(100_000 - 2_040_000).toISOString(),
  } as Partial<ChildWorkItem>),
  model('Run the focused suite', {
    producer: 'engine-subagent',
    kind: 'command',
    status: 'completed',
  } as Partial<ChildWorkItem>),
];

function rowsMarkup(): string {
  const { container, unmount } = render(
    <QueryClientProvider client={new QueryClient()}>
      <ul className="background-tasks-sheet__list">
        {ROWS.map((row) => (
          <ChildWorkRow
            key={row.key}
            row={row}
            now={100_000}
            showProvenance={false}
            onOpenSession={() => {}}
          />
        ))}
      </ul>
    </QueryClientProvider>,
  );
  expect(screen.getAllByRole('button').length).toBeGreaterThanOrEqual(
    ROWS.length,
  );
  const html = container.innerHTML;
  unmount();
  return html;
}

const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);

describe.skipIf(!chromiumAvailable)(
  'the child-work rows, named in a real engine',
  () => {
    let browser: Awaited<ReturnType<typeof chromium.launch>>;
    beforeAll(async () => {
      browser = await chromium.launch();
    });
    afterAll(async () => {
      await browser?.close();
    });
    afterEach(cleanup);

    test.each([{ width: 1440 }, { width: 390 }])(
      'every row button is named by the words it shows ($width)',
      async ({ width }) => {
        const markup = rowsMarkup();
        const context = await browser.newContext({
          viewport: { width, height: 900 },
        });
        try {
          const page = await context.newPage();
          await page.setContent(`<style>${css}</style>${markup}`);
          // The anti-inert guard: every row rendered its button.
          expect(await page.locator('.child-work-row__main').count()).toBe(
            ROWS.length,
          );
          await page.addScriptTag({ path: AXE_PATH });
          const violations = await page.evaluate(async () => {
            const axe = (
              window as unknown as {
                axe: {
                  run(
                    context: unknown,
                    options: unknown,
                  ): Promise<{
                    violations: { id: string; nodes: { target: string[] }[] }[];
                  }>;
                };
              }
            ).axe;
            const run = await axe.run(
              { include: [['.child-work-row__main']] },
              {
                runOnly: {
                  type: 'rule',
                  values: ['label-content-name-mismatch', 'button-name'],
                },
              },
            );
            return run.violations.flatMap((violation) =>
              violation.nodes.map(
                (node) => `${violation.id}:${node.target.join(' ')}`,
              ),
            );
          });
          expect(violations).toEqual([]);
          // Axe judges only a name an `aria-label` overrides, so hold the name
          // itself too: no override, and the engine's own computation reads the
          // verb, the title and the status in one name.
          expect(
            await page.locator('.child-work-row__main[aria-label]').count(),
          ).toBe(0);
          expect(
            await page
              .getByRole('button', {
                name: /^Open Slice 1\.7 Found on Home \(implement\) Working$/,
              })
              .count(),
          ).toBe(1);
        } finally {
          await context.close();
        }
      },
      120_000,
    );
  },
);
