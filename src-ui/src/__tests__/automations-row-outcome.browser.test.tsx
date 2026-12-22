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
 * Only three modules are stood in for, so the chip can be put in each state
 * without a Station: the row's Run now operation, its warnings, and the router.
 */
const standIns: Plugin = {
  name: 'row-stand-ins',
  setup(build) {
    build.onResolve(
      { filter: /\/(useRunNow|useAutomationWarnings|NavigationContext)$/ },
      (args) =>
        /ScheduleAutomationList/.test(args.importer)
          ? { path: args.path.split('/').pop()!, namespace: 'row-stand-in' }
          : undefined,
    );
    build.onLoad({ filter: /.*/, namespace: 'row-stand-in' }, (args) => ({
      loader: 'js',
      contents:
        args.path === 'useRunNow'
          ? 'export function useRunNow(job) { return window.__runNow(job); }'
          : args.path === 'useAutomationWarnings'
            ? 'export function useAutomationWarnings() { return () => []; }'
            : 'export function useNavigation() { return { navigate() {} }; }',
    }));
  },
};

const fixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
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
    <ScheduleAutomationList
      jobs={[job, other]} agents={[]} projectName={() => undefined} onOpen={() => {}}
      isRunning={() => false} getMissedCount={() => 0}
      actions={{ onRunStarted() {}, onRunFailed() {}, onPause() {}, onResume() {}, onEdit() {}, onDuplicate() {}, onDelete() {} }}
      now={Date.parse('2026-11-21T12:00:00.000Z')}
    />,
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
          // The chip takes a line of its own under the runs, so the runs'
          // words keep the row's width.
          expect(measured.status.top).toBeGreaterThanOrEqual(
            measured.runs.bottom,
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
