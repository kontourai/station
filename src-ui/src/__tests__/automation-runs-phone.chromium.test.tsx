/**
 * @vitest-environment jsdom
 *
 * The Automation page's Runs card in a real engine, at phone and desktop
 * widths in both themes. The card is rendered by its own component from run
 * records (jsdom), then laid out by Chromium with the cascade-resolved
 * stylesheets, because jsdom resolves no media or container queries.
 *
 * #5776: a run that opens its chat is a link row. On a phone the whole row is
 *   the link, with a trailing chevron and no separate link text; on a desktop
 *   the link reads as its words.
 */
import { resolve } from 'node:path';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { chromium, type Page } from '@playwright/test';
import { cleanup, render } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';

const state = vi.hoisted(() => ({
  runs: [] as Array<Record<string, unknown>>,
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn(), updateParams: vi.fn() }),
  useNavigationOptional: () => ({ navigate: vi.fn() }),
}));
vi.mock('../hooks/useScheduler', () => ({
  useRunsQuery: () => ({
    data: state.runs,
    isPending: false,
    isError: false,
    error: null,
    errorUpdatedAt: 0,
    dataUpdatedAt: 0,
    fetchStatus: 'idle',
    isFetchedAfterMount: true,
    refetch: vi.fn(),
  }),
  useSchedulerJobs: () => ({ data: [] }),
  useRestartJobMonitor: () => ({ mutate: vi.fn(), isPending: false }),
  useResolveIndeterminateJobMonitor: () => ({
    mutate: vi.fn(),
    isPending: false,
  }),
  useFetchRunOutputRef: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

import { AutomationRunsSection } from '../views/schedule/AutomationRunsSection';
import { automationRuns } from '../views/schedule/automationRuns';

const REPO_ROOT = resolve(import.meta.dirname, '../../../');
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);
// A run that requires a browser must fail without one, never skip to green.
if (chromiumRequired() && !chromiumAvailable)
  throw new Error('Chromium is required for this run and is not installed');

const CSS = [
  '../index.css',
  '../views/page-layout.css',
  '../components/StatusChip.css',
  '../components/scheduler/JobDetail.css',
  '../views/schedule/automation-page.css',
  '../views/schedule/automations-list.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');

const TARGET = { kind: 'dedicated', agent: 'helper', conversationId: 'chat-1' };

function job(overrides: Partial<SchedulerJob> = {}): SchedulerJob {
  return {
    name: 'digest',
    displayName: 'Daily repo digest',
    provider: 'built-in',
    enabled: true,
    prompt: 'Summarize what changed since the last run.',
    agent: 'helper',
    schedule: { kind: 'cron', expr: '0 8 * * 1-5', timezone: 'America/Denver' },
    target: TARGET,
    createdAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  } as SchedulerJob;
}

function run(
  id: string,
  startedAt: string,
  overrides: Record<string, unknown> = {},
  metadata: Record<string, unknown> = {},
) {
  return {
    runId: `schedule:built-in:digest:${id}`,
    providerId: 'built-in',
    source: 'schedule',
    sourceId: 'digest',
    status: 'completed',
    startedAt,
    updatedAt: startedAt,
    retryEligible: false,
    attempt: 1,
    metadata: {
      job: 'digest',
      durationSecs: 125,
      legacyLogId: `${id}-1`,
      runTarget: TARGET,
      ...metadata,
    },
    ...overrides,
  };
}

/** The Runs card's markup, as its component renders it for these runs. */
function runsCard(subject: SchedulerJob): string {
  const rows = automationRuns(state.runs as never, subject);
  const { container } = render(
    <AutomationRunsSection
      job={subject}
      rows={rows}
      query={
        {
          data: state.runs,
          isPending: false,
          isError: false,
          error: null,
          errorUpdatedAt: 0,
          dataUpdatedAt: 0,
          fetchStatus: 'idle',
          isFetchedAfterMount: true,
          refetch: vi.fn(),
        } as never
      }
      runTarget={null}
      linkArrival={0}
      destinations={{ openChat: vi.fn(), openTask: vi.fn() } as never}
    />,
  );
  const html = container.innerHTML;
  cleanup();
  return html;
}

let chatCard = '';

beforeAll(() => {
  state.runs = [
    run('r1', '2026-11-20T15:00:00.000Z'),
    run('r2', '2026-11-19T15:00:00.000Z', {
      status: 'failed',
      failureMessage: 'Codex isn’t signed in',
    }),
    run(
      'r3',
      '2026-11-18T15:00:00.000Z',
      { status: 'failed', failureMessage: 'Missed: it was late.' },
      { skipped: 'late', runTarget: undefined },
    ),
  ];
  chatCard = runsCard(job());
});

const THEMES = ['light', 'dark'] as const;

describe.skipIf(!chromiumAvailable)('the Runs card, measured', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  beforeAll(async () => {
    assertNoImportsSurvive(CSS);
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  async function open(
    card: string,
    width: number,
    theme: 'light' | 'dark',
  ): Promise<Page> {
    const page = await browser.newPage({
      viewport: { width, height: 900 },
      hasTouch: width < 640,
    });
    await page.setContent(
      `<!doctype html><html data-theme="${theme}"><head><meta name="viewport" content="width=device-width, initial-scale=1" /><style>${CSS}</style></head>
      <body style="margin:0;background:var(--k-bg)"><main class="page automation-page"><div class="automation-page__grid"><div class="automation-page__main">${card}</div></div></main></body></html>`,
    );
    return page;
  }

  for (const theme of THEMES) {
    for (const width of [360, 390]) {
      test(`on a phone a run row is one link with a trailing chevron and no link words (${theme}, ${width}px)`, async () => {
        const page = await open(chatCard, width, theme);
        try {
          const rows = await page.evaluate(() =>
            [...document.querySelectorAll('.automation-page__run')].map(
              (row) => {
                const box = row.getBoundingClientRect();
                const target = row.querySelector('.page-link-row__target');
                const chevron = row.querySelector('.page-link-row__chevron');
                const label = row.querySelector('.page-link-row__label');
                const glyph = row
                  .querySelector('.automation-page__run-glyph')!
                  .getBoundingClientRect();
                const when = row
                  .querySelector('.automation-page__run-when')!
                  .getBoundingClientRect();
                const hit = (x: number, y: number) =>
                  document.elementFromPoint(x, y)?.closest('button') === target;
                const chevronBox = chevron?.getBoundingClientRect();
                return {
                  linked: Boolean(target),
                  height: box.height,
                  rowRight: box.right,
                  chevronShown:
                    !!chevron && getComputedStyle(chevron).display !== 'none',
                  chevronRight: chevronBox?.right ?? 0,
                  chevronWidth: chevronBox?.width ?? 0,
                  chevronColour: chevron ? getComputedStyle(chevron).color : '',
                  labelWidth: label?.getBoundingClientRect().width ?? 0,
                  name: target?.getAttribute('aria-label') ?? null,
                  glyphOpens: hit(
                    glyph.x + glyph.width / 2,
                    glyph.y + glyph.height / 2,
                  ),
                  whenOpens: hit(
                    when.x + when.width / 2,
                    when.y + when.height / 2,
                  ),
                  centreOpens: hit(box.x + box.width / 2, box.y + 4),
                };
              },
            ),
          );
          const muted = await page.evaluate(
            () =>
              getComputedStyle(
                Object.assign(
                  document.body.appendChild(document.createElement('i')),
                  {
                    style: 'color: var(--k-text-muted)',
                  },
                ),
              ).color,
          );
          expect(rows).toHaveLength(3);
          const linked = rows.filter((row) => row.linked);
          expect(linked).toHaveLength(2);
          for (const row of linked) {
            expect(row.chevronShown).toBe(true);
            expect(row.chevronWidth).toBeGreaterThan(0);
            // Trailing: the chevron ends at the row's own end.
            expect(Math.abs(row.rowRight - row.chevronRight)).toBeLessThan(1);
            expect(row.chevronColour).toBe(muted);
            // No separate link words on the line, and the link keeps its name.
            expect(row.labelWidth).toBeLessThanOrEqual(1);
            expect(row.name).toMatch(/open in chat$/);
            // The whole row is the link.
            expect(row.glyphOpens).toBe(true);
            expect(row.whenOpens).toBe(true);
            expect(row.centreOpens).toBe(true);
            expect(row.height).toBeGreaterThanOrEqual(44);
          }
          // A skipped run has nowhere to go: no chevron, no link.
          const skipped = rows.find((row) => !row.linked)!;
          expect(skipped.chevronShown).toBe(false);
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= window.innerWidth,
            ),
          ).toBe(true);

          // A tap on the row's date follows the link.
          await page.evaluate(() =>
            document.addEventListener('click', (event) => {
              document.body.dataset.clicked =
                (event.target as Element)
                  .closest('button')
                  ?.getAttribute('aria-label') ?? 'none';
            }),
          );
          const when = page.locator('.automation-page__run-when').first();
          const box = await when.boundingBox();
          if (!box) throw new Error('Missing the first run’s date');
          await page.touchscreen.tap(
            box.x + box.width / 2,
            box.y + box.height / 2,
          );
          expect(
            await page.locator('body').getAttribute('data-clicked'),
          ).toMatch(/worked, open in chat$/);
        } finally {
          await page.close();
        }
      });
    }

    test(`on a desktop the run link reads as its words (${theme}, 1440px)`, async () => {
      const chat = await open(chatCard, 1440, theme);
      try {
        const m = await chat.evaluate(() => {
          const row = document.querySelector('.page-link-row')!;
          const target = row.querySelector('.page-link-row__target')!;
          const label = row.querySelector('.page-link-row__label')!;
          const chevron = row.querySelector('.page-link-row__chevron')!;
          const glyph = row
            .querySelector('.automation-page__run-glyph')!
            .getBoundingClientRect();
          return {
            label: label.textContent,
            labelWidth: label.getBoundingClientRect().width,
            chevron: getComputedStyle(chevron).display,
            glyphOpens:
              document
                .elementFromPoint(
                  glyph.x + glyph.width / 2,
                  glyph.y + glyph.height / 2,
                )
                ?.closest('button') === target,
          };
        });
        expect(m.label).toBe('Open in chat');
        expect(m.labelWidth).toBeGreaterThan(20);
        expect(m.chevron).toBe('none');
        expect(m.glyphOpens).toBe(false);
      } finally {
        await chat.close();
      }
    });
  }
});
