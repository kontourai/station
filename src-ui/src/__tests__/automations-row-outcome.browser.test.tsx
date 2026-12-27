import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * The row's outcome chip (Run now's "Couldn't confirm · Check", "Ran · didn't
 * work · See run") shares the row with the ⋯ menu. At 1440 it overlapped the
 * menu's target by 9 x 13 px, and at 390 the runs' "Last run failed" wrapped
 * one word per line beside it. This mounts the real list and the real
 * stylesheet in Chromium and measures: the chip, the status cell and the ⋯
 * never intersect, and the runs' words keep a line of their own.
 *
 * Only two modules are stood in for, so the chip can be put in each state
 * without a Station: the row's Run now operation, and the router.
 */
const standIns: Plugin = {
  name: 'row-stand-ins',
  setup(build) {
    build.onResolve({ filter: /\/(useRunNow|NavigationContext)$/ }, (args) =>
      /ScheduleAutomationList/.test(args.importer)
        ? { path: args.path.split('/').pop()!, namespace: 'row-stand-in' }
        : undefined,
    );
    build.onLoad({ filter: /.*/, namespace: 'row-stand-in' }, (args) => ({
      loader: 'js',
      contents:
        args.path === 'useRunNow'
          ? 'export function useRunNow(job) { return window.__runNow(job); }'
          : 'export function useNavigation() { return { navigate() {} }; }',
    }));
  },
};

const fixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {PageSection} from './src-ui/src/components/PageSection';
  import {ScheduleAutomationList} from './src-ui/src/views/schedule/ScheduleAutomationList';
  const job = {
    name: 'daily-digest', displayName: 'Daily repo digest', provider: 'built-in',
    enabled: true, prompt: 'Summarize', agent: 'helper',
    schedule: { kind: 'cron', expr: '0 8 * * 1-5', timezone: 'UTC' },
    nextRun: '2026-11-23T08:00:00.000Z', lastRun: '2026-11-20T08:00:00.000Z',
    // Unflagged: a flagged row says its last run once, in the flag, and shows
    // no "Last run …" line. "Last run outcome unknown" is the longest such
    // line, so it is the worst case for wrapping beside the chip.
    consecutiveFailures: 0,
    recentOutcomes: { outcomes: ['worked', 'worked', 'unknown'], more: false },
  };
  const states = {
    unconfirmed: { state: { kind: 'unconfirmed' }, ranFailed: undefined },
    ranFailed: { state: { kind: 'idle' }, ranFailed: { runId: 'run-1' } },
  };
  // A second, settled row under it: the status column must start at the same
  // edge in both rows, whatever the first row's chip holds.
  const other = { ...job, name: 'weekly-report', displayName: 'Weekly report' };
  const operation = { pending: false, start() {}, check() {}, retry() {} };
  window.__runNow = (target) =>
    target.name === job.name
      ? { ...states[window.__state], ...operation }
      : { state: { kind: 'idle' }, ranFailed: undefined, ...operation };
  createRoot(document.getElementById('root')).render(
    <PageSection title="All automations" className="automations-section"><ScheduleAutomationList
      jobs={[job, other]} agents={[]} projectName={() => undefined} onOpen={() => {}}
      isRunning={() => false} isWaiting={() => false} getMissedCount={() => 0}
      actions={{ onRunStarted() {}, onRunFailed() {}, onPause() {}, onResume() {}, onEdit() {}, onDuplicate() {}, onDelete() {} }}
      now={Date.parse('2026-11-21T12:00:00.000Z')}
    /></PageSection>,
  );
