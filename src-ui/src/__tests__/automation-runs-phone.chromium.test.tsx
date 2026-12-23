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
 * #5777: a file-output automation's run table keeps every column in reach at
 *   360px: each row labels its Duration, Missed and Type in place, and Output
 *   stays fully on screen without covering another cell.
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
  mobile: false,
}));
vi.mock('../hooks/useIsMobile', () => ({
  useIsMobile: () => state.mobile,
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
let fileCard = '';
let fileCardWide = '';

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
  state.runs = [
    run(
      'f1',
      '2026-11-20T15:00:00.000Z',
      { outputRef: { kind: 'file', id: 'out-1' } },
      { runTarget: undefined, missedCount: 2 },
    ),
    run(
      'f2',
      '2026-11-19T15:00:00.000Z',
      {
        attempt: 2,
        maxAttempts: 3,
        outputRef: { kind: 'file', id: 'out-2' },
      },
      { runTarget: undefined, manual: true },
    ),
  ];
  // The table takes its phone layout from the app's phone signal, as the
  // page renders it at each width.
  state.mobile = true;
  fileCard = runsCard(job({ target: undefined }));
  state.mobile = false;
  fileCardWide = runsCard(job({ target: undefined }));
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
                // Everything the row shows, other than the chevron itself:
                // none of it may sit under the chevron.
                const overlaps = chevronBox
                  ? [
                      ...row.querySelectorAll<HTMLElement>(
                        '.automation-page__run-glyph, .automation-page__run-when, .automation-page__run-what, .automation-page__run-what *, .automation-page__run-length',
                      ),
                    ]
                      .filter((element) => {
                        const box = element.getBoundingClientRect();
                        return (
                          box.width > 0 &&
                          box.height > 0 &&
                          box.left < chevronBox.right &&
                          box.right > chevronBox.left &&
                          box.top < chevronBox.bottom &&
                          box.bottom > chevronBox.top
                        );
                      })
                      .map((element) => element.className)
                  : [];
                return {
                  linked: Boolean(target),
                  height: box.height,
                  rowRight: box.right,
                  chevronShown:
                    !!chevron && getComputedStyle(chevron).display !== 'none',
                  chevronRight: chevronBox?.right ?? 0,
                  chevronWidth: chevronBox?.width ?? 0,
                  chevronColour: chevron ? getComputedStyle(chevron).color : '',
                  overlaps,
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
            // The chevron covers none of the row's own content.
            expect(row.overlaps).toEqual([]);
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

          // Keyboard focus rings the whole row, not the hidden link words.
          await page.locator('.page-link-row__target').first().focus();
          const ring = await page.evaluate(() => {
            const target = document.querySelector(
              '.page-link-row__target',
            ) as HTMLElement;
            const row = target
              .closest('.page-link-row')!
              .getBoundingClientRect();
            const after = getComputedStyle(target, '::after');
            return {
              focusVisible: target.matches(':focus-visible'),
              link: getComputedStyle(target).outlineStyle,
              row: after.outlineStyle,
              afterWidth: Number.parseFloat(after.width),
              rowWidth: row.width,
            };
          });
          expect(ring.focusVisible).toBe(true);
          expect(ring.link).toBe('none');
          expect(ring.row).not.toBe('none');
          expect(Math.abs(ring.afterWidth - ring.rowWidth)).toBeLessThan(1);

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

      test(`on a phone the run table keeps every column in reach (${theme}, ${width}px)`, async () => {
        const page = await open(fileCard, width, theme);
        try {
          const m = await page.evaluate(() => {
            const wrap = document.querySelector(
              '.schedule__detail-logs-wrap',
            ) as HTMLElement;
            const wrapBox = wrap.getBoundingClientRect();
            const inside = (box: DOMRect) =>
              box.width > 0 &&
              box.left >= wrapBox.left - 0.5 &&
              box.right <= wrapBox.right + 0.5 &&
              box.right <= window.innerWidth;
            const rows = [...document.querySelectorAll('tr[data-run-id]')].map(
              (row) => {
                const cells = [...row.querySelectorAll('td')];
                const boxes = cells.map((cell) => cell.getBoundingClientRect());
                const output = [...row.querySelectorAll('button')]
                  .find((button) => button.textContent === 'Output')!
                  .getBoundingClientRect();
                const overlaps = boxes.filter(
                  (box) =>
                    box !== boxes[boxes.length - 1] &&
                    box.width > 0 &&
                    box.left < output.right &&
                    box.right > output.left &&
                    box.top < output.bottom &&
                    box.bottom > output.top,
                ).length;
                return {
                  text: cells.map((cell) => cell.textContent).join(' | '),
                  labelsShown: [
                    ...row.querySelectorAll('.schedule__log-label'),
                  ].filter(
                    (label) => getComputedStyle(label).display !== 'none',
                  ).length,
                  cellsInside: boxes.every(inside),
                  outputInside: inside(output),
                  overlaps,
                };
              },
            );
            return {
              rows,
              wrapScrolls: wrap.scrollWidth > wrap.clientWidth,
              pageScrolls:
                document.documentElement.scrollWidth > window.innerWidth,
            };
          });
          expect(m.pageScrolls).toBe(false);
          // Nothing is left past the table's edge to scroll to.
          expect(m.wrapScrolls).toBe(false);
          expect(m.rows).toHaveLength(2);
          for (const row of m.rows) {
            expect(row.labelsShown).toBe(3);
            expect(row.cellsInside).toBe(true);
            expect(row.outputInside).toBe(true);
            expect(row.overlaps).toBe(0);
          }
          // Newest first: the manual retry, then the scheduled run.
          expect(m.rows[0]!.text).toMatch(/Duration\s*2 min/);
          expect(m.rows[0]!.text).toMatch(/Missed\s*-/);
          expect(m.rows[0]!.text).toMatch(/Type\s*manual \(retry 1\/2\)/);
          expect(m.rows[1]!.text).toMatch(/Missed\s*2/);
          expect(m.rows[1]!.text).toMatch(/Type\s*cron/);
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

    test(`on a desktop the run table keeps its columns (${theme}, 1440px)`, async () => {
      const file = await open(fileCardWide, 1440, theme);
      try {
        const m = await file.evaluate(() => ({
          headers: [...document.querySelectorAll('.schedule__logs th')]
            .filter((th) => getComputedStyle(th).display !== 'none')
            .map((th) => th.textContent),
          labels: [...document.querySelectorAll('.schedule__log-label')].map(
            (span) => getComputedStyle(span).display,
          ),
        }));
        expect(m.headers).toEqual([
          'Started at',
          'Status',
          'Duration',
          'Missed',
          'Type',
          '',
        ]);
        expect(m.labels).toEqual(Array(6).fill('none'));
      } finally {
        await file.close();
      }
    });
  }
});