`;

const rects = `(() => {
  const box = (element) => {
    const r = element.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  };
  const row = document.querySelector('.automations-row');
  return {
    chip: box(row.querySelector('.automations-row__status .write-outcome')),
    status: box(row.querySelector('.automations-row__status')),
    menu: box(row.querySelector('.automations-row__menu .action-overflow__trigger')),
    runs: box(row.querySelector('.automations-row__runs')),
    outcome: box(row.querySelector('.automations-row__last-outcome')),
    outcomeLines: (() => {
      const el = row.querySelector('.automations-row__last-outcome');
      return el.getClientRects().length;
    })(),
    chipStyle: getComputedStyle(row.querySelector('.automations-row__status .write-outcome')).display,
    lefts: Object.fromEntries(
      ['status', 'when', 'runs', 'menu'].map((cell) => [
        cell,
        [...document.querySelectorAll('.automations-row__' + cell)].map(
          (element) => element.getBoundingClientRect().left,
        ),
      ]),
    ),
  };
})()`;

type Box = { left: number; top: number; right: number; bottom: number };
const overlap = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
  Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));

for (const [label, width, height] of [
  ['desktop', 1440, 900],
  ['phone', 390, 844],
] as const) {
  for (const state of ['unconfirmed', 'ranFailed'] as const) {
    test(`${label}, ${state}: the chip, its status cell and the ⋯ never intersect, and the runs' words do not wrap beside it`, async () => {
      const { page, browser, errors } = await scrollBrowserFixture(
        fixture,
        [standIns],
        {},
        // Which state the fixture draws, read before its script runs.
        async (target) => {
          await target.addInitScript((value) => {
            (window as unknown as { __state: string }).__state = value;
          }, state);
        },
      );
      try {
        await page.addStyleTag({
          content: resolveCssImports(resolve('src-ui/src/index.css')),
        });
        await page.setViewportSize({ width, height });
        await page.locator('.automations-row').first().waitFor();
        const measured = (await page.evaluate(rects)) as {
          chip: Box;
          status: Box;
          menu: Box;
          runs: Box;
          outcome: Box;
          lefts: Record<string, number[]>;
        };

        // The menu's hit area is clear of the chip and of its cell.
        expect(overlap(measured.chip, measured.menu)).toBe(0);
        expect(overlap(measured.status, measured.menu)).toBe(0);
        expect(overlap(measured.chip, measured.runs)).toBe(0);
        // "Last run failed" (phone) is one line, not one word per line: its
        // height is a single line of text.
        if (label === 'phone') {
          // The chip takes a line of its own under the name, so the runs'
          // words keep the row's width.
          expect(measured.runs.top).toBeGreaterThanOrEqual(
            measured.status.bottom,
          );
          const lineHeight = measured.outcome.bottom - measured.outcome.top;
          expect(lineHeight).toBeLessThan(24);
          // And the ⋯ is still a 44px target.
          expect(
            measured.menu.right - measured.menu.left,
          ).toBeGreaterThanOrEqual(44);
        }
        if (label === 'desktop') {
          // The rows share the list's tracks: the chip's row and the settled
          // row below it start each column at the same edge. (Each row once
          // sized its own status track, and the chip pulled its row's
          // schedule, runs and status about 80px left of its neighbours.)
          for (const cell of ['status', 'when', 'runs', 'menu']) {
            const [first, second] = measured.lefts[cell];
            expect(measured.lefts[cell]).toHaveLength(2);
            expect(Math.abs(first - second), cell).toBeLessThan(0.5);
          }
        }
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    }, 90_000);
  }
}

/**
 * A settled list, drawn by the real parts: what needs the person carries the
 * accent and the "!" (amber says something may be stuck), the name and its
 * details stand together on the lines of the schedule and the next run, and
 * a finger still gets 44px on the name. A section's heading starts at the
 * same edge as the text under it.
 */
const settledFixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {PageSection} from './src-ui/src/components/PageSection';
  import {ScheduleAutomationList} from './src-ui/src/views/schedule/ScheduleAutomationList';
  const job = {
    name: 'daily-digest', displayName: 'Daily repo digest', provider: 'built-in',
    enabled: true, prompt: 'Summarize', agent: 'helper',
    schedule: { kind: 'cron', expr: '0 8 * * 1-5', timezone: 'America/New_York' },
    nextRun: '2026-11-23T13:00:00.000Z', lastRun: '2026-11-20T13:00:00.000Z',
    recentOutcomes: { outcomes: ['worked'], more: false },
  };
  const stopped = { ...job, name: 'note', displayName: 'Opening hours note',
    stoppedAtTool: { at: '2026-11-20T13:00:00.000Z', reason: 'Stopped.', runId: 'r-1' } };
  window.__runNow = () => ({ state: { kind: 'idle' }, ranFailed: undefined,
    pending: false, start() {}, check() {}, retry() {} });
  createRoot(document.getElementById('root')).render(
    <PageSection title="All automations" className="automations-section">
      <p id="text" style={{ margin: 0 }}>Text</p>
      <i id="accent" style={{ color: 'var(--accent-primary)' }}>x</i>
      <ScheduleAutomationList
        jobs={[stopped, job]} agents={[]} projectName={() => undefined} onOpen={() => {}}
        isRunning={() => false} isWaiting={() => false} getMissedCount={() => 0}
        actions={{ onRunStarted() {}, onRunFailed() {}, onPause() {}, onResume() {}, onEdit() {}, onDuplicate() {}, onDelete() {} }}
        now={Date.parse('2026-11-21T12:00:00.000Z')}
      />
    </PageSection>,
  );
`;

for (const [label, width, height] of [
  ['desktop', 1440, 900],
  ['phone', 390, 844],
] as const) {
  test(`${label}: a settled row keeps its name and details together and marks what needs the person`, async () => {
    const { page, browser, errors } = await scrollBrowserFixture(
      settledFixture,
      [standIns],
    );
    try {
      await page.addStyleTag({
        content: resolveCssImports(resolve('src-ui/src/index.css')),
      });
      await page.setViewportSize({ width, height });
      await page.locator('.automations-row').first().waitFor();
      const measured = await page.evaluate(() => {
        const textBox = (element: Element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          return range.getBoundingClientRect();
        };
        const row = document.querySelector('.automations-row')!;
        const name = row.querySelector('.automations-row__name')!;
        const nameText = textBox(name);
        const details = textBox(row.querySelector('.automations-row__who')!);
        const [rule, next] = [
          ...row.querySelectorAll('.automations-row__when > span'),
        ].map(textBox);
        const middle = nameText.top + nameText.height / 2;
        // What a finger hits 21px above and below the middle of the name.
        const hits = [-21, 21].map((offset) =>
          name.contains(
            document.elementFromPoint(nameText.left + 4, middle + offset),
          ),
        );
        const marks = [...document.querySelectorAll('.automations-row')].map(
          (each) =>
            each
              .querySelector('.automations-row__status .live-status-glyph')
              ?.getAttribute('data-kind') ?? null,
        );
        const settled = document.querySelectorAll('.automations-row')[1];
        const parts = (each: Element) =>
          ['name', 'status', 'who', 'when'].map((part) => ({
            part,
            top: textBox(each.querySelector(`.automations-row__${part}`)!).top,
          }));
        const downwards = (each: Element) =>
          parts(each)
            .sort((left, right) => left.top - right.top)
            .map(({ part }) => part);
        const middleOf = (each: Element) => {
          const { top, height } = each.getBoundingClientRect();
          return top + height / 2;
        };
        // The line of the name, the squares and the status word.
        const line = [...document.querySelectorAll('.automations-row')].map(
          (each) => {
            const word = document.createRange();
            word.selectNodeContents(
              each.querySelector('.automations-row__status')!.lastChild!,
            );
            const { top, height } = word.getBoundingClientRect();
            const strip = each.querySelector('.automations-strip__cell');
            const at = textBox(each.querySelector('.automations-row__name')!);
            const nameLine = at.top + at.height / 2;
            return [
              Math.abs(nameLine - (top + height / 2)),
              strip ? Math.abs(nameLine - middleOf(strip)) : 0,
            ];
          },
        );
        return {
          line,
          strips: document.querySelectorAll('.automations-strip').length,
          order: [downwards(row), downwards(settled)],
          gap:
            textBox(
              settled.querySelector(
                innerWidth < 768
                  ? '.automations-row__status'
                  : '.automations-row__who',
              )!,
            ).top -
            textBox(settled.querySelector('.automations-row__name')!).bottom,
          besideRule: Math.abs(nameText.top - rule.top),
          besideNext: Math.abs(details.top - next.top),
          hits,
          marks,
          mark: getComputedStyle(
            row.querySelector('.automations-row__status .live-status-glyph')!,
          ).color,
          accent: getComputedStyle(document.getElementById('accent')!).color,
          words: [...document.querySelectorAll('.automations-row__status')].map(
            (each) => {
              const range = document.createRange();
              range.selectNodeContents(each.lastChild!);
              return range.getBoundingClientRect().left;
            },
          ),
          name: nameText.left,
          heading: textBox(document.querySelector('.page-section__title')!)
            .left,
          text: textBox(document.getElementById('text')!).left,
        };
      });
      expect(measured.gap).toBeGreaterThanOrEqual(0);
      expect(measured.gap).toBeLessThanOrEqual(8);
      if (label === 'desktop') {
        expect(measured.strips).toBeGreaterThan(0);
        for (const off of measured.line.flat())
          expect(off).toBeLessThanOrEqual(2);
        expect(measured.besideRule).toBeLessThanOrEqual(1);
        expect(measured.besideNext).toBeLessThanOrEqual(1);
      }
      // On a phone, the state comes right under the name, on every row.
      if (label === 'phone')
        expect(measured.order).toEqual([
          ['name', 'status', 'who', 'when'],
          ['name', 'status', 'who', 'when'],
        ]);
      expect(measured.hits).toEqual([true, true]);
      expect(measured.marks).toEqual(['needs-you', null]);
      expect(measured.mark).toBe(measured.accent);
      if (label === 'desktop')
        expect(Math.abs(measured.words[0] - measured.words[1])).toBeLessThan(
          0.5,
        );
      expect(Math.abs(measured.heading - measured.text)).toBeLessThan(0.5);
      expect(Math.abs(measured.heading - measured.name)).toBeLessThan(0.5);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 90_000);
}

test('the second lines of a row stay together when its name or its schedule wraps', async () => {
  const { page, browser, errors } = await scrollBrowserFixture(
    settledFixture.replace(
      'jobs={[stopped, job]}',
      `jobs={[
        { ...job, name: 'long-name', displayName: 'Weekly report on every open pull request, its reviews and what still waits for an answer' },
        { ...job, name: 'long-schedule', schedule: { ...job.schedule, expr: '0 8 * * 1,3,4,6,0' } },
      ]}`,
    ),
    [standIns],
  );
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    await page.setViewportSize({ width: 1100, height: 900 });
    await page.locator('.automations-row').first().waitFor();
    // The tracks at their narrowest beside a name: the schedule wraps too.
    await page.addStyleTag({
      content:
        '.automations-row__when > :first-child { max-inline-size: 9rem; }',
    });
    const rows = await page.evaluate(() =>
      [...document.querySelectorAll('.automations-row')].map((row) => {
        const box = (selector: string) => {
          const range = document.createRange();
          range.selectNodeContents(row.querySelector(selector)!);
          return range.getBoundingClientRect();
        };
        const details = box('.automations-row__who').top;
        return {
          name: box('.automations-row__name').height,
          rule: box('.automations-row__when > :first-child').height,
          next: Math.abs(
            details - box('.automations-row__when > :last-child').top,
          ),
          last: Math.abs(details - box('.automations-row__last-run').top),
        };
      }),
    );
    expect(rows[0].name).toBeGreaterThan(rows[1].name);
    expect(rows[1].rule).toBeGreaterThan(rows[1].name);
    for (const row of rows) {
      expect(row.next).toBeLessThanOrEqual(1);
      expect(row.last).toBeLessThanOrEqual(1);
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 90_000);
